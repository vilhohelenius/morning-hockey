// GitHub Actions' own `schedule` trigger is best-effort and under load can
// silently run hours late or skip a tick entirely -- confirmed in this repo
// by comparing configured cadence against actual run timestamps via
// `gh run list`, which showed gaps of 3-12+ hours. Cloudflare's Cron
// Triggers are reliable to the minute, so this Worker owns the schedule
// instead: GitHub's own `schedule:` blocks have been removed from the three
// sync workflows (see .github/workflows/*.yml), and this is now the only
// thing that fires them, via the REST workflow_dispatch API.
//
// This map's keys must stay byte-for-byte identical to the `crons` array in
// wrangler.toml -- `event.cron` below is whatever cron string the Cron
// Trigger that fired was registered with, so changing the schedule in only
// one place (the dashboard, or only here) silently breaks the mapping:
// either a tick matches nothing (logged, no-op) or -- worse -- a changed
// cron string happens to collide with a different tier's old key and
// dispatches the wrong workflow.
const WORKFLOW_BY_CRON: Record<string, string> = {
  "*/10 * * * *": "sync-fast-tier.yml",
  "0 */2 * * *": "sync-slow-tier.yml",
  "0 */6 * * *": "sync-digest.yml",
};

interface Env {
  GITHUB_TOKEN: string;
  GITHUB_REPO: string; // "owner/repo"
}

export default {
  async scheduled(event: ScheduledEvent, env: Env): Promise<void> {
    // xHockey: rendering its front page saves the Player of the Day card, also when nobody visits.
    if (event.cron === "0 */2 * * *" && new Date(event.scheduledTime).getUTCHours() === 12) {
      const page = await fetch("https://xhockey-app.pages.dev/?spoiler=off").catch((): null => null);
      console.log(`xHockey front page: ${page?.status ?? "failed"}`);
    }

    const workflow = WORKFLOW_BY_CRON[event.cron];
    if (!workflow) {
      console.error(`No workflow mapped for cron "${event.cron}"`);
      return;
    }

    const headers = {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "morning-hockey-cron-trigger",
      "Content-Type": "application/json",
    };
    const workflowUrl = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${workflow}`;

    // Cloudflare has been seen firing the same cron twice ~6 s apart (2026-10-10).
    // Skip if this workflow was already dispatched in the last minute.
    const since = new Date(Date.now() - 60_000).toISOString();
    const recent = await fetch(`${workflowUrl}/runs?event=workflow_dispatch&per_page=1&created=>${since}`, { headers }).catch((): null => null);
    if (recent?.ok && ((await recent.json<{ total_count?: number }>()).total_count ?? 0) > 0) {
      console.log(`Skipping duplicate trigger for ${workflow}`);
      return;
    }

    const response = await fetch(`${workflowUrl}/dispatches`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ref: "main" }),
    });

    if (!response.ok) {
      console.error(`Dispatching ${workflow} failed: ${response.status} ${await response.text()}`);
    }
  },
};

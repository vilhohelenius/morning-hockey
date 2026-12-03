// xG scatter maps (league teams on /analytiikka, one team's skaters on the team
// page). Server only ships raw sums; static/scatter.js filters and draws.

import { escapeHtml, teamLogoUrl } from "./format";
import { teamIdOf, TEAM_ABBREVS } from "./xg";

export interface ScatterPoint {
  label: string;
  short: string;
  img: string;
  href: string;
  pos?: string;
  // [xgf5, xga5, sec5, xgf, xga, sec] per game (teams, oldest first) or one season row (players)
  rows: number[][];
}

const select = (name: string, options: [string, string][]) =>
  `<select class="scatter-select" data-filter="${name}">${options.map(([v, t]) => `<option value="${v}">${escapeHtml(t)}</option>`).join("")}</select>`;

export function renderScatter(kind: "teams" | "players", points: ScatterPoint[], league?: number[]): string {
  if (!points.length) return `<p class="empty-note">Ei vielä xG-dataa.</p>`;
  const highlight: [string, string][] = [["", kind === "teams" ? "Korosta joukkue" : "Korosta pelaaja"], ...points.map((p, i): [string, string] => [String(i), p.label]).sort((a, b) => a[1].localeCompare(b[1], "fi"))];
  const filters = [
    select("strength", [["5v5", "5v5"], ["all", "Kaikki tilanteet"]]),
    ...(kind === "teams"
      ? [select("mode", [["60", "Per 60 min"], ["total", "Yhteensä"]]), select("range", [["0", "Koko kausi"], ["10", "Viimeiset 10 ottelua"]])]
      : [select("pos", [["", "Kaikki pelaajat"], ["F", "Hyökkääjät"], ["D", "Puolustajat"]]), select("min", [["100", "Väh. 100 min"], ["0", "Kaikki minuutit"], ["300", "Väh. 300 min"]])]),
    select("highlight", highlight),
  ].join("");
  const data = JSON.stringify({ points, league }).replace(/<\//g, "<\\/");
  return `<div class="scatter" data-kind="${kind}">
  <div class="scatter-filters">${filters}</div>
  <div class="scatter-main">
    <div class="scatter-plot"></div>
    <div class="scatter-axes"><span>↑ xG puolesta</span><span>xG vastaan: vähemmän →</span></div>
    <p class="subtitle">Katkoviivat = ${league ? "liigan" : "joukkueiden"} keskiarvo. Napauta kuvaa nähdäksesi luvut.</p>
  </div>
  <script type="application/json">${data}</script>
</div>
<script src="/static/scatter.js" defer></script>`;
}

/** Every team's per-game xG and 5v5 time, from the skaters' on-ice rows. */
export async function fetchTeamScatterPoints(db: D1Database, names: Map<string, string>): Promise<ScatterPoint[]> {
  const season = "(SELECT MAX(season) FROM team_game_xg)";
  const [{ results: games }, { results: toi }] = await Promise.all([
    db.prepare(`SELECT game_id, team_id, xgf, xga, xgf_5v5, xga_5v5 FROM team_game_xg WHERE season = ${season} ORDER BY game_date, game_id`)
      .all<{ game_id: number; team_id: number; xgf: number; xga: number; xgf_5v5: number; xga_5v5: number }>(),
    db.prepare(`SELECT game_id, team_id, SUM(toi_5v5_sec) AS five, MAX(toi_sec) AS longest FROM skater_game_onice_xg WHERE season = ${season} GROUP BY game_id, team_id`)
      .all<{ game_id: number; team_id: number; five: number; longest: number }>(),
  ]);
  const time = new Map(toi.map((r) => [`${r.game_id}:${r.team_id}`, r.five / 5]));
  return TEAM_ABBREVS.flatMap((abbrev) => {
    const id = teamIdOf(abbrev);
    // ponytail: all-situations time = 60 min per game (OT ignored)
    const rows = games.filter((g) => g.team_id === id && time.has(`${g.game_id}:${id}`))
      .map((g) => [g.xgf_5v5, g.xga_5v5, time.get(`${g.game_id}:${id}`)!, g.xgf, g.xga, 3600]);
    if (!rows.length) return [];
    return [{ label: names.get(abbrev) ?? abbrev, short: abbrev, img: teamLogoUrl(abbrev), href: `/joukkueet/${abbrev.toLowerCase()}`, rows }];
  });
}

// ponytail: per-isolate memo, the league sum scans the whole season (~50k rows)
let leagueMemo: { at: number; value: number[] } | undefined;

/** League skater on-ice averages: [5v5 per 60, all situations per 60] (for = against league-wide). */
async function leagueOnIceRates(db: D1Database): Promise<number[]> {
  if (leagueMemo && Date.now() - leagueMemo.at < 3_600_000) return leagueMemo.value;
  const r = await db.prepare(
    `SELECT SUM(xgf_5v5 + xga_5v5) / 2 / SUM(toi_5v5_sec) * 3600 AS five, SUM(xgf + xga) / 2 / SUM(toi_sec) * 3600 AS total
     FROM skater_game_onice_xg WHERE season = (SELECT MAX(season) FROM skater_game_onice_xg)`,
  ).first<{ five: number; total: number }>();
  const value = [r?.five ?? 0, r?.total ?? 0];
  leagueMemo = { at: Date.now(), value };
  return value;
}

export async function fetchTeamPlayerScatter(
  db: D1Database,
  teamId: number,
  roster: { player_id: number; name: string; position: string; headshot: string }[],
): Promise<{ points: ScatterPoint[]; league: number[] }> {
  const { results } = await db.prepare(
    `SELECT player_id, SUM(xgf_5v5) AS a, SUM(xga_5v5) AS b, SUM(toi_5v5_sec) AS c, SUM(xgf) AS d, SUM(xga) AS e, SUM(toi_sec) AS f
     FROM skater_game_onice_xg WHERE team_id = ? AND season = (SELECT MAX(season) FROM skater_game_onice_xg) GROUP BY player_id`,
  ).bind(teamId).all<{ player_id: number; a: number; b: number; c: number; d: number; e: number; f: number }>();
  const byId = new Map(roster.map((p) => [p.player_id, p]));
  const points = results.flatMap((r) => {
    const p = byId.get(r.player_id);
    if (!p) return [];
    return [{ label: p.name, short: p.name.split(" ").pop()!, img: p.headshot, href: `/pelaajat/${r.player_id}`, pos: p.position === "D" ? "D" : "F", rows: [[r.a, r.b, r.c, r.d, r.e, r.f]] }];
  });
  return { points, league: points.length ? await leagueOnIceRates(db) : [0, 0] };
}

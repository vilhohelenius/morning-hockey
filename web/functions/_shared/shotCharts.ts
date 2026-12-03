// Game page shot map and cumulative xG chart, server-rendered SVG from
// game_shot_maps (written by sync_xg). Filtering is client-side (app.js).
import { escapeHtml } from "./format";
import type { PlayerGameStat } from "./types";

// [team_id, shooter_id, x, y, period, game_sec, xg, result, skaters, opp_skaters]
export type Shot = [number, number | null, number, number, number, number, number, "g" | "s" | "m", number, number];

export async function fetchShotMap(db: D1Database, gameId: number): Promise<Shot[]> {
  try {
    const row = await db.prepare("SELECT data FROM game_shot_maps WHERE game_id = ?").bind(gameId).first<{ data: string }>();
    return row ? (JSON.parse(row.data) as Shot[]) : [];
  } catch (error) {
    console.error(`Shot map lookup failed for ${gameId}:`, error);
    return [];
  }
}

export const strengthOf = (skaters: number, opp: number) => (skaters > opp ? "yv" : skaters < opp ? "av" : skaters === 5 ? "5v5" : "even");

interface Side { abbrev: string; color: string; logo: string; skaters: PlayerGameStat[] }

const chip = (value: string, label: string, active: boolean) =>
  `<button type="button" class="day-pill${active ? " active" : ""}" data-value="${value}" aria-pressed="${active}">${label}</button>`;

export function renderShotMap(shots: Shot[], homeId: number, away: Side, home: Side): string {
  const names = new Map([...away.skaters, ...home.skaters].map((p) => [p.player_id, p.name]));
  const dots = shots
    .map(([team, shooter, x, y, period, , xg, result, sk, opp]) => {
      const isHome = team === homeId;
      const side = isHome ? home : away;
      // Home attacks right, away left; SVG y grows downwards.
      const cx = isHome ? x : -x;
      const cy = isHome ? -y : y;
      const title = `${names.get(shooter ?? 0) ?? side.abbrev} · ${period > 3 ? "JA" : `${period}. erä`} · xG ${xg.toFixed(2)}${result === "g" ? " · maali" : ""}`;
      return `<circle class="shot shot-${result}" cx="${cx}" cy="${cy}" r="${(1 + 5 * Math.sqrt(xg)).toFixed(1)}"${result === "g" ? "" : ` style="fill:${side.color}"`}
        data-str="${strengthOf(sk, opp)}" data-period="${period}" data-result="${result}" data-player="${shooter ?? ""}"><title>${escapeHtml(title)}</title></circle>`;
    })
    .join("");
  const shooters = new Set(shots.map((s) => s[1]));
  const options = [away, home]
    .flatMap((s) => s.skaters.filter((p) => shooters.has(p.player_id)).map((p) => `<option value="${p.player_id}">${escapeHtml(p.name)} (${escapeHtml(s.abbrev)})</option>`))
    .join("");
  const periods = shots.some((s) => s[4] > 3) ? [chip("4", "JA", false)] : [];
  return `
<section class="game-card shotmap">
  <h2 class="section-title">Laukauskartta</h2>
  <div class="shotmap-chips" data-filter="str">${chip("", "Kaikki", true)}${chip("5v5", "5v5", false)}${chip("yv", "YV", false)}${chip("av", "AV", false)}</div>
  <div class="shotmap-chips" data-filter="period">${chip("", "Koko peli", true)}${[1, 2, 3].map((n) => chip(String(n), `${n}. erä`, false)).join("")}${periods.join("")}</div>
  <div class="shotmap-chips" data-filter="result" data-multi>${chip("g", "Maalit", true)}${chip("s", "Torjutut", true)}${chip("m", "Ohi", true)}
    <select class="shotmap-player" aria-label="Pelaaja"><option value="">Pelaaja: kaikki</option>${options}</select></div>
  <svg class="rink" viewBox="-101 -43.5 202 87" role="img" aria-label="Laukauskartta: ${escapeHtml(away.abbrev)} vasemmalle, ${escapeHtml(home.abbrev)} oikealle">
    <rect x="-100" y="-42.5" width="200" height="85" rx="28" class="rink-board"/>
    <path d="M0 -42.5V42.5" class="rink-red"/><path d="M-25 -42.5V42.5M25 -42.5V42.5" class="rink-blue"/>
    <path d="M-89 -36.8V36.8M89 -36.8V36.8" class="rink-red"/><circle r="15" class="rink-line"/>
    <path d="M-89 -4a6 6 0 0 1 0 8M89 -4a6 6 0 0 0 0 8" class="rink-line"/>
    <image href="${escapeHtml(away.logo)}" x="-23" y="-9" width="18" height="18"/><image href="${escapeHtml(home.logo)}" x="5" y="-9" width="18" height="18"/>
    ${dots}
  </svg>
  <p class="page-footnote">Pallon koko = xG · keltainen = maali · ${escapeHtml(home.abbrev)} hyökkää oikealle, ${escapeHtml(away.abbrev)} vasemmalle.</p>
</section>`;
}

// `totals` is the stored team xG shown in the game stats; the shot list's own sum
// can differ by 0.01 because each shot is rounded to 3 decimals.
export function renderXgFlow(shots: Shot[], homeId: number, away: Side, home: Side, totals: { away: number; home: number } | null): string {
  const W = 330, H = 140;
  const end = Math.max(3600, ...shots.map((s) => s[5]));
  const ordered = [...shots].sort((a, b) => a[5] - b[5]);
  const total = (isHome: boolean) => ordered.reduce((n, s) => n + ((s[0] === homeId) === isHome ? s[6] : 0), 0);
  const max = Math.max(total(true), total(false), 1);
  const x = (sec: number) => ((sec / end) * W).toFixed(1);
  const y = (xg: number) => (H - 4 - (xg / max) * (H - 10)).toFixed(1);
  const line = (isHome: boolean, color: string) => {
    let sum = 0, path = `M0 ${y(0)}`, goals = "";
    for (const s of ordered) {
      if ((s[0] === homeId) !== isHome) continue;
      sum += s[6];
      path += `H${x(s[5])}V${y(sum)}`;
      if (s[7] === "g") goals += `<circle class="shot-g" cx="${x(s[5])}" cy="${y(sum)}" r="4"><title>Maali ${Math.floor(s[5] / 60)}:${String(s[5] % 60).padStart(2, "0")}</title></circle>`;
    }
    return `<path d="${path}H${W}" fill="none" stroke="${color}" stroke-width="2.5"/>${goals}`;
  };
  const breaks = [1200, 2400, ...(end > 3600 ? [3600] : [])].map((s) => `<path d="M${x(s)} 0V${H}" class="flow-grid" stroke-dasharray="3 3"/>`).join("");
  const team = (side: Side, isHome: boolean) => `
    <div class="flow-team${isHome ? " is-home" : ""}" style="border-color:${side.color}">
      <img src="${escapeHtml(side.logo)}" alt=""><span>${escapeHtml(side.abbrev)}</span><strong>${(totals ? totals[isHome ? "home" : "away"] : total(isHome)).toFixed(2)}</strong>
    </div>`;
  // Labels sized by period length so they stay under their part of the chart.
  const labels = ["1. erä", "2. erä", "3. erä", ...(end > 3600 ? ["JA"] : [])]
    .map((label, i) => `<span style="width:${((100 * (i < 3 ? 1200 : end - 3600)) / end).toFixed(2)}%">${label}</span>`)
    .join("");
  return `
<section class="game-card">
  <h2 class="section-title">xG pelin aikana</h2>
  <div class="flow-totals">${team(away, false)}${team(home, true)}</div>
  <svg class="xg-flow" viewBox="0 -4 ${W} ${H + 8}" role="img" aria-label="xG-kertymä">
    <path d="M0 ${H}H${W}M0 ${H / 2}H${W}" class="flow-grid"/>${breaks}
    ${line(false, away.color)}${line(true, home.color)}
  </svg>
  <div class="flow-periods">${labels}</div>
  <p class="page-footnote">Keltainen pallo = maali.</p>
</section>`;
}

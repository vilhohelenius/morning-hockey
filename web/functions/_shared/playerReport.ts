// Game page sections built from per-player data: on-ice xG table, on-ice xG share
// chart and Game Score table.
import { escapeHtml } from "./format";
import { gameScore, type GameScoreCounts } from "./gameScore";
import type { PlayerGameStat } from "./types";

export interface OnIce { sec: number; sec5: number; xgf: number; xga: number; xgf5: number; xga5: number }

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;
const share = (f: number, a: number) => (f + a > 0 ? (100 * f) / (f + a) : null);

const playerCell = (p: PlayerGameStat) => `
  <td><a href="/pelaajat/${p.player_id}" class="player-cell">
    <img src="${escapeHtml(p.headshot)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
    <span class="player-name">${escapeHtml(p.name)}</span></a></td>`;

export function renderOnIceTable(skaters: PlayerGameStat[], onice: Map<number, OnIce>): string {
  const rows = skaters
    .flatMap((p) => { const o = onice.get(p.player_id); return o ? [{ p, o }] : []; })
    .sort((a, b) => (share(b.o.xgf, b.o.xga) ?? -1) - (share(a.o.xgf, a.o.xga) ?? -1))
    .map(({ p, o }) => {
      const pct = share(o.xgf, o.xga), pct5 = share(o.xgf5, o.xga5);
      const fmt = (v: number | null) => (v === null ? "–" : `${v.toFixed(0)} %`);
      return `
      <tr data-name="${escapeHtml(p.name)}" data-toi="${o.sec}" data-xf="${o.xgf}" data-xa="${o.xga}" data-xp="${pct ?? -1}"
          data-toi5="${o.sec5}" data-xf5="${o.xgf5}" data-xa5="${o.xga5}" data-xp5="${pct5 ?? -1}">
        ${playerCell(p)}
        <td>${clock(o.sec)}</td><td>${o.xgf.toFixed(2)}</td><td>${o.xga.toFixed(2)}</td><td class="stat-strong">${fmt(pct)}</td>
        <td>${clock(o.sec5)}</td><td>${o.xgf5.toFixed(2)}</td><td>${o.xga5.toFixed(2)}</td><td class="stat-strong">${fmt(pct5)}</td>
      </tr>`;
    })
    .join("");
  return `
<div class="stats-table-wrap">
  <table class="stats-table">
    <thead><tr>
      <th data-sort="name" data-type="text">Pelaaja</th>
      <th data-sort="toi">Aika</th><th data-sort="xf">xGF</th><th data-sort="xa" data-first-dir="asc">xGA</th><th data-sort="xp">xGF%</th>
      <th data-sort="toi5">Aika 5v5</th><th data-sort="xf5">xGF 5v5</th><th data-sort="xa5" data-first-dir="asc">xGA 5v5</th><th data-sort="xp5">xGF% 5v5</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
</div>`;
}

interface Side { abbrev: string; color: string; skaters: PlayerGameStat[] }

export function renderXgShare(away: Side, home: Side, onice: Map<number, OnIce>): string {
  const dots = (side: Side, left: number, five: boolean) => {
    const list = side.skaters.flatMap((p) => {
      const o = onice.get(p.player_id);
      const v = o ? (five ? share(o.xgf5, o.xga5) : share(o.xgf, o.xga)) : null;
      return v === null ? [] : [{ p, v }];
    }).sort((a, b) => b.v - a.v);
    return list.map(({ p, v }, i) => {
      // Neighbours in value are spread apart horizontally so headshots overlap less.
      const x = left + (((i * 7) % list.length) + 0.5) * (50 / list.length);
      const title = `${p.name} · ${v.toFixed(0)} %`;
      return `<a class="xgshare-dot" data-player="${p.player_id}" href="/pelaajat/${p.player_id}" data-name="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" style="left:${x.toFixed(1)}%;top:${(100 - v).toFixed(1)}%;border-color:${side.color}"><img src="${escapeHtml(p.headshot)}" alt="" loading="lazy"></a>`;
    }).join("");
  };
  const plot = (five: boolean) => `
    <div class="xgshare-section${five ? "" : " is-hidden"}" data-strength="${five ? "5v5" : "all"}">
      <div class="xgshare-plot">
        <span class="xgshare-y" style="top:0">100 %</span><span class="xgshare-y" style="top:50%">50 %</span><span class="xgshare-y" style="top:100%">0 %</span>
        <span class="xgshare-y is-right" style="top:0">100 %</span><span class="xgshare-y is-right" style="top:50%">50 %</span><span class="xgshare-y is-right" style="top:100%">0 %</span>
        ${dots(away, 0, five)}${dots(home, 50, five)}
      </div>
    </div>`;
  return `
<section class="game-card">
  <h2 class="section-title">xG-osuus kentällä</h2>
    <div class="xgshare-picker toggle-group">
      <button type="button" class="toggle-segment active" data-strength="5v5">5v5</button>
      <button type="button" class="toggle-segment" data-strength="all">Kaikki</button>
    </div>
  ${plot(true)}${plot(false)}
  <p class="page-footnote">Napauta kuvaa nähdäksesi pelaajan.</p>
  <div class="xgshare-teams"><span>${escapeHtml(away.abbrev)}</span><span>${escapeHtml(home.abbrev)}</span></div>
</section>`;
}

const heat = (v: number) => {
  const mix = Math.round(Math.min(Math.abs(v) / 2, 0.8) * 100);
  return `<td style="background:color-mix(in srgb, ${v < 0 ? "#E07A32" : "#4678DC"} ${mix}%, transparent)">${v.toFixed(2)}</td>`;
};

export async function fetchGameScoreCounts(db: D1Database, gameId: number): Promise<Record<string, GameScoreCounts> | null> {
  try {
    const row = await db.prepare("SELECT data FROM game_score_stats WHERE game_id = ?").bind(gameId).first<{ data: string }>();
    return row ? JSON.parse(row.data) : null;
  } catch (error) {
    console.error(`Game score lookup failed for ${gameId}:`, error);
    return null;
  }
}

export function renderGameScore(away: Side, home: Side, counts: Record<string, GameScoreCounts> | null): string {
  if (!counts) return "";
  const table = (side: Side, key: "away" | "home") => {
    const rows = side.skaters
      .flatMap((p) => (counts[p.player_id] ? [{ p, g: gameScore(counts[p.player_id]) }] : []))
      .sort((a, b) => b.g.total - a.g.total)
      .map(({ p, g }) => `
        <tr data-name="${escapeHtml(p.name)}" data-sc="${g.scoring}" data-sh="${g.shooting}" data-on="${g.onIce}" data-fo="${g.faceoffs}" data-di="${g.discipline}" data-gs="${g.total}">
          ${playerCell(p)}${heat(g.scoring)}${heat(g.shooting)}${heat(g.onIce)}${heat(g.faceoffs)}${heat(g.discipline)}${heat(g.total)}
        </tr>`)
      .join("");
    return `
  <div class="gs-team-section stats-table-wrap${key === "home" ? " is-hidden" : ""}" data-team="${key}">
    <table class="stats-table">
      <thead><tr>
        <th data-sort="name" data-type="text">Pelaaja</th><th data-sort="sc">Pisteet</th><th data-sort="sh">Lauk.</th>
        <th data-sort="on">Kentällä</th><th data-sort="fo" title="Aloitukset">Aloit.</th><th data-sort="di">Kuri</th><th data-sort="gs">GS</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
  };
  return `
<section class="game-card">
  <h2 class="section-title">Game Score</h2>
  <div class="gs-team-picker toggle-group">
    <button type="button" class="toggle-segment active" data-team="away">${escapeHtml(away.abbrev)}</button>
    <button type="button" class="toggle-segment" data-team="home">${escapeHtml(home.abbrev)}</button>
  </div>
  ${table(away, "away")}${table(home, "home")}
  <p class="page-footnote">Luszczyszynin Game Score, yhden pelin arvosana. Pisteet: maalit, 1. ja 2. syötöt. Lauk.: laukaukset ja blokit. Kentällä: 5v5-laukaisuyritykset ja -maalit puolesta ja vastaan. Kuri: ansaitut ja otetut jäähyt. Sininen on plussaa, oranssi miinusta.</p>
</section>`;
}

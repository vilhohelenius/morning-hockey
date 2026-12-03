// Game page sections built from per-player data: on-ice xG table, on-ice xG share
// chart and Game Score table.
import { escapeHtml } from "./format";
import { gameScore } from "./gameScore";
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
      return `<a class="xgshare-dot" data-player="${p.player_id}" href="/pelaajat/${p.player_id}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" style="left:${x.toFixed(1)}%;top:${(100 - v).toFixed(1)}%;border-color:${side.color}"><img src="${escapeHtml(p.headshot)}" alt="" loading="lazy"></a>`;
    }).join("");
  };
  const plot = (five: boolean) => `
    <div class="xgshare-section${five ? "" : " is-hidden"}" data-strength="${five ? "5v5" : "all"}">
      <div class="xgshare-plot">
        <span class="xgshare-y" style="top:0">100 %</span><span class="xgshare-y" style="top:50%">50 %</span><span class="xgshare-y" style="top:100%">0 %</span>
        ${dots(away, 0, five)}${dots(home, 50, five)}
      </div>
    </div>`;
  const options = [away, home]
    .flatMap((s) => s.skaters.filter((p) => onice.has(p.player_id)).map((p) => `<option value="${p.player_id}">${escapeHtml(p.name)} (${escapeHtml(s.abbrev)})</option>`))
    .join("");
  return `
<section class="game-card">
  <h2 class="section-title">xG-osuus kentällä</h2>
  <div class="game-card-controls">
    <div class="xgshare-picker toggle-group">
      <button type="button" class="toggle-segment active" data-strength="5v5">5v5</button>
      <button type="button" class="toggle-segment" data-strength="all">Kaikki</button>
    </div>
    <select class="xgshare-highlight" aria-label="Korosta pelaaja"><option value="">Korosta pelaaja</option>${options}</select>
  </div>
  ${plot(true)}${plot(false)}
  <div class="xgshare-teams"><span>${escapeHtml(away.abbrev)}</span><span>${escapeHtml(home.abbrev)}</span></div>
</section>`;
}

const heat = (v: number) => {
  const mix = Math.round(Math.min(Math.abs(v) / 2, 0.8) * 100);
  return `<td style="background:color-mix(in srgb, ${v < 0 ? "#E07A32" : "#4678DC"} ${mix}%, transparent)">${v.toFixed(2)}</td>`;
};

export function renderGameScore(away: Side, home: Side): string {
  const table = (side: Side, key: "away" | "home") => {
    const rows = side.skaters
      .map((p) => ({ p, g: gameScore(p) }))
      .sort((a, b) => b.g.total - a.g.total)
      .map(({ p, g }) => `
        <tr data-name="${escapeHtml(p.name)}" data-sc="${g.scoring}" data-sh="${g.shooting}" data-on="${g.onIce}" data-di="${g.discipline}" data-gs="${g.total}">
          ${playerCell(p)}${heat(g.scoring)}${heat(g.shooting)}${heat(g.onIce)}${heat(g.discipline)}${heat(g.total)}
        </tr>`)
      .join("");
    return `
  <div class="gs-team-section stats-table-wrap${key === "home" ? " is-hidden" : ""}" data-team="${key}">
    <table class="stats-table">
      <thead><tr>
        <th data-sort="name" data-type="text">Pelaaja</th><th data-sort="sc">Pisteet</th><th data-sort="sh">Lauk.</th>
        <th data-sort="on">Kentällä</th><th data-sort="di">Kuri</th><th data-sort="gs">GS</th>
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
  <p class="page-footnote">Yksinkertaistettu yhden pelin arvosana (Luszczyszynin Game Score): maalit ja syötöt, laukaukset ja blokit, +/- sekä jäähyt. Sininen on plussaa, oranssi miinusta.</p>
</section>`;
}

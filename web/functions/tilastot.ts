// Tilastot hub: player search, links to the leaderboard/analytics pages,
// leader cards and a top-5 list.

import { icon, escapeHtml, seasonLabel } from "./_shared/format";
import { renderLayout, renderPlayerSearch } from "./_shared/layout";
import type { Env, SkaterStatsRow } from "./_shared/types";

type Leader = Pick<SkaterStatsRow, "player_id" | "name" | "team_abbrev" | "headshot"> & { value: string; detail: string };

const LINKS = [
  ["/pisteporssi", "Pistepörssi", "Pisteet, maalit, syötöt"],
  ["/maalivahtiporssi", "Maalivahdit", "T%, GAA, GSAx"],
  ["/odotetut", "Edistyneet", "xG, xGF%, GSAx"],
  ["/analytiikka", "Analytiikka", "Joukkuekartta, pistekisa"],
];

const avatar = (p: Leader) => `<img class="hub-avatar" src="${escapeHtml(p.headshot)}" alt="" loading="lazy">`;

const card = (title: string, p: Leader | undefined) =>
  p
    ? `<a class="hub-card" href="/pelaajat/${p.player_id}"><span class="hub-card-title">${title}</span>
  <span class="hub-row">${avatar(p)}<span><strong>${escapeHtml(p.name)}</strong><small>${escapeHtml(p.team_abbrev)} · ${p.detail}</small></span><span class="hub-value">${p.value}</span></span></a>`
    : "";

const list = (key: string, rows: Leader[]) =>
  `<ol class="hub-list hub-list-section${key === "points" ? "" : " is-hidden"}" data-list="${key}">${
    rows.length
      ? rows.map((p, i) => `<li><a class="hub-row" href="/pelaajat/${p.player_id}"><strong>${i + 1}</strong>${avatar(p)}<span><strong>${escapeHtml(p.name)}</strong><small>${escapeHtml(p.team_abbrev)}</small></span><span class="hub-value">${p.value}</span></a></li>`).join("")
      : `<li class="empty-note">Ei vielä dataa.</li>`
  }</ol>`;

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const db = context.env.DB;
  const top = (table: string, order: string, limit = 5) =>
    db.prepare(`SELECT * FROM ${table} ORDER BY ${order}, name ASC LIMIT ${limit}`).all<SkaterStatsRow>().then((r) => r.results);
  const xgSeason = "(SELECT MAX(season) FROM skater_game_xg)";

  const [points, goals, assists, rookies, xgRows, goalie] = await Promise.all([
    top("skater_season_stats", "points DESC, goals DESC"),
    top("skater_season_stats", "goals DESC, points DESC"),
    top("skater_season_stats", "assists DESC, points DESC"),
    top("rookie_season_stats", "points DESC, goals DESC", 1),
    db.prepare(
      `SELECT s.*, x.xg FROM (SELECT player_id, SUM(xg) AS xg FROM skater_game_xg WHERE season = ${xgSeason} GROUP BY player_id ORDER BY xg DESC LIMIT 5) x
       JOIN skater_season_stats s ON s.player_id = x.player_id ORDER BY x.xg DESC`,
    ).all<SkaterStatsRow & { xg: number }>().then((r) => r.results).catch(() => []),
    db.prepare(
      `SELECT g.*, x.gsax FROM (SELECT player_id, SUM(xga) - SUM(goals_against) AS gsax FROM goalie_game_xg
         WHERE season = (SELECT MAX(season) FROM goalie_game_xg) GROUP BY player_id ORDER BY gsax DESC LIMIT 5) x
       JOIN goalie_season_stats g ON g.player_id = x.player_id ORDER BY x.gsax DESC LIMIT 1`,
    ).first<SkaterStatsRow & { gsax: number }>().catch(() => null),
  ]);

  const lead = (rows: SkaterStatsRow[], value: (p: SkaterStatsRow) => string): Leader[] =>
    rows.map((p) => ({ ...p, value: value(p), detail: `${p.goals} + ${p.assists}` }));
  const byPoints = lead(points, (p) => `${p.points}`);

  const content = `
<header class="page-header">
  <h1>${icon("trend")} Tilastot</h1>
  <p class="subtitle">${points.length ? `Kausi ${escapeHtml(seasonLabel(points[0].season_id))}` : ""}</p>
</header>

<div class="hub-search">${renderPlayerSearch()}</div>

<nav class="hub-links" aria-label="Tilastosivut">
  ${LINKS.map(([href, title, text]) => `<a class="hub-card" href="${href}"><strong>${title}</strong><small>${text}</small></a>`).join("")}
</nav>

<div class="hub-leaders">
  ${card("Pistepörssin kärki", byPoints[0])}
  ${goalie ? card("Paras maalivahti (GSAx)", { ...goalie, value: `${goalie.gsax > 0 ? "+" : ""}${goalie.gsax.toFixed(1)}`, detail: `${goalie.games_played} ottelua` }) : ""}
  ${card("Paras tulokas", lead(rookies, (p) => `${p.points}`)[0])}
</div>

<section>
  <h2 class="section-title">Kärkipelaajat</h2>
  <div class="hub-list-picker">
    <button type="button" class="day-pill active" data-list="points">Pisteet</button>
    <button type="button" class="day-pill" data-list="goals">Maalit</button>
    <button type="button" class="day-pill" data-list="assists">Syötöt</button>
    <button type="button" class="day-pill" data-list="xg">xG</button>
  </div>
  ${list("points", byPoints)}
  ${list("goals", lead(goals, (p) => `${p.goals}`))}
  ${list("assists", lead(assists, (p) => `${p.assists}`))}
  ${list("xg", xgRows.map((p) => ({ ...p, value: p.xg.toFixed(1), detail: "" })))}
  <a class="filter-btn" href="/pisteporssi">Koko pistepörssi</a>
</section>
`;

  const html = await renderLayout({
    title: "Tilastot · Morning Hockey",
    headerTitle: "Tilastot",
    activePage: "stats_hub",
    content,
    request: context.request,
    env: context.env,
  });

  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
};

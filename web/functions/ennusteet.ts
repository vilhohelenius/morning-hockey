// Ennusteet page. Tabs: Playoffit (odds per stage, biggest movers, standings and
// bracket), Joukkue (one team) and Power ranking. Bracket: pure derivation from standings_rows, a TS
// port of playoffs.py's build_bracket(): each conference's 2 division leaders are
// ranked by points (more points plays the weaker WC2, fewer points the stronger
// WC1), and each division's 2nd/3rd place teams play each other.
// With season_sim (playoff odds) the tables and bracket can be ordered by xP.

import { TEAM_COLORS } from "./_shared/teamColors";
import { icon, escapeHtml, humanDate, helsinkiParts, shortDate } from "./_shared/format";
import { renderLayout } from "./_shared/layout";
import { favoriteTeamAbbrevs } from "./_shared/auth";
import { deltaPoints, formatOdds, movers, outcomes, powerRanks, swing, type GameOdds, type Goal } from "./_shared/forecast";
import type { Env, StandingsRow } from "./_shared/types";

type Row = StandingsRow;

// Round 1 pairs, top to bottom: [strong 1 v WC2], [strong 2 v 3], [weak 1 v WC1], [weak 2 v 3].
// The view decides who is in (current table or xP order); strength picks the
// stronger division leader.
function buildRound1(view: ConferenceView, divisionNames: string[], strength: (r: Row) => number): Row[][] {
  const [topX, topY] = divisionNames.map((n) => (view.divs.get(n) ?? []).slice(0, 3).map((l) => l.r));
  const xIsStronger = strength(topX[0]) >= strength(topY[0]);
  const strong = xIsStronger ? topX : topY;
  const weak = xIsStronger ? topY : topX;
  const [wc1, wc2] = view.wc.map((l) => l.r);
  return [
    [strong[0], wc2],
    [strong[1], strong[2]],
    [weak[0], wc1],
    [weak[1], weak[2]],
  ];
}

// Playoff odds (season_sim, written by sync_season_sim from the season simulation).
interface SimRow {
  abbrev: string;
  as_of: string;
  games_played: number;
  exp_points: number;
  p_playoffs: number;
  p_division: number;
  p_presidents: number;
  p_cup: number | null;
  p_round2: number | null;
  p_conf_final: number | null;
  p_final: number | null;
  power: number | null;
}

// Missing table or no snapshot yet -> empty, and the odds are hidden.
async function fetchSeasonSim(db: D1Database): Promise<SimRow[]> {
  // Newer columns may not exist yet (ALTER TABLE run by hand) -> fall back to what does.
  const tiers = [
    "p_cup, p_round2, p_conf_final, p_final, power",
    "p_cup, p_round2, p_conf_final, p_final, NULL AS power",
    "p_cup, NULL AS p_round2, NULL AS p_conf_final, NULL AS p_final, NULL AS power",
    "NULL AS p_cup, NULL AS p_round2, NULL AS p_conf_final, NULL AS p_final, NULL AS power",
  ];
  for (const cols of tiers) {
    try {
      const { results } = await db
        .prepare(`SELECT abbrev, as_of, games_played, exp_points, p_playoffs, p_division, p_presidents, ${cols} FROM season_sim WHERE as_of = (SELECT MAX(as_of) FROM season_sim)`)
        .all<SimRow>();
      return results;
    } catch (error) {
      if (cols === tiers[tiers.length - 1]) console.error("Season simulation lookup failed:", error);
    }
  }
  return [];
}

const FORECAST_UNCERTAIN_BELOW_GP = 20;
const color = (abbrev: string) => TEAM_COLORS[abbrev] ?? "var(--accent)";

// The forecast before the latest one (same season), for the day-over-day changes.
async function fetchPreviousSim(db: D1Database): Promise<SimRow[]> {
  try {
    const { results } = await db
      .prepare(
        `SELECT abbrev, as_of, games_played, exp_points, p_playoffs, p_division, p_presidents, p_cup, p_round2, p_conf_final, p_final, power
         FROM season_sim WHERE (season, as_of) = (
           SELECT season, as_of FROM season_sim WHERE as_of < (SELECT MAX(as_of) FROM season_sim)
             AND season = (SELECT MAX(season) FROM season_sim) ORDER BY as_of DESC LIMIT 1)`,
      )
      .all<SimRow>();
    return results;
  } catch (error) {
    console.error("Previous season simulation lookup failed:", error);
    return [];
  }
}

// abbrev -> NHL clinch indicator. Table is written by the standings sync.
async function fetchClinch(db: D1Database): Promise<Map<string, string>> {
  try {
    const { results } = await db.prepare("SELECT abbrev, clinch FROM team_clinch WHERE clinch != ''").all<{ abbrev: string; clinch: string }>();
    return new Map(results.map((r) => [r.abbrev, r.clinch]));
  } catch {
    return new Map(); // not synced yet
  }
}

// Everything a team mark needs on this page.
interface Ctx {
  rows: Map<string, Row>;
  clinch: Map<string, string>;
  fav: Set<string>;
}

const odds = (ctx: Ctx, abbrev: string, p: number, goal: Goal = "other") => formatOdds(p, goal, ctx.clinch.get(abbrev));

// Logo (+ abbrev) linking to the team page.
function teamLink(r: Row, size: number, label = true): string {
  const a = escapeHtml(r.abbrev);
  return `<a class="enn-team" href="/joukkueet/${a.toLowerCase()}"><img src="${escapeHtml(r.logo)}" alt="${label ? "" : a}" width="${size}" height="${size}" loading="lazy">${label ? a : ""}</a>`;
}

// ---- Tabs: .tab-bar[data-group] buttons toggle the [data-pane=group] panes by id.
function tabs(group: string, items: [string, string][], cls = "standings-tab", active = 0): string {
  const buttons = items
    .map(
      ([id, label], i) =>
        `<button type="button" class="${cls}${i === active ? " active" : ""}" data-target="${id}">${escapeHtml(label)}</button>`,
    )
    .join("");
  return `<div class="tab-bar${cls === "enn-chip" ? " enn-chips" : ""}" data-group="${group}">${buttons}</div>`;
}

const pane = (group: string, id: string, html: string, visible: boolean) =>
  `<div id="${id}" data-pane="${group}"${visible ? "" : " hidden"}>${html}</div>`;

// ---- Bracket diagram (West left, East right, final in the middle).
// Forecast variant: smaller round-1 boxes without %, and circles on the connector corners
// for the teams the simulation advances (see renderForecastBracket).
interface BracketExtras {
  nodes: (conf: string, el: 0 | 1 | 2) => string; // html inside connector element el (0/1: round 2 entry, 2: conference final entry)
  champion: string;
}

function renderDiagram(ctx: Ctx, round1ByConf: Map<string, Row[][]>, sim: Map<string, SimRow>, extras?: BracketExtras): string {
  const slot = (r: Row) => {
    const s = sim.get(r.abbrev);
    return `<a class="pf-s" href="/joukkueet/${escapeHtml(r.abbrev.toLowerCase())}" style="--tc:${color(r.abbrev)}"><img src="${escapeHtml(r.logo)}" alt="${extras ? escapeHtml(r.abbrev) : ""}">${extras ? "" : escapeHtml(r.abbrev)}${
      s ? `<small>${odds(ctx, r.abbrev, s.p_playoffs, "playoffs")} %</small>` : ""
    }</a>`;
  };
  const side = (conf: string, cols: [number, number, number], cls: string) => {
    const pairs = round1ByConf.get(conf) ?? [];
    const node = (el: 0 | 1 | 2) => extras?.nodes(conf, el) ?? "";
    return (
      pairs
        .map((m, k) => `<div class="pf-m" style="grid-column:${cols[0]};grid-row:${2 + 2 * k}/span 2">${m.map(slot).join("")}</div>`)
        .join("") +
      ([0, 1] as const).map((k) => `<div class="pf-j ${cls}" style="grid-column:${cols[1]};grid-row:${2 + 4 * k}/span 4">${node(k)}</div>`).join("") +
      `<div class="pf-j ${cls}" style="grid-column:${cols[2]};grid-row:2/span 8">${node(2)}</div>`
    );
  };

  return `
<div class="pf-bk${extras ? " fc" : ""}">
  <h4 style="grid-column:1/4">Western</h4><h4 style="grid-column:5/8;text-align:right">Eastern</h4>
  ${side("Western", [1, 2, 3], "w")}${side("Eastern", [7, 6, 5], "e")}
  <div class="pf-fin" style="grid-column:4;grid-row:2/span 8"><span>${extras?.champion ?? ""}${icon("trophy")}<br>Finaali</span></div>
</div>`;
}

// One standings line: row, its leading label, and whether the green "in" highlight applies.
interface TableLine {
  r: Row;
  lead: string;
  in: boolean;
}
interface ConferenceView {
  wc: TableLine[];
  divs: Map<string, TableLine[]>;
}

// Order + highlights as the NHL table stands today.
function pointsView(conferenceRows: Row[], divisionNames: string[], wildcardRace: Row[]): ConferenceView {
  return {
    wc: wildcardRace.map((r) => ({ r, lead: `WC${r.wildcard_rank}`, in: r.wildcard_rank <= 2 })),
    divs: new Map(
      divisionNames.map((n) => [
        n,
        conferenceRows
          .filter((r) => r.division === n)
          .sort((a, b) => a.division_rank - b.division_rank)
          .map((r) => ({ r, lead: `${r.division_rank}.`, in: r.division_rank <= 3 || (r.wildcard_rank > 0 && r.wildcard_rank <= 2) })),
      ]),
    ),
  };
}

// Same playoff format, but teams ranked by simulated end-of-season points
// (xP): top 3 per division, then the 2 best remaining teams of the conference.
function xpView(conferenceRows: Row[], divisionNames: string[], sim: Map<string, SimRow>): ConferenceView {
  const xp = (r: Row) => sim.get(r.abbrev)?.exp_points ?? r.points;
  const byXp = (a: Row, b: Row) => xp(b) - xp(a) || b.points - a.points;
  const divSorted = new Map(divisionNames.map((n) => [n, conferenceRows.filter((r) => r.division === n).sort(byXp)]));
  const wcSorted = [...divSorted.values()].flatMap((rs) => rs.slice(3)).sort(byXp);
  const wcIn = new Set(wcSorted.slice(0, 2).map((r) => r.abbrev));
  return {
    wc: wcSorted.map((r, i) => ({ r, lead: `WC${i + 1}`, in: i < 2 })),
    divs: new Map([...divSorted].map(([n, rs]) => [n, rs.map((r, i) => ({ r, lead: `${i + 1}.`, in: i < 3 || wcIn.has(r.abbrev) }))])),
  };
}

// ---- Standings tables: points, expected points, playoff and Cup odds.
function renderLines(ctx: Ctx, title: string, lines: TableLine[], cutAfter: number, sim: Map<string, SimRow>): string {
  const cols = sim.size ? "" : " no-sim";
  const head = `<div class="enn-row enn-head${cols}"><span>${escapeHtml(title)}</span><span>O</span><span>P</span>${sim.size ? "<span>xP</span><span>Playoffit</span><span>Cup</span>" : ""}</div>`;
  const body = lines
    .map((l, i) => {
      const r = l.r;
      const s = sim.get(r.abbrev);
      return `<div class="enn-row${cols}${l.in ? " in" : ""}${ctx.fav.has(r.abbrev) ? " fav" : ""}"><span class="tm"><small>${l.lead}</small>${teamLink(r, 24)}</span><span>${r.games_played}</span><span>${r.points}</span>${
        s ? `<b>${Math.round(s.exp_points)}</b><span>${odds(ctx, r.abbrev, s.p_playoffs, "playoffs")} %</span><span>${s.p_cup == null ? "–" : `${odds(ctx, r.abbrev, s.p_cup)} %`}</span>` : ""
      }</div>${i === cutAfter ? `<div class="pf-cut"></div>` : ""}`;
    })
    .join("");
  return `<div class="enn-table">${head}${body}</div>`;
}

const WC_NOTE = `<p class="pf-note">Divisioonan kolme parasta ovat suorissa playoff-paikoissa. Konferenssin kaksi parasta muuta joukkuetta saavat villin kortin.</p>`;

const CONFERENCES = ["Western", "Eastern"];
const CONF_NAME: Record<string, string> = { Western: "Läntinen", Eastern: "Itäinen" };

// mode "p" = current points, "x" = xP; ids/groups carry the mode so both variants coexist.
function renderStandings(ctx: Ctx, views: Map<string, ConferenceView>, sim: Map<string, SimRow>, mode: "p" | "x", bracket: string): string {
  const value = (r: Row) => (mode === "x" ? (sim.get(r.abbrev)?.exp_points ?? r.points) : r.points);
  const ranked = (rs: Row[]) => [...rs].sort((a, b) => value(b) - value(a) || b.points - a.points);
  const inSet = new Set([...views.values()].flatMap((v) => [...v.divs.values()].flat().filter((l) => l.in).map((l) => l.r.abbrev)));
  const numbered = (rs: Row[]) => ranked(rs).map((r, i) => ({ r, lead: `${i + 1}.`, in: inSet.has(r.abbrev) }));
  const confs = CONFERENCES.filter((c) => views.has(c));
  const two = (render: (c: string) => string) => `<div class="enn-two">${confs.map((c) => `<div>${render(c)}</div>`).join("")}</div>`;
  const all = [...ctx.rows.values()];
  const panes: [string, string, string][] = [
    ["wc", "Villikortti", two((c) => renderLines(ctx, `${CONF_NAME[c]} · villikortti`, views.get(c)!.wc, 1, sim)) + WC_NOTE],
    ["cf", "Konferenssi", two((c) => renderLines(ctx, CONF_NAME[c], numbered(all.filter((r) => r.conference === c)), 7, sim))],
    ["dv", "Divisioona", two((c) => [...views.get(c)!.divs].map(([name, lines]) => renderLines(ctx, name, lines, 2, sim)).join(""))],
    ["lg", "Koko liiga", renderLines(ctx, "Koko liiga", numbered(all), -1, sim)],
    ["br", "Kaavio", bracket],
  ];
  const group = `sec${mode}`;
  return tabs(group, panes.map(([id, label]): [string, string] => [id + mode, label]), "enn-chip") +
    panes.map(([id, , html], i) => pane(group, id + mode, html, i === 0)).join("");
}

// ---- Season forecast: simulated bracket, division winners, Presidents' Trophy and Cup odds.
const pctText = (p: number) => `${formatOdds(p)} %`;

function renderForecastBracket(ctx: Ctx, round1ByConf: Map<string, Row[][]>, rows: Row[], sim: Map<string, SimRow>): string {
  const best = (teams: Row[], pick: (s: SimRow) => number | null | undefined): { r: Row; p: number } | null => {
    let top: { r: Row; p: number } | null = null;
    for (const r of teams) {
      const p = pick(sim.get(r.abbrev) as SimRow) ?? -1;
      if (p >= 0 && (!top || p > top.p)) top = { r, p };
    }
    return top;
  };
  const node = (hit: { r: Row; p: number } | null, top: number, cls = "") =>
    hit
      ? `<div class="pf-n ${cls}" style="top:${top}%;--tc:${color(hit.r.abbrev)}"><img src="${escapeHtml(hit.r.logo)}" alt="${escapeHtml(hit.r.abbrev)}"><small>${pctText(hit.p)}</small></div>`
      : "";
  const nodes = (conf: string, el: 0 | 1 | 2): string => {
    const pairs = round1ByConf.get(conf) ?? [];
    if (el < 2) {
      return [0, 1].map((t) => node(best(pairs[2 * el + t] ?? [], (s) => s.p_round2), t ? 75 : 25)).join("");
    }
    const quarter = (t: number) => [...(pairs[2 * t] ?? []), ...(pairs[2 * t + 1] ?? [])];
    return (
      [0, 1].map((t) => node(best(quarter(t), (s) => s.p_conf_final), t ? 75 : 25)).join("") +
      node(best(rows.filter((r) => r.conference === conf), (s) => s.p_final), 50, "fin")
    );
  };
  const champ = best(rows, (s) => s.p_cup);
  const champion = champ
    ? `<div class="pf-champ" style="--tc:${color(champ.r.abbrev)}"><img src="${escapeHtml(champ.r.logo)}" alt="${escapeHtml(champ.r.abbrev)}"><small>${pctText(champ.p)}</small></div>`
    : "";
  return `${renderDiagram(ctx, round1ByConf, sim, { nodes, champion })}
<details class="xg-info"><summary>Miten kaavio luetaan?</summary><p>Ensimmäisen kierroksen laatikoissa on joukkueen todennäköisyys päästä playoffeihin. Palloissa on kunkin paikan todennäköisin joukkue ja sen todennäköisyys päästä kyseiseen vaiheeseen: toiselle kierrokselle, konferenssifinaaliin, finaaliin ja mestaruuteen (kultainen rinkula).</p></details>`;
}

// ---- Odds per stage: Western left, Eastern right, with the change since the previous forecast.
const STAGES: { id: string; label: string; goal: Goal; pick: (s: SimRow) => number | null }[] = [
  { id: "po", label: "Playoffit", goal: "playoffs", pick: (s) => s.p_playoffs },
  { id: "r2", label: "2. kierros", goal: "other", pick: (s) => s.p_round2 },
  { id: "cf", label: "Konf.finaali", goal: "other", pick: (s) => s.p_conf_final },
  { id: "fi", label: "Finaali", goal: "other", pick: (s) => s.p_final },
  { id: "cup", label: "Stanley Cup", goal: "other", pick: (s) => s.p_cup },
  { id: "dv", label: "Divisioona", goal: "division", pick: (s) => s.p_division },
  { id: "pr", label: "Presidents'", goal: "presidents", pick: (s) => s.p_presidents },
];

const deltaHtml = (d: number) => (d ? `<small class="${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"}${Math.abs(d)}%</small>` : "<small></small>");

function renderOdds(ctx: Ctx, simRows: SimRow[], previous: SimRow[]): string {
  const old = new Map(previous.map((s) => [s.abbrev, s]));
  const stages = STAGES.filter((st) => simRows.some((s) => st.pick(s)));
  const column = (st: (typeof STAGES)[number], conf: string) =>
    `<div><h4>${CONF_NAME[conf]}</h4>${simRows
      .filter((s) => ctx.rows.get(s.abbrev)?.conference === conf)
      .sort((a, b) => (st.pick(b) ?? 0) - (st.pick(a) ?? 0))
      .map((s) => {
        const p = st.pick(s) ?? 0;
        const text = odds(ctx, s.abbrev, p, st.goal);
        const width = text === "100" ? 100 : Math.max(p * 100, 2);
        const before = old.get(s.abbrev);
        return `<div class="enn-bar${ctx.fav.has(s.abbrev) ? " fav" : ""}" style="--tc:${color(s.abbrev)}">${teamLink(ctx.rows.get(s.abbrev)!, 24, false)}<span class="track"><span style="width:${width.toFixed(1)}%"></span></span><b>${text}%</b>${deltaHtml(before ? deltaPoints(p, st.pick(before)) : 0)}</div>`;
      })
      .join("")}</div>`;
  return (
    tabs("stage", stages.map((st): [string, string] => [`st-${st.id}`, st.label]), "enn-chip") +
    stages.map((st, i) => pane("stage", `st-${st.id}`, `<div class="enn-card enn-bars">${CONFERENCES.map((c) => column(st, c)).join("")}</div>`, i === 0)).join("")
  );
}

function renderMovers(ctx: Ctx, simRows: SimRow[], previous: SimRow[]): string {
  const { riser, faller } = movers(simRows, previous);
  const card = (label: string, m: typeof riser) => {
    const r = m && ctx.rows.get(m.now.abbrev);
    if (!m || !r) return "";
    const a = escapeHtml(r.abbrev);
    return `<a class="enn-mover ${m.delta > 0 ? "up" : "down"}" href="/joukkueet/${a.toLowerCase()}" style="--tc:${color(r.abbrev)}">
  <span>${label}</span><img src="${escapeHtml(r.logo)}" alt="${a}" width="72" height="72">
  <strong>${m.delta > 0 ? "▲" : "▼"} ${Math.abs(m.delta)}%</strong>
  <b>${odds(ctx, r.abbrev, m.before, "other")}% → ${odds(ctx, r.abbrev, m.now.p_playoffs, "playoffs")}%</b>
  <small>ennuste ${Math.round(m.now.exp_points)} p · vrt. ${shortDate(previous[0].as_of)}</small></a>`;
  };
  const html = card("Suurin nousija", riser) + card("Suurin putoaja", faller);
  return html ? `<div class="enn-movers">${html}</div>` : "";
}

// "2026-12-02" -> "2.12."
// power = weighted team strength on a "win % vs average team - 50" scale, see winprob/season.py power_scores.
const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(1).replace(".", ",")}`;
const rankMove = (d: number) =>
  d ? `<small class="move ${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"}${Math.abs(d)}</small>` : `<small class="move">–</small>`;

function renderPowerRanking(ctx: Ctx, simRows: SimRow[], previous: SimRow[]): string {
  const ranked = powerRanks(simRows.filter((s) => ctx.rows.has(s.abbrev)), previous);
  if (ranked.length < 4) return "";
  const max = Math.max(...ranked.map((r) => Math.abs(r.row.power!)), 0.1);
  const link = (abbrev: string) => `/joukkueet/${escapeHtml(abbrev.toLowerCase())}`;
  const podium = [ranked[1], ranked[0], ranked[2]]
    .map(({ row, rank, move }) => {
      const r = ctx.rows.get(row.abbrev)!;
      return `<a class="enn-pod p${rank}" href="${link(r.abbrev)}" style="--tc:${color(r.abbrev)}"><i>${rank}.</i><img src="${escapeHtml(r.logo)}" alt=""><b>${escapeHtml(r.abbrev)}</b><strong>${signed(row.power!)}</strong>${rankMove(move)}</a>`;
    })
    .join("");
  const line = ({ row, rank, move }: (typeof ranked)[number]) => {
    const v = row.power!;
    const bar = `${v >= 0 ? "left" : "right"}:50%;width:${((Math.abs(v) / max) * 50).toFixed(1)}%`;
    return `<div class="enn-rank${ctx.fav.has(row.abbrev) ? " fav" : ""}" style="--tc:${color(row.abbrev)}"><i>${rank}</i>${rankMove(move)}${teamLink(ctx.rows.get(row.abbrev)!, 26)}<span class="track"><span style="${bar}"></span></span><b>${signed(v)}</b></div>`;
  };
  const rest = ranked.slice(3);
  const half = Math.ceil(rest.length / 2);
  return `<p class="pf-note">Joukkueiden nykyiset voimasuhteet: luku kertoo, kuinka paljon yli tai alle 50 % joukkueen voittomahdollisuus keskivertojoukkuetta vastaan olisi. Perustuu viime pelien tuloksiin, maali- ja xG-eroihin, laukauksiin ja maalivahteihin. Ei sisällä loukkaantumisia, vahvistettuja aloittajia eikä jäljellä olevan ohjelman vaikeutta.${
    previous.length ? " Nuoli: sijoitusmuutos edellisestä ennusteesta." : ""
  }</p>
<div class="enn-podium">${podium}</div>
<div class="enn-two">${[rest.slice(0, half), rest.slice(half)].map((part) => `<div class="enn-table">${part.map(line).join("")}</div>`).join("")}</div>`;
}

// ---- Tonight's games (season_sim_games, written with the latest simulation).
interface GameRow extends GameOdds {
  game_id: number;
  game_date: string;
  start_utc: string;
  abbrev: string;
}
type Tonight = Map<number, Map<string, GameRow>>; // game_id -> team -> row

async function fetchTonight(db: D1Database, asOf: string): Promise<Tonight> {
  const games: Tonight = new Map();
  // Yesterday's snapshot must not pose as tonight's games (NHL days are Eastern time).
  if (asOf !== new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date())) return games;
  try {
    const { results } = await db.prepare("SELECT * FROM season_sim_games WHERE as_of = ?").bind(asOf).all<GameRow>();
    for (const row of results) {
      if (!games.has(row.game_id)) games.set(row.game_id, new Map());
      games.get(row.game_id)!.set(row.abbrev, row);
    }
  } catch (error) {
    console.error("Tonight's game odds lookup failed:", error);
  }
  return games;
}

const startTime = (iso: string) => {
  if (!iso) return "";
  const { hour, minute } = helsinkiParts(iso);
  return `${String(hour).padStart(2, "0")}.${String(minute).padStart(2, "0")}`;
};

const side = (ctx: Ctx, abbrev: string, extra = "") => `<div class="enn-side">${teamLink(ctx.rows.get(abbrev)!, 48, false)}<b>${escapeHtml(abbrev)}</b>${extra}</div>`;

// Both teams' playoff odds after a win / OT loss / regulation loss, colour coded.
function gameCard(ctx: Ctx, rows: Map<string, GameRow>): string {
  const g = rows.values().next().value!;
  const home = rows.get(g.home);
  const away = rows.get(g.away);
  if (!home || !away || !ctx.rows.has(g.home) || !ctx.rows.has(g.away)) return "";
  const cell = (row: GameRow, team: string, i: number) => {
    const p = outcomes(row, team)[i];
    // Colour follows the odds themselves (red 0 % -> yellow 50 % -> green 100 %), not the result.
    return `<b style="--h:${Math.round(p < 0.5 ? p * 104 : 52 + (p - 0.5) * 166)}">${odds(ctx, team, p, "playoffs")}%</b>`;
  };
  const lines = ["Voitto", "JA/VL-tappio", "Tappio"].map((label, i) => `${cell(away, g.away, i)}<small>${label}</small>${cell(home, g.home, i)}`).join("");
  return `<div class="enn-card enn-game" style="--away:${color(g.away)};--home:${color(g.home)}">${side(ctx, g.away)}<div class="enn-when"><b>${startTime(g.start_utc)}</b><small>panos ${Math.round(swing(home, away) * 100)} %-yks.</small></div>${side(ctx, g.home)}${lines}</div>`;
}

function renderBigGames(ctx: Ctx, tonight: Tonight): string {
  const cards = [...tonight.values()]
    .map((rows) => {
      const g = rows.values().next().value!;
      const home = rows.get(g.home);
      const away = rows.get(g.away);
      return { rows, size: home && away ? swing(home, away) : 0 };
    })
    .filter((x) => x.size >= 0.01)
    .sort((a, b) => b.size - a.size)
    .slice(0, 3)
    .map((x) => gameCard(ctx, x.rows))
    .join("");
  return cards ? `<div><h3 class="roster-group-title">Illan isot pelit</h3><p class="pf-note">Playoff-todennäköisyys kunkin lopputuloksen jälkeen. Panos: kuinka paljon voiton ja varsinaisen peliajan tappion välinen ero enimmillään on jommallakummalla joukkueella. Suurin panos ensin.</p></div>${cards}` : "";
}

// Tonight's games from one team's point of view: its own game, then the others that move its odds.
function renderAffecting(ctx: Ctx, tonight: Tonight, abbrev: string, base: number): string {
  const all = [...tonight.values()];
  const plays = (rows: Map<string, GameRow>) => rows.get(abbrev)?.home === abbrev || rows.get(abbrev)?.away === abbrev;
  const own = all.filter(plays).map((rows) => gameCard(ctx, rows)).join("");
  const change = (p: number) => {
    const d = (p - base) * 100;
    return `<small class="${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(1).replace(".", ",")}%</small>`;
  };
  const others = all
    .filter((rows) => !plays(rows) && rows.has(abbrev))
    .map((rows) => rows.get(abbrev)!)
    // ponytail: swings under 0.5 points are simulation noise at 100k runs.
    .map((g) => ({ g, size: Math.max(Math.abs(g.p_home_win - base), Math.abs(g.p_away_win - base)) }))
    .filter((x) => x.size >= 0.005 && ctx.rows.has(x.g.home) && ctx.rows.has(x.g.away))
    .sort((a, b) => b.size - a.size)
    .slice(0, 5)
    .map(({ g }) => {
      const jos = (team: string, p: number) => side(ctx, team, `<span>jos voittaa</span>${change(p)}`);
      return `<div class="enn-card enn-watch">${jos(g.away, g.p_away_win)}<span>@</span>${jos(g.home, g.p_home_win)}</div>`;
    })
    .join("");
  if (!own && !others) return "";
  return `${own ? `<h3 class="roster-group-title">Illan oma peli</h3><p class="pf-note">Playoff-todennäköisyys kunkin lopputuloksen jälkeen. Panos: suurempi kahden joukkueen voitto–tappio-eroista.</p>${own}` : ""}${
    others ? `<h3 class="roster-group-title">Muut pelit, jotka vaikuttavat: ${escapeHtml(abbrev)}</h3>${others}` : ""
  }`;
}

// ---- Team tab: one team (?joukkue=, else a favorite, else the Cup favorite).
interface Opponent {
  round: number;
  opponent: string;
  p: number;
}
interface HistoryPoint {
  as_of: string;
  p_playoffs: number;
}

const GOLF = `<svg class="enn-golf" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" role="img" aria-label="LABEL"><path d="M8 20V3l10 4-10 4"/><path d="M3 21h10"/><circle cx="18" cy="20" r="2"/></svg>`;

function renderTrend(history: HistoryPoint[], abbrev: string): string {
  if (history.length < 2) return "";
  const W = 330;
  const x = (i: number) => 30 + (i / (history.length - 1)) * (W - 36);
  const y = (p: number) => 10 + (1 - p) * 120;
  const grid = [1, 0.5, 0].map((p) => `<path d="M30 ${y(p)}H${W - 6}"/><text x="0" y="${y(p) + 3}">${p * 100}%</text>`).join("");
  const points = history.map((h, i) => `${x(i).toFixed(1)},${y(h.p_playoffs).toFixed(1)}`).join(" ");
  const first = history[0];
  const last = history[history.length - 1];
  return `<div class="enn-card"><h3>Playoff-todennäköisyys kauden aikana</h3>
<svg class="enn-trend" viewBox="0 0 ${W} 148" width="100%" role="img" aria-label="${escapeHtml(abbrev)}: ${shortDate(first.as_of)} ${formatOdds(first.p_playoffs)} %, ${shortDate(last.as_of)} ${formatOdds(last.p_playoffs)} %">
${grid}<text x="30" y="146">${shortDate(first.as_of)}</text><text x="${W - 6}" y="146" text-anchor="end">${shortDate(last.as_of)}</text>
<polyline points="${points}" style="--tc:${color(abbrev)}"/></svg></div>`;
}

const ROUNDS = ["1. kierros", "2. kierros", "Konf.finaali", "Finaali"];

function renderOpponents(ctx: Ctx, s: SimRow, opponents: Opponent[]): string {
  // No rows for a long shot = never made it in any simulation; otherwise the data is missing.
  if (!opponents.length && s.p_playoffs >= 0.005) return "";
  const reach = [s.p_playoffs, s.p_round2, s.p_conf_final, s.p_final];
  const clinch = ctx.clinch.get(s.abbrev) ?? "";
  const bar = (mark: string, p: number, text: string, tc: string) =>
    `<div class="enn-opp" style="--tc:${tc}">${mark}<span class="track"><span style="width:${Math.max(p * 100, 1).toFixed(1)}%"></span></span><b>${text}%</b></div>`;
  const panes = ROUNDS.map((_, k) => {
    // The share of simulations where the team is not in this round at all.
    const clinched = k === 0 && "xyzp".includes(clinch) && clinch !== "";
    const out = 1 - (reach[k] ?? 0);
    const outRow = clinched
      ? ""
      : bar(GOLF.replace("LABEL", k === 0 ? "Ei playoffeja" : "Ei pelaa tällä kierroksella"), out, clinch === "e" ? "100" : formatOdds(out), "var(--muted)");
    return (
      outRow +
      opponents
        .filter((o) => o.round === k + 1 && ctx.rows.has(o.opponent))
        .sort((a, b) => b.p - a.p)
        .slice(0, 8)
        .map((o) => bar(teamLink(ctx.rows.get(o.opponent)!, 26, false), o.p, formatOdds(o.p), color(o.opponent)))
        .join("")
    );
  });
  return `<div class="enn-card"><h3>Todennäköinen vastustaja</h3>${tabs("opp", ROUNDS.map((label, k): [string, string] => [`opp${k}`, label]), "enn-chip")}${panes
    .map((html, k) => pane("opp", `opp${k}`, html, k === 0))
    .join("")}</div>`;
}

async function renderTeamTab(db: D1Database, ctx: Ctx, simRows: SimRow[], previous: SimRow[], requested: string, tonight: Tonight): Promise<string> {
  const has = (a: string) => simRows.some((s) => s.abbrev === a) && ctx.rows.has(a);
  const abbrev =
    [requested, ...ctx.fav].find(has) ?? [...simRows].sort((a, b) => (b.p_cup ?? 0) - (a.p_cup ?? 0)).map((s) => s.abbrev).find(has);
  if (!abbrev) return "";
  const s = simRows.find((row) => row.abbrev === abbrev)!;
  const r = ctx.rows.get(abbrev)!;

  const query = async <T>(sql: string): Promise<T[]> => {
    try {
      return (await db.prepare(sql).bind(abbrev).all<T>()).results;
    } catch (error) {
      console.error("Team forecast lookup failed:", error);
      return [];
    }
  };
  const [history, opponents] = await Promise.all([
    query<HistoryPoint>("SELECT as_of, p_playoffs FROM season_sim WHERE abbrev = ? AND season = (SELECT MAX(season) FROM season_sim) ORDER BY as_of"),
    query<Opponent>("SELECT round, opponent, p FROM season_sim_opponents WHERE season = (SELECT MAX(season) FROM season_sim) AND abbrev = ?"),
  ]);

  const options = [...ctx.rows.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => `<option value="${escapeHtml(t.abbrev)}"${t.abbrev === abbrev ? " selected" : ""}>${escapeHtml(t.name)}</option>`)
    .join("");
  const before = previous.find((row) => row.abbrev === abbrev);
  const stat = (value: string, label: string, delta = 0) => `<div class="enn-card"><strong>${value}</strong>${delta ? deltaHtml(delta) : ""}<span>${label}</span></div>`;

  const main = `<div class="enn-card enn-teamhead" style="--tc:${color(abbrev)}"><img src="${escapeHtml(r.logo)}" alt="" width="56" height="56">
<form action="/ennusteet" method="get"><input type="hidden" name="tab" value="joukkue">
<select name="joukkue" aria-label="Valitse joukkue" onchange="this.form.submit()">${options}</select><noscript><button>Näytä</button></noscript>
<a href="/joukkueet/${escapeHtml(abbrev.toLowerCase())}">Joukkueen sivu →</a></form></div>
<div class="enn-stats">${stat(`${odds(ctx, abbrev, s.p_playoffs, "playoffs")}%`, "Playoffit", deltaPoints(s.p_playoffs, before?.p_playoffs))}${stat(
    String(Math.round(s.exp_points)),
    "Ennustepisteet",
  )}${stat(s.p_cup == null ? "–" : `${odds(ctx, abbrev, s.p_cup)}%`, "Stanley Cup", deltaPoints(s.p_cup, before?.p_cup))}</div>
${renderTrend(history, abbrev)}`;
  return `<div class="enn-grid"><div>${main}${renderOpponents(ctx, s, opponents)}</div><aside>${renderAffecting(ctx, tonight, abbrev, s.p_playoffs)}</aside></div>`;
}

function renderForecastInfo(sim: SimRow[]): string {
  const gp = Math.max(...sim.map((s) => s.games_played));
  const early =
    gp < FORECAST_UNCERTAIN_BELOW_GP
      ? `<p class="standings-legend pf-warning">Kausi on vasta alussa, joten playoff-prosentit ovat vielä suuntaa-antavia.</p>`
      : "";
  return `
${early}
<details class="xg-info">
  <summary>Miten ennuste ja power ranking lasketaan?</summary>
  <p><strong>Näin ennuste syntyy.</strong> Jokaiselle jäljellä olevalle ottelulle lasketaan voittotodennäköisyys
  samalla mallilla kuin ottelun ennakossa: joukkueiden viimeaikaiset tulokset, maalipaikat ja laukaukset,
  maalivahtien taso, kotietu ja pelirasitus. Sen jälkeen loppukausi pelataan satatuhatta kertaa läpi, myös
  jatkoajat ja voittolaukaukset mukaan lukien. Prosentti kertoo, kuinka suuressa osassa simulaatioita joukkue
  pääsi playoffeihin. xP on ennustettu pistemäärä kauden lopussa. Pudotuspelit simuloidaan samalla ottelumallilla, jonka joukkuekohtaiset erot kutistetaan kauden loppua kohti, joten ne ovat karkeampi arvio kuin playoff-paikka.</p>
  <p><strong>Kuinka tarkka ennuste on.</strong> Tarkkuus on mitattu viiden kauden (2021–22 – 2025–26)
  takautuvalla testillä, jossa ennuste tehtiin vain sen hetken tiedoilla.</p>
  <ul>
    <li>Kauden alussa loppupisteet poikkesivat ennusteesta keskimäärin 12–14 pistettä, neljänneksen kohdalla noin 10, puolivälissä noin 7 ja kolmen neljänneksen jälkeen noin 4.</li>
    <li>Playoff-prosentit ovat alkukaudesta suuntaa-antavia ja tarkentuvat selvästi kauden edetessä.</li>
    <li>Kalibrointi on hyvä: kun malli antoi joukkueelle 85–95 %, joukkue pääsi playoffeihin noin 89 %:ssa tapauksista, ja kun se antoi 5–15 %, toteuma oli noin 15 %.</li>
  </ul>
  <p><strong>Mitä malli ei tiedä.</strong> Loukkaantumiset, kaupat ja tulevat maalivahtivalinnat eivät näy
  ennusteessa. Tasainen kausi on mallille vaikeampi kuin sellainen, jossa vahvuuserot ovat selviä. Ennuste
  päivittyy kuuden tunnin välein, ja siinä on mukana vain päättyneet ottelut.</p>
  <p><strong>Power ranking.</strong> Power ranking kuvaa joukkueiden nykyisiä voimasuhteita, eikä se ole sama
  laskelma kuin ennuste. Jokaista osa-aluetta verrataan liigan keskiarvoon, ja tulokset lasketaan yhteen näillä
  painoilla:</p>
  <ul>
    <li>Voitot 30 % (jatkoajalla tai voittolaukauksilla ratkennut peli on puolikas voitto kummallekin).</li>
    <li>Maaliodottamaero (xG) 30 %: kaikki tilanteet 17 % ja tasaviisikoin 13 %.</li>
    <li>Maaliero 15 %.</li>
    <li>Maalivahdit 15 %: torjutut maalit suhteessa odotukseen viime pelien maalivahdeilla.</li>
    <li>Laukausero 6 % ja kiekonmenetykset omalla alueella 4 %.</li>
  </ul>
  <p>Kiinteää ottelumäärää ei ole, vaan uudemmat pelit painavat enemmän. Joukkueen luvut ovat puoliksi lyhyen
  aikavälin (viimeiset 10 peliä muodostavat puolet painosta) ja puoliksi pidemmän aikavälin (40 peliä) keskiarvoja,
  joten myös viime kauden loppu näkyy vielä hieman. Maalivahdeilla puoliintumisaika on 25 peliä. Kotietu,
  pelirasitus ja jäljellä oleva ohjelma eivät vaikuta lukuun.</p>
</details>`;
}

const TAB_SCRIPT = `<script>
document.querySelectorAll(".tab-bar[data-group]").forEach(function (bar) {
  bar.addEventListener("click", function (e) {
    var btn = e.target.closest("button");
    if (!btn) return;
    bar.querySelectorAll("button").forEach(function (b) { b.classList.toggle("active", b === btn); });
    document.querySelectorAll('[data-pane="' + bar.dataset.group + '"]').forEach(function (p) { p.hidden = p.id !== btn.dataset.target; });
  });
});
</script>`;

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const db = context.env.DB;

  const { results: rows } = await db
    .prepare("SELECT * FROM standings_rows ORDER BY conference, division, division_rank")
    .all<Row>();

  const [simRows, previous, clinch, fav] = await Promise.all([
    fetchSeasonSim(db),
    fetchPreviousSim(db),
    fetchClinch(db),
    favoriteTeamAbbrevs(context.request, context.env),
  ]);
  const sim = new Map(simRows.map((s) => [s.abbrev, s]));
  const asOfDate = rows[0]?.as_of_date ?? "";
  const ctx: Ctx = { rows: new Map(rows.map((r) => [r.abbrev, r])), clinch, fav };

  const views = { p: new Map<string, ConferenceView>(), x: new Map<string, ConferenceView>() };
  const round1 = { p: new Map<string, Row[][]>(), x: new Map<string, Row[][]>() };
  for (const conf of CONFERENCES) {
    const conferenceRows = rows.filter((r) => r.conference === conf);
    const divisionNames = [...new Set(conferenceRows.map((r) => r.division))].sort();
    if (divisionNames.length !== 2) continue;
    const wildcardRace = conferenceRows.filter((r) => r.wildcard_rank > 0).sort((a, b) => a.wildcard_rank - b.wildcard_rank);
    if (wildcardRace.length < 2) continue;

    const pView = pointsView(conferenceRows, divisionNames, wildcardRace);
    views.p.set(conf, pView);
    round1.p.set(conf, buildRound1(pView, divisionNames, (r) => r.points));
    if (sim.size) {
      const xView = xpView(conferenceRows, divisionNames, sim);
      views.x.set(conf, xView);
      round1.x.set(conf, buildRound1(xView, divisionNames, (r) => sim.get(r.abbrev)?.exp_points ?? r.points));
    }
  }

  const hasPath = simRows.some((s) => s.p_cup) && simRows.some((s) => s.p_round2);
  const standings = (mode: "p" | "x") => {
    const bracket =
      mode === "x" && hasPath
        ? renderForecastBracket(ctx, round1.x, rows, sim)
        : `${renderDiagram(ctx, round1[mode], sim)}<p class="pf-note">${mode === "x" ? "Playoff-kaavio ennustetun pistemäärän (xP) mukaan." : "Playoff-kaavio jos playoffit alkaisivat tänään."}</p>`;
    return renderStandings(ctx, views[mode], sim, mode, bracket);
  };
  const standingsHtml = sim.size
    ? `<div class="pf-sort"><span>Järjestys</span>${tabs("srt", [["srtp", "Pisteet"], ["srtx", "xP"]], "standings-tab", 1)}</div>` +
      pane("srt", "srtp", standings("p"), false) +
      pane("srt", "srtx", standings("x"), true)
    : standings("p");

  const hasOdds = simRows.length > 0;
  const url = new URL(context.request.url);
  const requested = (url.searchParams.get("joukkue") ?? "").toUpperCase();
  const active = url.searchParams.get("tab") === "joukkue" ? "jk" : "po";
  const tonight: Tonight = hasOdds ? await fetchTonight(db, simRows[0].as_of) : new Map();
  const teamHtml = hasOdds ? await renderTeamTab(db, ctx, simRows, previous, requested, tonight) : "";
  const powerHtml = renderPowerRanking(ctx, simRows, previous);
  const topTabs: [string, string][] = [["po", "Playoffit"]];
  if (teamHtml) topTabs.push(["jk", "Joukkue"]);
  if (powerHtml) topTabs.push(["pw", "Power ranking"]);
  const content = `
<header class="page-header">
  <h1>${icon("trophy")} Ennusteet</h1>
  <p class="subtitle">${
    hasOdds
      ? `Ennuste ${shortDate(simRows[0].as_of)}${previous.length ? ` · muutokset verrattuna ${shortDate(previous[0].as_of)} ennusteeseen` : ""}`
      : `Tilanne ${asOfDate ? escapeHtml(humanDate(asOfDate)) : ""}`
  }</p>
</header>
<div class="enn">
${
  hasOdds
    ? tabs("top", topTabs, "standings-tab", active === "jk" && teamHtml ? 1 : 0) +
      pane(
        "top",
        "po",
        `<div class="enn-grid"><div>${renderOdds(ctx, simRows, previous)}</div><aside>${renderMovers(ctx, simRows, previous)}${renderBigGames(ctx, tonight)}</aside></div>
<h3 class="roster-group-title">Taulukko</h3>${standingsHtml}`,
        active === "po" || !teamHtml,
      ) +
      (teamHtml ? pane("top", "jk", teamHtml, active === "jk") : "") +
      (powerHtml ? pane("top", "pw", powerHtml, false) : "")
    : standingsHtml
}
${hasOdds ? renderForecastInfo(simRows) : ""}
</div>
${TAB_SCRIPT}
`;

  const html = await renderLayout({
    title: "Ennusteet · Morning Hockey",
    headerTitle: "Ennusteet",
    activePage: "playoffs",
    content,
    request: context.request,
    env: context.env,
  });

  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
};

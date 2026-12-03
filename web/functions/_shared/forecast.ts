// Pure helpers for the Ennusteet page (tested by scripts/test-forecast.ts).

export type Goal = "playoffs" | "division" | "presidents" | "other";

// clinch = NHL standings clinchIndicator: x playoffs, y division, z conference,
// p Presidents' Trophy, e eliminated.
const CLINCHED: Record<Goal, string> = { playoffs: "xyzp", division: "yzp", presidents: "p", other: "" };

// Never show a certainty the model can't claim: 100 only when the NHL says it is
// clinched, 0 only when the team is eliminated.
export function formatOdds(p: number, goal: Goal = "other", clinch = ""): string {
  if (clinch && CLINCHED[goal].includes(clinch)) return "100";
  if (clinch === "e" && goal !== "division" && goal !== "presidents") return "0";
  const pct = p * 100;
  if (pct < 1) return "<1";
  if (pct > 99) return ">99";
  return String(Math.round(pct));
}

// Change in whole percentage points since the previous forecast; 0 = nothing to show.
export function deltaPoints(now: number | null | undefined, before: number | null | undefined): number {
  if (now == null || before == null) return 0;
  return Math.round(now * 100) - Math.round(before * 100);
}

// Biggest riser and faller by playoff odds; null when nobody moved that way.
export function movers<T extends { abbrev: string; p_playoffs: number }>(now: T[], before: T[]) {
  const old = new Map(before.map((s) => [s.abbrev, s.p_playoffs]));
  const moved = now
    .map((s) => ({ now: s, before: old.get(s.abbrev) ?? s.p_playoffs, delta: deltaPoints(s.p_playoffs, old.get(s.abbrev)) }))
    .sort((a, b) => b.delta - a.delta);
  const first = moved[0];
  const last = moved[moved.length - 1];
  return { riser: first && first.delta > 0 ? first : null, faller: last && last.delta < 0 ? last : null };
}

// Teams by power score, best first, with the change in rank since the previous
// forecast (positive = climbed; 0 when there is nothing to compare with).
export function powerRanks<T extends { abbrev: string; power: number | null }>(now: T[], before: T[]) {
  const order = (rows: T[]) => rows.filter((r) => r.power !== null).sort((a, b) => b.power! - a.power!);
  const old = new Map(order(before).map((r, i) => [r.abbrev, i]));
  return order(now).map((row, i) => ({ row, rank: i + 1, move: (old.get(row.abbrev) ?? i) - i }));
}

// One row of season_sim_games: a team's playoff odds given each result of one game.
export interface GameOdds {
  home: string;
  away: string;
  p_home_win: number;
  p_away_win: number;
  p_hreg: number;
  p_hot: number;
  p_aot: number;
  p_areg: number;
}

// A playing team's odds after [win, OT/SO loss, regulation loss].
export function outcomes(g: GameOdds, abbrev: string): [number, number, number] {
  return abbrev === g.home ? [g.p_home_win, g.p_aot, g.p_areg] : [g.p_away_win, g.p_hot, g.p_hreg];
}

// How much is at stake: the larger of the two teams' win-vs-regulation-loss gaps.
export function swing(home: GameOdds, away: GameOdds): number {
  const gap = (g: GameOdds, team: string) => outcomes(g, team)[0] - outcomes(g, team)[2];
  return Math.max(gap(home, home.home), gap(away, away.away));
}

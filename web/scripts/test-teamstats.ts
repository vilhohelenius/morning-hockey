import assert from "node:assert/strict";
import test from "node:test";
import { buildPreviewTeamStats, buildTeamStats } from "../functions/_shared/boxscore.ts";

const team = (abbrev: string, games: number) => ({
  team_abbrev: abbrev, games_played: games, goals_for: games * 3, goals_against: games * 2,
  power_play_pct: games ? 0.2 : 0, penalty_kill_pct: games ? 0.8 : 0, faceoff_pct: games ? 0.5 : 0,
  shots_for_per_game: 0, shots_against_per_game: 0, shutouts: 0,
});

test("a team without games shows dashes and no bar", () => {
  const [a, h] = [team("AAA", 0), team("BBB", 5)];
  for (const row of buildPreviewTeamStats(a, h, [a, h])) {
    assert.equal(row.away_value, "–");
    assert.notEqual(row.home_value, "–");
    assert.equal(row.away_pct, undefined);
    assert.equal(row.away_rank, undefined);
  }
  for (const row of buildPreviewTeamStats(h, h, [h])) assert.notEqual(row.away_pct, undefined);
});

test("box score rows without data have no bar", () => {
  const rows = buildTeamStats([], 2, 1);
  assert.notEqual(rows[0].away_pct, undefined); // goals are always known
  for (const row of rows.slice(1)) assert.equal(row.away_pct, undefined);
});

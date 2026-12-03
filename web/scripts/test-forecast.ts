import assert from "node:assert/strict";
import { deltaPoints, formatOdds, movers, outcomes, powerRanks, swing } from "../functions/_shared/forecast.ts";

// Near certainty stays ">99" until the NHL reports it clinched.
assert.equal(formatOdds(1, "playoffs"), ">99");
assert.equal(formatOdds(0.999, "playoffs", ""), ">99");
for (const c of ["x", "y", "z", "p"]) assert.equal(formatOdds(0.999, "playoffs", c), "100");
assert.equal(formatOdds(0.999, "division", "x"), ">99");
assert.equal(formatOdds(1, "division", "y"), "100");
assert.equal(formatOdds(1, "presidents", "z"), ">99");
assert.equal(formatOdds(1, "other", "p"), ">99");
assert.equal(formatOdds(0, "playoffs"), "<1");
assert.equal(formatOdds(0, "playoffs", "e"), "0");
assert.equal(formatOdds(0.5, "playoffs"), "50");

assert.equal(deltaPoints(0.644, 0.51), 13);
assert.equal(deltaPoints(0.5, undefined), 0);

const s = (abbrev: string, p_playoffs: number) => ({ abbrev, p_playoffs });
const m = movers([s("A", 0.6), s("B", 0.3), s("C", 0.2)], [s("A", 0.5), s("B", 0.4), s("C", 0.2)]);
assert.equal(m.riser?.now.abbrev, "A");
assert.equal(m.faller?.now.abbrev, "B");
assert.deepEqual(movers([s("A", 0.5)], []), { riser: null, faller: null });
const w = (abbrev: string, power: number | null) => ({ abbrev, power });
assert.deepEqual(
  powerRanks([w("A", 1), w("B", 5), w("C", null)], [w("A", 9), w("B", 2)]).map((r) => [r.row.abbrev, r.rank, r.move]),
  [["B", 1, 1], ["A", 2, -1]],
);
const g = { home: "H", away: "A", p_home_win: 0.6, p_away_win: 0.3, p_hreg: 0.62, p_hot: 0.55, p_aot: 0.52, p_areg: 0.4 };
assert.deepEqual(outcomes(g, "H"), [0.6, 0.52, 0.4]);
assert.deepEqual(outcomes(g, "A"), [0.3, 0.55, 0.62]);
assert.ok(Math.abs(swing(g, g) - 0.2) < 1e-9);
console.log("forecast ok");

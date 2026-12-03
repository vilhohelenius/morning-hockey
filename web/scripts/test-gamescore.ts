import assert from "node:assert/strict";
import { gameScore } from "../functions/_shared/gameScore.ts";

const g = gameScore({ goals: 1, assists: 2, shots: 4, blocked_shots: 2, plus_minus: -1, pim: 2 });
assert.ok(Math.abs(g.total - (0.75 + 1.25 + 0.3 + 0.1 - 0.15 - 0.15)) < 1e-9);
assert.equal(Object.is(gameScore({ goals: 0, assists: 0, shots: 0, blocked_shots: 0, plus_minus: 0, pim: 0 }).discipline, 0), true);
console.log("game score ok");

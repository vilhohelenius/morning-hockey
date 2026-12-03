import assert from "node:assert/strict";
import { gameScore } from "../functions/_shared/gameScore.ts";

const g = gameScore([1, 1, 1, 4, 2, 1, 0, 6, 4, 10, 8, 2, 1]);
assert.ok(Math.abs(g.total - (2.0 + 0.4 + 0.25 + 0.02 + 0.15)) < 1e-9);
console.log("game score ok");

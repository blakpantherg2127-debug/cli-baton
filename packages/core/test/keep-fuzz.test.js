// Trying to make Keep it and Undo it lose something (D-367), the short version: random small repositories and
// situations, each fixed by its seed (see test/support/keep-fuzz.js). The long version runs in CI on Linux, Windows
// and macOS: `node scripts/keep-fuzz.mjs --minutes 4`. A failure names its seed, which repeats it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runCase } from "./support/keep-fuzz.js";

// Seeds that found something once, and then a run of fresh ones.
const FOUND = [28, 37, 40, 57, 63, 136, 177, 499, 543, 500027, 500080, 900022];
const FRESH = Array.from({ length: process.platform === "linux" ? 24 : 6 }, (_, i) => 20261230 + i);

for (const seed of [...FOUND, ...FRESH]) {
  test(`Keep it and Undo it lose nothing: seed ${seed}`, async () => {
    const r = await runCase(seed);
    assert.ok(r.ok, `seed ${seed} (node scripts/keep-fuzz.mjs --seed ${seed} --count 1):\n  ${r.story.join("\n  ")}\n${r.problems.map((p) => `! ${p}`).join("\n")}`);
  });
}

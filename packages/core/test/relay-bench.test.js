// RelayBench's own logic: reproducible wall points and the summary. Real runs are replayed in CI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, summarizeRelay } from "../bench/relay-bench.mjs";

test("RelayBench wall points are reproducible from the seed", () => {
  const a = rng(42), b = rng(42), c = rng(43);
  const xs = [a(), a(), a()];
  assert.deepEqual(xs, [b(), b(), b()]);
  assert.notDeepEqual(xs, [c(), c(), c()]);
  assert.ok(xs.every((x) => x >= 0 && x < 1));
});

test("RelayBench summary: completion, walls, handoffs and resets per setup", () => {
  const run = (pair, condition, completed, extra = {}) => ({ pair, condition, completed, score: completed ? 1 : 0.5, walls: {}, turns: [], events: [], ...extra });
  const s = summarizeRelay([
    run("claude", "single", true), run("claude", "single", false),
    run("claude:codex", "relay", true, { walls: { claude: { hit: true }, codex: { hit: true } }, turns: [{ handoffFrom: null }, { handoffFrom: "claude" }], events: [{ wall: "claude" }, { waitedH: 5 }] }),
    run("claude:codex", "relay", true)
  ]);
  assert.deepEqual(s["claude single"], { condition: "single", runs: 2, completed: 1, meanScore: 0.75, wallsHit: 0, handoffs: 0, resets: 0 });
  assert.deepEqual(s["claude→codex relay"], { condition: "relay", runs: 2, completed: 2, meanScore: 1, wallsHit: 2, handoffs: 1, resets: 1 });
});

test("RelayBench's longer tasks are well-posed: the reference passes every hidden test, the bare fixture doesn't", async () => {
  const { loadRelayTasks } = await import("../bench/relay-bench.mjs");
  const { prepareRepo, scoreHidden } = await import("../bench/run.mjs");
  const { cpSync, rmSync, existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const own = loadRelayTasks().filter((t) => existsSync(join(t.dir, "reference")));
  assert.ok(own.length >= 2);
  for (const t of own) {
    assert.ok(t.goal, `${t.id} has a goal`);
    const bare = prepareRepo(t);
    try { assert.ok(scoreHidden(t, bare).score < 0.5, `${t.id}: the fixture alone must not pass`); } finally { rmSync(bare, { recursive: true, force: true }); }
    const solved = prepareRepo(t);
    try {
      cpSync(join(t.dir, "reference"), solved, { recursive: true });
      const h = scoreHidden(t, solved);
      assert.equal(h.fail, 0, `${t.id}: reference fails ${h.failed.join(", ")}`);
      assert.ok(h.pass >= 8);
    } finally { rmSync(solved, { recursive: true, force: true }); }
  }
});

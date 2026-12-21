// scripts/brief-ab.mjs (D-176, part C2): the arithmetic of the with/without-brief comparison, with
// stand-in agents. The real comparison needs real agents and is the maintainer's to run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { oneLine, runAb, summarize, bootstrap, renderReport, ARMS } from "../scripts/brief-ab.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/brief-ab.mjs", import.meta.url));

test("a bench goal becomes the one-liner a hurried user would write", () => {
  assert.equal(oneLine("Make Denque iterable: for...of and spread should go through the items."), "Make Denque iterable.");
  assert.equal(oneLine("Add indexOf(value), the position from the front. They must work."), "Add indexOf(value), the position from the front.");
  assert.equal(oneLine(""), "");
});

test("both arms run every task, in an order that alternates, and the report gives rates, costs and intervals", async () => {
  const tasks = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  const seen = [];
  // Stand-in agents: with the brief they finish more tasks correctly, in fewer turns, for a little more per turn.
  const runTask = async ({ task, arm, run }) => {
    seen.push(`${task.id}:${arm}`);
    const withBrief = arm === "full";
    const correct = withBrief ? task.id !== "d" : task.id === "a" || task.id === "b";
    return { turns: withBrief ? 2 : 4, tokens: withBrief ? 50000 : 90000, apiUsd: withBrief ? 0.5 : 0.8, done: correct || task.id === "c", correct };
  };
  const rows = await runAb({ tasks, runs: 2, runTask, seed: 3 });
  assert.equal(rows.length, 16);
  for (const t of tasks) for (const arm of ARMS) assert.equal(seen.filter((x) => x === `${t.id}:${arm}`).length, 2);
  const firsts = new Set(rows.filter((_, i) => i % 2 === 0).map((r) => r.arm));
  assert.equal(firsts.size, 2, "sometimes one arm goes first, sometimes the other");
  const s = summarize(rows);
  assert.equal(s.arms.full.correct, 6);
  assert.equal(s.arms.off.correct, 4);
  assert.equal(s.arms.off.falseDone, 2, "done but a check fails");
  assert.equal(s.arms.full.turns, 2);
  assert.ok(Math.abs(s.arms.full.costPerCorrect - (8 * 0.5) / 6) < 1e-9);
  assert.ok(Math.abs(s.arms.off.costPerCorrect - (8 * 0.8) / 4) < 1e-9);
  assert.ok(s.arms.full.correctRange[0] < 0.75 && s.arms.full.correctRange[1] > 0.75);
  const [lo, hi] = s.arms.full.costPerCorrectRange;
  assert.ok(lo <= s.arms.full.costPerCorrect && s.arms.full.costPerCorrect <= hi);
  assert.deepEqual(s.paired, { onlyWithout: 0, onlyWith: 2, p: 0.5 });
  const text = renderReport(s);
  assert.match(text, /Paired: 2 task run\(s\) finished correctly only with the brief, 0 only without it \(McNemar p = 0\.500\)\./);
  assert.match(text, /Intervals are wide with few runs/);
});

test("a run that fails to start is counted apart, never as a loss", async () => {
  const rows = await runAb({ tasks: [{ id: "a" }], runTask: async ({ arm }) => (arm === "off" ? { error: "no clone" } : { turns: 1, apiUsd: 0.1, done: true, correct: true }) });
  const s = summarize(rows);
  assert.equal(s.errors, 1);
  assert.equal(s.arms.off.runs, 0);
  assert.equal(s.arms.full.correct, 1);
  assert.deepEqual(bootstrap([], () => 1), { lo: null, hi: null });
});

test("without real agents named, the script says so and runs nothing", () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /runs real agents on your subscriptions; there is no scripted mode/);
});

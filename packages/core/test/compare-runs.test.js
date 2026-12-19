// The real-run report: the no-intervention rate with an honest range, and a paired comparison.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wilson, mcnemar, rateText } from "../bench/stats.mjs";
import { summarizeRun, compareRuns, compareText, summaryText } from "../bench/compare-runs.mjs";

const run = (task, ok, extra = {}) => ({ task, scenario: "goal only", asExpected: ok, status: ok ? "done" : "stuck", turns: 2, seconds: 600, ...extra });

test("compare-runs: the Wilson range is honest for small runs and for all-or-nothing", () => {
  const w = wilson(8, 12);
  assert.ok(Math.abs(w.lo - 0.391) < 0.01 && Math.abs(w.hi - 0.862) < 0.01, JSON.stringify(w));
  // 12 of 12 still leaves room below 100%; 0 of 12 room above 0%.
  assert.ok(wilson(12, 12).lo < 0.8 && wilson(12, 12).hi === 1);
  assert.ok(wilson(0, 12).hi > 0.2 && wilson(0, 12).lo === 0);
  assert.equal(wilson(0, 0).rate, null);
  assert.equal(rateText(8, 12), "67% (95% range 39%–86%)");
});

test("compare-runs: McNemar's exact test is not small with few discordant pairs", () => {
  assert.equal(mcnemar(0, 0), 1);
  assert.ok(Math.abs(mcnemar(0, 3) - 0.25) < 1e-9, "3 fixed, 0 broken could be chance");
  assert.ok(mcnemar(0, 8) < 0.01);
  assert.equal(mcnemar(2, 3), mcnemar(3, 2));
});

test("compare-runs: one run's summary counts only valid runs and lists what failed", () => {
  const d = { agents: "claude", evidence: "live", complete: false, runs: [run("a", true), run("b", false, { falseDone: true, status: "done" }), run("c", true), run("d", true, { invalid: true })], leftOut: [{ task: "e", why: "x" }] };
  const s = summarizeRun(d);
  assert.deepEqual([s.n, s.ok, s.falseDone, s.invalid, s.leftOut, s.complete, s.evidence], [3, 2, 1, 1, 1, false, "live"]);
  const t = summaryText("run.json", s);
  assert.match(t, /No intervention: 2\/3 = 67% \(95% range/);
  assert.match(t, /run not finished/);
  assert.match(t, /✗ b · goal only: done \(false done\)/);
  assert.match(t, /the range is wide/);
});

test("compare-runs: two runs pair by task, and live is never compared with scripted", () => {
  const a = { evidence: "live", runs: [run("a", false), run("b", true), run("c", false), run("x", true)] };
  const b = { evidence: "live", runs: [run("a", true), run("b", true), run("c", true), run("y", false)] };
  const c = compareRuns(a, b);
  assert.deepEqual([c.paired, c.onlyFirst, c.onlySecond, c.okA, c.okB, c.fixed.length, c.broke.length], [3, 1, 1, 1, 3, 2, 0]);
  assert.match(compareText(c), /p = 0\.50, so not a clear difference yet/);
  assert.throws(() => compareRuns(a, { agents: "scripted", runs: [] }), /never compared/);
});

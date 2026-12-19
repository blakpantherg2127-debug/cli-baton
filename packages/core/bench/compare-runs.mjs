#!/usr/bin/env node
// The no-intervention rate of a real-repo run, with how far it can be trusted, and what changed
// between two runs on the same tasks. Model-free: it only reads --out files of real-repos.mjs.
//   node bench/compare-runs.mjs <results.json>                 one run
//   node bench/compare-runs.mjs <before.json> <after.json>     two runs, paired by task and scenario
// Live and scripted results are never compared or mixed (D-142). Scoring is not changed here:
// "as expected" is the judge's verdict saved in the file.
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { wilson, mcnemar, rateText } from "./stats.mjs";

export const evidenceOf = (d) => d.evidence ?? (d.agents === "scripted" ? "scripted" : "live");
const key = (r) => `${r.task} · ${r.scenario}`;
const counted = (d) => (d.runs ?? []).filter((r) => !r.invalid);

/** One run's numbers: the no-intervention rate with its 95% range, false dones, what didn't count. */
export function summarizeRun(d) {
  const runs = counted(d);
  const ok = runs.filter((r) => r.asExpected).length;
  const falseDone = runs.filter((r) => r.falseDone).length;
  const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
  return {
    evidence: evidenceOf(d), agents: d.agents, complete: d.complete !== false, n: runs.length, ok, falseDone,
    rate: wilson(ok, runs.length), falseDoneRate: wilson(falseDone, runs.length),
    invalid: (d.runs ?? []).length - runs.length, leftOut: (d.leftOut ?? []).length,
    medianTurns: median(runs.map((r) => r.turns)), medianSeconds: median(runs.map((r) => r.seconds).filter((x) => typeof x === "number")),
    failed: runs.filter((r) => !r.asExpected).map((r) => ({ run: key(r), status: r.status, falseDone: Boolean(r.falseDone) })),
  };
}

/** Two runs paired by task and scenario: which got better, which got worse, and whether that could be chance. */
export function compareRuns(a, b) {
  if (evidenceOf(a) !== evidenceOf(b)) throw new Error(`one run is ${evidenceOf(a)} and the other ${evidenceOf(b)}: live and scripted evidence are never compared`);
  const A = new Map(counted(a).map((r) => [key(r), r])), B = new Map(counted(b).map((r) => [key(r), r]));
  const both = [...A.keys()].filter((k) => B.has(k));
  const fixed = both.filter((k) => !A.get(k).asExpected && B.get(k).asExpected);
  const broke = both.filter((k) => A.get(k).asExpected && !B.get(k).asExpected);
  const okA = both.filter((k) => A.get(k).asExpected).length, okB = both.filter((k) => B.get(k).asExpected).length;
  return { paired: both.length, onlyFirst: A.size - both.length, onlySecond: B.size - both.length, okA, okB, fixed, broke, p: mcnemar(broke.length, fixed.length) };
}

export function summaryText(name, s) {
  const lines = [
    `${name}: ${s.evidence} evidence${s.agents ? ` (${s.agents})` : ""}${s.complete ? "" : ", run not finished"}`,
    `  No intervention: ${s.ok}/${s.n} = ${rateText(s.ok, s.n)}`,
    `  False dones: ${s.falseDone}/${s.n}${s.n ? ` = ${rateText(s.falseDone, s.n)}` : ""}`,
  ];
  if (s.medianTurns != null) lines.push(`  Median turns ${s.medianTurns}${s.medianSeconds != null ? `, median ${Math.round(s.medianSeconds / 60)} min a run` : ""}`);
  if (s.invalid || s.leftOut) lines.push(`  Not counted: ${s.invalid} invalid run(s), ${s.leftOut} task(s) left out`);
  if (s.n && s.n < 20) lines.push(`  With ${s.n} runs the range is wide: two runs of this size can differ by chance alone.`);
  for (const f of s.failed.slice(0, 15)) lines.push(`  ✗ ${f.run}: ${f.status}${f.falseDone ? " (false done)" : ""}`);
  if (s.failed.length > 15) lines.push(`  … and ${s.failed.length - 15} more`);
  return lines.join("\n");
}

const list = (xs) => (xs.length ? ` (${xs.slice(0, 10).join("; ")}${xs.length > 10 ? `; … ${xs.length - 10} more` : ""})` : "");

export function compareText(c) {
  const pc = (x, n) => (n ? `${Math.round((x / n) * 100)}%` : "–");
  const lines = [
    `Paired on ${c.paired} task(s) that both runs have${c.onlyFirst || c.onlySecond ? ` (${c.onlyFirst} only in the first, ${c.onlySecond} only in the second, not compared)` : ""}:`,
    `  First ${c.okA}/${c.paired} (${pc(c.okA, c.paired)}), second ${c.okB}/${c.paired} (${pc(c.okB, c.paired)})`,
    `  Fixed in the second: ${c.fixed.length}${list(c.fixed)}`,
    `  Broken in the second: ${c.broke.length}${list(c.broke)}`,
    c.fixed.length + c.broke.length
      ? `  Chance of a split this lopsided if both were equally good: p = ${c.p.toFixed(c.p < 0.01 ? 3 : 2)}${c.p >= 0.05 ? ", so not a clear difference yet" : ""}`
      : "  No task changed outcome.",
  ];
  return lines.join("\n");
}

function main(argv) {
  const files = argv.filter((a) => !a.startsWith("--"));
  if (!files.length || files.length > 2) { console.error("usage: node bench/compare-runs.mjs <results.json> [<other-results.json>]"); return 2; }
  const data = files.map((f) => JSON.parse(readFileSync(f, "utf8")));
  for (let i = 0; i < files.length; i++) console.log(summaryText(basename(files[i]), summarizeRun(data[i])) + "\n");
  if (data.length === 2) {
    try { console.log(compareText(compareRuns(data[0], data[1]))); }
    catch (e) { console.error(e.message); return 1; }
  }
  return 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

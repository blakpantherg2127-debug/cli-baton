#!/usr/bin/env node
// HandoffBench on a small daily quota (e.g. a free-tier API key): run the next unrecorded task(s)
// for one pair, keep only runs where no turn failed, and stop at the first failed turn.
// A task's result is written only when all its conditions ran clean, so a partial task is retried
// on the next run (the next day, once the quota resets).
//
//   node bench/drip.mjs --pair claude:gemini --prefix claude-gemini [--tasks a,b] [--max 2]
//
// Results: bench/results/<prefix>-<task>.json (same shape as run.mjs output). Exit code 0 when it
// recorded at least one task or everything is done, 3 when it stopped on a failed turn.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadTasks, runOne, summarize } from "./run.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const pair = opt("--pair", "claude:gemini").split(":");
const prefix = opt("--prefix", pair.join("-"));
const max = Number(opt("--max", "2"));
const dir = join(HERE, "results");
mkdirSync(dir, { recursive: true });
const fileOf = (task) => join(dir, `${prefix}-${task.id}.json`);

const pending = loadTasks(opt("--tasks")?.split(",")).filter((t) => !existsSync(fileOf(t)));
if (!pending.length) { console.log(`drip: every task is recorded for ${pair.join("→")}`); process.exit(0); }
let recorded = 0;
for (const task of pending.slice(0, max)) {
  const runs = [];
  // The conditions that use the second agent go first: if its quota is gone, nothing else is spent.
  for (const c of ["switch", "control", "baseline"]) {
    console.log(`▶ ${task.id} ${pair.join("→")} ${c}`);
    const r = await runOne(task, pair, c);
    const failed = r.turns.filter((t) => t.error);
    if (failed.length) {
      console.log(`✗ ${task.id} ${c}: ${failed.length} turn(s) failed (${[...new Set(failed.map((t) => t.error))].join(", ")}); nothing recorded for this task, stopping`);
      console.log(`drip: recorded ${recorded} task(s); ${pending.length - recorded} left`);
      process.exit(3);
    }
    console.log(`  score ${r.score.toFixed(2)} (${r.pass}/${r.pass + r.fail}) in ${r.seconds}s`);
    runs.push(r);
  }
  const out = { bench: "HandoffBench", version: 1, date: new Date().toISOString(), node: process.versions.node, platform: process.platform, summary: summarize(runs), runs };
  writeFileSync(fileOf(task), JSON.stringify(out, null, 1));
  recorded++;
  console.log(`✓ recorded ${fileOf(task)}`);
}
console.log(`drip: recorded ${recorded} task(s); ${pending.length - recorded} left`);

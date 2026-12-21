#!/usr/bin/env node
// Does the brief pay for itself? (D-177, part C2.) For the maintainer to run locally, with real
// agents: the cloud has none. Runs the same one-line goals on scratch copies of the real-repos
// bench's projects, once with the brief off and once with it on (the default: free part, and a
// reading of a vague goal), and reports per arm the turns, tokens, API-price cost, verdicts and
// the cost per correctly finished task, with 95% intervals.
//
//   node scripts/brief-ab.mjs --agents claude,codex --repos <dir> [--tasks id,id] [--runs 1] [--out file] [--seed 1]
//
// --repos is the folder of prepared clones that bench/real-repos.mjs uses (run it once with
// --preflight to make them). A task's one-line goal is the first clause of its bench goal ("Make
// Denque iterable."), which is how the people cli-baton is for write goals. A run counts as
// correct when the relay said done AND the task's acceptance check and hidden check both pass.
// Learning is off in both arms, so what earlier runs taught can't favour either. Each run spends
// real usage on your subscriptions: about one relay per task per arm per run.
import { cpSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { wilson, mcnemar } from "../bench/stats.mjs";
import { seeded } from "../src/learn.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCH = join(HERE, "..", "bench", "real-repos");
export const ARMS = ["off", "full"];

/** A bench goal as a one-liner: its first clause, the way a hurried user would write it. */
export function oneLine(goal) {
  const first = String(goal ?? "").split(/(?<=[.!?])\s|:\s/)[0].trim().replace(/[.:;,]+$/, "");
  return first ? `${first}.` : "";
}

/**
 * Runs every task in both arms (in an order that alternates which arm goes first, so a usage
 * window or a warm cache can't favour one), `runs` times. `runTask({ task, arm, run })` resolves to
 * { turns, tokens, apiUsd, done, correct }. Returns the rows.
 */
export async function runAb({ tasks, runs = 1, runTask, seed = 1, onRow = () => {} }) {
  const rng = seeded(seed);
  const rows = [];
  for (let run = 0; run < runs; run++) {
    for (const task of tasks) {
      const order = rng() < 0.5 ? ARMS : [...ARMS].reverse();
      for (const arm of order) {
        const r = await runTask({ task, arm, run });
        const row = { task: task.id, arm, run, turns: r.turns ?? 0, tokens: r.tokens ?? 0, apiUsd: r.apiUsd ?? 0, done: Boolean(r.done), correct: Boolean(r.correct), ...(r.error ? { error: r.error } : {}) };
        rows.push(row);
        onRow(row);
      }
    }
  }
  return rows;
}

/** A 95% bootstrap interval of `stat` over `xs` (seeded, so a report is repeatable). */
export function bootstrap(xs, stat, { n = 2000, seed = 7 } = {}) {
  if (!xs.length) return { lo: null, hi: null };
  const rng = seeded(seed);
  const vals = [];
  for (let i = 0; i < n; i++) { const s = xs.map(() => xs[Math.floor(rng() * xs.length)]); const v = stat(s); if (Number.isFinite(v)) vals.push(v); }
  vals.sort((a, b) => a - b);
  return vals.length ? { lo: vals[Math.floor(vals.length * 0.025)], hi: vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.975))] } : { lo: null, hi: null };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const perDone = (rs) => { const k = rs.filter((r) => r.correct).length; return k ? rs.reduce((a, r) => a + r.apiUsd, 0) / k : Infinity; };

/** Per arm: runs, correct rate (Wilson 95%), mean turns, tokens and cost, and the cost per correct finish (bootstrap 95%). */
export function summarize(rows) {
  const arms = {};
  for (const arm of ARMS) {
    const rs = rows.filter((r) => r.arm === arm && !r.error);
    const k = rs.filter((r) => r.correct).length;
    const w = wilson(k, rs.length);
    const cpd = perDone(rs);
    arms[arm] = {
      runs: rs.length, correct: k, correctRate: w.rate, correctRange: [w.lo, w.hi], done: rs.filter((r) => r.done).length,
      falseDone: rs.filter((r) => r.done && !r.correct).length,
      turns: mean(rs.map((r) => r.turns)), tokens: mean(rs.map((r) => r.tokens)), apiUsd: mean(rs.map((r) => r.apiUsd)),
      costPerCorrect: Number.isFinite(cpd) ? cpd : null, costPerCorrectRange: Object.values(bootstrap(rs, perDone))
    };
  }
  // Paired: the same task and run in both arms.
  let onlyOff = 0, onlyOn = 0;
  for (const r of rows.filter((x) => x.arm === "off")) {
    const p = rows.find((x) => x.arm === "full" && x.task === r.task && x.run === r.run);
    if (!p || r.error || p.error) continue;
    if (r.correct && !p.correct) onlyOff++;
    if (p.correct && !r.correct) onlyOn++;
  }
  return { arms, paired: { onlyWithout: onlyOff, onlyWith: onlyOn, p: mcnemar(onlyOff, onlyOn) }, errors: rows.filter((r) => r.error).length };
}

const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const usd = (x) => (x == null ? "–" : `$${x.toFixed(2)}`);

/** The report, in plain sentences and a small table. */
export function renderReport(s) {
  const line = (arm, a) => `${arm.padEnd(10)} ${String(a.runs).padStart(4)}  ${`${a.correct} (${pct(a.correctRate)}, 95% ${pct(a.correctRange[0])}–${pct(a.correctRange[1])})`.padEnd(26)} ${String(a.falseDone).padStart(5)}  ${(a.turns ?? 0).toFixed(1).padStart(5)}  ${Math.round(a.tokens ?? 0).toLocaleString("en-US").padStart(9)}  ${usd(a.apiUsd).padStart(7)}  ${usd(a.costPerCorrect)} (95% ${usd(a.costPerCorrectRange[0])}–${usd(a.costPerCorrectRange[1])})`;
  return [
    "brief      runs  correct                    false  turns     tokens  API $   API $ per correct finish",
    line("off", s.arms.off),
    line("on", s.arms.full),
    "",
    `Paired: ${s.paired.onlyWith} task run(s) finished correctly only with the brief, ${s.paired.onlyWithout} only without it (McNemar p = ${s.paired.p.toFixed(3)}).`,
    s.errors ? `${s.errors} run(s) failed to run and are left out.` : null,
    "Intervals are wide with few runs; more --runs narrow them. API $ is what the same tokens would cost at API list prices, not what a subscription charged."
  ].filter((x) => x != null).join("\n");
}

// ---------------------------------------------------------------- one real run

/** Runs one relay for real on a scratch copy of the task's project. */
async function realTask({ task, arm, repos, agents, spec }) {
  const { createGateway } = await import("../src/index.js");
  const { relay, readRelay } = await import("../src/relay.js");
  const src = join(repos, task.repo);
  if (!existsSync(src)) return { error: `no prepared clone of ${task.repo} in ${repos} (run bench/real-repos.mjs --preflight first)` };
  const dir = mkdtempSync(join(tmpdir(), `brief-ab-${task.id}-${arm}-`));
  cpSync(src, dir, { recursive: true });
  const gw = await createGateway({ stateDir: join(dir, ".clibaton") });
  try {
    const r = await relay(gw, { cwd: dir, goal: oneLine(task.goal), verify: spec.verify, on: agents, brief: arm, learn: false, worktree: false, info: () => {}, out: { write() {} } }).catch((e) => ({ status: "error", error: e.message }));
    if (r.error) return { error: r.error };
    const st = readRelay(gw);
    const run = (f) => spawnSync(process.execPath, [f], { cwd: dir, encoding: "utf8", timeout: 600000 }).status === 0;
    const check = join(BENCH, "checks", `${task.id}.js`), hidden = join(BENCH, "hidden", `${task.id}.cjs`);
    const passes = (!existsSync(check) || run(check)) && (!existsSync(hidden) || run(hidden));
    return { turns: st.turns.length, tokens: (st.spent?.input ?? 0) + (st.spent?.output ?? 0), apiUsd: st.spent?.apiUsd ?? 0, done: st.status === "done", correct: st.status === "done" && passes };
  } finally { await gw.close(); rmSync(dir, { recursive: true, force: true }); }
}

async function main(argv) {
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const agents = opt("--agents")?.split(",").map((x) => x.trim()).filter(Boolean);
  const repos = opt("--repos") && resolve(opt("--repos"));
  if (!agents?.length || !repos) { console.error("usage: node scripts/brief-ab.mjs --agents claude,codex --repos <dir> [--tasks id,id] [--runs 1] [--out file] [--seed 1]\nThis runs real agents on your subscriptions; there is no scripted mode (the unit test covers the arithmetic)."); return 2; }
  const bench = JSON.parse(readFileSync(join(BENCH, "tasks.json"), "utf8"));
  const want = opt("--tasks")?.split(",");
  const tasks = bench.tasks.filter((t) => !want || want.includes(t.id)).filter((t) => !bench.repos[t.repo]?.fromGoRoot && !bench.repos[t.repo]?.fromNodeGyp);
  const out = opt("--out") ?? join(BENCH, "results", `brief-ab-${new Date().toISOString().slice(0, 10)}.json`);
  const rows = await runAb({ tasks, runs: Number(opt("--runs") ?? 1), seed: Number(opt("--seed") ?? 1),
    runTask: ({ task, arm }) => realTask({ task, arm, repos, agents, spec: bench.repos[task.repo] }),
    onRow: (r) => { console.error(`${r.task} · brief ${r.arm}: ${r.error ? `error: ${r.error}` : `${r.correct ? "correct" : r.done ? "done, but a check fails" : "not done"} in ${r.turns} turn(s), $${r.apiUsd.toFixed(2)}`}`); writeFileSync(out, JSON.stringify({ evidence: "live", agents, rows }, null, 1)); } });
  const s = summarize(rows);
  writeFileSync(out, JSON.stringify({ evidence: "live", agents, rows, summary: s }, null, 1));
  console.log(renderReport(s));
  console.log(`\nWritten to ${out}.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });

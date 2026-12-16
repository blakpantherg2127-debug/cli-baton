#!/usr/bin/env node
// RelayBench: does a long task finish with no human input when agents hit their limits mid-work?
//
// Each task gets one goal (bench/relay-goals.json; the facts that lived only in the conversation
// are in it, so later agents must get them from the handoff) and `cli-baton relay` runs it:
//   single  agent A alone, no walls: can one agent finish unattended at all?
//   walled  A alone, hit by the same wall as in "relay", and nobody carries on: what you'd come
//           back to today (the run ends at the wall; its partial work is scored)
//   relay   A and B, each walled once at a random (seeded) point INSIDE its work: its process is
//           killed mid-turn when its time budget runs out, partial edits stay, and it is put at its
//           limit for 5 h. When both are walled the relay waits for the reset on a virtual clock.
// Score: the task's hidden tests after the relay ends (the agents only see the visible tests).
//
//   node bench/relay-bench.mjs [--tasks a,b] [--pair claude:codex] [--conditions single,relay] [--seed 1]
//   node bench/relay-bench.mjs --replay <file>     re-score a results file (no model calls)
//   node bench/relay-bench.mjs --report <files…>   write docs/bench/RELAY.md
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { loadTasks, prepareRepo, scoreHidden, replayOne, makeGateway } from "./run.mjs";
import { relay, readRelay } from "../src/relay.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const GOALS = JSON.parse(readFileSync(join(HERE, "relay-goals.json"), "utf8"));

/**
 * RelayBench tasks: the HandoffBench fixtures (goals in relay-goals.json) plus the longer tasks in
 * bench/relay-tasks/, which carry their goal and a reference solution.
 */
export function loadRelayTasks(filter) {
  const dir = join(HERE, "relay-tasks");
  const own = existsSync(dir) ? readdirSync(dir).filter((d) => existsSync(join(dir, d, "task.json"))).map((d) => ({ ...JSON.parse(readFileSync(join(dir, d, "task.json"), "utf8")), dir: join(dir, d) })) : [];
  for (const t of own) GOALS[t.id] = t.goal;
  return [...loadTasks().filter((t) => GOALS[t.id]), ...own].filter((t) => !filter || filter.includes(t.id));
}
const WALL_MS = 5 * 3600000;
// Each agent's wall lands at a random point inside the work: a fraction of the time agent A needed
// for the same task alone (its "single" run), so it always interrupts real work.
const WALL_FRACTION = [0.1, 0.7];
const DEFAULT_REF_S = 40;

/** Small seeded PRNG (mulberry32), so a run's wall points are reproducible. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hash = (s) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
const gitOut = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8", windowsHide: true }).stdout.trim();

export async function relayOne(task, pair, condition, { seed = 1, log = console.log, maxTurns = 8, refSeconds = DEFAULT_REF_S } = {}) {
  const repo = prepareRepo(task);
  const base = gitOut(repo, "rev-parse", "HEAD");
  const stateDir = mkdtempSync(join(tmpdir(), `relaybench-state-${task.id}-`));
  let offset = 0;
  const now = () => Date.now() + offset;
  const agents = condition === "relay" ? pair : [pair[0]];
  const gw = await makeGateway(stateDir, agents, { now });
  const r = rng(seed ^ hash(`${task.id}|${pair.join(":")}`));
  // Walls: each agent's time budget, spent across its turns; when it runs out mid-turn, the CLI is
  // stopped (the gateway's timeout, process tree killed) and the agent is put at its limit.
  const walls = condition !== "single" ? Object.fromEntries(agents.map((a) => [a, { budgetMs: Math.round((WALL_FRACTION[0] + r() * (WALL_FRACTION[1] - WALL_FRACTION[0])) * refSeconds * 1000), usedMs: 0, hit: false }])) : {};
  const setBudget = (id) => { const w = walls[id]; gw.config.targets[id].timeoutMs = w && !w.hit ? Math.max(5000, w.budgetMs - w.usedMs) : undefined; };
  for (const id of agents) setBudget(id);
  const events = [];
  gw.on("result", (e) => { const w = walls[e.target]; if (w && !w.hit) { w.usedMs += e.latencyMs ?? 0; setBudget(e.target); } });
  gw.on("error", (e) => {
    const w = walls[e.target];
    if (w && !w.hit && e.code === "TIMEOUT") {
      w.hit = true;
      gw.state.setCooldown([e.target], { until: now() + WALL_MS, cls: "quota", code: "QUOTA_LIMIT", reason: "SIMULATED wall (RelayBench)", provider: gw.config.targets[e.target].provider });
      setBudget(e.target);
      events.push({ wall: e.target, afterMs: w.budgetMs });
      log(`    ⛔ ${e.target} walled mid-turn after ${(w.budgetMs / 1000).toFixed(0)} s of work (simulated)`);
    }
  });
  let waitedMs = 0;
  const t0 = Date.now();
  try {
    const res = await relay(gw, {
      cwd: repo, goal: GOALS[task.id], verify: task.verify ?? "node --test", on: agents, maxTurns, maxHours: condition === "walled" ? 1 : 48, now,
      sleep: async (ms) => { offset += ms; waitedMs += ms; events.push({ waitedH: +(ms / 3600000).toFixed(2) }); },
      out: { write() {} }, info: (s) => { if (/── turn|✓|✗|■|Waiting|stopped/.test(s)) log(`    ${s.trim()}`); }
    });
    const h = scoreHidden(task, repo);
    gitOut(repo, "add", "-A");
    const diff = spawnSync("git", ["diff", "--cached", base, "--", ".", ":(exclude).clibaton"], { cwd: repo, encoding: "utf8", windowsHide: true }).stdout;
    const st = readRelay(gw);
    return {
      task: task.id, taskVersion: task.version ?? 1, pair: agents.join(":"), condition, seed, refSeconds, status: res.status,
      completed: h.fail === 0 && h.pass > 0, score: h.score, pass: h.pass, fail: h.fail, failed: h.failed,
      turns: st.turns.map((t) => ({ target: t.target, handoffFrom: t.handoffFrom, tests: t.tests ? `${t.tests.passed}/${t.tests.passed + t.tests.failed}` : null })),
      walls: Object.fromEntries(Object.entries(walls).map(([k, w]) => [k, { budgetS: Math.round(w.budgetMs / 1000), hit: w.hit }])),
      events, virtualWaitH: +(waitedMs / 3600000).toFixed(2), seconds: Math.round((Date.now() - t0) / 1000), diff
    };
  } finally {
    await gw.close();
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
}

export function summarizeRelay(runs) {
  const by = {};
  for (const r of runs) ((by[`${r.pair.replace(":", "→")} ${r.condition}`] ??= { condition: r.condition, runs: [] }).runs).push(r);
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, {
    condition: v.condition, runs: v.runs.length,
    completed: v.runs.filter((r) => r.completed).length,
    meanScore: +(v.runs.reduce((s, r) => s + r.score, 0) / v.runs.length).toFixed(3),
    wallsHit: v.runs.reduce((s, r) => s + Object.values(r.walls).filter((w) => w.hit).length, 0),
    handoffs: v.runs.reduce((s, r) => s + r.turns.filter((t) => t.handoffFrom).length, 0),
    resets: v.runs.reduce((s, r) => s + r.events.filter((e) => e.waitedH).length, 0)
  }]));
}

function report(files) {
  const runs = files.flatMap((f) => JSON.parse(readFileSync(f, "utf8")).runs);
  const s = summarizeRelay(runs);
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "–");
  const lines = [
    "# RelayBench results", "",
    `Generated from ${files.map((f) => `\`${basename(f)}\``).join(", ")}. Raw runs, with each run's final diff, are in \`packages/core/bench/relay-results/\`; \`node bench/relay-bench.mjs --replay <file>\` re-scores them with no model calls.`, "",
    "## The question", "",
    "Start a long coding task once and walk away. Agents hit their usage limits **in the middle of their work**. Does the task still get finished, with no human input?", "",
    "## Method", "",
    "- **Tasks:** the HandoffBench fixture repos, each given as **one goal** (`bench/relay-goals.json`). Requirements that used to exist only in the conversation are in the goal, so a later agent can only learn them from cli-baton's handoff. Hidden tests decide completion; the agents see only the visible tests.",
    "- **single:** agent A alone, no walls, through `cli-baton relay` (the same loop, checkpoints and verify command).",
    "- **walled:** agent A alone, hit by **the same wall** as in the relay run, and nobody carries on. This is what you'd come back to today: the run ends at the wall, and its partial work is scored.",
    `- **relay:** agents A and B. Each is walled once, at a random seeded point **inside the work**: ${WALL_FRACTION[0] * 100}–${WALL_FRACTION[1] * 100}% of the time A needed for the same task in its single run. Its CLI is stopped mid-turn (the process tree is killed, and partial edits stay), and it is put at its limit for 5 h. The relay hands off to the other agent. When both are walled, it waits for the earliest reset on a virtual clock (no real hours pass), then carries on.`,
    "", "## Results", "",
    "| setup | runs | finished unattended | mean hidden-test score | walls hit | handoffs | waits for a reset |", "| --- | --- | --- | --- | --- | --- | --- |",
    ...Object.entries(s).map(([k, v]) => `| ${k} | ${v.runs} | **${pct(v.completed, v.runs)}** (${v.completed}/${v.runs}) | ${(v.meanScore * 100).toFixed(0)}% | ${v.wallsHit} | ${v.handoffs} | ${v.resets} |`),
    "", "### Per run", "",
    "| task | setup | status | hidden tests | turns (agent ← handoff) | walls | virtual wait |", "| --- | --- | --- | --- | --- | --- | --- |",
    ...runs.map((r) => `| ${r.task} | ${r.pair.replace(":", "→")} ${r.condition} | ${r.status} | ${r.pass}/${r.pass + r.fail}${r.failed.length ? ` (failing: ${r.failed.slice(0, 2).join(", ")})` : ""} | ${r.turns.map((t) => `${t.target}${t.handoffFrom ? `←${t.handoffFrom}` : ""}`).join(", ")} | ${Object.entries(r.walls).map(([k, w]) => `${k} ${w.hit ? `at ${w.budgetS}s` : "not reached"}`).join("; ") || "–"} | ${r.virtualWaitH ? `${r.virtualWaitH} h` : "–"} |`),
    "", "## Limits (read before citing)", "",
    "- **Small n**, real subscription quota: a first signal, not a ranking.",
    "- **The walls are simulated**: a time budget stops the CLI mid-turn, and the 5 h limit is a cooldown. The process kill and the partial work are real. The vendor's own limit message isn't, so the gateway's limit parsing isn't exercised here. It's tested separately, and `watch` was checked on real logs.",
    "- **A first wall scheme was discarded:** walls at 15–45 s of working time landed after the code was already written in most runs (5 of 6 tasks finished even with nobody continuing), so they didn't test anything. Walls are now placed inside the time the agent needs for the task. Those first runs aren't counted; their single (no-wall) runs are kept as the timing reference.",
    "- **Task size:** the six HandoffBench fixtures are small (one agent finishes each in one turn). The two longer tasks in `bench/relay-tasks/` (an argument parser and a job queue, 8 and 7 interacting parts, each with a reference solution that CI proves passes the hidden tests) are bigger but still finish within one or two turns. So the walls land in the first turn, and the next agent continues from the goal plus the half-done repo. The conversation handoff after several turns is measured by HandoffBench, not here.",
    "- **The reset wait is virtual:** the relay's clock jumps ahead instead of waiting hours, which is the only part that differs from a real overnight run.",
    "- **Model versions:** Claude ran as the CLI's `haiku` alias, and Codex as the account's default model at the time.", ""
  ];
  const out = join(HERE, "..", "..", "..", "docs", "bench");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "RELAY.md"), lines.join("\n"));
  console.log(`wrote docs/bench/RELAY.md (${runs.length} runs)`);
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  if (args[0] === "--report") return report(args.slice(1));
  if (args[0] === "--replay") {
    const data = JSON.parse(readFileSync(args[1], "utf8"));
    const tasks = Object.fromEntries(loadRelayTasks().map((t) => [t.id, t]));
    let bad = 0;
    for (const run of data.runs) {
      const x = replayOne(tasks[run.task], run);
      if (!x.ok) bad++;
      console.log(`${x.ok ? "✓" : "✗"} ${run.task} ${run.pair} ${run.condition}: recorded ${run.score.toFixed(2)}${x.score != null ? `, replayed ${x.score.toFixed(2)}` : ""}${x.reason ? ` (${x.reason})` : ""}`);
    }
    process.exitCode = bad ? 1 : 0;
    return;
  }
  const tasks = loadRelayTasks(opt("--tasks")?.split(","));
  const pair = opt("--pair", "claude:codex").split(":");
  const conditions = opt("--conditions", "single,walled,relay").split(",");
  const seed = Number(opt("--seed", "1"));
  // Wall points are fractions of A's own single-run time: from this run, or from --ref <results>.
  const ref = {};
  for (const f of (opt("--ref") ?? "").split(",").filter(Boolean)) for (const x of JSON.parse(readFileSync(f, "utf8")).runs) if (x.condition === "single" && x.pair === pair[0]) ref[x.task] = x.seconds;
  const runs = [];
  for (const task of tasks) for (const c of conditions) {
    console.log(`▶ ${task.id} ${c === "relay" ? pair.join("→") : pair[0]} ${c}`);
    const r = await relayOne(task, pair, c, { seed, refSeconds: ref[task.id] ?? DEFAULT_REF_S });
    if (c === "single") ref[task.id] = r.seconds;
    console.log(`  ${r.completed ? "finished" : "not finished"}: hidden ${r.pass}/${r.pass + r.fail}, ${r.turns.length} turns, ${r.seconds}s${r.virtualWaitH ? `, waited ${r.virtualWaitH} h (virtual)` : ""}`);
    runs.push(r);
  }
  const out = { bench: "RelayBench", version: 1, date: new Date().toISOString(), node: process.versions.node, platform: process.platform, summary: summarizeRelay(runs), runs };
  const dir = join(HERE, "relay-results");
  mkdirSync(dir, { recursive: true });
  const file = opt("--out", join(dir, `${out.date.slice(0, 10)}-${pair.join("-")}.json`));
  writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out.summary, null, 1));
  console.log(`results: ${file}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].replace(/\//g, "\\").toLowerCase().replace(/^\\([a-z]):/, "$1:")) main().catch((e) => { console.error(e); process.exitCode = 2; });
else if (process.argv[1]?.endsWith("relay-bench.mjs")) main().catch((e) => { console.error(e); process.exitCode = 2; });

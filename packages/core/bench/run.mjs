#!/usr/bin/env node
// HandoffBench: does a coding task still get finished when the agent changes mid-task?
//
// For each task × model pair × condition, a fresh copy of the task's fixture repo is worked on by
// real agent CLIs through cli-baton (agent mode), and the task's hidden tests decide completion.
//   baseline  agent A does every turn
//   switch    agent A does the first `switchAfter` turns, then a (labelled, simulated) wall, and
//             agent B continues from cli-baton's handoff (plan, decisions, diff, failing tests)
//   control   same as switch, but B starts a fresh session with no handoff: what B can do from the
//             repo and "Continue the task." alone
// Every run records its final diff, so `--replay` can re-score it later with no model calls.
//
//   node bench/run.mjs [--tasks a,b] [--pairs claude:codex,codex:claude] [--conditions baseline,switch,control]
//   node bench/run.mjs --replay bench/results/<file>.json     re-score recorded diffs (CI)
//
// Edit permissions: targets opt in to file edits inside the throwaway copy only
// (Claude: --permission-mode acceptEdits; Codex: workspace-write sandbox). cli-baton itself never
// adds permission flags.
import { cpSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, copyFileSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { pathScrubber } from "../src/spec.js";
import { listCodexModels } from "../src/adapters/codex-app-server.js";
import { codexBin } from "../src/adapters/codex.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };

export function loadTasks(filter) {
  const dir = join(HERE, "tasks");
  return readdirSync(dir).filter((d) => existsSync(join(dir, d, "task.json"))).map((d) => ({ ...JSON.parse(readFileSync(join(dir, d, "task.json"), "utf8")), dir: join(dir, d) })).filter((t) => !filter || filter.includes(t.id));
}

const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8", windowsHide: true });

/** Fresh git repo from a task fixture; returns its path. */
export function prepareRepo(task) {
  const repo = mkdtempSync(join(tmpdir(), `bench-${task.id}-`));
  cpSync(join(task.dir, "fixture"), repo, { recursive: true });
  git(repo, "init", "-q"); git(repo, "add", "-A");
  git(repo, "-c", "user.name=bench", "-c", "user.email=bench@example.invalid", "commit", "-qm", "fixture");
  return repo;
}

/** Runs the hidden tests against a repo (copied in, then removed). */
export function scoreHidden(task, repo) {
  const hiddenDir = join(task.dir, "hidden");
  const copied = [];
  mkdirSync(join(repo, "test"), { recursive: true });
  for (const f of readdirSync(hiddenDir)) { const to = join(repo, "test", `zz-hidden-${f}`); copyFileSync(join(hiddenDir, f), to); copied.push(to); }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // One timezone everywhere: a task's hidden tests may check DST handling, which a UTC machine
  // (CI) can't reproduce. America/Chicago is where the runs were recorded.
  env.TZ = process.env.BENCH_TZ ?? "America/Chicago";
  // Only the hidden files run: tests the agents wrote themselves must not count toward completion.
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...copied.map((f) => join("test", basename(f)))], { cwd: repo, encoding: "utf8", env, windowsHide: true, timeout: 120000 });
  for (const f of copied) rmSync(f, { force: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const failedNames = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
  const pass = Number(out.match(/^# pass (\d+)/m)?.[1] ?? 0), fail = Number(out.match(/^# fail (\d+)/m)?.[1] ?? 0);
  return { pass, fail, score: pass + fail ? pass / (pass + fail) : 0, failed: failedNames };
}

/** The repo's whole change against the fixture commit, new files included. */
export function finalDiff(repo) {
  git(repo, "add", "-A");
  return git(repo, "diff", "--cached", "HEAD").stdout;
}

export async function makeGateway(stateDir, pair, { now, shared = false } = {}) {
  const codexModel = process.env.BENCH_CODEX_MODEL ?? (!pair.includes("codex") ? undefined : (await listCodexModels({ bin: codexBin(process.env), env: process.env }).catch(() => []))[0]?.id);
  const targets = {
    claude: { adapter: "claude", model: process.env.BENCH_CLAUDE_MODEL ?? "haiku", provider: "anthropic" },
    codex: { adapter: "codex", model: codexModel, provider: "openai", ...(process.env.BENCH_CODEX_ARGS ? { extraArgs: JSON.parse(process.env.BENCH_CODEX_ARGS) } : {}) },
    // The task repo is a throwaway copy the runner just made, so trusting it for the run is safe.
    gemini: { adapter: "gemini-cli", model: process.env.BENCH_GEMINI_MODEL ?? "gemini-3.5-flash", provider: "google", allowApiKey: true, extraArgs: ["--skip-trust"] },
    // Antigravity over ACP: the account's default model unless BENCH_AGY_MODEL is set.
    agy: { adapter: "agy", driver: "acp", provider: "antigravity", ...(process.env.BENCH_AGY_MODEL ? { model: process.env.BENCH_AGY_MODEL } : {}) }
  };
  const [a, b] = pair;
  // shared: cooldowns live in cli-baton's machine-wide state (as for any user), so a limit hit here is
  // respected by later runs and other processes until the real reset.
  return createGateway({ config: { targets, aliases: { A: [a], ...(b ? { B: [b], AB: [a, b] } : {}) } }, stateDir, ...(shared ? {} : { sharedStateDir: false }), ...(now ? { now } : {}) });
}

export async function runOne(task, pair, condition, { log = console.log } = {}) {
  const repo = prepareRepo(task);
  // cli-baton's own state lives OUTSIDE the repo: agents must not be able to read transcripts
  // from disk (that would leak the conversation into the no-context control).
  const stateDir = mkdtempSync(join(tmpdir(), `bench-state-${task.id}-`));
  const gw = await makeGateway(stateDir, pair);
  const [a, b] = pair;
  const turns = [];
  const t0 = Date.now();
  const opts = (sessionId) => ({ sessionId, mode: "agent", allowEdits: true, cwd: repo, verify: task.verify, timeoutMs: 600000 });
  const say = async (model, prompt, sessionId) => {
    const s = Date.now();
    try {
      const r = await gw.run(model, prompt, opts(sessionId));
      turns.push({ target: r.target, handoff: r.handoff ? { from: r.handoff.from, tokens: r.handoff.tokens } : null, seconds: Math.round((Date.now() - s) / 1000), tokens: r.usage });
    } catch (e) {
      // Every target's own reason: the first is often just the simulated wall of the agent we left.
      const why = (e.attempts ?? []).map((a) => `${a.target}: ${a.code ?? a.state ?? a.cls} ${String(a.reason ?? "").slice(0, 300)}`);
      turns.push({ target: model, error: e.code, attempts: why, seconds: Math.round((Date.now() - s) / 1000) });
      log(`    ✗ ${model}: ${e.code}${why.length ? why.map((w) => `\n      ${w}`).join("") : ` ${e.message.slice(0, 300)}`}`);
    }
  };
  try {
    const first = task.turns.slice(0, task.switchAfter), rest = task.turns.slice(task.switchAfter);
    if (condition === "baseline") {
      for (const p of task.turns) await say("A", p, "s");
    } else {
      for (const p of first) await say("AB", p, "s");
      gw.state.setCooldown([a], { until: Date.now() + 5 * 3600000, cls: "quota", code: "QUOTA_LIMIT", reason: "SIMULATED wall for HandoffBench", provider: gw.config.targets[a].provider });
      const sid = condition === "switch" ? "s" : "fresh";
      for (const p of rest) await say(condition === "switch" ? "AB" : "B", p, sid);
    }
    let h = scoreHidden(task, repo);
    const who = condition === "baseline" ? "A" : condition === "switch" ? "AB" : "B";
    for (let i = 0; i < (task.continueTurns ?? 0) && h.fail > 0; i++) { await say(who, "Continue.", condition === "control" ? "fresh" : "s"); h = scoreHidden(task, repo); }
    const diff = finalDiff(repo);
    if (/^diff --git a\/\.clibaton/m.test(diff)) throw new Error("bench state leaked into the task repo; refusing to record this run");
    // The redacted session (cli-baton/session/1) for each conversation, so a surprising score can be
    // diagnosed later: what each agent was told, what it answered, and what the handoff held.
    const scrub = pathScrubber([[repo, "<repo>"], [stateDir, "<state>"]]);
    const sessions = Object.fromEntries(["s", "fresh"].filter((id) => { try { return gw.sessions.records(id).length > 0; } catch { return false; } }).map((id) => [id, scrub(gw.sessions.export(id, { stripPaths: true }))]));
    return { task: task.id, taskVersion: task.version ?? 1, pair: `${a}:${b}`, condition, score: h.score, pass: h.pass, fail: h.fail, failed: h.failed, turns, seconds: Math.round((Date.now() - t0) / 1000), diff, sessions };
  } finally { await gw.close(); rmSync(repo, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true }); }
}

/** Applies a recorded diff to a fresh fixture copy and re-scores it (no model calls). */
export function replayOne(task, run) {
  const repo = prepareRepo(task);
  try {
    if (run.diff.trim()) {
      const patch = join(repo, ".bench.patch");
      writeFileSync(patch, run.diff);
      const r = git(repo, "apply", "--whitespace=nowarn", ".bench.patch");
      rmSync(patch, { force: true });
      if (r.status !== 0) return { ok: false, reason: `patch failed: ${r.stderr.slice(0, 200)}` };
    }
    const h = scoreHidden(task, repo);
    return { ok: Math.abs(h.score - run.score) < 1e-9, score: h.score, recorded: run.score };
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

export function summarize(runs) {
  const by = {};
  for (const r of runs) ((by[r.pair] ??= {})[r.condition] ??= []).push(r.score);
  const mean = (xs) => (xs?.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  return Object.fromEntries(Object.entries(by).map(([pair, c]) => {
    const baseline = mean(c.baseline), sw = mean(c.switch), control = mean(c.control);
    return [pair, { baseline, switch: sw, control, retention: baseline ? sw / baseline : null, n: c.switch?.length ?? 0 }];
  }));
}

async function main() {
  if (opt("--rescore")) {
    // Re-scores recorded diffs with the current scorer and rewrites the file (no model calls).
    const file = opt("--rescore"), data = JSON.parse(readFileSync(file, "utf8")), tasks = loadTasks();
    for (const run of data.runs) {
      const task = tasks.find((t) => t.id === run.task), repo = prepareRepo(task);
      try {
        if (run.diff.trim()) { writeFileSync(join(repo, ".bench.patch"), run.diff); git(repo, "apply", "--whitespace=nowarn", ".bench.patch"); rmSync(join(repo, ".bench.patch")); }
        Object.assign(run, (({ pass, fail, score, failed }) => ({ pass, fail, score, failed }))(scoreHidden(task, repo)));
      } finally { rmSync(repo, { recursive: true, force: true }); }
      console.log(`${run.task} ${run.pair} ${run.condition}: ${run.pass}/${run.pass + run.fail}`);
    }
    data.summary = summarize(data.runs);
    writeFileSync(file, JSON.stringify(data, null, 1));
    return;
  }
  if (opt("--replay")) {
    const data = JSON.parse(readFileSync(opt("--replay"), "utf8"));
    const tasks = loadTasks();
    let bad = 0;
    for (const run of data.runs) {
      const task = tasks.find((t) => t.id === run.task);
      const r = task ? replayOne(task, run) : { ok: false, reason: "task missing" };
      if (!r.ok) bad++;
      console.log(`${r.ok ? "✓" : "✗"} ${run.task} ${run.pair} ${run.condition}: recorded ${run.score.toFixed(2)}${r.score != null ? `, replayed ${r.score.toFixed(2)}` : ""}${r.reason ? ` (${r.reason})` : ""}`);
    }
    process.exitCode = bad ? 1 : 0;
    return;
  }
  const tasks = loadTasks(opt("--tasks")?.split(","));
  const pairs = (opt("--pairs", "claude:codex")).split(",").map((p) => p.split(":"));
  const conditions = (opt("--conditions", "baseline,switch,control")).split(",");
  const runs = [];
  for (const task of tasks) for (const pair of pairs) for (const c of conditions) {
    console.log(`▶ ${task.id} ${pair.join("→")} ${c}`);
    const r = await runOne(task, pair, c);
    console.log(`  score ${r.score.toFixed(2)} (${r.pass}/${r.pass + r.fail}) in ${r.seconds}s over ${r.turns.length} turns${r.failed.length ? `; failing: ${r.failed.join(", ")}` : ""}`);
    runs.push(r);
  }
  const out = { bench: "HandoffBench", version: 1, date: new Date().toISOString(), node: process.versions.node, platform: process.platform, summary: summarize(runs), runs };
  const dir = join(HERE, "results");
  mkdirSync(dir, { recursive: true });
  const file = opt("--out", join(dir, `${out.date.slice(0, 10)}.json`));
  writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out.summary, null, 1));
  console.log(`results: ${file}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1].replace(/\//g, "\\").replace(/^\\([A-Za-z]):/, "$1:")) main().catch((e) => { console.error(e); process.exitCode = 2; });
else if (process.argv[1]?.endsWith("run.mjs")) main().catch((e) => { console.error(e); process.exitCode = 2; });

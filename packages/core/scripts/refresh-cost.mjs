#!/usr/bin/env node
// What one refresh of the open app costs on a busy computer: how many files it reads (and how much), how many
// processes it starts, how long it takes, and the longest time it holds up other requests. A busy computer is
// made in a temp folder: Claude Code and Codex sessions, projects in git, and finished tasks.
//   node scripts/refresh-cost.mjs                  300 sessions, 40 projects, 30 finished tasks
//   node scripts/refresh-cost.mjs 30 6 6           smaller
// The numbers are for the app's two asks: /dashboard.json (the page open, every 15 seconds) and /tray.json
// (the icon by the clock, every 45 seconds, also while the page is hidden). Each is asked three times; the
// second and third show what a refresh costs when nothing changed.
import { mkdirSync, mkdtempSync, writeFileSync, utimesSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { syncBuiltinESMExports } from "node:module";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import fs from "node:fs";
import fsp from "node:fs/promises";
import cp from "node:child_process";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, stdio: "pipe" });

/** A busy computer in `root`: { home, env, cwds }. */
export function busyMachine(root, { sessions = 300, projects = 40, finished = 30, now = Date.now() } = {}) {
  const home = join(root, "home"), ts = (ms) => new Date(ms).toISOString();
  mkdirSync(home, { recursive: true });
  const cwds = [];
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  for (let p = 0; p < projects; p++) {
    const dir = join(root, `project-${p}`);
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env: gitEnv });
    writeFileSync(join(dir, "app.js"), `console.log(${p});\n`);
    execFileSync("git", ["add", "-A"], { cwd: dir, env: gitEnv }); execFileSync("git", ["commit", "-qm", "start"], { cwd: dir, env: gitEnv });
    cwds.push(dir);
  }
  // Finished tasks, spread over the projects: each on a branch of its own, half of them not merged yet.
  for (let i = 0; i < finished; i++) {
    const dir = cwds[i % projects], branch = `baton/relay-${i}`, id = `r${i}`;
    execFileSync("git", ["branch", branch], { cwd: dir, env: gitEnv });
    if (i % 2) { execFileSync("git", ["switch", "-q", branch], { cwd: dir, env: gitEnv }); writeFileSync(join(dir, `f${i}.js`), "1\n"); execFileSync("git", ["add", "-A"], { cwd: dir, env: gitEnv }); execFileSync("git", ["commit", "-qm", `f${i}`], { cwd: dir, env: gitEnv }); execFileSync("git", ["switch", "-q", "main"], { cwd: dir, env: gitEnv }); }
    mkdirSync(join(dir, ".clibaton", "relays"), { recursive: true });
    const st = { version: 1, id, repo: dir, goal: `Task ${i}`, branch, into: "main", status: "done", startedAt: now - 3600000 - i * 60000, endedAt: now - 1800000 - i * 60000,
      merge: { into: "main", clean: true, conflicts: [] }, verification: { ok: true, full: true, problems: [], checks: [{ command: "npm test", exitCode: 0 }] },
      turns: Array.from({ length: 4 }, (_, n) => ({ n: n + 1, target: n % 2 ? "codex" : "claude", at: now - 3000000 + n * 60000, usage: { input: 1000, output: 200 }, tests: { passed: 10, failed: 0 } })) };
    writeFileSync(join(dir, ".clibaton", "relays", `${id}.json`), JSON.stringify(st));
  }
  // Sessions: half Claude Code, half Codex, written to in the last day, about 20 KB each; a few stopped at a limit.
  const resets = Math.round((now + 3 * 3600000) / 1000), filler = "x".repeat(200);
  for (let s = 0; s < sessions; s++) {
    const cwd = cwds[s % projects], at = now - (s + 1) * 4 * 60000, stopped = s % 50 === 0;
    const lines = Array.from({ length: 80 }, (_, n) => n === 0 ? null : JSON.stringify({ type: "assistant", timestamp: ts(at - (80 - n) * 1000), cwd, sessionId: `s${s}`, message: { content: [{ type: "text", text: filler }] } })).filter(Boolean);
    if (s % 2 === 0) {
      const dir = join(home, ".claude", "projects", `p${s % projects}`);
      mkdirSync(dir, { recursive: true });
      const all = [JSON.stringify({ type: "user", timestamp: ts(at - 90000), cwd, sessionId: `s${s}`, message: { role: "user", content: `Do task ${s}.` } }), ...lines];
      if (stopped) all.push(JSON.stringify({ type: "assistant", timestamp: ts(at), cwd, sessionId: `s${s}`, error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: resets }, message: { content: [{ type: "text", text: "Claude usage limit reached" }] } }));
      const f = join(dir, `s${s}.jsonl`);
      writeFileSync(f, all.join("\n") + "\n"); utimesSync(f, at / 1000, at / 1000);
    } else {
      const d = new Date(at), dir = join(home, ".codex", "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
      mkdirSync(dir, { recursive: true });
      const all = [JSON.stringify({ timestamp: ts(at - 90000), type: "session_meta", payload: { id: `s${s}`, cwd } }), JSON.stringify({ timestamp: ts(at - 89000), type: "event_msg", payload: { type: "user_message", message: `Do task ${s}.` } }),
        ...lines.map((l) => JSON.stringify({ timestamp: ts(at - 1000), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: filler }] } }))];
      if (stopped) all.push(JSON.stringify({ timestamp: ts(at), type: "event_msg", payload: { type: "token_count", rate_limits: { primary: { used_percent: 100, window_minutes: 300, resets_at: resets } } } }));
      const f = join(dir, `rollout-${d.toISOString().slice(0, 19).replace(/:/g, "-")}-s${s}.jsonl`);
      writeFileSync(f, all.join("\n") + "\n"); utimesSync(f, at / 1000, at / 1000);
    }
  }
  // Settings, and the relay events of the last days.
  mkdirSync(join(root, "config"), { recursive: true }); mkdirSync(join(root, "shared"), { recursive: true });
  writeFileSync(join(root, "config", "settings.json"), JSON.stringify({ takeover: "on", permissions: "auto" }));
  writeFileSync(join(root, "shared", "events.jsonl"), Array.from({ length: 600 }, (_, i) => JSON.stringify({ id: `e${i}`, at: now - (600 - i) * 60000, kind: i % 3 ? "turn" : "done", project: `project-${i % projects}`, relay: `r${i % finished}`, text: `Step ${i} of the task.` })).join("\n") + "\n");
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), CLI_BATON_STATE_DIR: join(root, "shared"), CLI_BATON_CONFIG_DIR: join(root, "config"), CLI_BATON_NO_TIP: "1" };
  return { home, env, cwds };
}

/** Counts what `fn` reads and starts, and the longest time it holds up other work. */
export async function cost(fn) {
  const c = { reads: 0, bytes: 0, opens: 0, lists: 0, stats: 0, processes: 0, started: [] };
  const keep = { readFileSync: fs.readFileSync, readSync: fs.readSync, openSync: fs.openSync, readdirSync: fs.readdirSync, statSync: fs.statSync, readFile: fsp.readFile, spawn: cp.spawn, execFile: cp.execFile, execFileSync: cp.execFileSync, spawnSync: cp.spawnSync };
  fs.readFileSync = function (...a) { const r = keep.readFileSync.apply(this, a); c.reads++; c.bytes += r?.length ?? 0; return r; };
  fs.readSync = function (...a) { const n = keep.readSync.apply(this, a); c.bytes += n; return n; };
  fs.openSync = function (...a) { c.opens++; return keep.openSync.apply(this, a); };
  fs.readdirSync = function (...a) { c.lists++; return keep.readdirSync.apply(this, a); };
  fs.statSync = function (...a) { c.stats++; return keep.statSync.apply(this, a); };
  fsp.readFile = async function (...a) { const r = await keep.readFile.apply(this, a); c.reads++; c.bytes += r?.length ?? 0; return r; };
  const proc = (name) => function (cmd, args, ...rest) { c.processes++; c.started.push([cmd, ...(Array.isArray(args) ? args : [])].map(String).join(" ").slice(0, 80)); return keep[name].call(this, cmd, args, ...rest); };
  for (const n of ["spawn", "execFile", "execFileSync", "spawnSync"]) cp[n] = proc(n);
  syncBuiltinESMExports();
  const h = monitorEventLoopDelay({ resolution: 1 }); h.enable();
  const t = performance.now();
  try { await fn(); } finally {
    c.ms = Math.round(performance.now() - t);
    h.disable(); c.heldMs = Math.round(h.max / 1e6);
    Object.assign(fs, { readFileSync: keep.readFileSync, readSync: keep.readSync, openSync: keep.openSync, readdirSync: keep.readdirSync, statSync: keep.statSync });
    fsp.readFile = keep.readFile;
    for (const n of ["spawn", "execFile", "execFileSync", "spawnSync"]) cp[n] = keep[n];
    syncBuiltinESMExports();
  }
  return c;
}

/** Starts the dashboard on a busy computer and measures each ask three times. */
export async function measure({ sessions, projects, finished, times = 3 } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "refresh-cost-")));
  const m = busyMachine(root, { sessions, projects, finished });
  Object.assign(process.env, m.env);
  const { createGateway } = await import("../src/index.js");
  const { serveDashboard } = await import("../src/dashboard.js");
  const fake = fileURLToPath(new URL("../src/testing/fake-cli.mjs", import.meta.url));
  const gw = await createGateway({ detect: false, stateDir: join(root, "shared"), env: { ...m.env, CLAUDE_BIN: fake, CODEX_JS: fake },
    config: { targets: { "claude-sonnet": { adapter: "claude", model: "sonnet" }, codex: { adapter: "codex" } } } });
  const token = "refresh-cost-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => m.cwds, alive: () => false });
  const ask = async (path) => { const r = await fetch(s.url + path, { headers: { authorization: `Bearer ${token}` } }); await r.text(); };
  const out = {};
  try {
    for (const path of ["/dashboard.json", "/tray.json"]) {
      out[path] = [];
      for (let i = 0; i < times; i++) { out[path].push(await cost(() => ask(path))); await new Promise((ok) => setTimeout(ok, 200)); }
    }
  } finally { await s.close(); await gw.close?.(); }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const [sessions = 300, projects = 40, finished = 30] = process.argv.slice(2).map(Number);
  const out = await measure({ sessions, projects, finished });
  console.log(`A busy computer: ${sessions} sessions, ${projects} projects, ${finished} finished tasks.`);
  for (const [path, runs] of Object.entries(out)) runs.forEach((c, i) => console.log(`${path} #${i + 1}: ${c.ms} ms, held others up to ${c.heldMs} ms; read ${c.reads} files whole + ${c.opens} opened (${Math.round(c.bytes / 1024)} KB), ${c.lists} folders listed, ${c.stats} stats; ${c.processes} processes${c.processes ? ` (${[...new Set(c.started.map((x) => x.split(" ").slice(0, 3).join(" ")))].slice(0, 6).join("; ")})` : ""}`));
  process.exit(0);
}

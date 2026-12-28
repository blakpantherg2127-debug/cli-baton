// D-256: `pause` stops every relay with its work saved and starts none until `resume`. Found for real: a user
// who wanted to play a game ended cli-baton in Task Manager, twice; the relay looked crashed, and the next
// login would have started it again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { runQueue, readQueue } from "../src/relay-queue.js";
import { interruptedRelays, registerRelay, supervise } from "../src/supervise.js";
import { pause, unpause, pausedSince, onPause } from "../src/pause.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (n) => mkdtempSync(join(tmpdir(), n));
function repo() {
  const dir = tmp("pause-"), git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nconsole.log('# pass ' + Math.min(n, 2) + '\\n# fail ' + Math.max(0, 2 - n)); if (n < 2) process.exit(1);\n");
  git("add", "-A"); git("commit", "-q", "-m", "init");
  return dir;
}
const step = (cwd) => { const f = join(cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}step\n`); };

test("a pause is seen by whoever watches for it, lasts until it is lifted, and keeps its first time", async () => {
  const d = tmp("pause-dir-");
  assert.equal(pausedSince(d), null);
  let seen = 0;
  const w = onPause(d, () => { seen++; }, { everyMs: 20 });
  const at = pause(d);
  assert.equal(pause(d), at, "pausing twice changes nothing");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(seen, 1);
  assert.equal(pausedSince(d), at);
  assert.equal(unpause(d), true);
  assert.equal(pausedSince(d), null);
  assert.equal(unpause(d), false);
  w.close();
});

test("a relay stopped by a pause keeps its work, is not resumed at login, and goes on after `resume`", async () => {
  const dir = repo(), shared = tmp("pause-shared-"), ac = new AbortController();
  let first = true;
  const slow = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
    async invoke(req) { step(req.cwd); if (first) { first = false; ac.abort(); } return { text: "ok" }; } };
  const gw = await createGateway({ adapters: [slow], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  const o = { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, verify: "node check.js", on: ["aa"], cwd: dir };
  try {
    registerRelay(shared, dir);
    const r = await relay(gw, { ...o, goal: "Write two steps.", signal: ac.signal, pausedAll: () => true });
    assert.equal(r.status, "paused");
    assert.equal(readRelay(gw).pausedAll, true);
    const at = (cwd) => readRelay({ stateDir: join(cwd, ".clibaton") });
    assert.deepEqual(interruptedRelays(shared, at), [], "a login doesn't start it");
    const found = interruptedRelays(shared, at, undefined, { paused: true });
    assert.deepEqual(found.map((x) => x.args), [["--resume", "--id", found[0].branch]], "a relay in your checkout goes by its branch (D-297)");
    assert.equal((await relay(gw, { ...o, resume: true })).status, "done");
    assert.equal(readRelay(gw).pausedAll, undefined);
    assert.deepEqual(interruptedRelays(shared, at, undefined, { paused: true }), []);
  } finally { await gw.close(); }
});

test("a relay you paused yourself with Ctrl-C is not started by `resume`", () => {
  const shared = tmp("pause-shared-"), cwd = tmp("pause-own-");
  registerRelay(shared, cwd);
  assert.deepEqual(interruptedRelays(shared, () => ({ status: "paused", startedAt: Date.now() }), undefined, { paused: true }), []);
});

test("a queue stopped by a pause is marked, so `resume` starts it again", async () => {
  const dir = tmp("pause-queue-"), gw = { stateDir: dir }, ac = new AbortController();
  await runQueue(gw, { cwd: dir, tasks: [{ id: "t1", goal: "x", verify: "true" }], info: () => {}, signal: ac.signal, pausedAll: () => true, relay: async () => { ac.abort(); return { status: "paused" }; } });
  assert.equal(readQueue(gw).status, "paused");
  assert.equal(readQueue(gw).pausedAll, true);
});

test("a relay whose process dies during a pause isn't restarted", async () => {
  let st = { status: "running", turns: [], branch: "b" }, starts = 0;
  const r = await supervise({ args: [], resumeArgs: [], readState: () => st, writeState: (s) => { st = s; }, start: async () => { starts++; return { code: 1, signal: null }; }, sleep: async () => {}, info: () => {}, paused: () => true });
  assert.equal(starts, 1);
  assert.equal(r.status, "paused");
  assert.equal(st.pausedAll, true);
});

test("the commands: pause says so everywhere, a new relay is refused, and resume lifts it", () => {
  const h = tmp("pause-home-"), dir = repo();
  mkdirSync(join(h, "shared"));
  const env = { ...process.env, HOME: h, USERPROFILE: h, APPDATA: join(h, "a"), LOCALAPPDATA: join(h, "l"), XDG_CONFIG_HOME: join(h, "c"), XDG_STATE_HOME: join(h, "s"), CLI_BATON_STATE_DIR: join(h, "shared"), CLAUDE_CONFIG_DIR: join(h, ".claude"), CODEX_HOME: join(h, ".codex"), CLI_BATON_NO_TIP: "1", CLIBATON_NO_SERVICE_START: "1" };
  const cli = (...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { cwd: dir, env, encoding: "utf8", timeout: 60000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const p = cli("pause");
  assert.equal(p.status, 0, p.out);
  assert.match(p.out, /cli-baton is paused.*\n.*cli-baton resume/s);
  assert.match(cli("watch", "--status").out, /paused since/);
  const r = cli("relay", "Write two steps.", "--verify", "node check.js");
  assert.equal(r.status, 5, r.out);
  assert.match(r.out, /cli-baton is paused.*cli-baton resume/s);
  assert.equal(existsSync(join(dir, ".clibaton", "relay.json")), false, "nothing was started");
  assert.match(cli("resume").out, /no longer paused/);
  assert.doesNotMatch(cli("watch", "--status").out, /paused since/);
  assert.match(cli("resume").out, /wasn't paused/);
});

test("for real: `pause` stops a relay and its agent in the middle of a turn, and `resume` finishes the task", { timeout: 110000 }, async () => {
  const h = tmp("pause-real-"), dir = repo(), shared = join(h, "shared"), pids = join(h, "agents.txt"), none = join(h, "no-such-agent");
  // Its first turn does half of the work and then never ends, as a long turn would.
  const fake = join(h, "codex.mjs");
  writeFileSync(fake, `import { appendFileSync, existsSync } from "node:fs";
const a = process.argv.slice(2), log = ${JSON.stringify(pids)};
if (a[0] !== "exec" || a.includes("--help")) { console.log(a.includes("--version") ? "codex-cli 0.150.0" : "Usage: codex exec [--json] [-m model] [--sandbox mode] [--skip-git-repo-check] [-o file] resume login"); process.exit(0); }
const first = !existsSync(log);
appendFileSync("steps.txt", "step\\n");
appendFileSync(log, process.pid + "\\n");
if (first) setInterval(() => {}, 1000);
else for (const e of [{ type: "thread.started", thread_id: "t1" }, { type: "item.completed", item: { type: "agent_message", text: "Did the second step." } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }]) console.log(JSON.stringify(e));
`);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_API_KEY$|^OPENAI_|^ANTHROPIC_/.test(k))), HOME: h, USERPROFILE: h, APPDATA: join(h, "a"), LOCALAPPDATA: join(h, "l"), XDG_CONFIG_HOME: join(h, "c"), XDG_STATE_HOME: join(h, "s"), CLI_BATON_STATE_DIR: shared, CODEX_HOME: join(h, ".codex"), CLAUDE_CONFIG_DIR: join(h, ".claude"),
    CLAUDE_BIN: none, GEMINI_CLI_BIN: none, AGY_BIN: none, OPENCODE_BIN: none, PI_BIN: none, CODEX_BIN: fake, CLI_BATON_NO_TIP: "1", CLIBATON_NO_SERVICE_START: "1" };
  mkdirSync(join(h, ".codex")); writeFileSync(join(h, ".codex", "auth.json"), JSON.stringify({ tokens: { access_token: "not-real" } }));
  const until = async (f, ms = 40000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 150)); } return f(); };
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const st = () => readRelay({ stateDir: join(dir, ".clibaton") });
  const cli = (...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { cwd: dir, env, encoding: "utf8", timeout: 60000 }); return `${r.stdout}${r.stderr}`; };
  let out = "";
  const child = spawn(process.execPath, [CLI, "relay", "Write two steps.", "--in-place", "--supervise", "--verify", "node check.js", "--no-verify-requirements", "--no-brief", "--setup", "none"], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { out += d; });
  const ended = new Promise((r) => child.on("exit", r));
  try {
    assert.ok(await until(() => existsSync(pids)), `the agent started: ${out}`);
    const agent = Number(readFileSync(pids, "utf8").trim());
    const said = cli("pause");
    assert.match(said, /Stopping a relay[\s\S]*What it was doing is saved/, said + out);
    assert.equal(await ended, 5, out);
    assert.ok(await until(() => !alive(agent), 5000), "the agent is gone too");
    assert.equal(st().status, "paused", out);
    assert.match(readFileSync(join(dir, "steps.txt"), "utf8"), /^step\r?\n$/, "its half-done work is still there");
    assert.match(cli("relay", "--resume-all"), /is paused/);
    assert.match(cli("resume"), /no longer paused[\s\S]*resumed the relay/);
    assert.ok(await until(() => st().status === "done"), `${JSON.stringify(st())}\n${readFileSync(join(dir, ".clibaton", "relay.log"), "utf8")}`);
    assert.equal(st().crashes ?? 0, 0, "a pause isn't counted as a crash");
  } finally { cli("pause"); if (child.exitCode == null) child.kill(); for (const p of existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n") : []) if (alive(Number(p))) process.kill(Number(p)); }
});

test("status and doctor say it is paused, and since when: 'ready' alone looked like it would work (D-287)", async () => {
  const state = tmp("pause-said-"), dir = tmp("pause-said-dir-");
  const say = (...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { cwd: dir, encoding: "utf8", timeout: 60000, windowsHide: true, env: { ...process.env, CLI_BATON_STATE_DIR: state, CLI_BATON_NO_TIP: "1" } }); return r.stdout + r.stderr; };
  for (const cmd of ["status", "doctor"]) assert.doesNotMatch(say(cmd), /is paused/, cmd);
  pause(state);
  for (const cmd of ["status", "doctor"]) assert.match(say(cmd), /cli-baton is paused since .+: it starts nothing until `cli-baton resume`/, cmd);
});

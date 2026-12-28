// Unattended reliability: a relay survives its own process being killed mid-edit, keeps its limits
// across restarts, and stops when agents go in circles. The crash drills kill real processes with
// SIGKILL; nothing here mocks the relay itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { relay, readRelay, writeRelay, findCycle, overBudget } from "../src/relay.js";
import { supervise, resumeArgsFor, registerRelay, interruptedRelays, takeRelayLock } from "../src/supervise.js";

const CHILD = fileURLToPath(new URL("./fakes/relay-child.mjs", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "reliab-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const l = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean);\nconst n = l.filter((x) => !x.startsWith('partial')).length;\nif (n >= 3 && l.length === n) { console.log('# pass 1\\n# fail 0'); } else { console.log('not ok 1 - needs 3 clean steps, has ' + n + '\\n# pass 0\\n# fail 1'); process.exit(1); }\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** Runs one relay process; resolves with how it ended. */
function child(dir, marker, extra = [], env = {}) {
  return new Promise((res) => {
    const p = spawn(process.execPath, [CHILD, dir, marker, ...extra], { cwd: dir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("exit", (code, signal) => res({ code, signal, out }));
  });
}

test("crash drill: the agent a killed relay left running is stopped before --resume goes on (D-311)", { skip: process.platform === "win32" && "agents aren't spawned in a group of their own on Windows" }, async () => {
  const dir = repo(), marker = mkdtempSync(join(tmpdir(), "marker-"));
  const first = await child(dir, marker, [], { LEAVE_AGENT: "4000" });
  assert.ok(first.signal === "SIGKILL" || first.code !== 0, "the relay's process was killed mid-turn");
  const agentPid = Number(readFileSync(join(marker, "agent.pid"), "utf8"));
  assert.ok(isAlive(agentPid), "its agent is still at work after the relay died");
  const second = await child(dir, marker, ["--resume"]);
  assert.equal(second.code, 0, second.out);
  const stopped = !isAlive(agentPid);
  if (!stopped) try { process.kill(agentPid, "SIGKILL"); } catch { /* gone */ }
  assert.ok(stopped, "the left-over agent was stopped, so two don't edit the project at once");
  await new Promise((r) => setTimeout(r, 4500));
  assert.doesNotMatch(readFileSync(join(dir, "steps.txt"), "utf8"), /late/, "the left-over agent never edited the project behind the resumed relay");
});

test("crash drill: SIGKILL mid-edit, then --resume commits the unfinished edit and finishes", async () => {
  const dir = repo(), marker = mkdtempSync(join(tmpdir(), "marker-"));
  const first = await child(dir, marker);
  assert.ok(first.signal === "SIGKILL" || first.code !== 0, "the relay's process was killed mid-turn"); // Windows reports a kill as an exit code
  let st = readRelay({ stateDir: join(dir, ".clibaton") });
  assert.equal(st.status, "running", "a killed relay is still marked running");
  assert.deepEqual({ n: st.inFlight.n, target: st.inFlight.target }, { n: 2, target: "aa" }, "the turn in flight was recorded before the agent edited");
  assert.match(git(dir, "status", "--porcelain"), /steps\.txt/, "the agent's half-done edit is on disk, uncommitted");

  const second = await child(dir, marker, ["--resume"]);
  assert.equal(second.code, 0, second.out);
  st = readRelay({ stateDir: join(dir, ".clibaton") });
  assert.equal(st.status, "done");
  assert.equal(st.inFlight, undefined);
  assert.equal(st.recoveries.length, 1);
  assert.match(st.summary, /across 2 agents, with 1 turn cut off/);
  const log = git(dir, "log", "--format=%s", "main..HEAD").split("\n").reverse();
  assert.match(log[1], /recovered work from turn 2 \(aa\)/, "the unfinished edit became its own checkpoint");
  assert.match(git(dir, "show", "--format=", log.length > 1 ? "HEAD~2" : "HEAD", "--", "steps.txt"), /partial aa edit/, "nothing the agent wrote was lost");
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(st.crashes, 0, "a completed turn resets the crash count");
});

test("crash drill: --supervise restarts a killed relay by itself, with no one there", async () => {
  const dir = repo(), marker = mkdtempSync(join(tmpdir(), "marker-"));
  const stateGw = { stateDir: join(dir, ".clibaton") };
  const starts = [];
  const r = await supervise({
    args: [], resumeArgs: ["--resume"], readState: () => readRelay(stateGw), writeState: (st) => writeRelay(stateGw, st),
    start: async (args) => { starts.push(args); return child(dir, marker, args, { KILL_TIMES: "2" }); },
    sleep: async () => {}, info: () => {}
  });
  assert.equal(r.status, "done");
  assert.equal(r.restarts, 2, "killed twice, restarted twice");
  const again = ["--resume", "--id", readRelay(stateGw).branch]; // in your checkout it goes by its branch (D-297)
  assert.deepEqual(starts, [[], again, again]);
  const st = readRelay(stateGw);
  assert.equal(st.recoveries.length, 2);
  assert.match(st.summary, /across 2 agents, with 2 turns cut off/);
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(readFileSync(join(dir, "steps.txt"), "utf8").split("\n").filter(Boolean).length, 3);
});

test("crash drill: a turn that kills the relay every time stops it instead of looping", async () => {
  const dir = repo(), marker = mkdtempSync(join(tmpdir(), "marker-"));
  const stateGw = { stateDir: join(dir, ".clibaton") };
  const r = await supervise({
    args: [], resumeArgs: ["--resume"], readState: () => readRelay(stateGw), writeState: (st) => writeRelay(stateGw, st),
    start: (args) => child(dir, marker, args, { KILL_TIMES: "99" }), sleep: async () => {}, info: () => {}, maxRestarts: 10
  });
  assert.equal(r.status, "stuck");
  const st = readRelay(stateGw);
  assert.match(st.summary, /ended unexpectedly 3 times in a row during turn 2/);
  assert.equal(git(dir, "status", "--porcelain"), "", "every try's edits are committed even so");
});

test("crash drill: supervisor and relay both killed (a reboot); the registry finds the relay and it resumes", async () => {
  const dir = repo(), marker = mkdtempSync(join(tmpdir(), "marker-")), shared = mkdtempSync(join(tmpdir(), "shared-"));
  registerRelay(shared, dir);
  await child(dir, marker); // killed mid-turn, and nothing restarts it
  const found = interruptedRelays(shared, (cwd) => readRelay({ stateDir: join(cwd, ".clibaton") }));
  assert.equal(found.length, 1);
  assert.equal(found[0].cwd, dir);
  const again = await child(dir, marker, ["--resume"]);
  assert.equal(again.code, 0);
  assert.equal(interruptedRelays(shared, (cwd) => readRelay({ stateDir: join(cwd, ".clibaton") })).length, 0);
});

test("state: a torn or unreadable relay.json falls back to the previous whole state", () => {
  const dir = mkdtempSync(join(tmpdir(), "state-"));
  const gw = { stateDir: dir };
  writeRelay(gw, { status: "running", turns: [1] });
  writeRelay(gw, { status: "running", turns: [1, 2] });
  writeFileSync(join(dir, "relay.json"), '{"status": "runn'); // torn
  assert.deepEqual(readRelay(gw).turns, [1], "the backup is the state before the last write");
  assert.ok(!existsSync(join(dir, `relay.json.${process.pid}.tmp`)));
});

test("lock: a second relay on the same checkout is refused while the first one's process lives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  writeFileSync(join(dir, "relay.lock"), String(process.ppid)); // a live process that isn't us
  const l = takeRelayLock(dir);
  assert.equal(l.ok, false);
  assert.equal(l.pid, process.ppid);
  writeFileSync(join(dir, "relay.lock"), "999999999"); // a process that is gone
  const l2 = takeRelayLock(dir);
  assert.equal(l2.ok, true, "a stale lock is taken over");
  l2.release();
  assert.ok(!existsSync(join(dir, "relay.lock")));
});

test("cycles: code that keeps returning to an earlier state is caught; steady progress and stalls are not", () => {
  const t = (n, h, failed) => ({ n, diffHash: h, tests: { exitCode: failed ? 1 : 0, failed, passed: 1 } });
  assert.deepEqual(findCycle([t(1, "A", 2), t(2, "B", 2), t(3, "A", 2), t(4, "B", 2)]), { firstTurn: 1, count: 2 });
  assert.equal(findCycle([t(1, "A", 3), t(2, "B", 2), t(3, "C", 1), t(4, "D", 1)]), null, "different code each turn");
  assert.equal(findCycle([t(1, "A", 2), t(2, "A", 2), t(3, "A", 2)]), null, "a stall is the stall check's job");
  assert.equal(findCycle([t(1, "A", 2), t(2, "B", 2), t(3, "A", 2)]), null, "one revisit can be a deliberate revert");
  assert.equal(findCycle([t(1, "A", 5), t(2, "B", 2), t(3, "A", 1), t(4, "B", 1), t(5, "A", 0)]), null, "a revisit with fewer failures is progress");
});

test("cycles: a relay whose agents flip between two versions stops as stuck", async () => {
  const dir = repo();
  let n = 0;
  const flip = { id: "ff", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
    async invoke(req) { writeFileSync(join(req.cwd, "steps.txt"), n++ % 2 ? "one\n" : "one\ntwo\n"); return { text: "tried" }; } };
  const gw = await createGateway({ adapters: [flip], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { ff: { adapter: "ff", provider: "ff" } } } });
  try {
    const r = await relay(gw, { verifyRequirements: false, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["ff"], out: { write() {} }, info: () => {} });
    assert.equal(r.status, "stuck");
    assert.match(readRelay(gw).summary, /going in circles/);
    assert.ok(r.turns <= 5, `stopped after ${r.turns} turns`);
  } finally { await gw.close(); }
});

test("spending limit: reported usage adds up across a restart and stops the relay", async () => {
  const dir = repo();
  const mk = () => ({ id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
    async invoke(req) { const f = join(req.cwd, "steps.txt"); writeFileSync(f, readFileSync(f, "utf8").replace(/^$/, "") + "x\n"); return { text: "step", usage: { input: 600, output: 400 } }; } });
  const opts = () => ({ adapters: [mk()], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  let gw = await createGateway(opts());
  const ac = new AbortController();
  try {
    // First process: one turn, then it stops (as if the machine went down).
    let turns = 0;
    const r1 = await relay(gw, { verifyRequirements: false, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], maxTokens: 1500, out: { write() {} }, info: (s) => { if (/turn \d/.test(s) && ++turns === 2) ac.abort(); }, signal: ac.signal });
    assert.equal(r1.status, "paused");
  } finally { await gw.close(); }
  assert.equal(readRelay({ stateDir: join(dir, ".clibaton") }).spent.input + readRelay({ stateDir: join(dir, ".clibaton") }).spent.output, 1000);
  gw = await createGateway(opts());
  try {
    const r2 = await relay(gw, { verifyRequirements: false, cwd: dir, resume: true, on: ["aa"], maxTokens: 1500, out: { write() {} }, info: () => {} });
    assert.equal(r2.status, "limit");
    assert.match(readRelay(gw).summary, /spending limit: 2000 tokens of --max-tokens 1500/);
  } finally { await gw.close(); }
  assert.equal(overBudget({ spent: { input: 0, output: 0, usd: 4.5 } }, { maxCost: 4 }), "$4.50 of --max-cost $4");
});

test("resume arguments keep agents and limits and drop what the saved state already holds", () => {
  assert.deepEqual(resumeArgsFor(["Add", "a", "drain()", "--verify", "npm test", "--on", "codex,claude", "--max-cost", "5", "--review", "--supervise"]),
    ["--resume", "--on", "codex,claude", "--max-cost", "5", "--review"]);
  assert.deepEqual(resumeArgsFor(["--pickup", "--from", "claude", "--verify", "npm test"]), ["--resume"]);
  assert.deepEqual(resumeArgsFor(["Fix", "it", "--verify", "npm test", "--hidden-check", "node ~/checks/x.js", "--check", "node c.js"]), ["--resume"], "checks, hidden ones too, are in the saved state");
});

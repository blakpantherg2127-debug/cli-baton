// Workspace isolation: relays in worktrees of their own leave your checkout alone, run side by
// side, survive crashes, free their worker while waiting for a reset, and report merge conflicts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { GatewayError } from "../src/errors.js";
import { relay, readRelay, listRelays, detectSetup, relayActive } from "../src/relay.js";
import { dashboardReport } from "../src/dashboard.js";
import { runQueue, loadTasks, readQueue } from "../src/relay-queue.js";

const CHILD = fileURLToPath(new URL("./fakes/relay-child.mjs", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// These tests are about other behaviour; checking the work against the goal has its own tests (completion.test.js).
const quiet = { verifyRequirements: false, out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} };

function repo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "iso-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const l = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean);\nconst n = l.filter((x) => !x.startsWith('partial')).length;\nif (n >= 3 && l.length === n) { console.log('# pass 1\\n# fail 0'); } else { console.log('not ok 1 - needs 3 clean steps, has ' + n + '\\n# pass 0\\n# fail 1'); process.exit(1); }\n");
  for (const [f, body] of Object.entries(files)) writeFileSync(join(dir, f), body);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/** An agent that writes `file` one line per turn; walls after `wallAfter` turns until `resetIn`. */
function agent(id, { file = "steps.txt", line = `${id} step`, wallAfter = Infinity, resetIn = 3600000, clock, log = [] } = {}) {
  let turns = 0;
  return {
    id, kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      log.push({ id, cwd: req.cwd });
      if (turns >= wallAfter) { wallAfter = Infinity; throw new GatewayError(`${id}: usage limit reached`, { code: "QUOTA_LIMIT", untilMs: (clock?.t ?? Date.now()) + resetIn }); }
      turns++;
      const f = join(req.cwd, file);
      writeFileSync(f, `${existsSync(f) ? readFileSync(f, "utf8") : ""}${line}\n`);
      await new Promise((r) => setTimeout(r, 5));
      return { text: `${id} wrote a line` };
    }
  };
}

async function gateway(dir, agents, extra = {}) {
  return createGateway({ adapters: agents, detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id }])) }, ...extra });
}

test("worktree relay: your checkout, its branch and your uncommitted edits stay untouched", async () => {
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-")), log = [];
  writeFileSync(join(dir, "notes.txt"), "my own unsaved work\n"); // the user's uncommitted edit
  const gw = await gateway(dir, [agent("aa", { log })]);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], worktree: true, id: "t1", worktreeDir: wtDir, setup: "none" });
    assert.equal(r.status, "done");
    assert.equal(git(dir, "branch", "--show-current"), "main", "your checkout stays on your branch");
    assert.equal(readFileSync(join(dir, "steps.txt"), "utf8"), "", "no relay edit reached your checkout");
    assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), "my own unsaved work\n");
    assert.match(git(dir, "status", "--porcelain"), /^\?\? notes\.txt$/m, "your edit is still uncommitted, and nothing else changed");
    assert.ok(log.every((l) => l.cwd === join(wtDir, "t1")), "every agent turn ran in the worktree");
    assert.equal(git(dir, "rev-list", "--count", "main..baton/relay-t1"), "3");
    const st = readRelay(gw, "t1");
    assert.deepEqual(st.merge, { into: "main", clean: true, conflicts: [] });
    assert.match(st.summary, /merges cleanly into main/);
    assert.ok(st.worktreeRemoved && !existsSync(join(wtDir, "t1")), "a finished, fully committed worktree is removed; the branch keeps the work");
  } finally { await gw.close(); }
});

test("worktree relays: two run at once on the same repo without touching each other", async () => {
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-"));
  const gw = await gateway(dir, [agent("aa"), agent("bb")]);
  try {
    const [a, b] = await Promise.all([
      relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], worktree: true, id: "a", worktreeDir: wtDir, setup: "none" }),
      relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["bb"], worktree: true, id: "b", worktreeDir: wtDir, setup: "none" })
    ]);
    assert.equal(a.status, "done");
    assert.equal(b.status, "done");
    assert.equal(git(dir, "show", "baton/relay-a:steps.txt"), "aa step\naa step\naa step");
    assert.equal(git(dir, "show", "baton/relay-b:steps.txt"), "bb step\nbb step\nbb step");
    assert.deepEqual(listRelays(gw).map((r) => r.id).sort(), ["a", "b"]);
  } finally { await gw.close(); }
});

test("worktree relay: the setup command runs in the fresh worktree before any turn", async () => {
  const dir = repo({ "check.js": "if (!require('fs').existsSync('deps.ok')) { console.log('not ok 1 - deps missing\\n# pass 0\\n# fail 1'); process.exit(1); }\nconst n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length; if (n >= 1) console.log('# pass 1\\n# fail 0'); else { console.log('# pass 0\\n# fail 1'); process.exit(1); }\n", ".gitignore": "deps.ok\n" });
  const wtDir = mkdtempSync(join(tmpdir(), "wts-"));
  const gw = await gateway(dir, [agent("aa")]);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write one step.", verify: "node check.js", on: ["aa"], worktree: true, id: "s1", worktreeDir: wtDir, setup: "node -e \"require('fs').writeFileSync('deps.ok','')\"" });
    assert.equal(r.status, "done");
    assert.equal(r.turns, 1);
  } finally { await gw.close(); }
  assert.equal(detectSetup(repo({ "package.json": "{}", "package-lock.json": "{}" })), "npm ci");
  assert.equal(detectSetup(repo()), null);
});

test("worktree relay: a failing setup stops it before any agent runs, with the reason", async () => {
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-")), log = [];
  const gw = await gateway(dir, [agent("aa", { log })]);
  try {
    await assert.rejects(relay(gw, { ...quiet, cwd: dir, goal: "x", verify: "node check.js", on: ["aa"], worktree: true, id: "bad", worktreeDir: wtDir, setup: "node -e \"process.exit(3)\"" }), /setup command .* failed in the worktree/);
    assert.equal(log.length, 0);
    assert.equal(readRelay(gw, "bad").status, "unavailable");
  } finally { await gw.close(); }
});

test("crash drill in a worktree: SIGKILL mid-edit, resume by id, the edit is recovered there", async () => {
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-")), marker = mkdtempSync(join(tmpdir(), "marker-"));
  const run = (extra) => new Promise((res) => {
    const p = spawn(process.execPath, [CHILD, dir, marker, ...extra], { cwd: dir, env: { ...process.env, RELAY_ID: "c1", WORKTREE_DIR: wtDir }, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code, signal) => res({ code, signal, err }));
  });
  const first = await run([]);
  assert.ok(first.signal === "SIGKILL" || first.code !== 0);
  assert.match(git(join(wtDir, "c1"), "status", "--porcelain"), /steps\.txt/, "the half-done edit is in the worktree");
  assert.equal(git(dir, "status", "--porcelain"), "", "and not in your checkout");
  const second = await run(["--resume"]);
  // It failed once on Windows under load (2026-12-23) with its output thrown away: say why next time.
  assert.equal(second.code, 0, `the resumed relay failed: ${second.err.slice(-1500)}`);
  const st = readRelay({ stateDir: join(dir, ".clibaton") }, "c1");
  assert.equal(st.status, "done");
  assert.equal(st.recoveries.length, 1);
  assert.match(git(dir, "log", "--format=%s", "main..baton/relay-c1"), /recovered work from turn 2/);
});

test("queue: a task waiting for a reset frees its worker, the next task runs, then the first resumes", async () => {
  const clock = { t: Date.parse("2026-12-17T01:00:00Z") };
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-"));
  const order = [];
  // Task A's only agent walls after one turn for an hour; task B's agent is ready.
  const gw = await gateway(dir, [agent("aa", { wallAfter: 1, clock, resetIn: 3600000 }), agent("bb")], { now: () => clock.t });
  try {
    const tasks = loadTasks(JSON.stringify([{ id: "A", goal: "Write three steps.", on: "aa" }, { id: "B", goal: "Write three steps.", on: "bb" }]), { verify: "node check.js" });
    const s = await runQueue(gw, { cwd: dir, tasks, workers: 1, now: () => clock.t, common: { verifyRequirements: false, worktreeDir: wtDir, setup: "none" },
      sleep: async (ms) => { order.push(`sleep ${Math.round(ms / 60000)}m`); clock.t += ms; },
      info: (l) => { const m = l.match(/^\[(\w)\] .*(started|waits and frees|Resuming|✓)/); if (m) order.push(`${m[1]} ${m[2]}`); } });
    assert.equal(s.done, 2, JSON.stringify(s));
    assert.deepEqual(order, ["A started", "A waits and frees", "B started", "B ✓", "sleep 61m", "A Resuming", "A ✓"]);
    const q = readQueue(gw);
    assert.equal(q.status, "done");
    assert.deepEqual(q.tasks.map((t) => t.status), ["done", "done"]);
  } finally { await gw.close(); }
});

test("queue: running the same queue again skips finished tasks and finishes the rest", async () => {
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-")), log = [];
  const tasks = loadTasks(JSON.stringify(["Write three steps.", "Also write three steps."]), { verify: "node check.js" });
  let gw = await gateway(dir, [agent("aa", { log })]);
  const ac = new AbortController();
  try {
    // Stop the queue as soon as the first task finishes (as if the machine went down).
    await runQueue(gw, { cwd: dir, tasks, workers: 1, common: { verifyRequirements: false, worktreeDir: wtDir, setup: "none", on: ["aa"] }, signal: ac.signal, info: (l) => { if (/✓ Done/.test(l)) ac.abort(); } });
  } finally { await gw.close(); }
  assert.deepEqual(readQueue({ stateDir: join(dir, ".clibaton") }).tasks.map((t) => t.status), ["done", "queued"]);
  const before = log.length;
  gw = await gateway(dir, [agent("aa", { log })]);
  try {
    const s = await runQueue(gw, { cwd: dir, tasks, workers: 1, common: { verifyRequirements: false, worktreeDir: wtDir, setup: "none", on: ["aa"] }, info: () => {} });
    assert.equal(s.done, 2);
    assert.ok(log.length - before <= 3, "only the unfinished task ran again");
  } finally { await gw.close(); }
});

test("queue: branches that conflict with each other, or with your branch, are reported", async () => {
  const dir = repo({ "shared.txt": "base\n" }), wtDir = mkdtempSync(join(tmpdir(), "wts-"));
  // Each agent rewrites the same line of shared.txt differently, and writes its steps.
  const writer = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
    async invoke(req) { writeFileSync(join(req.cwd, "shared.txt"), `${id} version\n`); const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}${id}\n`); return { text: "ok" }; } });
  const gw = await gateway(dir, [writer("aa"), writer("bb")]);
  try {
    const tasks = loadTasks(JSON.stringify([{ id: "X", goal: "g1", on: "aa" }, { id: "Y", goal: "g2", on: "bb" }]), { verify: "node check.js" });
    const s = await runQueue(gw, { cwd: dir, tasks, workers: 2, common: { verifyRequirements: false, worktreeDir: wtDir, setup: "none" }, info: () => {} });
    assert.equal(s.done, 2);
    assert.deepEqual(s.conflicts, [{ a: "X", b: "Y", files: ["shared.txt", "steps.txt"] }]);
  } finally { await gw.close(); }

  // Your branch moved on while the relay worked: with --no-update-branch, the relay reports the
  // conflict with it (by default an agent resolves it: see relay.test.js).
  const dir2 = repo({ "shared.txt": "base\n" }), wt2 = mkdtempSync(join(tmpdir(), "wts-"));
  const gw2 = await gateway(dir2, [{ id: "cc", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
    async invoke(req) {
      writeFileSync(join(req.cwd, "shared.txt"), "relay version\n");
      writeFileSync(join(req.cwd, "steps.txt"), "1\n2\n3\n");
      writeFileSync(join(dir2, "shared.txt"), "your version\n"); git(dir2, "commit", "-qam", "you changed it too");
      return { text: "ok" };
    } }]);
  try {
    const r = await relay(gw2, { ...quiet, cwd: dir2, goal: "g", verify: "node check.js", on: ["cc"], worktree: true, id: "m", worktreeDir: wt2, setup: "none", updateBranch: false });
    assert.equal(r.status, "done");
    assert.deepEqual(r.merge, { into: "main", clean: false, conflicts: ["shared.txt"] });
    assert.match(readRelay(gw2, "m").summary, /conflicts with main in shared\.txt/);
  } finally { await gw2.close(); }
});

test("resume: with several open relays, --resume needs an id", async () => {
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-"));
  const gw = await gateway(dir, [agent("aa")]);
  try {
    for (const id of ["p", "q"]) {
      const ac = new AbortController();
      const r = await relay(gw, { ...quiet, info: (l) => { if (/checkpoint/.test(l)) ac.abort(); }, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], worktree: true, id, worktreeDir: wtDir, setup: "none", signal: ac.signal });
      assert.equal(r.status, "paused");
    }
    await assert.rejects(relay(gw, { ...quiet, cwd: dir, resume: true, on: ["aa"] }), /2 relays in this folder can be resumed/);
    const r = await relay(gw, { ...quiet, cwd: dir, resume: true, id: "q", on: ["aa"] });
    assert.equal(r.status, "done");
  } finally { await gw.close(); }
});

test("a worktree relay checks out a project whose paths pass 260 characters there (found for real on Windows)", { skip: process.platform !== "win32" && "Windows' path limit" }, async () => {
  // Fine in the user's own (shallow) checkout; too long under the worktree's deeper folder.
  const long = `${"a-very-long-generated-prompt-file-name-".repeat(4)}.md`;
  const dir = repo({ [long]: "kept\n" });
  const wtDir = join(mkdtempSync(join(tmpdir(), "wts-")), "nested-folder-".repeat(7));
  assert.ok(wtDir.length + 30 + long.length > 260, "the test's worktree paths do pass the limit");
  const gw = await gateway(dir, [agent("aa")]);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], worktree: true, id: "long1", worktreeDir: wtDir, setup: "none" });
    assert.equal(r.status, "done", r.summary);
  } finally { await gw.close(); }
});

test("enableGitLongPaths adds core.longpaths to git's environment once, after any settings already there, and only on Windows", async () => {
  const { enableGitLongPaths } = await import("../src/longpaths.js");
  const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" };
  enableGitLongPaths(env, "win32"); enableGitLongPaths(env, "win32");
  assert.deepEqual(env, { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*", GIT_CONFIG_KEY_1: "core.longpaths", GIT_CONFIG_VALUE_1: "true" });
  const other = {};
  enableGitLongPaths(other, "linux");
  assert.deepEqual(other, {});
});
test("worktree relays: creating a worktree is retried when git trips over another one being made (a race seen in CI, D-151)", { skip: process.platform === "win32" && "Node starts git only as an .exe on Windows, so a script can't stand in for it" }, async () => {
  const { writeFileSync: wf, existsSync: ex } = await import("node:fs");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  // A git that fails the first `worktree add` the way macOS git did in CI, then is the real git.
  const bin = mkdtempSync(join(tmpdir(), "fakegit-")), marker = join(bin, "failed-once");
  wf(join(bin, "git.mjs"), `import { spawnSync } from "node:child_process"; import { existsSync, writeFileSync } from "node:fs";
const a = process.argv.slice(2);
if (a[0] === "worktree" && a[1] === "add" && !existsSync(${JSON.stringify(marker)})) { writeFileSync(${JSON.stringify(marker)}, ""); process.stderr.write("fatal: failed to read .git/worktrees/a/commondir: Undefined error: 0\\n"); process.exit(128); }
process.exit(spawnSync(${JSON.stringify(realGit)}, a, { stdio: "inherit" }).status ?? 1);\n`);
  wf(join(bin, "git"), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/git.mjs" "$@"\n`, { mode: 0o755 });
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-"));
  const gw = await gateway(dir, [agent("aa")]);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], worktree: true, id: "race1", worktreeDir: wtDir, setup: "none" });
    assert.ok(ex(marker), "the stand-in git did fail the first worktree add");
    assert.equal(r.status, "done", r.summary);
  } finally { process.env.PATH = path; await gw.close(); }
});


test("worktree relay: a file the setup command made is not the agent's work, unless the agent changes it (found for real)", async () => {
  // `npm install` in a project with no lockfile wrote package-lock.json, and the relay's pull request carried it.
  const setup = "node -e \"require('fs').writeFileSync('lock.json','{}')\"";
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-")), lines = [];
  const gw = await gateway(dir, [agent("aa")]);
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], worktree: true, id: "lk", worktreeDir: wtDir, setup });
    assert.equal(r.status, "done");
    const files = git(dir, "ls-tree", "-r", "--name-only", r.branch).split("\n");
    assert.ok(files.includes("steps.txt"), "the agent's work is committed");
    assert.ok(!files.includes("lock.json"), "the setup's own file is not");
    assert.ok(lines.some((l) => /lock\.json was made by the setup command, not the agent/.test(l)), lines.join("\n"));
  } finally { await gw.close(); }
  // The agent changes that file (a new dependency, say): now it is the agent's work.
  const dir2 = repo(), wt2 = mkdtempSync(join(tmpdir(), "wts-"));
  const both = { id: "bb", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      writeFileSync(join(req.cwd, "lock.json"), '{"dep":1}');
      const st = join(req.cwd, "steps.txt");
      writeFileSync(st, `${existsSync(st) ? readFileSync(st, "utf8") : ""}bb step\nbb step\nbb step\n`);
      return { text: "added a dependency and the steps" };
    } };
  const gw2 = await gateway(dir2, [both]);
  try {
    const r = await relay(gw2, { ...quiet, cwd: dir2, goal: "Write three steps.", verify: "node check.js", on: ["bb"], worktree: true, id: "lk2", worktreeDir: wt2, setup });
    assert.equal(r.status, "done");
    assert.ok(git(dir2, "ls-tree", "-r", "--name-only", r.branch).split("\n").includes("lock.json"), "a setup file the agent changed is committed");
    assert.equal(git(dir2, "show", `${r.branch}:lock.json`), '{"dep":1}');
  } finally { await gw2.close(); }
});

test("relay: a log the agent leaves at the top of the repo is not committed; a .log fixture in a folder is (found for real)", async () => {
  const dir = repo(), lines = [];
  const leaver = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      writeFileSync(join(req.cwd, "test-results.log"), "# pass 0\n".repeat(50));
      writeFileSync(join(req.cwd, "run.OUT"), "x");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(join(req.cwd, "test", "fixtures"), { recursive: true });
      writeFileSync(join(req.cwd, "test", "fixtures", "sample.log"), "a fixture");
      writeFileSync(join(req.cwd, "steps.txt"), "one\ntwo\nthree\n");
      return { text: "wrote the steps" };
    } };
  const gw = await gateway(dir, [leaver]);
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"] });
    assert.equal(r.status, "done");
    const files = git(dir, "ls-tree", "-r", "--name-only", r.branch).split("\n");
    assert.ok(files.includes("steps.txt") && files.includes("test/fixtures/sample.log"), files.join(", "));
    assert.ok(!files.includes("test-results.log") && !files.includes("run.OUT"), "the agent's scratch output is not committed");
    assert.ok(lines.some((l) => /test-results\.log looks like a command's output; commit it yourself if it belongs/.test(l)));
  } finally { await gw.close(); }
});

test("D-225: a killed relay resumes even when an unrelated program now has its process number", async () => {
  const dir = repo(), wtDir = mkdtempSync(join(tmpdir(), "wts-")), marker = mkdtempSync(join(tmpdir(), "marker-"));
  const run = (extra) => new Promise((res) => {
    const p = spawn(process.execPath, [CHILD, dir, marker, ...extra], { cwd: dir, env: { ...process.env, RELAY_ID: "c2", WORKTREE_DIR: wtDir }, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code) => res({ code, err }));
  });
  await run([]);
  const lock = join(dir, ".clibaton", "relay-c2.lock"), other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
  try {
    await new Promise((r) => other.once("spawn", r));
    // A program that was already running when the lock was written may be the relay: still refused.
    writeFileSync(lock, String(other.pid));
    const refused = await run(["--resume"]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.err, /already running/);
    // status, the dashboard and the report see the same: a state written since the program started may be its own.
    const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, config: { targets: {}, aliases: {} } });
    const stateFile = join(dir, ".clibaton", "relays", "c2.json"), shown = async () => (await dashboardReport(gw, { projects: [{ name: "p", path: dir, stateDir: join(dir, ".clibaton") }], quota: false, sessions: false, events: false })).relays[0].phase;
    const st = JSON.parse(readFileSync(stateFile, "utf8"));
    writeFileSync(stateFile, JSON.stringify({ ...st, status: "running", pid: other.pid }));
    assert.equal(await shown(), "running");
    assert.equal(relayActive(readRelay({ stateDir: join(dir, ".clibaton") }, "c2")), true);
    const long = new Date(Date.now() - 60000);
    utimesSync(stateFile, long, long);
    assert.equal(await shown(), "interrupted", "D-231: after a restart of the computer another program has the number");
    assert.equal(relayActive(readRelay({ stateDir: join(dir, ".clibaton") }, "c2")), false);
    await gw.close();
    // The lock is older than the program: the number was reused.
    const before = new Date(Date.now() - 60000);
    utimesSync(lock, before, before);
    const resumed = await run(["--resume"]);
    assert.equal(resumed.code, 0, resumed.err.slice(-1500));
    assert.equal(readRelay({ stateDir: join(dir, ".clibaton") }, "c2").recoveries.length, 1, "the half-done edit was recovered");
  } finally { other.kill(); }
});

test("D-259: half-done work is recovered even when an unrelated program has the number of the process that was doing it", async () => {
  const { recoverInFlight } = await import("../src/relay.js");
  const dir = repo(), other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const gw = { stateDir: join(dir, ".clibaton") }, turn = (startedAt) => ({ branch: "main", turns: [], inFlight: { n: 1, target: "aa", pid: other.pid, startedAt } });
  try {
    await new Promise((r) => other.once("spawn", r));
    writeFileSync(join(dir, "half.txt"), "half\n");
    const same = turn(Date.now() + 1000);
    assert.equal(await recoverInFlight(gw, same, { cwd: dir }, () => {}), null, "a program that ran before the turn began may be the relay itself");
    const reused = turn(Date.now() - 60000), said = [];
    assert.ok((await recoverInFlight(gw, reused, { cwd: dir }, (m) => said.push(m)))?.sha, "the program started after the turn did, so it isn't the relay");
    assert.match(said.join(), /recovered the unfinished edits/);
    assert.equal(reused.recoveries.length, 1);
  } finally { other.kill(); }
});

test("worktree relay: a submodule your checkout has is there in the relay's worktree too, so its tests don't fail for that alone (D-315)", async () => {
  const sub = repo({ "lib.txt": "from the submodule\n" });
  const dir = repo();
  execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "lib/sub"], { cwd: dir });
  writeFileSync(join(dir, "check.js"), "const fs = require('fs');\nif (!fs.existsSync('lib/sub/lib.txt')) { console.log('not ok 1 - the submodule is empty\\n# pass 0\\n# fail 1'); process.exit(1); }\nconst l = fs.readFileSync('steps.txt','utf8').split('\\n').filter(Boolean);\nif (l.length >= 3) console.log('# pass 1\\n# fail 0'); else { console.log('not ok 1 - needs 3 steps, has ' + l.length + '\\n# pass 0\\n# fail 1'); process.exit(1); }\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "the tests need the submodule");
  const wtDir = mkdtempSync(join(tmpdir(), "wts-sub-")), said = [];
  const gw = await gateway(dir, [agent("aa")]);
  try {
    const r = await relay(gw, { ...quiet, info: (s) => said.push(s), cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], worktree: true, id: "s1", worktreeDir: wtDir, setup: "none", maxTurns: 5 });
    assert.equal(r.status, "done", said.join("\n"));
    assert.ok(said.some((s) => /filled 1 submodule from your checkout: lib\/sub/.test(s)), said.join("\n"));
    assert.equal(git(sub, "log", "--oneline").split("\n").length, 1, "your submodule is untouched");
  } finally { await gw.close(); }
});

test("worktree relay with a submodule: the final check's fresh checkout has it too, and commits the agent made inside it aren't thrown away (D-315)", async () => {
  const sub = repo({ "lib.txt": "from the submodule\n" });
  const dir = repo();
  execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "lib/sub"], { cwd: dir });
  writeFileSync(join(dir, "check.js"), "const fs = require('fs');\nif (!fs.existsSync('lib/sub/lib.txt')) { console.log('not ok 1 - the submodule is empty\\n# pass 0\\n# fail 1'); process.exit(1); }\nconst l = fs.existsSync('steps.txt') ? fs.readFileSync('steps.txt','utf8').split('\\n').filter(Boolean) : [];\nif (l.length >= 3) console.log('# pass 1\\n# fail 0'); else { console.log('not ok 1 - needs 3 steps, has ' + l.length + '\\n# pass 0\\n# fail 1'); process.exit(1); }\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "the tests need the submodule");
  const run = async (id, target) => {
    const said = [], gw = await gateway(dir, [target]);
    try {
      const r = await relay(gw, { ...quiet, info: (s) => said.push(s), cwd: dir, goal: "Write three steps.", verify: "node check.js", on: [target.id], worktree: true, id, worktreeDir: mkdtempSync(join(tmpdir(), "wts-sub-")), setup: "none", maxTurns: 5, cleanVerify: true });
      return { r, st: readRelay(gw, id), said: said.join("\n") };
    } finally { await gw.close(); }
  };
  const plain = await run("s2", agent("aa"));
  assert.equal(plain.r.status, "done", plain.said);
  assert.match(plain.said, /in a fresh checkout/);
  assert.equal(plain.st.worktreeRemoved, true, "nothing is only there, so it goes as always");

  // An agent that also commits inside the submodule: that commit is only in the relay's worktree.
  const inner = agent("bb"), write = inner.invoke;
  inner.invoke = async (req) => {
    const s = join(req.cwd, "lib", "sub");
    if (!existsSync(join(s, "new.txt"))) { writeFileSync(join(s, "new.txt"), "work\n"); git(s, "add", "-A"); git(s, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "inside"); }
    return write(req);
  };
  const kept = await run("s3", inner);
  assert.equal(kept.r.status, "done", kept.said);
  assert.ok(!kept.st.worktreeRemoved && existsSync(join(kept.st.worktree, "lib", "sub", "new.txt")), "the worktree stays: it holds the only copy");
  assert.match(kept.said, /kept the worktree .*: commits made inside lib\/sub are only there/);
  assert.throws(() => git(join(dir, "lib", "sub"), "cat-file", "-e", git(dir, "rev-parse", `${kept.r.branch}:lib/sub`)), "your own copy is left as it was");
});

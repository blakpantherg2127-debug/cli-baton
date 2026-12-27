// D-203: `relay --plan` says what a relay would do before it does anything. The plan's fields match
// what a relay then records for the same options; the plan itself invokes no agent and changes
// nothing in the repo. Stand-in agents and a real git repo; the CLI runs once with the fake Claude Code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { relay, readRelay, relayPlan, renderPlan } from "../src/relay.js";
import { FAKE_CLI_PATH } from "../src/testing/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const quiet = { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {} };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "relay-plan-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node check.js" } }));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ name: "p", lockfileVersion: 3, packages: {} }));
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length; console.log(n >= 2 ? 'ok 1 - two steps\\n# pass 1\\n# fail 0' : 'not ok 1 - two steps\\n# pass 0\\n# fail 1'); process.exit(n >= 2 ? 0 : 1);\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

/** Two stand-in agents; each records the prompts it got and writes the steps. */
function agents(calls) {
  const mk = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => { calls.push(id); writeFileSync(join(req.cwd, "steps.txt"), "a\nb\n"); return { text: "wrote two steps", usage: { input: 1, output: 1 } }; } });
  return [mk("aa"), mk("bb")];
}

test("the plan's fields match what the relay records for the same options, and the plan changes nothing", async () => {
  const dir = repo(), calls = [];
  const a = agents(calls);
  const wtDir = mkdtempSync(join(tmpdir(), "relay-plan-wt-"));
  const gw = await createGateway({ adapters: a, detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" }, bb: { adapter: "bb", provider: "bb" } } } });
  try {
    const opts = { ...quiet, cwd: dir, goal: "Write two steps.", worktree: true, id: "p1", worktreeDir: wtDir, on: ["bb", "aa"], maxTurns: 4, sleep: async () => assert.fail("no wait") };
    const before = { status: git(dir, "status", "--porcelain"), branches: git(dir, "branch", "--list"), head: git(dir, "rev-parse", "HEAD") };
    const plan = await relayPlan(gw, opts);
    // Nothing ran and nothing changed.
    assert.deepEqual(calls, [], "no agent was invoked");
    assert.deepEqual({ status: git(dir, "status", "--porcelain"), branches: git(dir, "branch", "--list"), head: git(dir, "rev-parse", "HEAD") }, before);
    assert.equal(readRelay(gw, "p1"), null, "no relay state was written");
    assert.deepEqual(plan.problems, []);
    // Then the relay itself, with the same options.
    const r = await relay(gw, { ...opts, setup: "none" });
    assert.equal(r.status, "done", readRelay(gw, "p1")?.summary);
    const st = readRelay(gw, "p1");
    assert.equal(plan.verify.command, st.verify, "the test command");
    assert.equal(plan.verify.from, st.verifyFrom, "and where it came from");
    assert.equal(plan.branch, st.branch);
    assert.equal(plan.worktree, st.worktree);
    assert.equal(plan.into, st.into);
    assert.equal(plan.setup, "npm ci", "the lock file's install step");
    assert.equal(plan.agents[0], st.turns[0].target, "the first agent tried");
    assert.deepEqual(plan.agents, ["bb", "aa"]);
    assert.equal(plan.limits.maxTurns, 4);
    assert.equal(plan.inPlace, false);
    assert.equal(calls[0], "bb");
  } finally { await gw.close(); }
});

test("the plan says what would stop a relay, and what --pr would do", async () => {
  const dir = repo();
  writeFileSync(join(dir, "steps.txt"), "uncommitted\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p" }));
  const gw = await createGateway({ adapters: [], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: {} } });
  try {
    const p = await relayPlan(gw, { ...quiet, cwd: dir, goal: "Write two steps.", worktree: false, pr: true });
    assert.equal(p.verify, null);
    assert.equal(p.inPlace, true);
    assert.deepEqual(p.problems, ['no test command found: pass --verify "<command>", or --verify auto to have the work checked against what you asked', "the working tree has uncommitted changes: commit or stash them first (or drop --in-place)", "no agent is ready: `cli-baton status` says why"]);
    assert.match(p.pr, /draft pull request \(needs gh signed in\)/);
    const text = renderPlan(p);
    assert.match(text, /^Plan \(nothing has run: no model call, no branch, no worktree\):/);
    assert.match(text, /It wouldn't start as it is:\n {2}- no test command found/);
    // Without git it says where, and what it won't take on (D-260).
    const plain = mkdtempSync(join(tmpdir(), "relay-plan-plain-")), q = await relayPlan(gw, { ...quiet, cwd: plain, goal: "x", worktree: true });
    assert.deepEqual([q.branch, q.inPlace, q.folder], [null, true, plain]);
    assert.equal(q.verify.command, "exit 0", "no tests there: checked against what was asked, not refused");
    assert.match(renderPlan(q), /^ {2}tests: none found, so the work is checked against what you asked$/m, "`exit 0` means nothing to a reader (D-284)");
    assert.match(renderPlan(q), /has no git: it is saved first, and `cli-baton undo` takes everything back/);
    assert.doesNotMatch(renderPlan(q), /branch:|pull request/);
  } finally { await gw.close(); }
});

test("`cli-baton relay --plan` and `--plan --json` run with the fake Claude Code and touch nothing", { skip: process.platform === "win32" && "the fake CLI runs through a POSIX shebang" }, () => {
  const dir = repo();
  const home = mkdtempSync(join(tmpdir(), "relay-plan-home-"));
  const fake = mkdtempSync(join(tmpdir(), "relay-plan-fake-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "s"), CLI_BATON_STATE_DIR: join(home, "state"), CLAUDE_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: fake, CLI_BATON_NO_TIP: "1" };
  const run = (...args) => spawnSync(process.execPath, [CLI, "relay", ...args], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
  const before = git(dir, "branch", "--list");
  const t = run("Write two steps.", "--plan");
  assert.equal(t.status, 0, t.stderr);
  assert.match(t.stdout, /tests: `npm test` \(the project's own test command\)/);
  assert.match(t.stdout, /setup: `npm ci`/);
  assert.match(t.stdout, /agents, in order: claude-/);
  assert.match(t.stdout, /branch: baton\/relay-<id> from main/);
  const j = run("Write two steps.", "--plan", "--json", "--max-turns", "5");
  assert.equal(j.status, 0, j.stderr);
  const p = JSON.parse(j.stdout);
  assert.equal(p.limits.maxTurns, 5);
  assert.equal(p.permissions.agents.find((a) => a.adapter === "claude")?.label, "auto");
  assert.equal(git(dir, "branch", "--list"), before, "no branch made");
  assert.equal(git(dir, "status", "--porcelain"), "", "nothing changed in the checkout");
  let fakeCalls = "";
  try { fakeCalls = readFileSync(join(fake, "calls.jsonl"), "utf8"); } catch { /* none */ }
  assert.equal(fakeCalls.trim(), "", "the fake agent got no prompt");
});

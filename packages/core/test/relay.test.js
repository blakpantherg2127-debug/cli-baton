// `cli-baton relay` with stand-in agents that edit a real git repo. Real agents are verified on the
// maintainer's machine; walls and resets can't be triggered on demand, so they are scripted here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { GatewayError } from "../src/errors.js";
import { relay, readRelay, turnPrompt, questionIn } from "../src/relay.js";
import { minutes } from "../src/workspace.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "relay-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  // "Tests": pass once three steps are written.
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nif (n >= 3) { console.log('# pass 1\\n# fail 0'); } else { console.log('not ok 1 - needs 3 steps, has ' + n + '\\n# pass 0\\n# fail 1'); process.exit(1); }\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/** An agent that writes one step per turn; `wallAfter` turns, it reports a usage limit until `resetIn`. */
function agent(id, { wallAfter = Infinity, resetIn = 3600000, clock, log }) {
  let turns = 0;
  return {
    id, kind: "cli",
    reset() { wallAfter = Infinity; },
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      log.push({ id, prompt: req.prompt, allowEdits: req.allowEdits });
      if (turns >= wallAfter) throw new GatewayError(`${id}: usage limit reached`, { code: "QUOTA_LIMIT", untilMs: clock.t + resetIn });
      turns++;
      const f = join(req.cwd, "steps.txt");
      writeFileSync(f, `${readFileSync(f, "utf8")}${id} step\n`);
      return { text: `${id} wrote a step`, usage: { input: 10, output: 5 } };
    }
  };
}

async function setup(agents, clock) {
  const dir = repo();
  const gw = await createGateway({
    adapters: agents, detect: false, now: () => clock.t,
    stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id }])) }
  });
  return { dir, gw };
}

// These tests are about other behaviour; checking the work against the goal has its own tests (completion.test.js).
const quiet = { verifyRequirements: false, out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} };

test("relay: Python agent turns put the worktree ahead of inherited Python paths", async () => {
  const clock = { t: Date.parse("2026-12-16T10:00:00Z") };
  let seen;
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req, ctx) => {
    seen = { cwd: req.cwd, paths: ctx.env.PYTHONPATH.split(delimiter) };
    writeFileSync(join(req.cwd, "steps.txt"), "a step\nb step\nc step\n");
    return { text: "done", usage: { input: 1, output: 1 } };
  } };
  const { dir, gw } = await setup([a], clock);
  try {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "example.py"), "VALUE = 1\n");
    writeFileSync(join(dir, "pyproject.toml"), "[project]\nname = 'example'\nversion = '1.0'\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "Python project");
    gw.env = { ...gw.env, PYTHONPATH: join(dir, "old-install") };
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", worktree: true, setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    assert.notEqual(seen.cwd, dir);
    assert.deepEqual(seen.paths, [join(seen.cwd, "src"), seen.cwd, join(dir, "old-install")]);
    assert.equal(gw.env.PYTHONPATH, join(dir, "old-install"));
  } finally { await gw.close(); }
});

test("relay: a wall mid-task hands off to the next agent, tests decide when it's done, every turn is a checkpoint", async () => {
  const clock = { t: Date.parse("2026-12-16T10:00:00Z") }, log = [], notes = [];
  const { dir, gw } = await setup([agent("aa", { wallAfter: 1, clock, log }), agent("bb", { clock, log })], clock);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb"], now: () => clock.t, notify: (n) => notes.push(n), sleep: async () => assert.fail("no wait needed") });
    assert.equal(r.status, "done");
    assert.equal(r.turns, 3);
    assert.equal(git(dir, "branch", "--show-current"), r.branch);
    assert.match(r.branch, /^baton\/relay-/);
    const st = readRelay(gw);
    assert.deepEqual(st.turns.map((t) => t.target), ["aa", "bb", "bb"]);
    assert.equal(st.turns[1].handoffFrom, "aa", "bb continued from aa's session");
    assert.ok(log.every((l) => l.allowEdits === true));
    assert.match(log[0].prompt, /Write three steps\.[\s\S]*node check\.js/);
    assert.match(log.at(-1).prompt, /does not pass yet[\s\S]*needs 3 steps/, "later turns carry the failing tests");
    assert.equal(git(dir, "rev-list", "--count", "main..HEAD"), "3", "one checkpoint commit per turn");
    assert.equal(git(dir, "status", "--porcelain"), "", ".clibaton stays out of the checkpoints");
    assert.equal(notes.at(-1).title, "cli-baton relay: done");
    assert.match(st.summary, /Done in 3 turns across 2 agents/);
    assert.doesNotMatch(st.summary, /cut off/);
  } finally { await gw.close(); }
});

test("relay: when every agent is at its limit it waits for the earliest reset, then finishes", async () => {
  const clock = { t: Date.parse("2026-12-16T10:00:00Z") }, log = [], waits = [];
  const aa = agent("aa", { wallAfter: 1, resetIn: 2 * 3600000, clock, log }), bb = agent("bb", { wallAfter: 1, resetIn: 3600000, clock, log });
  const { dir, gw } = await setup([aa, bb], clock);
  try {
    // aa: 1 turn, then walls for 2 h; bb: 1 turn, then walls for 1 h. The relay waits for the
    // earliest reset (bb, 1 h + margin); after it, bb's limit is over and it finishes the task.
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb"], now: () => clock.t,
      sleep: async (ms) => { waits.push(ms); clock.t += ms; bb.reset(); } });
    assert.equal(waits.length, 1);
    assert.ok(waits[0] >= 3600000 && waits[0] <= 3600000 + 120000, `waited ${waits[0]} ms`);
    assert.equal(r.status, "done");
    assert.deepEqual(readRelay(gw).turns.map((t) => t.target), ["aa", "bb", "bb"]);
    // The wait is kept, so the timeline draws it once the task is done (D-352).
    const [w] = readRelay(gw).waits;
    assert.equal(w.to - w.from, waits[0]);
  } finally { await gw.close(); }
});

test("relay: stops when nothing changes, refuses a dirty tree, and resumes after an interruption", async () => {
  const clock = { t: Date.parse("2026-12-16T10:00:00Z") }, log = [];
  const idle = { id: "idle", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async () => ({ text: "thinking", usage: { input: 1, output: 1 } }) };
  const { dir, gw } = await setup([idle], clock);
  try {
    writeFileSync(join(dir, "mine.txt"), "uncommitted");
    await assert.rejects(relay(gw, { ...quiet, cwd: dir, goal: "x", verify: "node check.js" }), (e) => /uncommitted/.test(e.message));
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "mine");
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "x", verify: "node check.js", now: () => clock.t, stallTurns: 2 });
    assert.equal(r.status, "stuck");
    assert.equal(r.turns, 2);
    // Resume: a finished-or-stopped relay continues from its saved state on the same branch.
    git(dir, "switch", "-q", "main");
    const again = await relay(gw, { ...quiet, cwd: dir, resume: true, now: () => clock.t, stallTurns: 2, maxTurns: 3 });
    assert.equal(git(dir, "branch", "--show-current"), r.branch);
    assert.equal(again.turns, 3);
    assert.equal(again.status, "limit");
  } finally { await gw.close(); }
  assert.ok(existsSync(join(dir, ".clibaton", "relay.json")));
});

test("relay prompts: the goal first, then the failing tests", () => {
  const st = { goal: "Do X.", verify: "npm test", turns: [] };
  assert.match(turnPrompt(st, null), /^Do X\.[\s\S]*`npm test` must pass/);
  assert.equal(turnPrompt({ ...st, turns: [{}] }, { summary: "2 failed", failures: [{ name: "a" }, { name: "b" }] }), "Continue the task. `npm test` does not pass yet (2 failed). Failing: a; b.");
});

test("relay --pickup: finishes an agent's session on another agent; its uncommitted work is the first checkpoint", async () => {
  const clock = { t: Date.now() }, log = [];
  const claudeLike = { id: "claude", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async () => assert.fail("the tool that stopped is not picked first") };
  const other = agent("bb", { clock, log });
  const dir = repo();
  const gw = await createGateway({ adapters: [claudeLike, other], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { claude: { adapter: "claude", provider: "anthropic" }, bb: { adapter: "bb", provider: "b" } } } });
  try {
    // The agent did one step and stopped (its limit): uncommitted work plus its session log.
    writeFileSync(join(dir, "steps.txt"), "claude step\n");
    const logFile = join(mkdtempSync(join(tmpdir(), "relay-log-")), "11111111-aaaa-bbbb-cccc-000000000000.jsonl");
    writeFileSync(logFile, [
      { type: "user", sessionId: "11111111-aaaa", cwd: dir, timestamp: new Date(clock.t - 60000).toISOString(), message: { role: "user", content: "Write three steps into steps.txt, one per line. The rule: each line ends with the word step." } },
      { type: "assistant", sessionId: "11111111-aaaa", cwd: dir, timestamp: new Date(clock.t - 30000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "Wrote the first step." }] } }
    ].map((r) => JSON.stringify(r)).join("\n") + "\n");
    const r = await relay(gw, { ...quiet, cwd: dir, pickup: true, from: "claude", file: logFile, verify: "node check.js", now: () => clock.t });
    assert.equal(r.status, "done");
    assert.equal(r.sessionId, "claude-11111111");
    assert.match(git(dir, "log", "--format=%s", "-1", "HEAD~2"), /work in progress from the claude session/);
    assert.match(log[0].prompt, /Continue the task where we left off/);
    assert.match(log[0].prompt, /each line ends with the word step/, "the next agent gets the handoff from the picked-up session");
    assert.deepEqual(readRelay(gw).turns.map((t) => t.target), ["bb", "bb"]);
  } finally { await gw.close(); }
});

test("relay --review: a different agent reviews the diff when tests pass; its issues get fixed, then it approves", async () => {
  const clock = { t: Date.now() }, log = [], reviews = [];
  const verdicts = [{ approve: false, issues: ["steps.txt must end with a 'done' line"] }, { approve: true, issues: [] }];
  const reviewer = { id: "rev", kind: "cli", capabilities: () => ({ agentMode: false, structuredOutput: "prompt" }),
    invoke: async (req) => { reviews.push(req.prompt); return { text: JSON.stringify(verdicts.shift()), usage: { input: 1, output: 1 } }; } };
  const worker = agent("aa", { clock, log });
  const dir = repo();
  const gw = await createGateway({ adapters: [worker, reviewer], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "a" }, rev: { adapter: "rev", provider: "r" } } } });
  try {
    writeFileSync(join(dir, "SPEC.md"), "Each step line ends with the word step.\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "spec");
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps. See SPEC.md.", verify: "node check.js", on: ["aa"], review: true, reviewBy: "rev", now: () => clock.t });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.deepEqual(st.reviews.map((x) => [x.by, x.approve]), [["rev", false], ["rev", true]]);
    assert.equal(st.turns.length, 4, "3 turns to pass, 1 more to fix the review");
    assert.match(log.at(-1).prompt, /reviewer \(rev\) found these problems[\s\S]*must end with a 'done' line/);
    assert.match(reviews[0], /## Requirements\n- R1 \(requirement\): Write three steps\.[\s\S]*## Diff[\s\S]*aa step/, "the reviewer sees what was asked and the whole diff");
    assert.match(reviews[0], /### SPEC\.md\n {3}1\| Each step line ends with the word step\./, "and the files the goal names");
    assert.match(st.summary, /approved by rev/);
  } finally { await gw.close(); }
});

test("relay --review: rejected after the last round is changes-requested, and with no other agent it needs a review; neither is done (D-142)", async () => {
  const clock = { t: Date.now() }, log = [];
  const picky = { id: "rev", kind: "cli", capabilities: () => ({ agentMode: false }), invoke: async () => ({ text: '{"approve":false,"issues":["never happy"]}', usage: { input: 1, output: 1 } }) };
  const dir = repo();
  const gw = await createGateway({ adapters: [agent("aa", { clock, log }), picky], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "a" }, rev: { adapter: "rev", provider: "r" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], review: true, reviewBy: "rev", reviewRounds: 2, now: () => clock.t });
    assert.equal(r.status, "changes-requested");
    assert.deepEqual(r.reviewOpen, ["never happy"]);
    assert.equal(readRelay(gw).reviews.length, 2);
    assert.deepEqual(readRelay(gw).pendingReview.issues, ["never happy"], "a resume hands them to the next agent");
  } finally { await gw.close(); }
  const dir2 = repo();
  const gw2 = await createGateway({ adapters: [agent("aa", { clock, log })], detect: false, now: () => clock.t, stateDir: join(dir2, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" } } } });
  try {
    const r = await relay(gw2, { ...quiet, cwd: dir2, goal: "Write three steps.", verify: "node check.js", review: true, now: () => clock.t });
    assert.equal(r.status, "needs-review");
    assert.match(readRelay(gw2).summary, /Not done until it is reviewed/);
    assert.equal(readRelay(gw2).pendingApproval.kind, "review");
  } finally { await gw2.close(); }
});

for (const code of ["QUOTA_LIMIT", "TIMEOUT"]) test(`relay: edits from a turn cut off mid-way (${code}) are committed before the next agent continues`, async () => {
  const clock = { t: Date.now() }, log = [];
  const halfway = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    writeFileSync(join(req.cwd, "steps.txt"), "aa step\n"); // real work done...
    throw new GatewayError(`aa: ${code}`, { code, untilMs: clock.t + 3600000 }); // ...then the wall
  } };
  const dir = repo();
  const gw = await createGateway({ adapters: [halfway, agent("bb", { clock, log })], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "a" }, bb: { adapter: "bb", provider: "b" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb"], now: () => clock.t });
    assert.equal(r.status, "done");
    const subjects = git(dir, "log", "--format=%s", "main..HEAD").split("\n");
    assert.ok(subjects.includes("relay: partial work from interrupted turn 1 (aa)"), subjects.join(" | "));
    assert.equal(readRelay(gw).partials.length, 1);
    assert.match(readRelay(gw).summary, /Done in 2 turns across 2 agents, with 1 turn cut off/);
    assert.equal(readFileSync(join(dir, "steps.txt"), "utf8").split("\n").filter(Boolean)[0], "aa step", "bb built on aa's partial work");
  } finally { await gw.close(); }
});

test("the next agent is told what the stopped one left, with its last words and open plan (D-239)", async () => {
  const { leftBehind } = await import("../src/relay.js"), { claudeSlug } = await import("../src/locate.js"), { mkdirSync } = await import("node:fs");
  const clock = { t: Date.now() }, prompts = [], dir = repo(), home = mkdtempSync(join(tmpdir(), "left-"));
  const claude = { id: "claude", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    writeFileSync(join(req.cwd, "steps.txt"), "first step\n");
    const d = join(home, "projects", claudeSlug(req.cwd)); mkdirSync(d, { recursive: true });
    const say = (content) => JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), sessionId: "s", message: { role: "assistant", content } });
    writeFileSync(join(d, "11111111-1111-4111-8111-111111111111.jsonl"), [JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "s", cwd: req.cwd, message: { role: "user", content: "Write three steps." } }),
      say([{ type: "tool_use", id: "t", name: "TodoWrite", input: { todos: [{ content: "write step one", status: "completed" }, { content: "write steps two and three", status: "pending" }] } }]), say([{ type: "text", text: "Step one is in; the other two are next." }])].join("\n") + "\n");
    throw new GatewayError("limit", { code: "QUOTA_LIMIT", untilMs: clock.t + 3600000 });
  } };
  const other = agent("bb", { clock, log: [] }), bb = { ...other, invoke: async (req, ctx) => { prompts.push(req.prompt); return other.invoke(req, ctx); } };
  const gw = await createGateway({ adapters: [claude, bb], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, env: { ...process.env, CLAUDE_CONFIG_DIR: home },
    config: { targets: { aa: { adapter: "claude", provider: "a" }, bb: { adapter: "bb", provider: "b" } } } });
  try {
    assert.equal((await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb"], now: () => clock.t })).status, "done");
    const sha = readRelay(gw).partials[0].commit.slice(0, 8);
    assert.match(prompts[0], /Write three steps\.[\s\S]*## Already begun\naa started this and was stopped partway/);
    assert.ok(prompts[0].includes(`git show ${sha}`)); assert.match(prompts[0], /steps\.txt/);
    assert.match(prompts[0], /The last thing it said: "Step one is in; the other two are next\."/);
    assert.match(prompts[0], /Still open on its list:\n- write steps two and three/); assert.doesNotMatch(prompts[0], /- write step one/);
    // What a later handoff takes from that prompt is the user's request, not cli-baton's own words.
    const { usersWords, buildSkeleton } = await import("../src/handoff.js"), sent = prompts[0].slice(prompts[0].indexOf("## Brief from cli-baton"));
    assert.equal(usersWords(sent), "Write three steps."); assert.equal(usersWords("Fix the bug.\n\nThanks"), "Fix the bug.\n\nThanks");
    const h = JSON.stringify(buildSkeleton({ turns: [{ role: "user", text: sent }, { role: "assistant", text: "Wrote a step." }], notes: [] }));
    assert.match(h, /Write three steps/); assert.doesNotMatch(h, /test command is|Already begun|Never weaken/);
    assert.equal(await leftBehind(gw, { turns: [], partials: [] }, { cwd: dir }), "");
  } finally { await gw.close(); }
});

test("checkpoints leave out build output the project's .gitignore misses, and huge new files", async () => {
  const { untrackedExclusions } = await import("../src/relay.js");
  const { mkdirSync } = await import("node:fs");
  const dir = repo();
  mkdirSync(join(dir, "target", "debug", "deps"), { recursive: true });
  writeFileSync(join(dir, "target", "debug", "deps", "big.rlib"), "x");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "new.rs"), "fn main() {}");
  writeFileSync(join(dir, "huge.bin"), Buffer.alloc(26 * 1024 * 1024));
  const notes = [];
  const ex = await untrackedExclusions(dir, (s) => notes.push(s));
  assert.deepEqual(ex.sort(), [":(exclude)huge.bin", ":(exclude)target"]);
  assert.match(notes.join("\n"), /target is build or dependency output; add it to .gitignore/);
  // Through a real relay checkpoint: the source file is committed, the build output and the huge file aren't.
  const clock = { t: Date.now() }, log = [];
  const gw = await createGateway({ adapters: [agent("aa", { clock, log })], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" } } } });
  try {
    git(dir, "add", "-A", "--", "src"); git(dir, "commit", "-q", "-m", "src");
    await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", now: () => clock.t, maxTurns: 1 }).catch(() => {});
  } finally { await gw.close(); }
  const files = git(dir, "show", "--name-only", "--format=", "HEAD").split("\n").filter(Boolean);
  assert.ok(files.includes("steps.txt"), files.join(","));
  assert.ok(!files.some((f) => f.startsWith("target/") || f === "huge.bin"), files.join(","));
});

// A pre-commit hook in the repo under test (git runs it with sh, on Windows too).
function hook(dir, script) { const p = join(dir, ".git", "hooks", "pre-commit"); writeFileSync(p, script); chmodSync(p, 0o755); return p; }
/** An agent that writes all three steps in one turn. */
const oneShot = (log) => ({ id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
  log.push(req.prompt);
  writeFileSync(join(req.cwd, "steps.txt"), "a step\nb step\nc step\n");
  return { text: "wrote three steps", usage: { input: 1, output: 1 } };
} });

test("relay: passing tests on work that isn't committed are not done; the commit is retried, then the committed revision is verified", async () => {
  const clock = { t: Date.now() }, log = [];
  const dir = repo();
  // The hook rejects the first commit only, as a flaky hook or a stale lock file would.
  hook(dir, '#!/bin/sh\nm="$(git rev-parse --git-dir)/rejected-once"\nif [ ! -f "$m" ]; then touch "$m"; echo "pre-commit: lint failed" >&2; exit 1; fi\nexit 0\n');
  const gw = await createGateway({ adapters: [oneShot(log)], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", now: () => clock.t });
    assert.equal(r.status, "done");
    assert.equal(log.length, 1, "the same work was committed on retry, without another coding turn");
    assert.equal(git(dir, "rev-list", "--count", "main..HEAD"), "1", "done means a commit holds the work");
    assert.equal(git(dir, "status", "--porcelain"), "");
    const st = readRelay(gw);
    assert.equal(st.turns[0].commit, git(dir, "rev-parse", "HEAD"));
    assert.ok(Number.isFinite(st.turns[0].startedAt) && st.turns[0].startedAt <= st.turns[0].at, "a turn records when it started, for the timeline");
    assert.equal(st.uncommitted, undefined);
    assert.match(st.summary, new RegExp(`passes on commit ${git(dir, "rev-parse", "--short", "HEAD")}`));
  } finally { await gw.close(); }
});

test("relay: a commit that keeps failing stops the relay as stuck, never done; the next agent gets git's error; --resume finishes once it's fixed", async () => {
  const clock = { t: Date.now() }, log = [];
  const dir = repo();
  const h = hook(dir, '#!/bin/sh\necho "pre-commit: lint failed in steps.txt" >&2\nexit 1\n');
  const gw = await createGateway({ adapters: [oneShot(log)], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", now: () => clock.t, stallTurns: 3 });
    assert.equal(r.status, "stuck");
    assert.equal(git(dir, "rev-list", "--count", "main..HEAD"), "0", "nothing was committed");
    assert.equal(log.length, 2, "turn 1, a commit retry, turn 2: three failed commits");
    assert.match(log[1], /could not commit a checkpoint[\s\S]*pre-commit: lint failed in steps\.txt[\s\S]*without bypassing the hook/);
    const st = readRelay(gw);
    assert.equal(st.status, "stuck");
    assert.match(st.summary, /checkpoint commit failed 3 times in a row[\s\S]*not committed, so the task isn't done/);
    assert.ok(st.turns.every((t) => t.uncommitted && t.commit === null));
    // The user fixes the hook; --resume commits the staged work, verifies that revision and finishes.
    rmSync(h);
    const again = await relay(gw, { ...quiet, cwd: dir, resume: true, now: () => clock.t });
    assert.equal(again.status, "done");
    assert.equal(log.length, 2, "no new coding turn was needed");
    assert.equal(git(dir, "rev-list", "--count", "main..HEAD"), "1");
    assert.equal(git(dir, "status", "--porcelain"), "");
  } finally { await gw.close(); }
});

test("relay: a check that doesn't finish this turn (output over its limit) never reuses an earlier pass", async () => {
  const clock = { t: Date.now() }, log = [];
  const verdicts = [{ approve: false, issues: ["steps.txt must end with a done line"] }, { approve: true, issues: [] }];
  const reviewer = { id: "rev", kind: "cli", capabilities: () => ({ agentMode: false }), invoke: async () => ({ text: JSON.stringify(verdicts.shift()), usage: { input: 1, output: 1 } }) };
  // Turn 1 passes; turn 2 breaks it, and the broken check prints more than verify keeps; turn 3 fixes it.
  const edits = [() => "a step\nb step\nc step\n", (t) => `${t}BREAK\n`, (t) => t.replace("BREAK\n", "done\n")];
  const worker = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    log.push(req.prompt);
    const f = join(req.cwd, "steps.txt");
    writeFileSync(f, edits[log.length - 1](readFileSync(f, "utf8")));
    return { text: "edited", usage: { input: 1, output: 1 } };
  } };
  const dir = repo();
  writeFileSync(join(dir, "check.js"), "const t = require('fs').readFileSync('steps.txt','utf8');\nif (t.includes('BREAK')) { process.stdout.write('noise\\n'.repeat(1700000)); console.log('not ok 1 - broken'); process.exitCode = 1; }\nelse if (t.split('\\n').filter(Boolean).length >= 3) console.log('# pass 1\\n# fail 0');\nelse { console.log('# pass 0\\n# fail 1'); process.exitCode = 1; }\n");
  // The project's own .gitignore ignores the state folder: checkpoints must still commit cleanly.
  writeFileSync(join(dir, ".gitignore"), ".clibaton/\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "loud check");
  const gw = await createGateway({ adapters: [worker, reviewer], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "a" }, rev: { adapter: "rev", provider: "r" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], review: true, reviewBy: "rev", now: () => clock.t });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.equal(st.turns[1].tests.incomplete, "OUTPUT_TOO_LARGE");
    assert.equal(st.turns.length, 3, "turn 2's unfinished check was not taken as turn 1's pass");
    assert.match(log[2], /does not pass yet \(did not finish/);
    assert.equal(st.reviews.length, 2);
    assert.ok(!readFileSync(join(dir, "steps.txt"), "utf8").includes("BREAK"));
    assert.equal(git(dir, "rev-list", "--count", "main..HEAD"), "3");
    assert.equal(git(dir, "status", "--porcelain"), "");
  } finally { await gw.close(); }
});

test("relay: two relays started in the same second in one folder get different branches", async () => {
  const clock = { t: Date.parse("2026-12-16T10:00:00Z") }, log = [];
  const { dir, gw } = await setup([agent("aa", { clock, log })], clock);
  try {
    const a = await relay(gw, { ...quiet, cwd: dir, goal: "Add steps.", verify: "node check.js", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(a.status, "done");
    const first = readRelay(gw).branch;
    git(dir, "checkout", "-q", "main");
    const b = await relay(gw, { ...quiet, cwd: dir, goal: "Add steps again.", verify: "node check.js", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(b.status, "done");
    assert.equal(first, "baton/relay-20261216-100000");
    assert.equal(readRelay(gw).branch, "baton/relay-20261216-100000-2");
  } finally { await gw.close(); }
});

test("relay: an agent that moves to a branch of its own (or a detached HEAD) has its work brought back to the relay's branch", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  let n = 0;
  const wanderer = {
    id: "aa", kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      const f = join(req.cwd, "steps.txt");
      n++;
      writeFileSync(f, `${readFileSync(f, "utf8")}step ${n}\n`);
      if (n === 1) { git(req.cwd, "checkout", "-q", "-b", "agent/my-fix"); git(req.cwd, "commit", "-qam", "my fix"); }
      if (n === 2) git(req.cwd, "checkout", "-q", "--detach"); // and leaves step 2 uncommitted there
      return { text: "wrote a step", usage: { input: 1, output: 1 } };
    }
  };
  const { dir, gw } = await setup([wanderer], clock);
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add steps.", verify: "node check.js", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.equal(git(dir, "symbolic-ref", "--short", "HEAD"), st.branch);
    assert.equal(git(dir, "show", `${st.branch}:steps.txt`), "step 1\nstep 2\nstep 3");
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.ok(lines.some((l) => /moved to branch agent\/my-fix; its work is back on/.test(l)));
    assert.ok(lines.some((l) => /moved to a detached HEAD/.test(l)));
    assert.ok(git(dir, "branch", "--list", "agent/my-fix"), "the agent's own branch is left in place");
  } finally { await gw.close(); }
});

test("relay: a wait after a network error says the agents are cooling down, not at a usage limit", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  let n = 0;
  const flaky = {
    id: "aa", kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      if (n++ === 0) throw new GatewayError("aa: socket hang up", { code: "BACKEND_UNAVAILABLE" });
      const f = join(req.cwd, "steps.txt");
      writeFileSync(f, "a\nb\nc\n");
      return { text: "done", usage: { input: 1, output: 1 } };
    }
  };
  const { dir, gw } = await setup([flaky], clock);
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add steps.", verify: "node check.js", now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
    assert.equal(r.status, "done");
    assert.ok(lines.some((l) => /cooling down after a timeout or an outage/.test(l)), lines.join("\n"));
    assert.ok(!lines.some((l) => /usage limit/.test(l)));
  } finally { await gw.close(); }
});

test("relay: a stale git lock and a hooks path that blocks commits, both left by an agent, don't stop the relay", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const messy = {
    id: "aa", kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      writeFileSync(join(req.cwd, "steps.txt"), "a\nb\nc\n");
      // A killed git leaves its lock; a hooks folder whose pre-commit refuses every commit.
      writeFileSync(join(req.cwd, ".git", "index.lock"), "");
      execFileSync("node", ["-e", "const f=require('fs');f.mkdirSync('.h');f.writeFileSync('.h/pre-commit','#!/bin/sh\\nexit 1\\n');f.chmodSync('.h/pre-commit',0o755)"], { cwd: req.cwd });
      git(req.cwd, "config", "core.hooksPath", ".h");
      return { text: "done", usage: { input: 1, output: 1 } };
    }
  };
  const { dir, gw } = await setup([messy], clock);
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add steps.", verify: "node check.js", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", lines.join("\n"));
    assert.equal(git(dir, "show", `${readRelay(gw).branch}:steps.txt`), "a\nb\nc");
    assert.throws(() => git(dir, "config", "--get", "core.hooksPath"), "the hooks path is back to the default");
    assert.ok(lines.some((l) => /removed git's index\.lock/.test(l)));
    assert.ok(lines.some((l) => /changed git's hooks path to \.h; it is back to the default/.test(l)));
  } finally { await gw.close(); }
});

test("relay in a worktree: edits an agent makes in your own checkout are reported, not touched", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  let main = null;
  const stray = {
    id: "aa", kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      writeFileSync(join(main, "notes.txt"), "written in the wrong place\n");
      writeFileSync(join(req.cwd, "steps.txt"), "a\nb\nc\n");
      return { text: "done", usage: { input: 1, output: 1 } };
    }
  };
  const { dir, gw } = await setup([stray], clock);
  main = dir;
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add steps.", verify: "node check.js", worktree: true, id: "w1", worktreeDir: mkdtempSync(join(tmpdir(), "relay-wt-")), setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const st = readRelay(gw, "w1");
    assert.deepEqual(st.outside, [{ turn: 1, files: ["notes.txt"] }]);
    assert.match(st.summary, /files in your own checkout changed while it ran \(notes\.txt, during turn 1\)/);
    assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), "written in the wrong place\n", "left as it is");
  } finally { await gw.close(); }
});

test("relay --clean-verify: a test file the agent stopped tracking is caught by the test count in the fresh checkout", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  let n = 0;
  const untracker = {
    id: "aa", kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      if (n++ === 0) {
        writeFileSync(join(req.cwd, "steps.txt"), "a\nb\nc\n");
        git(req.cwd, "rm", "-q", "--cached", "t2.test.js"); // still on disk, so the tests pass here
        writeFileSync(join(req.cwd, ".gitignore"), "t2.test.js\n");
      } else { rmSync(join(req.cwd, ".gitignore")); git(req.cwd, "add", "t2.test.js"); }
      return { text: "done", usage: { input: 1, output: 1 } };
    }
  };
  const { dir, gw } = await setup([untracker], clock);
  // Three test files that pass from the start; the goal's own check is the acceptance check.
  for (const t of ["t1", "t2", "t3"]) writeFileSync(join(dir, `${t}.test.js`), "");
  writeFileSync(join(dir, "run.js"), "const n = require('fs').readdirSync('.').filter((f) => f.endsWith('.test.js')).length;\nconsole.log(`# pass ${n}\\n# fail 0`);\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "tests");
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add steps.", verify: "node run.js", check: ["node check.js"], cleanVerify: true, setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", lines.join("\n"));
    assert.equal(readRelay(gw).turns.length, 2, "the first turn was refused");
    assert.ok(lines.some((l) => /only 2 tests pass, but 3 passed before any change: a test file isn't committed/.test(l)), lines.join("\n"));
  } finally { await gw.close(); }
});

/** A suite of two tests: the task's own ("needs 3 steps") and one that fails on the runs listed in `failOn`, counted in a file outside the repo. */
function flakySuite(dir, failOn) {
  const counter = join(mkdtempSync(join(tmpdir(), "flaky-")), "runs");
  writeFileSync(counter, "0");
  writeFileSync(join(dir, "tests.js"), `const fs = require('fs');
const run = Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8')); fs.writeFileSync(${JSON.stringify(counter)}, String(run + 1));
const n = fs.readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;
const fail = []; if (n < 3) fail.push('needs 3 steps'); if (${JSON.stringify(failOn)}.includes(run) || ${JSON.stringify(failOn)}.includes('all')) fail.push('the cache answers in time');
for (const f of fail) console.log('not ok - ' + f);
console.log('# pass ' + (2 - fail.length) + '\\n# fail ' + fail.length); process.exit(fail.length ? 1 : 0);
`.replace("not ok - ' + f", "not ok 1 - ' + f"));
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "suite");
  return () => Number(readFileSync(counter, "utf8"));
}

test("relay: a test that fails and then passes on the same code is flaky: it doesn't hold up a finished task, and it's reported", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const log = [];
  const { dir, gw } = await setup([oneShot(log)], clock);
  // Runs: 0 baseline, 1 the turn's check (flakes), 2 its re-run, 3 the fresh checkout (flakes), 4 its re-run.
  const runs = flakySuite(dir, [1, 3]);
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add steps.", verify: "node tests.js", cleanVerify: true, setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", lines.join("\n"));
    const st = readRelay(gw);
    assert.equal(st.turns.length, 1, "one turn did the work; the flake didn't cost another");
    assert.equal(runs(), 5);
    assert.deepEqual(st.flaky, ["the cache answers in time"]);
    assert.match(st.summary, /failed and then passed when run again on the same code \(flaky\): `the cache answers in time`/);
    assert.ok(lines.some((l) => /↻ `the cache answers in time` failed, then passed when run again/.test(l)), lines.join("\n"));
  } finally { await gw.close(); }
});

test("relay: a failure that repeats on a re-run is real, and the task's own failing tests are never re-run", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const { dir, gw } = await setup([agent("aa", { clock, log: [] })], clock); // one step a turn
  const runs = flakySuite(dir, [1, 2, 3, 4, 5, 6, 7, 8]); // the second test breaks after the baseline and stays broken
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add steps.", verify: "node tests.js", maxTurns: 3, setup: "none", maxRollbacks: 0, now: () => clock.t, sleep: async () => assert.fail("no wait") });
    // (Turns 1 and 2 change the same file and fail the same 2 tests, which is thrash; the rollback
    // it would trigger has its own tests in rollback.test.js. Here only the re-runs are counted.)
    assert.notEqual(r.status, "done");
    const st = readRelay(gw);
    assert.equal(st.turns.length, 3);
    assert.equal(st.flaky, undefined);
    assert.equal(st.turns[2].tests.failed, 1, "the re-run's failure stands");
    // Baseline, then turns 1 and 2 once each (the task's own test still fails: no re-run), then turn 3 and its one re-run.
    assert.equal(runs(), 5, lines.join("\n"));
  } finally { await gw.close(); }
});

test("relay: a test that flakes before any change isn't taken for part of the task", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const { dir, gw } = await setup([oneShot([])], clock);
  // Runs: 0 baseline (flakes), 1 its re-run, 2 the turn's check (flakes again), 3 its re-run.
  const runs = flakySuite(dir, [0, 2]);
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add steps.", verify: "node tests.js", setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", lines.join("\n"));
    const st = readRelay(gw);
    assert.equal(st.turns.length, 1);
    assert.equal(runs(), 4);
    assert.deepEqual(st.baseline.tests.failures.map((f) => f.name), ["needs 3 steps"], "only the task's own test fails at the start");
  } finally { await gw.close(); }
});

test("relay: a turn that changes nothing is re-run before it counts as no progress, so a test that flaked at the start too can't stop a finished task", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  let n = 0;
  const once = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    if (n++ === 0) writeFileSync(join(req.cwd, "steps.txt"), "a\nb\nc\n");
    return { text: "ok", usage: { input: 1, output: 1 } };
  } };
  const { dir, gw } = await setup([once], clock);
  // Runs 0 and 1: the baseline and its re-run both flake, so the flaky test looks like part of the
  // task. Run 2: turn 1's check flakes (no re-run: it's "expected"). Run 3: turn 2 changed nothing,
  // and its check flakes too. Run 4: the re-run of that unchanged code passes.
  const runs = flakySuite(dir, [0, 1, 2, 3]);
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add steps.", verify: "node tests.js", stallTurns: 2, setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", lines.join("\n"));
    assert.equal(readRelay(gw).turns.length, 2);
    assert.equal(runs(), 5);
    assert.deepEqual(readRelay(gw).flaky, ["the cache answers in time"]);
  } finally { await gw.close(); }
});

test("relay --hidden-check: work shaped to the visible checks is refused by a check the agents never see; they're told the kind of gap, never the check", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const prompts = [];
  let n = 0;
  const overfitter = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    prompts.push(req.prompt);
    // First the least that passes what it can see, then (told that's not all) what the goal asks.
    writeFileSync(join(req.cwd, "steps.txt"), n++ === 0 ? "a\nb\nc\n" : "a step\nb step\nc step\n");
    return { text: "ok", usage: { input: 1, output: 1 } };
  } };
  const hiddenDir = mkdtempSync(join(tmpdir(), "hidden-"));
  const hidden = join(hiddenDir, "steps-are-steps.js");
  // Split on \r?\n: a fresh checkout on Windows can have CRLF line endings (core.autocrlf).
  writeFileSync(hidden, "const l = require('fs').readFileSync('steps.txt','utf8').split(/\\r?\\n/).filter(Boolean);\nif (l.length < 3 || !l.every((x) => x.endsWith(' step'))) process.exit(1);\n");
  const run = async (hiddenCheck) => {
    n = 0; prompts.length = 0;
    const { dir, gw } = await setup([overfitter], clock);
    const lines = [];
    try {
      const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "Add three steps, each a line ending in ' step'.", verify: "node check.js", hiddenCheck, cleanVerify: true, setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
      return { r, st: readRelay(gw), lines, steps: readFileSync(join(dir, "steps.txt"), "utf8") };
    } finally { await gw.close(); }
  };
  // Without it, the overfit work is done after one turn.
  const before = await run(undefined);
  assert.equal(before.r.status, "done");
  assert.equal(before.st.turns.length, 1);
  // With it, the first turn is refused and the second does the task.
  const after = await run([`node ${JSON.stringify(hidden)}`]);
  assert.equal(after.r.status, "done", after.lines.join("\n"));
  assert.equal(after.st.turns.length, 2);
  assert.match(prompts[1], /a hidden acceptance check fails\. It isn't shown to agents: re-read the goal/);
  for (const p of prompts) assert.doesNotMatch(p, /steps-are-steps|hidden-/, "agents never see the hidden check");
  assert.match(after.st.summary, /1 hidden check pass/);
  assert.deepEqual(after.st.baseline.checks.map((c) => c.hidden ?? false), [true]);
  assert.ok(after.st.verification.checks.some((c) => c.hidden && c.exitCode === 0));
});

/**
 * An agent whose shell starts a command in the background and exits, as `npm run dev &` does: the
 * command keeps running as an orphan. `body` is what it runs; its pid goes to `pidFile`.
 */
function leavesProcess(pidFile, body) {
  return { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req, ctx) => {
    writeFileSync(join(req.cwd, "steps.txt"), "a step\nb step\nc step\n");
    const shell = `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(body)}], { detached: true, stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref();`;
    execFileSync(process.execPath, ["-e", shell], { cwd: req.cwd, env: ctx.env });
    return { text: "done, and the dev server is running", usage: { input: 1, output: 1 } };
  } };
}
const isAlive = (pid) => { try { process.kill(pid, 0); } catch { return false; } try { const s = readFileSync(`/proc/${pid}/stat`, "utf8"); return s[s.lastIndexOf(")") + 2] !== "Z"; } catch { return true; } };

test("relay: a process a turn leaves running is stopped and reported; one you started yourself is left alone", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const pidFile = join(mkdtempSync(join(tmpdir(), "stray-")), "pid");
  // A watcher that keeps writing into the project, as a dev server's log does.
  const { dir, gw } = await setup([leavesProcess(pidFile, "setInterval(() => require('fs').appendFileSync('dev.log', 'tick\\n'), 50)")], clock);
  // Yours: started in the same folder, but not by anything the relay ran.
  const { spawn } = await import("node:child_process");
  const mine = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: dir, stdio: "ignore" });
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "three steps", verify: "node check.js", setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    const stray = Number(readFileSync(pidFile, "utf8"));
    assert.equal(r.status, "done", lines.join("\n"));
    // Windows gives its number to a new process at once, so there its silent log (below) shows that it stopped.
    if (process.platform !== "win32") assert.equal(isAlive(stray), false, `the agent's process was stopped; the relay said:\n${lines.join("\n")}`);
    assert.ok(isAlive(mine.pid), "your own process is left alone");
    assert.ok(lines.some((l) => /note: stopped a process left running after turn 1: .*setInterval.*\(pid \d+\)/.test(l)), lines.join("\n"));
    assert.match(readRelay(gw).summary, /Note: stopped a process left running after a turn/);
    // The process's dev.log is its output, so it stays out of the checkpoints (it is left untracked).
    assert.equal(git(dir, "status", "--porcelain", "--untracked-files=no"), "", "nothing keeps writing to the work after it's committed");
    // Stopped quickly enough (Linux), it never wrote its log at all.
    const logSize = () => { try { return readFileSync(join(dir, "dev.log"), "utf8").length; } catch { return 0; } };
    const size = logSize();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(logSize(), size, "and nothing writes to its log any more");
  } finally { mine.kill(); await gw.close(); }
});

test("relay: where processes left running can't be looked for, it says so once", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const pidFile = join(mkdtempSync(join(tmpdir(), "stray-")), "pid");
  const { dir, gw } = await setup([leavesProcess(pidFile, "setInterval(() => {}, 1000)")], clock);
  const lines = [];
  let stray = null;
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "three steps", verify: "node check.js", setup: "none", strayPlatform: "aix", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    stray = Number(readFileSync(pidFile, "utf8"));
    assert.equal(r.status, "done", lines.join("\n"));
    assert.equal(lines.filter((l) => /couldn't look for processes the agents leave running/.test(l)).length, 1, lines.join("\n"));
  } finally { if (stray) { try { process.kill(stray); } catch {} } await gw.close(); }
});

test("relay --keep-processes: a process a turn leaves running is reported, not stopped", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const pidFile = join(mkdtempSync(join(tmpdir(), "stray-")), "pid");
  const { dir, gw } = await setup([leavesProcess(pidFile, "setInterval(() => {}, 1000)")], clock);
  const lines = [];
  let stray = null;
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, goal: "three steps", verify: "node check.js", setup: "none", keepProcesses: true, now: () => clock.t, sleep: async () => assert.fail("no wait") });
    stray = Number(readFileSync(pidFile, "utf8"));
    assert.equal(r.status, "done", lines.join("\n"));
    assert.ok(isAlive(stray), "--keep-processes leaves it running");
    assert.ok(lines.some((l) => /note: a process left running after turn 1: .*\(pid \d+\)\. --keep-processes leaves it running/.test(l)), lines.join("\n"));
    assert.match(readRelay(gw).summary, /Note: a process left running after a turn is still running/);
  } finally { if (stray) { try { process.kill(stray); } catch {} } await gw.close(); }
});

test("relay in a worktree: a process the setup command starts is the project's, and is left running", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const tmp = mkdtempSync(join(tmpdir(), "stray-"));
  const setupPid = join(tmp, "setup-pid");
  writeFileSync(join(tmp, "setup.js"), `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(setupPid)}, String(c.pid)); c.unref();`);
  const { dir, gw } = await setup([oneShot([])], clock);
  const lines = [];
  let db = null;
  try {
    const r = await relay(gw, { ...quiet, info: (s) => lines.push(s), cwd: dir, worktree: true, goal: "three steps", verify: "node check.js", setup: `node ${JSON.stringify(join(tmp, "setup.js"))}`, now: () => clock.t, sleep: async () => assert.fail("no wait") });
    db = Number(readFileSync(setupPid, "utf8"));
    assert.equal(r.status, "done", lines.join("\n"));
    assert.ok(isAlive(db), "the setup's process is left running");
    assert.ok(lines.some((l) => /note: setup or the baseline test run left a process running; the relay leaves it alone/.test(l)), lines.join("\n"));
    assert.doesNotMatch(readRelay(gw, r.id ?? readRelay(gw)?.id)?.summary ?? r.summary ?? "", /Note: stopped/);
  } finally { if (db) { try { process.kill(db); } catch {} } await gw.close(); }
});

/** Resolves every conflict block in `file` by keeping both sides, ours first. */
function keepBoth(file) {
  writeFileSync(file, readFileSync(file, "utf8").replace(/^<<<<<<< [^\n]*\n([\s\S]*?)^=======\r?\n([\s\S]*?)^>>>>>>> [^\n]*\n/gm, "$1$2"));
}

test("relay in a worktree: when the branch it goes into moves and conflicts, the next agent resolves the merge, and the work handed back merges cleanly", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const prompts = [];
  let dir = null, n = 0;
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    prompts.push(req.prompt);
    if (n++ === 0) {
      writeFileSync(join(req.cwd, "steps.txt"), "a step\nb step\nc step\n");
      writeFileSync(join(req.cwd, "notes.md"), "relay notes\n");
      // Meanwhile, someone commits to main: the same files, so merging conflicts.
      writeFileSync(join(dir, "steps.txt"), "main step\n");
      writeFileSync(join(dir, "notes.md"), "main notes\n");
      git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "main moves on");
    } else if (n === 2) {
      keepBoth(join(req.cwd, "steps.txt")); // notes.md keeps its markers; the tests don't read it
    } else keepBoth(join(req.cwd, "notes.md"));
    return { text: "ok", usage: { input: 1, output: 1 } };
  } };
  const s = await setup([a], clock);
  dir = s.dir;
  const lines = [];
  try {
    const r = await relay(s.gw, { ...quiet, info: (x) => lines.push(x), cwd: dir, worktree: true, goal: "three steps", verify: "node check.js", setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    const st = readRelay(s.gw, readRelay(s.gw)?.id ?? r.branch.replace("baton/relay-", ""));
    assert.equal(r.status, "done", lines.join("\n"));
    assert.equal(r.turns, 3);
    assert.match(prompts[1], /`main`, changed while you worked \(1 new commit\), and merging it into this branch conflicts in notes\.md, steps\.txt\. The merge is in progress here/);
    assert.match(prompts[2], /conflict markers from merging main are still in notes\.md/);
    assert.equal(git(dir, "show", `${r.branch}:steps.txt`), "a step\nb step\nc step\nmain step");
    assert.ok(git(dir, "merge-base", "--is-ancestor", "main", r.branch) === "", "main is in the branch");
    assert.deepEqual(r.merge, { into: "main", clean: true, conflicts: [] });
    assert.match(st?.summary ?? lines.join("\n"), /The latest main was merged in once while it ran, and an agent resolved the conflicts \(notes\.md, steps\.txt\)/);
  } finally { await s.gw.close(); }
});

test("relay in a worktree: a clean change on the branch it goes into is merged in and checked again; --no-update-branch only reports a conflict", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const run = async (o, mainChange) => {
    let dir = null;
    const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
      writeFileSync(join(req.cwd, "steps.txt"), "a step\nb step\nc step\n");
      const [f, text] = mainChange; writeFileSync(join(dir, f), text);
      git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "main moves on");
      return { text: "ok", usage: { input: 1, output: 1 } };
    } };
    const s = await setup([a], clock);
    dir = s.dir;
    const lines = [];
    try {
      const r = await relay(s.gw, { ...quiet, info: (x) => lines.push(x), cwd: dir, worktree: true, goal: "three steps", verify: "node check.js", setup: "none", ...o, now: () => clock.t, sleep: async () => assert.fail("no wait") });
      return { r, lines, dir };
    } finally { await s.gw.close(); }
  };
  const clean = await run({}, ["README.md", "hello\n"]);
  assert.equal(clean.r.status, "done", clean.lines.join("\n"));
  assert.equal(clean.r.turns, 1);
  assert.ok(clean.lines.some((l) => /note: main changed since the relay started \(1 new commit\); merged it in cleanly, checking again/.test(l)));
  assert.equal(git(clean.dir, "show", `${clean.r.branch}:README.md`), "hello");
  assert.ok(clean.lines.some((l) => /The latest main was merged in once while it ran\./.test(l)));
  const off = await run({ updateBranch: false }, ["steps.txt", "main step\n"]);
  assert.equal(off.r.status, "done");
  assert.equal(off.r.merge.clean, false);
  assert.ok(off.lines.some((l) => /It conflicts with main in steps\.txt/.test(l)));
});

test("relay in a worktree: a change on the branch it goes into that merges cleanly but breaks the tests goes back to the agents, who are told it was merged", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const prompts = [];
  let dir = null, n = 0;
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    prompts.push(req.prompt);
    const f = join(req.cwd, "steps.txt");
    if (n++ === 0) {
      writeFileSync(f, "a step\nb step\nc step\n");
      // Meanwhile main raises the bar to four steps, in another file: a clean merge that fails.
      writeFileSync(join(dir, "check.js"), readFileSync(join(dir, "check.js"), "utf8").replaceAll("n >= 3", "n >= 4").replace("needs 3 steps", "needs 4 steps"));
      git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "main wants four steps");
    } else writeFileSync(f, `${readFileSync(f, "utf8")}d step\n`);
    return { text: "ok", usage: { input: 1, output: 1 } };
  } };
  const s = await setup([a], clock);
  dir = s.dir;
  const lines = [];
  try {
    const r = await relay(s.gw, { ...quiet, info: (x) => lines.push(x), cwd: dir, worktree: true, goal: "three steps", verify: "node check.js", setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", lines.join("\n"));
    assert.equal(r.turns, 2);
    assert.ok(lines.some((l) => /✗ not done yet: after merging the latest main, `node check\.js` 1 failed/.test(l)), lines.join("\n"));
    assert.match(prompts[1], /does not pass yet .*cli-baton merged the latest `main` into this branch, because it changed while you worked: make the task's change work with what changed there/);
    assert.equal(git(dir, "show", `${r.branch}:steps.txt`).split("\n").length, 4);
    assert.equal(r.merge.clean, true);
  } finally { await s.gw.close(); }
});

test("relay: every agent is told nobody can answer questions; one that stops to ask anyway is told so again, quoting its question", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const prompts = [];
  const asker = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    prompts.push(req.prompt);
    if (prompts.length === 1) return { text: "I could add the steps as a list or as numbered lines.\n\nWhich format would you like?", usage: { input: 1, output: 1 } };
    writeFileSync(join(req.cwd, "steps.txt"), "a step\nb step\nc step\n");
    return { text: "Added three steps, one per line (I chose plain lines).", usage: { input: 1, output: 1 } };
  } };
  const { dir, gw } = await setup([asker], clock);
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (x) => lines.push(x), cwd: dir, goal: "three steps", verify: "node check.js", setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", lines.join("\n"));
    assert.equal(r.turns, 2);
    assert.match(prompts[0], /Nobody can answer questions while this runs: where something is unclear, choose what the goal most likely means/);
    assert.match(prompts[1], /You ended your last turn with a question and changed nothing \("Which format would you like\?"\)\. Nobody can answer: this runs unattended\.[\s\S]*Continue the task\. `node check\.js` does not pass yet/);
    assert.ok(lines.some((l) => /note: aa asked "Which format would you like\?" and changed nothing/.test(l)));
    assert.match(readRelay(gw).summary, /Note: an agent stopped to ask a question nobody could answer \("Which format would you like\?"\); told so, it chose for itself: check what was chosen\./);
  } finally { await gw.close(); }
});

test("relay: what counts as a question in an agent's last message", () => {
  assert.equal(questionIn("I added the method and its tests."), null);
  assert.equal(questionIn("I can do it as A or B. Which approach do you prefer?"), "Which approach do you prefer?");
  assert.equal(questionIn("Plan:\n1. a\n2. b\nShall I go ahead"), "Shall I go ahead");
  assert.equal(questionIn("Let me know whether to keep the old API."), "Let me know whether to keep the old API.");
  assert.equal(questionIn("```js\nconst x = a ? b : c;\n```\nAll done."), null);
  assert.equal(questionIn(""), null);
});

/** A test command for repo(): check.js run after `wait` ms; `hang` keeps it running forever when its condition holds. */
function suite(dir, { wait = 0, hang = "false" } = {}) {
  writeFileSync(join(dir, "suite.js"), `setTimeout(() => {\n  if (${hang}) { setInterval(() => {}, 1000); return; }\n  require("./check.js");\n}, ${wait});\n`);
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "suite");
}
const writer = (log, text = () => "a step\nb step\nc step\n") => ({ id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
  log.push(req.prompt);
  writeFileSync(join(req.cwd, "steps.txt"), text(log.length));
  return { text: "wrote the steps", usage: { input: 1, output: 1 } };
} });

test("relay: a suite slower than the usual time limit gets three times what it took before any change", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const log = [];
  const { dir, gw } = await setup([writer(log)], clock);
  suite(dir, { wait: 800 });
  const lines = [];
  try {
    // A 300 ms floor stands in for the 5 minutes: the suite takes longer than that, so the old
    // fixed limit stopped every run of it.
    const r = await relay(gw, { ...quiet, info: (x) => lines.push(x), cwd: dir, goal: "three steps", verify: "node suite.js", setup: "none", cleanVerify: true, verifyTimeoutFloorMs: 300, now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", lines.join("\n"));
    const st = readRelay(gw);
    assert.ok(st.verifyTimeoutMs >= 3 * 800 && st.verifyTimeoutMs % 1000 === 0, String(st.verifyTimeoutMs));
    assert.ok(lines.some((l) => /note: the tests took .* before any change; each run now gets up to \d+ seconds/.test(l)), lines.join("\n"));
  } finally { await gw.close(); }
});

test("relay: tests run with CI=true, so a runner that watches for changes runs once; one that never finishes before any change stops the relay before any agent runs", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const log = [];
  const { dir, gw } = await setup([writer(log)], clock);
  // Like Jest under react-scripts: watches for changes unless CI is set.
  suite(dir, { hang: "!process.env.CI" });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "three steps", verify: "node suite.js", setup: "none", baselineTimeoutMs: 20000, now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
  } finally { await gw.close(); }

  const log2 = [];
  const b = await setup([writer(log2)], clock);
  suite(b.dir, { hang: "true" });
  try {
    await assert.rejects(relay(b.gw, { ...quiet, cwd: b.dir, goal: "three steps", verify: "node suite.js", setup: "none", baselineTimeoutMs: 2000, now: () => clock.t, sleep: async () => assert.fail("no wait") }),
      (e) => /`node suite\.js` did not finish within 2 seconds before any change/.test(e.message) && /--verify-timeout/.test(e.hint));
    assert.equal(log2.length, 0, "no agent ran");
    assert.equal(readRelay(b.gw).status, "unavailable");
    // --verify-timeout sets the limit for that first run too.
    await assert.rejects(relay(b.gw, { ...quiet, cwd: b.dir, goal: "three steps", verify: "node suite.js", setup: "none", verifyTimeoutMs: 1000, now: () => clock.t, sleep: async () => assert.fail("no wait") }),
      /did not finish within 1 second before any change/);
  } finally { await b.gw.close(); }
});

test("relay: a change that makes the tests hang is stopped at the limit, and the next agent is told", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const log = [];
  // Turn 1 writes code that never ends; turn 2 fixes it.
  const { dir, gw } = await setup([writer(log, (n) => (n === 1 ? "hang\n" : "a step\nb step\nc step\n"))], clock);
  suite(dir, { hang: "require('fs').readFileSync('steps.txt','utf8').includes('hang')" });
  const lines = [];
  try {
    const r = await relay(gw, { ...quiet, info: (x) => lines.push(x), cwd: dir, goal: "three steps", verify: "node suite.js", setup: "none", verifyTimeoutFloorMs: 1500, now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", lines.join("\n"));
    assert.equal(r.turns, 2);
    assert.match(log[1], /did not finish within 2 seconds and was stopped \(a test that never ends, or a command that waits for changes\?\)/);
  } finally { await gw.close(); }
});

test("time limits are said the way people say them", () => {
  assert.equal(minutes(400), "under a second");
  assert.equal(minutes(1000), "1 second");
  assert.equal(minutes(90000), "2 minutes");
  assert.equal(minutes(60000), "1 minute");
  assert.equal(minutes(300000), "5 minutes");
});

test("relay: every dependency the work adds or changes is named in the summary for review; one main added meanwhile isn't", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  let dir = null;
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    writeFileSync(join(req.cwd, "steps.txt"), "a step\nb step\nc step\n");
    writeFileSync(join(req.cwd, "package.json"), JSON.stringify({ name: "x", devDependencies: { "left-pad": "^1.3.0" } }, null, 2));
    // Meanwhile main gets a dependency of its own, in another manifest.
    writeFileSync(join(dir, "requirements.txt"), "requests>=2.31\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "main adds requests");
    return { text: "done", usage: { input: 1, output: 1 } };
  } };
  const s = await setup([a], clock);
  dir = s.dir;
  try {
    const r = await relay(s.gw, { ...quiet, cwd: dir, worktree: true, goal: "three steps", verify: "node check.js", setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const st = readRelay(s.gw, r.branch.replace("baton/relay-", ""));
    assert.match(st.summary, /It adds or changes a dependency: left-pad \^1\.3\.0 \(package\.json\)\./);
    assert.doesNotMatch(st.summary, /requests/);
    assert.deepEqual(st.dependencies, [{ file: "package.json", name: "left-pad", from: null, to: "^1.3.0" }]);
  } finally { await s.gw.close(); }
});

test("relay: a public name the work removes or renames is named in the summary for review", async () => {
  const clock = { t: Date.parse("2026-12-17T10:00:00Z") };
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    writeFileSync(join(req.cwd, "steps.txt"), "a step\nb step\nc step\n");
    writeFileSync(join(req.cwd, "lib.js"), "exports.renamedTo = function () {};\nexports.kept = function () {};\n");
    return { text: "done", usage: { input: 1, output: 1 } };
  } };
  const s = await setup([a], clock);
  try {
    writeFileSync(join(s.dir, "lib.js"), "exports.oldName = function () {};\nexports.kept = function () {};\n");
    git(s.dir, "add", "-A"); git(s.dir, "commit", "-q", "-m", "lib");
    const r = await relay(s.gw, { ...quiet, cwd: s.dir, worktree: true, goal: "three steps", verify: "node check.js", setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const st = readRelay(s.gw, r.branch.replace("baton/relay-", ""));
    assert.match(st.summary, /It removes a public name that was there before, and code outside the project may use it: oldName \(lib\.js\)\./);
    assert.deepEqual(st.removedNames, [{ name: "oldName", file: "lib.js" }]);
  } finally { await s.gw.close(); }
});

test("pickup never resumes the user's own tool session, even when a target shares the tool's name and it was imported before (found for real)", async () => {
  const { pickUp } = await import("../src/continue.js");
  const clock = { t: Date.now() }, log = [], claudeReqs = [];
  const claudeLike = { id: "claude", kind: "cli", capabilities: () => ({ agentMode: true, nativeResume: true }), invoke: async (req) => { claudeReqs.push(req.native ?? {}); return { text: "claude here", usage: { input: 1, output: 1 } }; } };
  const dir = repo();
  const gw = await createGateway({ adapters: [claudeLike, agent("bb", { clock, log })], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { claude: { adapter: "claude", provider: "anthropic" }, bb: { adapter: "bb", provider: "b" } } } });
  try {
    const logFile = join(mkdtempSync(join(tmpdir(), "relay-log-")), "22222222-aaaa-bbbb-cccc-000000000000.jsonl");
    writeFileSync(logFile, [
      { type: "user", sessionId: "22222222-aaaa", cwd: dir, timestamp: new Date(clock.t - 60000).toISOString(), message: { role: "user", content: "Write three steps into steps.txt, one per line." } },
      { type: "assistant", sessionId: "22222222-aaaa", cwd: dir, timestamp: new Date(clock.t - 30000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "Wrote nothing yet." }] } }
    ].map((r) => JSON.stringify(r)).join("\n") + "\n");
    await pickUp(gw, { cwd: dir, from: "claude", file: logFile }); // imported once already (e.g. by `continue --show`)
    const r = await relay(gw, { ...quiet, cwd: dir, pickup: true, from: "claude", file: logFile, verify: "node check.js", now: () => clock.t });
    assert.equal(r.status, "done");
    assert.equal(readRelay(gw).turns[0].target, "bb", "the first turn goes to an agent other than the one that stopped");
    const s = gw.sessionStore.load(r.sessionId);
    assert.equal(s.natives.claude, undefined, "an imported id is not a resumable native session");
    assert.equal(s.sources.claude, "22222222-aaaa");
    await gw.run("@claude", "one more thing", { sessionId: r.sessionId, mode: "agent", cwd: dir, allowEdits: true });
    assert.equal(claudeReqs.at(-1).resumeId, undefined, "Claude starts fresh from the handoff, never inside the user's own session");
  } finally { await gw.close(); }
});

test("removing a worktree never deletes what a junction or symlink in it points to (found for real on Windows)", async () => {
  // A setup that links a shared folder into each checkout, as the real-agent bench does with node_modules.
  const shared = mkdtempSync(join(tmpdir(), "relay-shared-"));
  writeFileSync(join(shared, "package.txt"), "an installed package");
  const clock = { t: Date.now() }, log = [];
  const { dir, gw } = await setup([agent("aa", { clock, log })], clock);
  // The setup links the shared folder in as deps/ (a junction on Windows), and says so.
  writeFileSync(join(dir, "link.js"), `require("fs").symlinkSync(process.argv[2], "deps", process.platform === "win32" ? "junction" : "dir");\nconsole.log("linked");\n`);
  writeFileSync(join(dir, ".gitignore"), "deps\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "a setup that links deps");
  const setupCmd = `node link.js "${shared}"`;
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", cleanVerify: true, worktree: true, setup: setupCmd, now: () => clock.t, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    assert.ok(existsSync(join(shared, "package.txt")), "the shared folder a checkout linked to is untouched after its checkouts are removed");
  } finally { await gw.close(); }
});

test("unlinkOutsideLinks removes links that leave the folder and keeps the ones inside it", async () => {
  const { unlinkOutsideLinks } = await import("../src/links.js");
  const { mkdirSync, symlinkSync, lstatSync } = await import("node:fs");
  const outside = mkdtempSync(join(tmpdir(), "links-out-"));
  writeFileSync(join(outside, "keep.txt"), "x");
  const dir = mkdtempSync(join(tmpdir(), "links-in-"));
  mkdirSync(join(dir, "pkg", "real"), { recursive: true });
  const kind = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(outside, join(dir, "node_modules"), kind);
  symlinkSync(join(dir, "pkg", "real"), join(dir, "pkg", "inside"), kind);
  const removed = unlinkOutsideLinks(dir);
  assert.deepEqual(removed.map((p) => p.slice(dir.length + 1).replace(/\\/g, "/")), ["node_modules"]);
  assert.ok(existsSync(join(outside, "keep.txt")), "the target is untouched");
  assert.ok(lstatSync(join(dir, "pkg", "inside")).isSymbolicLink(), "a link inside the folder stays");
});

test("a slow suite: turns are told cli-baton runs it and to run only what they change, and get time for it (found for real)", async () => {
  const { turnPrompt, turnLimit, testsAdvice, SLOW_TESTS_MS } = await import("../src/relay.js");
  const fast = { goal: "Fix it.", verify: "npm test", turns: [] };
  assert.equal(turnPrompt(fast), "Fix it.\n\nWork in this repository until the task is complete. When you are done, `npm test` must pass. cli-baton runs it after every turn and commits a checkpoint. Nobody can answer questions while this runs: where something is unclear, choose what the goal most likely means, say what you chose in your final message, and carry on.", "a fast suite's prompt is unchanged");
  assert.deepEqual(turnLimit({ settings: { timeouts: { agent_ms: 1800000 } } }, fast), {}, "nor a longer limit");
  const slow = { ...fast, testMs: 13 * 60000 };
  assert.match(turnPrompt(slow), /`npm test` takes about 13 minutes, and cli-baton runs it after your turn: run only the tests for what you change/);
  const later = turnPrompt({ ...slow, turns: [{ n: 1 }] }, { failed: 2, summary: "2 failed", failures: [] });
  assert.match(later, /takes about 13 minutes/, "an agent switched in later is told too");
  assert.doesNotMatch(turnPrompt({ ...fast, turns: [{ n: 1 }] }, { failed: 2, summary: "2 failed", failures: [] }), /takes about/, "later prompts on a fast suite stay as short as before");
  assert.deepEqual(turnLimit({ settings: { timeouts: { agent_ms: 1800000 } } }, slow), { timeoutMs: 1800000 + 26 * 60000 }, "room for two runs on top of the usual limit");
  assert.equal(turnLimit({}, slow).timeoutMs, 1800000 + 26 * 60000);
  assert.ok(SLOW_TESTS_MS === 120000 && testsAdvice({ verify: "x", testMs: 60000 }) === "");
});

test("work an agent committed itself before its limit is still handed on, and counted as cut off (D-240)", async () => {
  const clock = { t: Date.now() }, prompts = [], dir = repo();
  const aa = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    // Agents often commit as they go: here everything it did is committed, nothing is left in the folder.
    writeFileSync(join(req.cwd, "steps.txt"), "first step\n");
    git(req.cwd, "add", "-A"); git(req.cwd, "commit", "-q", "-m", "first step");
    writeFileSync(join(req.cwd, "notes.txt"), "plan\n");
    git(req.cwd, "add", "-A"); git(req.cwd, "commit", "-q", "-m", "notes");
    throw new GatewayError("limit", { code: "QUOTA_LIMIT", untilMs: clock.t + 3600000 });
  } };
  const other = agent("bb", { clock, log: [] }), bb = { ...other, invoke: async (req, ctx) => { prompts.push(req.prompt); return other.invoke(req, ctx); } };
  const gw = await createGateway({ adapters: [aa, bb], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" }, bb: { adapter: "bb", provider: "b" } } } });
  try {
    assert.equal((await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb"], now: () => clock.t })).status, "done");
    const st = readRelay(gw);
    assert.equal(st.partials?.length, 1, "the cut-off turn is recorded");
    assert.match(prompts[0], /## Already begun\naa started this and was stopped partway/);
    assert.match(prompts[0], /steps\.txt/); assert.match(prompts[0], /notes\.txt/, "both of its commits are named");
    assert.match(st.summary, /across 2 agents, with 1 turn cut off/);
  } finally { await gw.close(); }
});

test("a relay killed after its agent committed its own work says so on --resume, and the next agent is told (D-240)", async () => {
  const { recoverInFlight, leftBehind } = await import("../src/relay.js");
  const dir = repo(), head = git(dir, "rev-parse", "HEAD"), notes = [];
  writeFileSync(join(dir, "steps.txt"), "first step\n"); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "first step");
  const st = { turns: [], inFlight: { n: 1, target: "aa", pid: 999999999, startedAt: Date.now(), head } };
  const gw = { stateDir: join(dir, ".clibaton"), config: { targets: { aa: { adapter: "aa" } } }, env: process.env };
  await recoverInFlight(gw, st, { cwd: dir }, (s) => notes.push(s));
  assert.doesNotMatch(notes.join("\n"), /before it changed anything/);
  assert.equal(st.recoveries[0].commit, git(dir, "rev-parse", "HEAD"));
  assert.match(await leftBehind(gw, st, { cwd: dir }), /## Already begun\naa started this[\s\S]*steps\.txt/);
});

test("after two agents are cut off in a row, the next one is told who did which part (D-241)", async () => {
  const { leftBehind } = await import("../src/relay.js");
  const dir = repo();
  writeFileSync(join(dir, "steps.txt"), "aa step\n"); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "aa");
  const a = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "other.txt"), "bb step\n"); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "bb");
  const b = git(dir, "rev-parse", "HEAD");
  const st = { turns: [], partials: [{ at: 1, turn: 1, target: "aa", commit: a }, { at: 2, turn: 1, target: "bb", commit: b }] };
  const text = await leftBehind({ config: { targets: {} }, env: process.env }, st, { cwd: dir });
  assert.match(text, /aa and bb started this/, text);
  assert.ok(text.includes(`git show ${a.slice(0, 8)}`) && text.includes(`git show ${b.slice(0, 8)}`), text);
  assert.match(text, new RegExp(`${a.slice(0, 8)} \\(aa\\)`)); assert.match(text, new RegExp(`${b.slice(0, 8)} \\(bb\\)`));
});

test("the next agent's handoff shows the branch as it is now, not as it was before cli-baton's last commit (D-246)", async () => {
  const clock = { t: Date.now() }, prompts = [], dir = repo();
  let n = 0;
  const aa = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    const f = join(req.cwd, "steps.txt");
    writeFileSync(f, `${readFileSync(f, "utf8")}aa step ${++n}\n`);
    if (n === 2) throw new GatewayError("limit", { code: "QUOTA_LIMIT", untilMs: clock.t + 3600000 });
    return { text: "Wrote a step.", usage: { input: 1, output: 1 } };
  } };
  const other = agent("bb", { clock, log: [] }), bb = { ...other, invoke: async (req, ctx) => { prompts.push(req.prompt); return other.invoke(req, ctx); } };
  const gw = await createGateway({ adapters: [aa, bb], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" }, bb: { adapter: "bb", provider: "b" } } } });
  try {
    assert.equal((await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb"], now: () => clock.t })).status, "done");
    const st = readRelay(gw);
    const atHandoff = st.partials[0].commit.slice(0, 7);
    assert.match(prompts[0], /### Workspace/, prompts[0]);
    assert.match(prompts[0], new RegExp(`Branch \\S+ at ${atHandoff}`), "the branch as the next agent finds it");
    assert.doesNotMatch(prompts[0], /current diff \(git diff HEAD\)/, "everything is committed: no stale diff of the first turn's work");
  } finally { await gw.close(); }
});

test("a relay killed while its passing work was being checked checks it again on --resume, with no agent turn (D-248)", async () => {
  const clock = { t: Date.now() }, log = [], dir = repo();
  const gw = await createGateway({ adapters: [oneShot(log)], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" } } } });
  try {
    assert.equal((await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", now: () => clock.t })).status, "done");
    // The state as the process left it when it was killed after the passing turn, during the check of the work.
    const { writeRelay } = await import("../src/relay.js");
    const st = readRelay(gw);
    st.status = "running"; st.pid = 999999999; delete st.summary; delete st.endedAt; delete st.merge;
    writeRelay(gw, st);
    const r = await relay(gw, { ...quiet, cwd: dir, resume: true, now: () => clock.t });
    assert.equal(r.status, "done");
    assert.equal(log.length, 1, `no agent turn on work that already passes; prompts: ${log.slice(1).join(" | ")}`);
    assert.ok(!log.some((p) => /does not pass yet \(0 failed/.test(p)), "never told the tests fail when they pass");
  } finally { await gw.close(); }
});

// D-274: a rebase the relay's own agent leaves is put aside (every file kept in a commit, the rebase cancelled)
// instead of handed to the next turn. These three tests now hold that, and still what they were for: done only
// when the relay's branch holds the work, never "the tests fail" when they pass, and never a relay that turns
// over and over on the same rebase.
test("work left in the middle of a rebase isn't done: the relay's branch must hold it (D-249)", async () => {
  const clock = { t: Date.now() }, prompts = [], dir = repo();
  const g = (cwd, ...a) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.invalid", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const aa = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    writeFileSync(join(req.cwd, "steps.txt"), "aa step\n"); g(req.cwd, "commit", "-qam", "a step");
    // A rebase it started and was stopped in: git is left on a detached HEAD, mid-rebase.
    g(req.cwd, "checkout", "-q", "-b", "side", "HEAD~1"); writeFileSync(join(req.cwd, "other.txt"), "x\n"); g(req.cwd, "add", "-A"); g(req.cwd, "commit", "-qm", "side"); g(req.cwd, "checkout", "-q", "-");
    try { g(req.cwd, "rebase", "-q", "side", "-x", "exit 1"); } catch { /* stops at the exec, as planned */ }
    throw new GatewayError("limit", { code: "QUOTA_LIMIT", untilMs: clock.t + 3600000 });
  } };
  const bb = { id: "bb", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    prompts.push(req.prompt);
    writeFileSync(join(req.cwd, "steps.txt"), "aa step\nbb step\nbb step\n");
    return { text: "done", usage: { input: 1, output: 1 } };
  } };
  const gw = await createGateway({ adapters: [aa, bb], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" }, bb: { adapter: "bb", provider: "b" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb"], now: () => clock.t });
    if (r.status === "done") assert.equal(git(dir, "show", `${r.branch}:steps.txt`).split("\n").filter(Boolean).length, 3, "done, but the branch it says to merge doesn't hold the work");
    assert.equal(r.status, "done");
    const saved = readRelay(gw).gitOps?.[0]?.rescued;
    assert.ok(saved, "the rebase was put aside, every file kept in a commit");
    assert.match(prompts[0] ?? "", new RegExp(`left a rebase unfinished[\\s\\S]*${saved.slice(0, 8)}`), "the next turn is told, and where everything is");
    assert.equal(git(dir, "branch", "--show-current"), r.branch);
  } finally { await gw.close(); }
});

test("two agents cut off in one round: each is credited only with its own commits (D-250)", async () => {
  const clock = { t: Date.now() }, prompts = [], dir = repo();
  const cut = (id, file) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    writeFileSync(join(req.cwd, file), `${id}\n`); git(req.cwd, "add", "-A"); git(req.cwd, "commit", "-q", "-m", `${id} did ${file}`);
    throw new GatewayError(`${id}: limit`, { code: "QUOTA_LIMIT", untilMs: clock.t + 3600000 });
  } });
  const last = agent("cc", { clock, log: [] }), cc = { ...last, invoke: async (req, ctx) => { prompts.push(req.prompt); return last.invoke(req, ctx); } };
  const gw = await createGateway({ adapters: [cut("aa", "a.txt"), cut("bb", "b.txt"), cc], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "a" }, bb: { adapter: "bb", provider: "b" }, cc: { adapter: "cc", provider: "c" } } } });
  try {
    await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb", "cc"], now: () => clock.t });
    const part = (id) => new RegExp(`\\w{8}\\.\\.\\w{8} \\(${id}\\)\\n([\\s\\S]*?)changed`).exec(prompts[0])?.[1] ?? "none";
    assert.match(part("aa"), /a\.txt/); assert.doesNotMatch(part("aa"), /b\.txt/);
    assert.match(part("bb"), /b\.txt/); assert.doesNotMatch(part("bb"), /a\.txt/, "bb didn't do aa's part");
  } finally { await gw.close(); }
});

test("a relay stopped at its turn limit with passing tests doesn't say they fail (D-251)", async () => {
  const clock = { t: Date.now() }, dir = repo();
  // Finishes the steps but leaves git in the middle of a rebase, so the branch doesn't hold them.
  const aa = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    const g = (...a) => { try { return git(req.cwd, ...a); } catch { return ""; } };
    if (g("branch", "--show-current")) { writeFileSync(join(req.cwd, "steps.txt"), "one\n"); g("add", "-A"); g("commit", "-q", "-m", "one"); g("branch", "side", "HEAD~1"); g("rebase", "--force-rebase", "side", "-x", "exit 1"); }
    writeFileSync(join(req.cwd, "steps.txt"), "one\ntwo\nthree\n");
    return { text: "done", usage: { input: 1, output: 1 } };
  } };
  const gw = await createGateway({ adapters: [aa], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], maxTurns: 1, now: () => clock.t });
    // The steps it wrote while the rebase was stopped go back on the branch, so its one turn is enough (D-274).
    assert.equal(r.status, "done"); const said = readRelay(gw).summary;
    assert.equal(git(dir, "show", `${r.branch}:steps.txt`), "one\ntwo\nthree");
    assert.match(said, /`node check\.js` passes/); assert.doesNotMatch(said, /without `node check/);
    assert.match(said, /turn 1 left a rebase unfinished; every file as it was is kept in commit [0-9a-f]{8}/);
  } finally { await gw.close(); }
});

test("an agent that never finishes a rebase stops the relay as stuck, not after every turn it has (D-253)", async () => {
  const clock = { t: Date.now() }, dir = repo(); let turns = 0;
  const aa = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    const g = (...a) => { try { return git(req.cwd, ...a); } catch { return ""; } };
    if (!turns++) { writeFileSync(join(req.cwd, "steps.txt"), "one\n"); g("add", "-A"); g("commit", "-q", "-m", "one"); g("branch", "side", "HEAD~1"); g("rebase", "--force-rebase", "side", "-x", "exit 1"); }
    writeFileSync(join(req.cwd, "steps.txt"), "one\ntwo\nthree\n");
    return { text: "done", usage: { input: 1, output: 1 } };
  } };
  const gw = await createGateway({ adapters: [aa], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], maxTurns: 12, now: () => clock.t });
    const st = readRelay(gw), said = st.summary;
    // Put aside after the first turn, so it never turns on the same rebase again (D-274).
    assert.equal(r.status, "done", said); assert.equal(turns, 1, `${turns} turns`);
    assert.equal(git(dir, "branch", "--show-current"), r.branch);
    assert.ok(said.includes(st.gitOps[0].rescued.slice(0, 8)), `it says where everything the agent left is: ${said}`);
  } finally { await gw.close(); }
});

// `cli-baton relay` with stand-in agents that edit a real git repo. Real agents are verified on the
// maintainer's machine; walls and resets can't be triggered on demand, so they are scripted here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { GatewayError } from "../src/errors.js";
import { relay, readRelay, turnPrompt } from "../src/relay.js";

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

const quiet = { out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} };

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
  } finally { await gw.close(); }
});

test("relay: stops when nothing changes, refuses a dirty tree, needs --verify, and resumes after an interruption", async () => {
  const clock = { t: Date.parse("2026-12-16T10:00:00Z") }, log = [];
  const idle = { id: "idle", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async () => ({ text: "thinking", usage: { input: 1, output: 1 } }) };
  const { dir, gw } = await setup([idle], clock);
  try {
    await assert.rejects(relay(gw, { ...quiet, cwd: dir, goal: "x" }), (e) => e.code === "INVALID_REQUEST" && /--verify/.test(e.message));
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
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps. See SPEC.md.", verify: "node check.js", on: ["aa"], review: true, now: () => clock.t });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.deepEqual(st.reviews.map((x) => [x.by, x.approve]), [["rev", false], ["rev", true]]);
    assert.equal(st.turns.length, 4, "3 turns to pass, 1 more to fix the review");
    assert.match(log.at(-1).prompt, /reviewer \(rev\) found these problems[\s\S]*must end with a 'done' line/);
    assert.match(reviews[0], /## Task\nWrite three steps\. See SPEC\.md\.[\s\S]*## Diff[\s\S]*aa step/, "the reviewer sees the goal and the whole diff");
    assert.match(reviews[0], /## SPEC\.md\nEach step line ends with the word step\./, "and the files the goal names");
    assert.match(st.summary, /approved by rev/);
  } finally { await gw.close(); }
});

test("relay --review: review rounds are capped, and with no other agent the result is marked unreviewed", async () => {
  const clock = { t: Date.now() }, log = [];
  const picky = { id: "rev", kind: "cli", capabilities: () => ({ agentMode: false }), invoke: async () => ({ text: '{"approve":false,"issues":["never happy"]}', usage: { input: 1, output: 1 } }) };
  const dir = repo();
  const gw = await createGateway({ adapters: [agent("aa", { clock, log }), picky], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "a" }, rev: { adapter: "rev", provider: "r" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], review: true, reviewRounds: 2, now: () => clock.t });
    assert.equal(r.status, "needs_review");
    assert.deepEqual(r.reviewOpen, ["never happy"]);
    assert.equal(readRelay(gw).reviews.length, 2);
  } finally { await gw.close(); }
  const dir2 = repo();
  const gw2 = await createGateway({ adapters: [agent("aa", { clock, log })], detect: false, now: () => clock.t, stateDir: join(dir2, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "a" } } } });
  try {
    const r = await relay(gw2, { ...quiet, cwd: dir2, goal: "Write three steps.", verify: "node check.js", review: true, now: () => clock.t });
    assert.equal(r.status, "needs_review");
    assert.match(readRelay(gw2).summary, /unreviewed/);
  } finally { await gw2.close(); }
});

test("relay: edits from a turn cut off mid-way are committed before the next agent continues", async () => {
  const clock = { t: Date.now() }, log = [];
  const halfway = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    writeFileSync(join(req.cwd, "steps.txt"), "aa step\n"); // real work done...
    throw new GatewayError("aa: usage limit reached", { code: "QUOTA_LIMIT", untilMs: clock.t + 3600000 }); // ...then the wall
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
    assert.equal(readFileSync(join(dir, "steps.txt"), "utf8").split("\n").filter(Boolean)[0], "aa step", "bb built on aa's partial work");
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

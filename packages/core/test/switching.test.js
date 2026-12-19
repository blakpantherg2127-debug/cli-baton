// Automatic switching: an agent that hits its limit or keeps failing hands the work on with no
// command, in relay, continue and run; and the track record learns which agent finishes which kind
// of task. Agents are scripted (no model calls); git, the files and the tests they run are real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createGateway, defineAdapter } from "../src/index.js";
import { GatewayError } from "../src/errors.js";
import { relay, readRelay, improved } from "../src/relay.js";
import { TrackRecord, kindOfGoal, langOf, taskKind, trackRecordFor } from "../src/track-record.js";
import { continueSession, runPrompt, learnedOrder } from "../src/continue.js";
import { wallInLog } from "../src/watch.js";
import { claudeSlug } from "../src/locate.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// These tests are about other behaviour; checking the work against the goal has its own tests (completion.test.js).
const quiet = { verifyRequirements: false, out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "switch-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nif (n >= 3) { console.log('# pass 3\\n# fail 0'); } else { console.log('# pass ' + n + '\\n# fail ' + (3 - n)); process.exit(1); }\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/** "solver" writes one step per turn; "spinner" keeps changing a notes file and never gets closer. */
function agent(id, kind, log) {
  let n = 0;
  return {
    id, kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      log.push(id);
      n++;
      if (kind === "spinner") writeFileSync(join(req.cwd, "NOTES.md"), `attempt ${n}: still looking into it\n`);
      else { const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}${id} step\n`); }
      return { text: `${id} turn ${n}`, usage: { input: 10, output: 5 } };
    }
  };
}

async function gateway(agents, dir, extra = {}) {
  return createGateway({ adapters: agents, detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id }])) }, ...extra });
}

test("relay: an agent that keeps failing hands the work to the next one, with no command", async () => {
  const dir = repo(), log = [];
  const gw = await gateway([agent("aa", "spinner", log), agent("bb", "solver", log)], dir);
  try {
    const info = [];
    const r = await relay(gw, { ...quiet, info: (s) => info.push(s), cwd: dir, goal: "Fix the three missing steps.", verify: "node check.js", on: ["aa", "bb"], sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.deepEqual(st.turns.map((t) => t.target), ["aa", "aa", "bb", "bb", "bb"]);
    assert.deepEqual(st.turns.map((t) => t.progress), ["none", "none", "progress", "progress", "finish"]);
    assert.deepEqual(st.switches, [{ turn: 3, from: "aa", to: "bb", reason: "no progress" }]);
    assert.equal(st.kind, "fix/js");
    assert.ok(info.some((s) => /aa made no progress in 2 turns in a row; the work moves to bb/.test(s)));
    assert.match(st.summary, /switching agents 1 time\(s\) on its own/);
  } finally { await gw.close(); }
});

test("relay: --no-switch keeps the same agent, which stops as stuck", async () => {
  const dir = repo(), log = [];
  // The spinner writes the same notes each turn here, so the code stops changing.
  const same = { ...agent("aa", "spinner", log), async invoke(req) { log.push("aa"); writeFileSync(join(req.cwd, "NOTES.md"), "looking into it\n"); return { text: "x" }; } };
  const gw = await gateway([same, agent("bb", "solver", log)], dir);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Fix the steps.", verify: "node check.js", on: ["aa", "bb"], switchAfter: 0, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "stuck");
    assert.ok(log.every((x) => x === "aa"), "never switched");
    assert.equal(readRelay(gw).turns.length, 3, "stuck after stallTurns, as before switching existed");
  } finally { await gw.close(); }
});

test("relay: with two agents, 'stuck' waits until the second agent had its turns too", async () => {
  const dir = repo(), log = [];
  const still = (id) => ({ ...agent(id, "spinner", log), async invoke(req) { log.push(id); return { text: "nothing to change" }; } });
  const gw = await gateway([still("aa"), still("bb")], dir);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Fix the steps.", verify: "node check.js", on: ["aa", "bb"], sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "stuck");
    assert.deepEqual(log, ["aa", "aa", "bb", "bb"]);
    assert.match(readRelay(gw).summary, /No progress in 4 turns across aa and bb/);
  } finally { await gw.close(); }
});

test("relay learns: after aa fails fix tasks that bb finishes, the next fix task starts on bb", async () => {
  const record = new TrackRecord();
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const dir = repo(), log = [];
    const gw = await gateway([agent("aa", "spinner", log), agent("bb", "solver", log)], dir);
    try {
      const info = [];
      const r = await relay(gw, { ...quiet, info: (s) => info.push(s), cwd: dir, goal: "Fix the bug in the step counter.", verify: "node check.js", trackRecord: record, sleep: async () => assert.fail("no wait") });
      assert.equal(r.status, "done");
      runs.push({ log, info });
    } finally { await gw.close(); }
  }
  assert.deepEqual(runs[0].log.slice(0, 2), ["aa", "aa"], "no evidence yet: the default order");
  assert.deepEqual(runs[2].log, ["bb", "bb", "bb"], "the third fix task goes straight to bb");
  assert.ok(runs[2].info.some((s) => /track record: bb \d+% over \d+ fix\/js turn\(s\), aa \d+%/.test(s)));
  assert.equal(record.stats("fix/js", "aa").kind.none, 4);
  // Another kind of task with no record of its own uses the overall record, once there is enough of it.
  assert.deepEqual(record.rank("docs/js", [{ target: "a", agent: "aa" }, { target: "b", agent: "bb" }]).order, ["a", "b"], "aa has only 4 turns overall");
  record.record("fix/js", "aa", "none");
  assert.deepEqual(record.rank("docs/js", [{ target: "a", agent: "aa" }, { target: "b", agent: "bb" }]).order, ["b", "a"]);
  // An explicit --on list keeps its order.
  const dir = repo(), log = [];
  const gw = await gateway([agent("aa", "spinner", log), agent("bb", "solver", log)], dir);
  try {
    await relay(gw, { ...quiet, cwd: dir, goal: "Fix the bug.", verify: "node check.js", trackRecord: record, on: ["aa", "bb"], sleep: async () => {} });
    assert.equal(log[0], "aa");
  } finally { await gw.close(); }
});

test("relay: a limit is recorded but never held against the agent", async () => {
  const dir = repo(), log = [], record = new TrackRecord();
  const walled = { ...agent("aa", "solver", log), async invoke() { log.push("aa"); throw new GatewayError("aa: usage limit reached", { code: "QUOTA_LIMIT", untilMs: Date.now() + 3600000 }); } };
  const gw = await gateway([walled, agent("bb", "solver", log)], dir);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Add three steps.", verify: "node check.js", on: ["aa", "bb"], trackRecord: record, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const s = record.stats("feature/js", "aa").kind;
    assert.equal(s.limits, 1);
    assert.equal(s.turns, 0);
    assert.equal(readRelay(gw).switches[0].reason, "limit");
  } finally { await gw.close(); }
});

test("improved: fewer failing, or as many failing and more passing; unknown counts don't count against", () => {
  assert.equal(improved(null, { failed: 3 }), true);
  assert.equal(improved({ failed: 3, passed: 0, exitCode: 1 }, { failed: 2, passed: 1, exitCode: 1 }), true);
  assert.equal(improved({ failed: 2, passed: 1, exitCode: 1 }, { failed: 2, passed: 1, exitCode: 1 }), false);
  assert.equal(improved({ failed: 2, passed: 1, exitCode: 1 }, { failed: 2, passed: 4, exitCode: 1 }), true);
  assert.equal(improved({ failed: 0, passed: 4, exitCode: 0 }, { failed: 1, passed: 3, exitCode: 1 }), false, "a regression is not progress");
  assert.equal(improved({ exitCode: 1 }, { exitCode: 1 }), true, "no counts: nothing to judge by");
  assert.equal(improved({ failed: 2, passed: 1 }, { incomplete: "TIMEOUT" }), true);
});

test("track record: kinds, languages, cautious ranking, a file shared across processes", () => {
  assert.equal(kindOfGoal("Fix the crash when the list is empty"), "fix");
  assert.equal(kindOfGoal("Make parsing faster"), "perf");
  assert.equal(kindOfGoal("Rename calc to computeTotals"), "refactor");
  assert.equal(kindOfGoal("Add tests for the parser"), "test");
  assert.equal(kindOfGoal("Update the README"), "docs");
  assert.equal(kindOfGoal("Implement FixedDeque#rotate"), "feature");
  assert.equal(kindOfGoal("Hello"), "other");
  const d = mkdtempSync(join(tmpdir(), "lang-"));
  assert.equal(langOf(d), "any");
  assert.equal(langOf(null), "any");
  writeFileSync(join(d, "pyproject.toml"), "");
  assert.equal(taskKind("fix it", d), "fix/python");
  const file = join(mkdtempSync(join(tmpdir(), "tr-")), "sub", "track-record.json");
  const a = new TrackRecord({ file }), b = new TrackRecord({ file });
  a.record("fix/js", "codex", "finish");
  b.record("fix/js", "codex", "progress");
  a.record("fix/js", "codex", "limit");
  a.record("fix/js", "codex", "error");
  a.record("fix/js", "codex", "bogus");
  a.record(null, "codex", "finish");
  assert.deepEqual(new TrackRecord({ file }).stats("fix/js", "codex").kind, { ...b.stats("fix/js", "codex").kind, turns: 2, finishes: 1, progress: 1, none: 0, limits: 1, errors: 1 });
  // One lucky turn reorders nothing; two agents need enough turns before either moves.
  const c = [{ target: "x", agent: "claude" }, { target: "y", agent: "codex" }];
  assert.equal(a.rank("fix/js", c).reason, null);
  for (let i = 0; i < 3; i++) { a.record("fix/js", "claude", "none"); a.record("fix/js", "codex", "finish"); }
  const r = a.rank("fix/js", c);
  assert.deepEqual(r.order, ["y", "x"]);
  assert.match(r.reason, /codex \d+% over 5 fix\/js turn/);
  // Close scores are a tie, and a tie keeps the default order.
  const t = new TrackRecord();
  for (let i = 0; i < 4; i++) { t.record("k", "p", "finish"); t.record("k", "q", "finish"); }
  assert.deepEqual(t.rank("k", [{ target: "q", agent: "q" }, { target: "p", agent: "p" }]).order, ["q", "p"]);
  // Agents without evidence keep their places.
  assert.deepEqual(a.rank("fix/js", [{ target: "x", agent: "claude" }, { target: "z", agent: "gemini" }, { target: "y", agent: "codex" }]).order, ["y", "z", "x"]);
  assert.equal(a.table().length, 2);
  a.reset();
  assert.equal(a.table().length, 0);
  writeFileSync(file, "not json");
  assert.deepEqual(new TrackRecord({ file }).table(), []);
});

test("trackRecordFor: in the shared state folder when there is one", async () => {
  const shared = mkdtempSync(join(tmpdir(), "tr-shared-"));
  const gw = await createGateway({ adapters: [], detect: false, stateDir: false, sharedStateDir: shared, config: { targets: {} } });
  try {
    trackRecordFor(gw).record("fix/js", "codex", "finish");
    assert.equal(trackRecordFor(gw), trackRecordFor(gw));
    assert.match(readFileSync(join(shared, "track-record.json"), "utf8"), /"fix\/js"/);
  } finally { await gw.close(); }
});

// ---------- run and continue ----------

const cliAgent = (id, behavior) => defineAdapter({
  id, kind: "cli",
  capabilities: () => ({ contextWindow: 200000, maxOutput: 4096, agentMode: true, nativeResume: true, tokenFamily: "generic", cost: { billing: "subscription" } }),
  async invoke(req) { return behavior(req); },
  async *stream(req) { const r = await behavior(req); if (r.chunks) { for (const c of r.chunks) yield { type: "text", delta: c }; if (r.fail) throw r.fail; } yield { type: "result", result: r }; }
});
const sink = () => { const o = { text: "", write: (s) => { o.text += s; } }; return o; };

test("run: an agent that hits its limit mid-answer hands over to the next with what it wrote", async () => {
  const prompts = [];
  const gw = await createGateway({
    adapters: [
      cliAgent("aa", (req) => { prompts.push(["aa", req.prompt]); return { chunks: ["Step 1: open the file. "], fail: new GatewayError("aa: usage limit reached", { code: "QUOTA_LIMIT", untilMs: Date.now() + 3600000 }) }; }),
      cliAgent("bb", (req) => { prompts.push(["bb", req.prompt]); return { text: "Step 2: save it.", usage: { input: 1, output: 1 } }; })
    ],
    detect: false, stateDir: false, sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "a" }, bb: { adapter: "bb", provider: "b" } } }
  });
  try {
    const out = sink(), info = [];
    const r = await runPrompt(gw, { prompt: "How do I edit a file?", model: "@aa", out, info: (s) => info.push(s) });
    assert.equal(r.target, "bb");
    assert.match(out.text, /Step 1: open the file\. [\s\S]*Step 2: save it\./);
    assert.match(prompts.at(-1)[1], /How do I edit a file\?[\s\S]*cut off[\s\S]*Step 1: open the file/);
    assert.ok(info.some((s) => /aa stopped \(QUOTA_LIMIT, resets .*\); bb carries on/.test(s)));
    assert.match(info.at(-1), /after 1 switch/);
    // --no-switch: the limit is reported instead.
    await assert.rejects(runPrompt(gw, { prompt: "again", model: "@bb", out: sink(), info: () => {}, switchOnLimit: false }).then(() => { throw new GatewayError("x", { code: "QUOTA_LIMIT" }); }));
    // JSON mode switches too, and an ordinary error is not a reason to switch.
    const gw2 = await createGateway({
      adapters: [cliAgent("cc", () => { throw new GatewayError("cc: rate limited", { code: "QUOTA_LIMIT", untilMs: Date.now() + 60000 }); }), cliAgent("dd", () => ({ text: "fine" }))],
      detect: false, stateDir: false, sharedStateDir: false, config: { targets: { cc: { adapter: "cc", provider: "c" }, dd: { adapter: "dd", provider: "d" } } }
    });
    try {
      const o = sink();
      await runPrompt(gw2, { prompt: "q", model: "@cc", json: true, out: o, info: () => {} });
      const j = JSON.parse(o.text);
      assert.equal(j.target, "dd");
      assert.equal(j.switches, 1);
    } finally { await gw2.close(); }
    const gw3 = await createGateway({
      adapters: [cliAgent("ee", () => { throw new GatewayError("bad request", { code: "INVALID_REQUEST" }); }), cliAgent("ff", () => ({ text: "fine" }))],
      detect: false, stateDir: false, sharedStateDir: false, config: { targets: { ee: { adapter: "ee", provider: "e" }, ff: { adapter: "ff", provider: "f" } } }
    });
    try { await assert.rejects(runPrompt(gw3, { prompt: "q", model: "@ee", out: sink(), info: () => {} })); } finally { await gw3.close(); }
  } finally { await gw.close(); }
});

function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), "sw-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "sw-repo-"));
  const cdir = join(home, ".claude", "projects", claudeSlug(cwd));
  mkdirSync(cdir, { recursive: true });
  const t0 = Date.now() - 3600_000;
  const claudeLog = join(cdir, "22222222-aaaa-bbbb-cccc-000000000000.jsonl");
  writeFileSync(claudeLog, [
    { type: "user", sessionId: "22222222-aaaa", cwd, timestamp: new Date(t0).toISOString(), message: { role: "user", content: "Fix the off-by-one in pager.js." } },
    { type: "assistant", sessionId: "22222222-aaaa", cwd, timestamp: new Date(t0 + 5000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "Found it in nextPage." }] } }
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  utimesSync(claudeLog, new Date(t0 + 5000), new Date(t0 + 5000));
  const d = new Date();
  const xdir = join(home, ".codex", "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  mkdirSync(xdir, { recursive: true });
  return { home, cwd, env: { HOME: home, USERPROFILE: home }, claudeLog, xdir };
}

test("continue: when the agent you're in stops at its limit, the next one opens with the handoff by itself", async () => {
  const f = fakeHome();
  const gw = await createGateway({
    adapters: [cliAgent("claude", () => ({ text: "x" })), cliAgent("codex", () => ({ text: "x" })), cliAgent("gemini-cli", () => ({ text: "x" }))],
    detect: false, stateDir: join(f.cwd, ".clibaton"), sharedStateDir: false, env: f.env,
    config: { targets: { claude: { adapter: "claude", provider: "anthropic", bin: join(f.home, "claude.js") }, codex: { adapter: "codex", provider: "openai", bin: join(f.home, "codex.js") }, "gemini-cli": { adapter: "gemini-cli", provider: "google", bin: join(f.home, "gemini.js") } } }
  });
  const launched = [], notes = [];
  // Codex: the user works, then Codex records a used-up 5-hour window. Gemini: the user just leaves.
  const spawnFn = (command, args, o) => {
    const which = args.find((a) => /codex\.js|gemini\.js|claude\.js/.test(a)) ?? command;
    launched.push({ which, msg: args.at(-1) });
    if (/codex\.js/.test(which)) {
      const now = Date.now();
      writeFileSync(join(f.xdir, "rollout-sw-1.jsonl"), [
        { timestamp: new Date(now).toISOString(), type: "session_meta", payload: { id: "codex-sw-1", cwd: o.cwd } },
        { timestamp: new Date(now + 10).toISOString(), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: args.at(-1) }] } },
        { timestamp: new Date(now + 20).toISOString(), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fixed nextPage; prevPage still to do." }] } },
        { timestamp: new Date(now + 30).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { primary: { used_percent: 100, window_minutes: 300, resets_at: Math.floor(now / 1000) + 7200 } } } }
      ].map((r) => JSON.stringify(r)).join("\n") + "\n");
    }
    const child = new EventEmitter();
    setTimeout(() => child.emit("exit", 0), 5);
    return child;
  };
  try {
    const info = [];
    const r = await continueSession(gw, { cwd: f.cwd, env: f.env, interactive: true, spawnFn, prompt: "Then fix prevPage.", out: sink(), info: (s) => info.push(s), notify: (n) => notes.push(n) });
    assert.equal(launched.length, 2);
    assert.match(launched[0].which, /codex\.js/);
    assert.match(launched[1].which, /claude\.js/, "after Codex's limit, the next agent opened by itself");
    assert.doesNotMatch(launched[1].msg, /Next step from me/, "the user's next step is already in the history");
    assert.equal(r.switches, 1);
    assert.ok(info.some((s) => /Codex hit its usage limit \(resets .*\)\. Carrying on with the next agent/.test(s)));
    assert.equal(notes.length, 1);
    assert.notEqual(gw.status().targets.find((t) => t.target === "codex").state, "ready", "Codex cools until its reset");
    assert.match(readFileSync(join(f.cwd, ".clibaton", "transcript.md"), "utf8"), /Fixed nextPage; prevPage still to do\./, "what Codex did is in the next agent's history");
  } finally { await gw.close(); }
});

test("continue: --no-switch only reports; no other agent ready stops switching with a hint", async () => {
  const f = fakeHome();
  const mk = async () => createGateway({
    adapters: [cliAgent("claude", () => ({ text: "x" })), cliAgent("codex", () => ({ text: "x" }))],
    detect: false, stateDir: join(f.cwd, ".clibaton"), sharedStateDir: false, env: f.env,
    config: { targets: { claude: { adapter: "claude", provider: "anthropic", bin: join(f.home, "claude.js") }, codex: { adapter: "codex", provider: "openai", bin: join(f.home, "codex.js") } } }
  });
  const spawnFn = (command, args, o) => {
    const now = Date.now();
    writeFileSync(join(f.xdir, `rollout-sw-${now}.jsonl`), [
      { timestamp: new Date(now).toISOString(), type: "session_meta", payload: { id: `codex-${now}`, cwd: o.cwd } },
      { timestamp: new Date(now + 30).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { primary: { used_percent: 100, window_minutes: 300, resets_at: Math.floor(now / 1000) + 7200 } } } }
    ].map((r) => JSON.stringify(r)).join("\n") + "\n");
    const child = new EventEmitter();
    setTimeout(() => child.emit("exit", 0), 5);
    return child;
  };
  let gw = await mk();
  try {
    const r = await continueSession(gw, { cwd: f.cwd, env: f.env, interactive: true, spawnFn, out: sink(), info: () => {}, autoSwitch: false, fresh: true });
    assert.equal(r.switches, 0);
  } finally { await gw.close(); }
  gw = await mk();
  try {
    gw.state.setCooldown(["claude"], { until: Date.now() + 3600000, cls: "quota", code: "QUOTA_LIMIT", reason: "test", provider: "anthropic" });
    const info = [];
    const r = await continueSession(gw, { cwd: f.cwd, env: f.env, interactive: true, spawnFn, out: sink(), info: (s) => info.push(s), fresh: true, from: "claude" });
    assert.equal(r.wall, true);
    assert.ok(info.some((s) => /No other agent is ready[\s\S]*relay --pickup/.test(s)));
  } finally { await gw.close(); }
});

test("wallInLog: the latest wall after a time, from the end of a Claude or Codex log", () => {
  const d = mkdtempSync(join(tmpdir(), "wall-log-"));
  const now = Date.now();
  const c = join(d, "c.jsonl");
  writeFileSync(c, JSON.stringify({ type: "assistant", timestamp: new Date(now).toISOString(), cwd: "/w", error: "rate_limit", quotaLimits: { status: "rejected", resetsAt: Math.floor(now / 1000) + 60 }, message: { content: [{ type: "text", text: "limit" }] } }) + "\n");
  assert.equal(wallInLog(c, "claude", now - 1000).tool, "claude");
  assert.equal(wallInLog(c, "claude", now + 60000), null, "older than the launch");
  assert.equal(wallInLog(join(d, "missing.jsonl"), "claude"), null);
  const x = join(d, "x.jsonl");
  writeFileSync(x, "x".repeat(300 * 1024) + "\n" + JSON.stringify({ timestamp: new Date(now).toISOString(), type: "session_meta", payload: { id: "t", cwd: "/api" } }) + "\n" + JSON.stringify({ timestamp: new Date(now).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { secondary: { used_percent: 100, window_minutes: 10080, resets_at: Math.floor(now / 1000) + 99 } } } }) + "\n");
  const w = wallInLog(x, "codex", now - 1000);
  assert.equal(w.cwd, "/api");
  assert.match(w.reason, /weekly/);
});

test("learnedOrder: continue puts the agent with the better record first", async () => {
  const gw = await createGateway({ adapters: [cliAgent("claude", () => ({ text: "x" })), cliAgent("codex", () => ({ text: "x" }))], detect: false, stateDir: false, sharedStateDir: false,
    config: { targets: { c1: { adapter: "claude", provider: "a" }, x1: { adapter: "codex", provider: "o" } } } });
  try {
    const tr = trackRecordFor(gw);
    for (let i = 0; i < 3; i++) { tr.record("fix/any", "claude", "finish"); tr.record("fix/any", "codex", "none"); }
    const notes = [];
    assert.deepEqual(learnedOrder(gw, ["x1", "c1"], { goal: "fix the bug", cwd: null, info: (s) => notes.push(s) }), ["c1", "x1"]);
    assert.match(notes[0], /claude \d+%/);
    assert.deepEqual(learnedOrder(gw, ["x1"], { goal: "fix" }), ["x1"]);
  } finally { await gw.close(); }
});

// What a real limit showed on 2026-12-24 (D-230): Claude Code goes on by itself at the reset, also with
// work a relay finished meanwhile; and a relay for one session started beside another still at work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { restartAnswer } from "../src/restart-check.js";
import { hookStatus, installHook, restartHookCommand, uninstallHook } from "../src/wall.js";
import { startWhenQuiet, watchWalls } from "../src/watch.js";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "cli-baton-restart.js");
// Claude Code 2.1.357's own words, from its log.
const RESTART = "Your claude.ai usage limit has reset. Continue the task you were working on when the limit was reached; do not repeat work that is already complete.";
const T = Date.parse("2026-12-24T10:29:11.317Z");
const wallLine = (cwd, sessionId, at, resetsAt = at + 3600000) => JSON.stringify({ type: "assistant", error: "rate_limit", quotaLimits: { status: "rejected", resetsAt: Math.floor(resetsAt / 1000), rateLimitType: "five_hour" }, timestamp: new Date(at).toISOString(), cwd, sessionId, message: { content: [{ type: "text", text: "You've hit your 5-hour limit" }] } }) + "\n";

function project(relay = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "reset-")), transcript_path = join(cwd, "log.jsonl");
  mkdirSync(join(cwd, ".git")); mkdirSync(join(cwd, ".clibaton")); mkdirSync(join(cwd, "src"));
  writeFileSync(transcript_path, wallLine(cwd, "s1", T) + '{"type":"system","content":"Usage limit reached"}\n');
  const save = (over = {}) => writeFileSync(join(cwd, ".clibaton", "relay.json"), JSON.stringify({ status: "done", pid: 1, branch: "baton/relay-1", startedAt: T + 6000, pickedUp: { tool: "claude", nativeId: "s1" }, ...relay, ...over }));
  save();
  return { cwd, save, input: { hook_event_name: "UserPromptSubmit", prompt: RESTART, session_id: "s1", cwd, transcript_path } };
}

test("Claude Code's own restart is stopped when a relay finished the task, or is still on it", () => {
  const p = project();
  const r = restartAnswer(p.input);
  assert.equal(r.decision, "block");
  assert.match(r.reason, /finished this task .* on branch baton\/relay-1/);
  assert.match(r.reason, /type what you want next/);
  assert.equal(restartAnswer({ ...p.input, cwd: join(p.cwd, "src") }).decision, "block", "from a subfolder too");
  for (const status of ["running", "waiting"]) {
    p.save({ status });
    assert.match(restartAnswer(p.input, { isAlive: () => true }).reason, /is finishing this task/);
    assert.equal(restartAnswer(p.input, { isAlive: () => false }).decision, undefined, "a relay that died isn't finishing anything");
  }
});

test("nothing else is stopped: your own prompts, other sessions, a later limit, no relay", () => {
  const p = project();
  assert.equal(restartAnswer({ ...p.input, prompt: "continue" }), null);
  assert.equal(restartAnswer({ ...p.input, prompt: "why did it say: Your claude.ai usage limit has reset?" }), null);
  assert.equal(restartAnswer({ ...p.input, session_id: "s2" }), null);
  // You carried on in the session after that relay, and hit the next limit with no relay for it.
  appendFileSync(p.input.transcript_path, wallLine(p.cwd, "s1", T + 6 * 3600000));
  assert.equal(restartAnswer(p.input), null);
  assert.equal(restartAnswer({ ...p.input, transcript_path: join(p.cwd, "gone.jsonl") }), null);
  assert.equal(restartAnswer({ ...p.input, cwd: mkdtempSync(join(tmpdir(), "none-")) }), null);
  assert.equal(restartAnswer({}), null);
});

test("a relay that stopped early: Claude goes on, told what is already there", () => {
  const p = project({ status: "stuck" }), r = restartAnswer(p.input);
  assert.equal(r.decision, undefined);
  assert.match(r.hookSpecificOutput.additionalContext, /on branch baton\/relay-1 .*git log/s);
});

test("the hook as Claude Code runs it: an answer on stdout, silence and exit 0 for anything else", () => {
  const p = project(), run = (input) => spawnSync(process.execPath, [HOOK], { input, encoding: "utf8" });
  assert.equal(JSON.parse(run(JSON.stringify(p.input)).stdout).decision, "block");
  for (const input of [JSON.stringify({ ...p.input, prompt: "fix the tests" }), "not json", ""]) {
    const r = run(input);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
  }
});

test("the restart hook goes in once, follows cli-baton when it moves, and comes out without a trace", () => {
  const file = join(mkdtempSync(join(tmpdir(), "restart-")), "settings.json"), before = '{"model":"opus","hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"mine.sh"}]}]}}';
  writeFileSync(file, before);
  const at = (d) => restartHookCommand({ script: `C:\\${d}\\cli-baton\\bin\\cli-baton-restart.js`, node: "C:\\Program Files\\nodejs\\node.exe" });
  assert.equal(at("a"), '"C:/Program Files/nodejs/node.exe" "C:/a/cli-baton/bin/cli-baton-restart.js"');
  assert.equal(restartHookCommand({ script: "/home/u/.npm/_npx/abc/node_modules/cli-baton/bin/cli-baton-restart.js" }), null);
  assert.equal(installHook({ file, command: at("a"), restart: true }).added, true);
  assert.equal(installHook({ file, command: at("b"), restart: true }).added, false);
  const groups = JSON.parse(readFileSync(file, "utf8")).hooks.UserPromptSubmit;
  assert.deepEqual(groups.map((g) => g.hooks[0].command), ["mine.sh", at("b")]);
  assert.equal(hookStatus({ file }), false, "the older hook is another one");
  assert.equal(hookStatus({ file, restart: true }), true);
  assert.equal(uninstallHook({ file }).removed, 0);
  assert.equal(uninstallHook({ file, restart: true }).removed, 1);
  assert.equal(readFileSync(file, "utf8"), before);
  // Whatever path cli-baton was started by (a link, on macOS and Linux), the command names a real script.
  assert.ok(existsSync(/"([^"]+)"$/.exec(restartHookCommand())[1]));
});

// The night's real order: this folder's first session stopped at 10:29:11, the second worked on until 10:30:06.
test("two sessions in one folder: the relay waits for the second, then takes over the one that stopped last", async () => {
  const root = mkdtempSync(join(tmpdir(), "two-")), claude = join(root, "claude"), cwd = join(root, "launch"), other = join(root, "elsewhere");
  for (const d of ["a", "b"]) mkdirSync(join(claude, d), { recursive: true });
  const f1 = join(claude, "a", "s1.jsonl"), f2 = join(claude, "b", "s2.jsonl"), f3 = join(claude, "b", "s3.jsonl");
  const line = (dir, x = "") => JSON.stringify({ type: "user", cwd: dir, x }) + "\n";
  let t = T;
  const walls = [], started = [], ended = [];
  const w = watchWalls({ dirs: { claude, codex: join(root, "none") }, events: false, pollMs: 0, now: () => t, onWall: (x) => walls.push(x) });
  try {
    writeFileSync(f1, line(cwd)); writeFileSync(f2, line(cwd)); writeFileSync(f3, line(other));
    for (const f of [f1, f2, f3]) w.scan(f, "claude");
    appendFileSync(f1, wallLine(cwd, "s1", t)); w.scan(f1, "claude");
    assert.equal(walls.length, 1);
    const wait = (opts = {}) => startWhenQuiet(walls[0], { busy: w.busy, lastStopped: w.lastStopped, start: (x) => started.push(x.sessionId), onEnd: (why) => ended.push(why), now: () => t, everyMs: 5, ...opts });
    assert.equal(wait(), "waiting");
    assert.equal(wait(), "waiting", "one wait per folder");
    t += 55000; appendFileSync(f2, line(cwd, "still at it")); w.scan(f2, "claude");
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(started, []);
    appendFileSync(f2, wallLine(cwd, "s2", t)); w.scan(f2, "claude");
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual([started, ended], [["s2"], ["started"]]);
    // The stopped session's own helper agents, and sessions in other folders, hold nothing back.
    mkdirSync(join(claude, "b", "s2", "subagents"), { recursive: true });
    const helper = join(claude, "b", "s2", "subagents", "agent-1.jsonl");
    writeFileSync(helper, line(cwd)); w.scan(helper, "claude"); appendFileSync(f3, line(other)); w.scan(f3, "claude");
    assert.equal(w.busy(w.lastStopped(walls[0])), false);
    // One that never stops: given up on, and the limit's reset ends the wait too.
    appendFileSync(f1, line(cwd, "typed again")); t += 10000; appendFileSync(f1, line(cwd, "and again")); w.scan(f1, "claude");
    const s2 = w.lastStopped(walls[0]);
    assert.equal(s2.sessionId, "s2");
    startWhenQuiet(s2, { busy: () => true, start: () => assert.fail("busy"), onEnd: (why) => ended.push(why), now: () => t, everyMs: 5, holdMs: 0 });
    await new Promise((r) => setTimeout(r, 40));
    startWhenQuiet({ ...s2, until: t }, { busy: () => true, start: () => assert.fail("reset"), onEnd: (why) => ended.push(why), now: () => t, everyMs: 5 });
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(ended, ["started", "busy", "reset"]);
  } finally { w.close(); }
});

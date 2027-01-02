// What a real limit showed on 2026-12-24 (D-230): Claude Code goes on by itself at the reset, also with
// work a relay finished meanwhile; and a relay for one session started beside another still at work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { restartAnswer } from "../src/restart-check.js";
import { handOverHookCommand, hookCommand, hookStatus, installHook, restartHookCommand, uninstallHook } from "../src/wall.js";
import { startWhenQuiet, watchWalls } from "../src/watch.js";
import { pickUp } from "../src/continue.js";
import { createGateway } from "../src/index.js";
import { sessionLog } from "../src/locate.js";
import { toldToStop } from "../src/stopped-sessions.js";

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
  // Your own first prompt after the relay goes through, with a few lines of what it did (D-270); never stopped.
  const first = restartAnswer({ ...p.input, prompt: "continue" });
  assert.equal(first.decision, undefined);
  assert.match(first.hookSpecificOutput.additionalContext, /on branch baton\/relay-1/);
  assert.equal(restartAnswer({ ...p.input, prompt: "continue" }), null, "the note comes once");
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
  // Your own prompt: let through; the first one after the relay carries the note (D-270), never a decision.
  const own = JSON.parse(run(JSON.stringify({ ...p.input, prompt: "fix the tests" })).stdout);
  assert.equal(own.decision, undefined);
  assert.match(own.hookSpecificOutput.additionalContext, /worked on this task/);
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
test("with the Mac app in the Trash, the hooks it left behind end quietly instead of failing at every prompt", () => {
  const app = (root) => ({ node: `${root}/cli-baton.app/Contents/Resources/node/bin/node`, dir: `${root}/cli-baton.app/Contents/Resources/engine/packages/core/bin` });
  const all = ({ node, dir }) => [
    restartHookCommand({ node, script: `${dir}/cli-baton-restart.js` }),
    handOverHookCommand("claude", "/tmp/d", { node, script: `${dir}/cli-baton-handover.js` }),
    hookCommand({ node, entry: `${dir}/cli-baton.js` })
  ];
  // Any other install's hooks stay as they are, to the letter: Codex asks again whether you trust a changed one.
  assert.equal(restartHookCommand({ node: "/usr/local/bin/node", script: "/Users/u/.cli-baton/app/packages/core/bin/cli-baton-restart.js" }), '"/usr/local/bin/node" "/Users/u/.cli-baton/app/packages/core/bin/cli-baton-restart.js"');
  // Still found as cli-baton's own, so they go in once and come out again.
  const file = join(mkdtempSync(join(tmpdir(), "trash-")), "settings.json"), [restart, handover, wall] = all(app("/Applications"));
  for (const command of [restart, handover, wall]) assert.ok(command.startsWith('[ ! -x "/Applications/cli-baton.app/Contents/Resources/node/bin/node" ] || exec "/Applications/'), command);
  for (const [command, kind] of [[restart, { restart: true }], [handover, { handover: true }], [wall, {}]]) {
    assert.equal(installHook({ file, command, ...kind }).added, true);
    assert.equal(installHook({ file, command, ...kind }).added, false, "once");
    assert.equal(uninstallHook({ file, ...kind }).removed, 1);
  }
  if (process.platform === "win32") return; // Claude Code runs them with sh on a Mac
  const sh = (c) => spawnSync("sh", ["-c", c], { encoding: "utf8" });
  for (const command of all(app("/nowhere"))) { const r = sh(command); assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""], command); }
  // With the app there, the hook's own answer and exit code come through.
  const there = app(mkdtempSync(join(tmpdir(), "there-")));
  mkdirSync(there.dir, { recursive: true }); mkdirSync(dirname(there.node), { recursive: true });
  writeFileSync(there.node, "#!/bin/sh\necho answered\nexit 2\n"); chmodSync(there.node, 0o755);
  for (const command of all(there)) { const r = sh(command); assert.deepEqual([r.status, r.stdout], [2, "answered\n"], command); }
});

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

// Seen for real on 2026-12-25: a goal ran eleven helper agents, one of them hit the limit seconds before
// the session itself, and the relay was handed that helper's log: the previous day's request, not the goal.
test("D-255: a helper agent's limit is its session's: the relay waits for the others and gets the session's own log", async () => {
  const root = mkdtempSync(join(tmpdir(), "helper-")), claude = join(root, "claude"), cwd = join(root, "launch");
  const main = join(claude, "p", "s1.jsonl"), dir = join(claude, "p", "s1", "subagents", "workflows", "wf_1");
  mkdirSync(dir, { recursive: true });
  const [h1, h2] = ["agent-1.jsonl", "agent-2.jsonl"].map((f) => join(dir, f));
  const line = (x = "") => JSON.stringify({ type: "user", isSidechain: true, sessionId: "s1", cwd, x }) + "\n";
  let t = T;
  const walls = [], started = [];
  const w = watchWalls({ dirs: { claude, codex: join(root, "none") }, events: false, pollMs: 0, now: () => t, onWall: (x) => walls.push(x) });
  try {
    for (const f of [main, h1, h2]) { writeFileSync(f, line()); w.scan(f, "claude"); }
    appendFileSync(h1, wallLine(cwd, "s1", t)); w.scan(h1, "claude");
    assert.equal(walls.length, 1);
    assert.equal(walls[0].file, main);
    assert.equal(startWhenQuiet(walls[0], { busy: w.busy, lastStopped: w.lastStopped, start: (x) => started.push(x.file), now: () => t, everyMs: 5 }), "waiting", "the session and its other helper are still at work");
    t += 6000; appendFileSync(main, wallLine(cwd, "s1", t)); w.scan(main, "claude");
    t += 1000; appendFileSync(h2, line("still at it")); w.scan(h2, "claude");
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(started, []);
    t += 1000; appendFileSync(h2, wallLine(cwd, "s1", t)); w.scan(h2, "claude");
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(started, [main]);
  } finally { w.close(); }
});

test("D-255: --pickup --file with a helper agent's log reads the session it belongs to", async () => {
  const root = mkdtempSync(join(tmpdir(), "helper-")), main = join(root, "s1.jsonl"), helper = join(root, "s1", "subagents", "agent-1.jsonl");
  mkdirSync(dirname(helper), { recursive: true });
  writeFileSync(helper, "");
  assert.equal(sessionLog(helper), helper, "without the session's own log there is nothing better");
  writeFileSync(main, "");
  assert.equal(sessionLog(helper), main);
  assert.equal(sessionLog(main), main);
  const say = (type, text, more = {}) => JSON.stringify({ type, sessionId: "s1", cwd: root, timestamp: "2026-12-25T22:35:04.000Z", message: { role: type, content: [{ type: "text", text }] }, ...more }) + "\n";
  writeFileSync(helper, say("user", "You are the parent.", { isSidechain: true }));
  writeFileSync(main, say("user", "Make the app ready for a class.") + say("assistant", "Eleven helpers are on it."));
  const gw = await createGateway({ adapters: [], detect: false, stateDir: join(root, ".clibaton"), sharedStateDir: false });
  try { assert.match((await pickUp(gw, { cwd: root, from: "claude", file: helper })).message, /Imported your Claude Code session .*\(2 turns\)/); } finally { await gw.close(); }
});

// The same evening: "stop" was the last thing typed before the next limit, and a relay went on with the job.
test("D-255: no relay for a session the user told to stop", () => {
  const dir = mkdtempSync(join(tmpdir(), "stop-")), file = join(dir, "s1.jsonl");
  const told = (...texts) => {
    writeFileSync(file, texts.map((content) => JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n").join("") + wallLine(dir, "s1", T));
    return toldToStop(file, "claude");
  };
  const job = "Make the app ready to show to a class";
  for (const s of ["stop", "STOP", "stop!!", "ok stop", "stop it please", "please cancel", "cancel that", "abort", "stop now", "<system-reminder>The branch changed.</system-reminder>\nstop"]) assert.equal(told(job, s), true, s);
  for (const s of ["stop the server from crashing on refresh", "cancel button does nothing", "dont stop", "stop using tabs and continue", job]) assert.equal(told(job, s), false, s);
  assert.equal(told("stop", job), false, "a new request after it");
  assert.equal(told("stop", "<command-name>/goal</command-name>\n<command-args>Finish the class screen</command-args>"), false, "a goal typed after it");
  assert.equal(told(job, "stop", "<task-notification><task-id>x</task-id></task-notification>"), true, "a helper's notice is not the user");
});

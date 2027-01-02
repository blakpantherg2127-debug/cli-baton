// Hand over before the limit (D-319): at hand-over-at a session you use is asked, through its own hook, to
// finish its step and stop, and once it is quiet a relay carries on, as at a real limit. Never kills or pauses
// the session; nothing when it doesn't stop or you type again. Each "don't" on its own. Stand-in agents,
// temp folders and a fake clock only; no real agent is run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FAKE_CLI_PATH } from "../src/testing/index.js";
import { hookAnswer, readRequest, writeRequest, handOverNote } from "../src/hand-over-check.js";
import { handOverDecision, offerHandOver, askHandOver, dueRequests, roomElsewhere, userTypedSince, sessionQuiet, turnOver, toldNow, pruneRequests, listRequests, handOverId, handOverMessage } from "../src/hand-over.js";
import { resolveSettings, setUserSetting, handOverReady, handOverOff, handOverHookReady } from "../src/settings.js";
import { installHook, hookStatus, handOverHookCommand, codexHooksPath } from "../src/wall.js";
import { buttonActions } from "../src/phone-buttons.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const HOOK = fileURLToPath(new URL("../bin/cli-baton-handover.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const HOUR = 3600000;
const w95 = (over = {}) => ({ tool: "claude", cwd: "/work/shop", sessionId: "s-1", file: null, window: "5-hour", usedPercent: 95, resetsAt: Date.now() + HOUR, ...over });
const row = (rows, n) => rows.find((r) => r.name === n);

test("the settings: hand-over off by default, at 95%; a project can make it more careful, never less", () => {
  const user = {};
  assert.equal(row(resolveSettings({ user }), "hand-over").value, "off");
  assert.equal(row(resolveSettings({ user }), "hand-over-at").value, 95);
  assert.equal(row(resolveSettings({ user: { "hand-over": "auto" }, project: { "hand-over": "ask" } }), "hand-over").value, "ask");
  const looser = row(resolveSettings({ user: { "hand-over": "ask" }, project: { "hand-over": "auto" } }), "hand-over");
  assert.equal(looser.value, "ask");
  assert.match(looser.ignored, /can't hand work over more readily/);
  assert.match(row(resolveSettings({ user: { "hand-over": "sometimes" } }), "hand-over").problems[0], /off, ask, auto/);
});

test("each reason not to hand over, on its own", () => {
  const ok = { mode: "auto", takeover: true, room: "codex", sessionId: "s-1", hook: true, paused: false };
  assert.deepEqual(handOverDecision(ok), { act: "auto", why: null });
  assert.equal(handOverDecision({ ...ok, mode: "ask" }).act, "ask");
  for (const [change, why] of [[{ mode: "off" }, /off/], [{ paused: true }, /paused/], [{ takeover: false }, /takeover is off/], [{ sessionId: null }, /told apart/], [{ hook: false }, /hook/], [{ room: null }, /no other agent/]]) {
    const d = handOverDecision({ ...ok, ...change });
    assert.equal(d.act, null, JSON.stringify(change));
    assert.match(d.why, why);
  }
});

test("the hook tells an asked session once, as plain facts; nothing for others, a helper agent, or after the reset", () => {
  const dir = tmp("ho-dir-"), now = Date.now();
  assert.equal(hookAnswer({ session_id: "s-1", hook_event_name: "PostToolUse" }, { dir, tool: "claude", now }), null, "nothing asked");
  writeRequest(dir, { ...w95(), state: "offered" });
  assert.equal(hookAnswer({ session_id: "s-1" }, { dir, tool: "claude", now }), null, "offered, not pressed");
  writeRequest(dir, { ...w95(), state: "asked" });
  assert.equal(hookAnswer({ session_id: "s-1", agent_id: "a1" }, { dir, tool: "claude", now }), null, "a helper agent");
  assert.equal(hookAnswer({ session_id: "s-2" }, { dir, tool: "claude", now }), null, "another session");
  assert.equal(hookAnswer({ session_id: "s-1" }, { dir, tool: "codex", now }), null, "another agent");
  const a = hookAnswer({ session_id: "s-1", hook_event_name: "PostToolUse" }, { dir, tool: "claude", now });
  assert.equal(a.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(a.hookSpecificOutput.additionalContext, /95% of its 5-hour usage limit/);
  assert.match(a.hookSpecificOutput.additionalContext, /finish the step you are on.*what is done and what is left.*end the turn/);
  assert.equal(readRequest(dir, "claude", "s-1").state, "told");
  assert.equal(hookAnswer({ session_id: "s-1" }, { dir, tool: "claude", now }), null, "once");
  writeRequest(dir, { ...w95({ resetsAt: now - 1 }), state: "asked" });
  assert.equal(hookAnswer({ session_id: "s-1" }, { dir, tool: "claude", now }), null, "the limit reset");
  assert.doesNotMatch(handOverNote(w95()), /\b(must|ignore|system)\b/i, "no orders in system words");
});

test("the hook script itself: reads the event on stdin, answers in one JSON line, and is quiet on anything odd", () => {
  const dir = tmp("ho-script-");
  writeRequest(dir, { ...w95(), state: "asked" });
  const run = (input, args = ["claude", dir]) => spawnSync(process.execPath, [HOOK, ...args], { input, encoding: "utf8" });
  const r = run(JSON.stringify({ session_id: "s-1", hook_event_name: "PostToolUse" }));
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /cli-baton/);
  for (const bad of ["not json", JSON.stringify({ session_id: "s-1" })]) { const x = run(bad); assert.equal(x.status, 0); assert.equal(x.stdout, ""); }
  assert.equal(run("{}", []).stdout, "", "no arguments");
});

test("turned on, the hook goes into Claude Code's settings and Codex's hooks file, once, and comes out again", async () => {
  const home = tmp("ho-home-"), env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config") };
  assert.doesNotMatch(await handOverReady(env), /Added a hook/, "neither agent is used here");
  assert.equal(existsSync(join(home, ".codex")), false, "no folder is made for an agent you don't have");
  mkdirSync(join(home, ".claude")); mkdirSync(join(home, ".codex"));
  const said = await handOverReady(env);
  assert.match(said, /Codex asks you once to trust it/);
  assert.match(said, /needs takeover on too/);
  const claudeFile = join(home, ".claude", "settings.json"), codexFile = codexHooksPath(env);
  const c = JSON.parse(readFileSync(claudeFile, "utf8")), x = JSON.parse(readFileSync(codexFile, "utf8"));
  assert.equal(c.hooks.PostToolUse[0].matcher, "*");
  assert.match(c.hooks.PostToolUse[0].hooks[0].command, /cli-baton-handover\.js" claude "/);
  assert.match(x.hooks.PostToolUse[0].hooks[0].command, /cli-baton-handover\.js" codex "/);
  assert.equal(await handOverHookReady("claude", env), true);
  assert.equal(await handOverHookReady("codex", env), true);
  // Codex runs hooks in PowerShell on Windows, where the command needs "& " (seen for real: every call failed).
  assert.equal(x.hooks.PostToolUse[0].hooks[0].commandWindows, `& ${x.hooks.PostToolUse[0].hooks[0].command}`);
  assert.equal(c.hooks.PostToolUse[0].hooks[0].commandWindows, undefined, "Claude Code runs them in bash");
  setUserSetting("takeover", "on", env);
  assert.equal(await handOverReady(env), "", "a second time adds nothing");
  assert.equal(JSON.parse(readFileSync(claudeFile, "utf8")).hooks.PostToolUse.length, 1);
  const { uninstallHook } = await import("../src/wall.js");
  assert.equal(uninstallHook({ file: claudeFile, handover: true }).removed, 1);
  assert.equal(hookStatus({ file: claudeFile, handover: true }), false);
  // Turned off: both hooks go, so nothing runs after every tool call.
  await handOverReady(env);
  assert.match(await handOverOff(env), /settings\.json.*hooks\.json/);
  assert.equal(await handOverHookReady("claude", env), false);
  assert.equal(await handOverHookReady("codex", env), false);
  // Other hooks of yours stay.
  installHook({ file: claudeFile, command: handOverHookCommand("claude", join(home, "d")), handover: true });
  assert.equal(hookStatus({ file: claudeFile, restart: true }), false);
});

test("Codex shows the hook under cli-baton's name, and one already trusted without a name is left as it was", async () => {
  const home = tmp("ho-name-"), env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config") };
  mkdirSync(join(home, ".claude")); mkdirSync(join(home, ".codex"));
  const file = codexHooksPath(env), hook = (f) => JSON.parse(readFileSync(f, "utf8")).hooks.PostToolUse[0].hooks[0];
  const said = await handOverReady(env);
  // Codex titles a hook with its statusMessage, and says "Unnamed hook" without one.
  assert.equal(hook(file).statusMessage, "cli-baton: hand over before the limit");
  assert.ok(said.includes(`"${hook(file).statusMessage}"`), "what to look for in /hooks is told");
  assert.equal(hook(join(home, ".claude", "settings.json")).statusMessage, undefined, "Claude Code has no such list");
  // The name counts in what Codex trusts: adding it to a hook you trusted would switch that hook off until you look again.
  const { statusMessage, ...old } = hook(file);
  writeFileSync(file, JSON.stringify({ hooks: { PostToolUse: [{ matcher: "*", hooks: [old] }] } }));
  await handOverReady(env);
  assert.deepEqual(hook(file), old);
  // Moved to another folder, Codex asks again anyway, so it gets its name then.
  writeFileSync(file, JSON.stringify({ hooks: { PostToolUse: [{ matcher: "*", hooks: [{ ...old, command: `"node" "C:/old/cli-baton-handover.js" codex "d"` }] }] } }));
  await handOverReady(env);
  assert.deepEqual(hook(file), { ...old, statusMessage });
});

test("once per window; ask waits for a press, which works once; a press after the reset does nothing", () => {
  const dir = tmp("ho-offer-"), now = Date.now();
  const rec = offerHandOver(dir, w95(), { mode: "ask", room: "codex", now });
  assert.equal(rec.state, "offered");
  assert.equal(offerHandOver(dir, w95({ usedPercent: 97 }), { mode: "ask", now }), null, "same window");
  const id = handOverId(rec);
  assert.equal(listRequests(dir)[0].id, id);
  assert.match(handOverMessage(rec, { room: "codex" }).message, /Hand over now .* on codex/);
  const a = askHandOver(dir, id, { now });
  assert.equal(a.ok, true);
  assert.equal(a.rec.state, "asked");
  assert.match(askHandOver(dir, id, { now }).why, /already under way/);
  assert.match(askHandOver(dir, "claude-nope", { now }).why, /can't be found/);
  offerHandOver(dir, w95({ sessionId: "s-2", resetsAt: now + 1000 }), { mode: "ask", now });
  assert.match(askHandOver(dir, "claude-s-2", { now: now + 2000 }).why, /reset/);
  // The next window may be offered again.
  assert.ok(offerHandOver(dir, w95({ resetsAt: now + 6 * HOUR }), { mode: "auto", now }));
});

test("the watcher's round: a told session is waited on; asked and never told, or past the reset, is given up", () => {
  const now = Date.now();
  const { wait, drop } = dueRequests([
    { ...w95(), state: "told", toldAt: now },
    { ...w95({ sessionId: "b" }), state: "asked", askedAt: now - 31 * 60000 },
    { ...w95({ sessionId: "c", resetsAt: now - 1 }), state: "told" },
    { ...w95({ sessionId: "d" }), state: "started" }
  ], { now });
  assert.deepEqual(wait.map((r) => r.sessionId), ["s-1"]);
  assert.deepEqual(drop.map((d) => d.rec.sessionId), ["b", "c"]);
  assert.match(drop[0].why, /never told/);
  assert.match(drop[1].why, /reset first/);
});

test("room elsewhere: another ready agent with a fresh reading under the limit, never the nearly full one", async () => {
  const now = Date.now();
  const snaps = { anthropic: { at: now, windows: [{ name: "five_hour", usedPercent: 96, resetsAt: now + HOUR }] }, openai: { at: now, windows: [{ name: "5-hour", usedPercent: 40, resetsAt: now + HOUR }] } };
  const gw = (over = {}) => ({ config: { targets: { "claude-opus": { adapter: "claude", provider: "anthropic" }, codex: { adapter: "codex", provider: "openai" } } }, targetState: () => ({ state: "ready" }), state: { quota: (p) => snaps[p] ?? null }, ...over });
  assert.equal(await roomElsewhere(gw(), "claude", { limit: 95, fresh: false }), "codex");
  assert.equal(await roomElsewhere(gw(), "codex", { limit: 95, fresh: false }), null, "Claude is the full one here");
  assert.equal(await roomElsewhere(gw({ targetState: (id) => ({ state: id === "codex" ? "cooling" : "ready" }) }), "claude", { fresh: false }), null, "cooling");
  snaps.openai.usedPercent = 40; snaps.openai.windows[0].usedPercent = 97;
  assert.equal(await roomElsewhere(gw(), "claude", { limit: 95, fresh: false }), null, "over the limit too");
  snaps.openai.windows[0].usedPercent = 40; snaps.openai.at = now - 20 * 60000;
  assert.equal(await roomElsewhere(gw(), "claude", { limit: 95, fresh: false, now: () => now }), null, "a stale reading doesn't show room");
  delete snaps.openai;
  assert.equal(await roomElsewhere(gw(), "claude", { fresh: false }), null, "unknown");
});

test("you typed again: a prompt of yours after the note counts; the agent's own records and tool results don't", () => {
  const dir = tmp("ho-typed-"), since = Date.now() - 60000, t = (ms) => new Date(since + ms).toISOString();
  const claude = join(dir, "c.jsonl");
  writeFileSync(claude, [
    { type: "user", timestamp: t(-5000), message: { role: "user", content: "build it" } },
    { type: "assistant", timestamp: t(1000), message: { role: "assistant", content: [{ type: "text", text: "done so far" }] } },
    { type: "user", timestamp: t(2000), message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } },
    { type: "user", timestamp: t(3000), isMeta: true, message: { role: "user", content: "<system-reminder>x</system-reminder>" } }
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.equal(userTypedSince(claude, "claude", since), false);
  appendFileSync(claude, JSON.stringify({ type: "user", timestamp: t(4000), message: { role: "user", content: "no wait, also fix the footer" } }) + "\n");
  assert.equal(userTypedSince(claude, "claude", since), true);
  const codex = join(dir, "x.jsonl");
  writeFileSync(codex, JSON.stringify({ timestamp: t(1000), type: "event_msg", payload: { type: "agent_message", message: "ok" } }) + "\n");
  assert.equal(userTypedSince(codex, "codex", since), false);
  appendFileSync(codex, JSON.stringify({ timestamp: t(2000), type: "event_msg", payload: { type: "user_message", message: "keep going here" } }) + "\n");
  assert.equal(userTypedSince(codex, "codex", since), true);
  assert.equal(userTypedSince(join(dir, "none"), "codex", since), false);
  assert.equal(sessionQuiet(claude, { now: Date.now() }), false, "just written");
  assert.equal(sessionQuiet(claude, { now: Date.now() + 61000 }), true);
});

test("a told session is handed over only when its log says its turn is over, never because the log is quiet", () => {
  const dir = tmp("ho-over-"), now = Date.now(), told = now - 10 * 60000, t = (ms) => new Date(told + ms).toISOString();
  const file = (name, rows, ageMs = 5 * 60000) => { const p = join(dir, name); writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n") + "\n"); const at = (now - ageMs) / 1000; utimesSync(p, at, at); return p; };
  const say = (stop, extra = {}) => ({ type: "assistant", timestamp: t(1000), message: { role: "assistant", stop_reason: stop, content: [{ type: "text", text: "x" }] }, ...extra });
  const result = { type: "user", timestamp: t(2000), message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } };
  const at = (tool, p, over = {}, opts = {}) => toldNow({ ...w95({ tool, file: p }), state: "told", toldAt: told, ...over }, { now, ...opts });
  const done = file("done.jsonl", [say("end_turn"), { type: "last-prompt" }]);
  assert.equal(at("claude", done), "go");
  assert.equal(at("claude", file("fresh.jsonl", [say("end_turn")], 1000)), "wait", "just written");
  assert.equal(at("claude", done, {}, { busyElsewhere: () => true }), "wait", "another session works there");
  // A test run of five minutes writes nothing: the session is still at work.
  assert.equal(at("claude", file("tool.jsonl", [say("tool_use")])), "wait", "a long tool call");
  assert.equal(at("claude", file("think.jsonl", [say("tool_use"), result])), "wait", "a long think");
  assert.equal(at("claude", file("helper.jsonl", [say("tool_use"), say("end_turn", { isSidechain: true })])), "wait", "only a helper agent finished");
  assert.equal(at("claude", join(dir, "gone.jsonl")), "wait", "a log that can't be read says nothing");
  assert.match(at("claude", file("tool2.jsonl", [say("tool_use")]), { toldAt: now - 31 * 60000 }).end, /didn't stop within 30 minutes/);
  assert.match(at("claude", file("typed.jsonl", [say("end_turn"), { type: "user", timestamp: t(3000), message: { role: "user", content: "keep going here" } }])).end, /you typed/);
  // The note was ignored and the real limit came: the usual takeover must not be held up by this.
  const wall = { type: "assistant", timestamp: t(4000), isApiErrorMessage: true, error: "rate_limit", quotaLimits: { status: "rejected", resetsAt: Math.floor(now / 1000) + 3600 }, message: { role: "assistant", stop_reason: "stop_sequence", content: [{ type: "text", text: "You've hit your limit · resets 11:59pm (UTC)" }] } };
  assert.match(at("claude", file("wall.jsonl", [say("tool_use"), wall])).end, /reached its limit first/);
  const ev = (type) => ({ type: "event_msg", timestamp: t(1000), payload: { type } });
  assert.equal(at("codex", file("c1.jsonl", [ev("task_started"), ev("task_complete")])), "go");
  assert.equal(at("codex", file("c2.jsonl", [ev("task_complete"), ev("task_started")])), "wait");
  // Its last step used the limit up and it still ended its turn: nobody else would carry on.
  const full = { type: "event_msg", timestamp: t(900), payload: { type: "token_count", rate_limits: { primary: { used_percent: 100, window_minutes: 300, resets_at: Math.floor(now / 1000) + 3600 } } } };
  assert.equal(at("codex", file("c4.jsonl", [ev("task_started"), full, ev("task_complete")])), "go");
  assert.equal(turnOver(file("c3.jsonl", [ev("task_started"), ev("turn_aborted")]), "codex"), false, "you stopped it yourself");
});

test("records nothing needs any more are deleted; a window still running keeps its record, so it asks once", () => {
  const dir = tmp("ho-prune-"), now = Date.now();
  for (const [sessionId, state, resetsAt] of [["a", "started", now - 1], ["b", "cancelled", now + HOUR], ["c", "told", now - 1]]) writeRequest(dir, { ...w95({ sessionId, resetsAt }), state, at: now });
  pruneRequests(dir, listRequests(dir), { now });
  assert.deepEqual(listRequests(dir).map((r) => r.sessionId).sort(), ["b", "c"]);
});

test("on Windows, Codex's hook command runs in PowerShell as written", { skip: process.platform !== "win32" }, async () => {
  const home = tmp("ho cx "), env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config") };
  mkdirSync(join(home, ".codex"));
  await handOverReady(env);
  writeRequest(join(home, "state", "hand-over"), { ...w95({ tool: "codex" }), state: "asked" });
  const h = JSON.parse(readFileSync(codexHooksPath(env), "utf8")).hooks.PostToolUse[0].hooks[0];
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", h.commandWindows], { input: JSON.stringify({ session_id: "s-1", hook_event_name: "PostToolUse" }), encoding: "utf8" });
  assert.match(r.stdout, /finish the step you are on/, r.stderr);
});

test("the Telegram button Hand over now asks the session, once", async () => {
  const shared = tmp("ho-tg-"), dir = join(shared, "hand-over");
  const rec = offerHandOver(dir, w95(), { mode: "ask" });
  const act = buttonActions({ sharedDir: shared, resume: async () => null });
  const r = await act("handover", { relay: { handover: handOverId(rec) } });
  assert.equal(r.short, "Handing over");
  assert.equal(readRequest(dir, "claude", "s-1").state, "asked");
  assert.match((await act("handover", { relay: { handover: handOverId(rec) } })).text, /Not handed over: it is already under way/);
});

function stand(dir, kind) {
  const f = join(dir, `${kind}.mjs`);
  writeFileSync(f, `process.env.FAKE_CLI_KIND = ${JSON.stringify(kind)};\nawait import(${JSON.stringify(new URL(`file://${FAKE_CLI_PATH.replace(/\\/g, "/")}`).href)});\n`);
  return f;
}

test("the running watcher, auto: at 95% it asks through the hook, and once the session is quiet a relay carries on", { timeout: 120000 }, async () => {
  const home = tmp("ho-watch-home-"), projects = join(home, ".claude", "projects", "p"), bins = tmp("ho-watch-bins-");
  mkdirSync(projects, { recursive: true });
  mkdirSync(join(home, ".codex", "sessions"), { recursive: true });
  const work = tmp("ho-watch-work-");
  spawnSync("git", ["init", "-q"], { cwd: work });
  const usage = join(bins, "usage.json"), agyUsage = join(bins, "agy-usage.json"), reset = Math.floor(Date.now() / 1000) + 3600;
  writeFileSync(usage, JSON.stringify({ rate_limits: { five_hour: { utilization: 96, resets_at: reset }, seven_day: { utilization: 50, resets_at: reset + 86400 } } }));
  writeFileSync(agyUsage, JSON.stringify({ command: { data: { groups: [{ name: "Gemini", buckets: [{ window: "5h", remaining_fraction: 0.9, reset_time: reset }] }] } } }));
  const env = { ...process.env, CLAUDE_BIN: stand(bins, "claude"), AGY_BIN: stand(bins, "agy"), FAKE_CLI_USAGE: usage, FAKE_CLI_AGY_USAGE: agyUsage, FAKE_CLI_STATE: join(bins, "state"), HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1" };
  setUserSetting("takeover", "on", env);
  setUserSetting("hand-over", "auto", env);
  await handOverReady(env);
  const log = join(home, "watch.log"), session = join(projects, "s-9.jsonl");
  const child = spawn(process.execPath, [CLI, "watch", "--log", log], { env, stdio: "ignore" });
  const read = () => { try { return readFileSync(log, "utf8"); } catch { return ""; } };
  const waitFor = async (re, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(read())) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
  try {
    assert.ok(await waitFor(/Watching Claude Code, Codex, Antigravity and OpenCode/), read());
    writeFileSync(session, JSON.stringify({ type: "user", cwd: work, sessionId: "s-9", timestamp: new Date().toISOString(), message: { role: "user", content: "build the shop" } }) + "\n");
    assert.ok(await waitFor(/so it is asked to finish its step/), read());
    const dir = join(home, "state", "hand-over");
    assert.equal(readRequest(dir, "claude", "s-9").state, "asked");
    // The session's next tool call runs the hook, as Claude Code would.
    const hook = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8")).hooks.PostToolUse[0].hooks[0].command;
    const args = [...hook.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
    const r = spawnSync(args[0], args.slice(1), { input: JSON.stringify({ session_id: "s-9", hook_event_name: "PostToolUse" }), encoding: "utf8" });
    assert.match(r.stdout, /finish the step you are on/);
    // It finishes its step and stops: its log goes quiet.
    appendFileSync(session, JSON.stringify({ type: "assistant", cwd: work, sessionId: "s-9", timestamp: new Date().toISOString(), message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Done: the cart. Left: checkout." }] } }) + "\n");
    const old = (Date.now() - 5 * 60000) / 1000;
    utimesSync(session, old, old);
    assert.ok(await waitFor(/stopped before its limit/), read());
    assert.ok(await waitFor(/started relay \(pid \d+\) in /), read());
    // The record is saved after that line and the desktop message, just before this one.
    assert.ok(await waitFor(/handed over from claude/), read());
    assert.equal(readRequest(dir, "claude", "s-9").state, "started");
    assert.equal(existsSync(join(bins, "state", "calls.jsonl")), false, "no agent was asked for a turn by the watcher itself");
  } finally { child.kill(); }
});

test("the running watcher: with takeover off it only warns, and says why there is no hand-over", { timeout: 90000 }, async () => {
  const home = tmp("ho-watch2-home-"), projects = join(home, ".claude", "projects", "p"), bins = tmp("ho-watch2-bins-");
  mkdirSync(projects, { recursive: true });
  mkdirSync(join(home, ".codex", "sessions"), { recursive: true });
  const usage = join(bins, "usage.json"), reset = Math.floor(Date.now() / 1000) + 3600;
  writeFileSync(usage, JSON.stringify({ rate_limits: { five_hour: { utilization: 97, resets_at: reset }, seven_day: { utilization: 10, resets_at: reset + 86400 } } }));
  const env = { ...process.env, CLAUDE_BIN: stand(bins, "claude"), FAKE_CLI_USAGE: usage, FAKE_CLI_STATE: join(bins, "state"), HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1" };
  setUserSetting("hand-over", "auto", env);
  await handOverReady(env);
  const log = join(home, "watch.log");
  const child = spawn(process.execPath, [CLI, "watch", "--log", log], { env, stdio: "ignore" });
  const read = () => { try { return readFileSync(log, "utf8"); } catch { return ""; } };
  const waitFor = async (re, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(read())) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
  try {
    assert.ok(await waitFor(/Watching Claude Code, Codex, Antigravity and OpenCode/), read());
    writeFileSync(join(projects, "s-1.jsonl"), JSON.stringify({ type: "user", cwd: home, sessionId: "s-1", timestamp: new Date().toISOString(), message: { role: "user", content: "go" } }) + "\n");
    assert.ok(await waitFor(/no hand-over from claude.*takeover is off/), read());
    assert.match(read(), /Claude Code has used 97%/, "the warning stands");
    assert.equal(listRequests(join(home, "state", "hand-over")).length, 0, "the session isn't asked");
  } finally { child.kill(); }
});

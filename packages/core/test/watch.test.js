// `cli-baton watch`: wall records in the shapes Claude Code and Codex write (taken from real logs,
// values changed), the live tailer on temp folders, and what a wall triggers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeWall, codexLine, watchWalls, wallInLog, actOnWall, relayRefusal } from "../src/watch.js";
import { relayPlace } from "../src/continue.js";
import { createGateway } from "../src/index.js";

const NOW = Date.now();
const claudeRec = (over = {}) => JSON.stringify({ type: "assistant", timestamp: new Date(NOW).toISOString(), cwd: "/work/app", sessionId: "s-1", error: "rate_limit", isApiErrorMessage: true, apiErrorStatus: 429,
  quotaLimits: { status: "rejected", resetsAt: Math.floor(NOW / 1000) + 3600, rateLimitType: "five_hour" }, message: { content: [{ type: "text", text: "You've hit your session limit · resets 9:40pm" }] }, ...over });
const codexTok = (pct, over = {}) => JSON.stringify({ timestamp: new Date(NOW).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: pct, window_minutes: 300, resets_at: Math.floor(NOW / 1000) + 7200 }, secondary: { used_percent: 40, window_minutes: 10080, resets_at: Math.floor(NOW / 1000) + 86400 } }, ...over } });
const codexMeta = (cwd) => JSON.stringify({ timestamp: new Date(NOW).toISOString(), type: "session_meta", payload: { id: "thread-9", cwd } });

test("wall records: Claude's rejected quotaLimits and Codex's used-up rate-limit window; nothing else", () => {
  const c = claudeWall(claudeRec());
  assert.equal(c.tool, "claude");
  assert.equal(c.until, (Math.floor(NOW / 1000) + 3600) * 1000);
  assert.equal(c.cwd, "/work/app");
  assert.match(c.reason, /session limit/);
  assert.equal(claudeWall(claudeRec({ quotaLimits: { status: "allowed_warning" } })), null);
  assert.equal(claudeWall(JSON.stringify({ type: "assistant", message: { content: "the rate_limit flag" } })), null);
  assert.equal(claudeWall('{"type":"user","text":"hello"}'), null);
  const x = codexLine(codexTok(100));
  assert.equal(x.tool, "codex");
  assert.equal(x.until, (Math.floor(NOW / 1000) + 7200) * 1000);
  assert.match(x.reason, /5-hour limit/);
  assert.equal(codexLine(codexTok(99.5)), null);
  assert.deepEqual(codexLine(codexMeta("/w")).meta, { cwd: "/w", sessionId: "thread-9" });
  assert.equal(codexLine("not json but has \"rate_limits\""), null);
});

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return fn();
}

test("watchWalls: tails new lines only, once per wall, ignores old history; Codex walls carry the rollout's folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "watch-"));
  const claude = join(root, "claude"), codex = join(root, "codex");
  mkdirSync(join(claude, "proj"), { recursive: true });
  mkdirSync(join(codex, "2026", "12", "16"), { recursive: true });
  // An old file with an old wall: history, not news.
  const old = join(claude, "proj", "old.jsonl");
  writeFileSync(old, claudeRec({ timestamp: new Date(NOW - 86400000).toISOString() }) + "\n");
  const walls = [];
  const w = watchWalls({ dirs: { claude, codex }, onWall: (x) => walls.push(x), now: () => NOW });
  try {
    assert.equal(w.watching, 2);
    appendFileSync(old, '{"type":"assistant","message":{"content":"ok"}}\n');
    const live = join(claude, "proj", "live.jsonl");
    writeFileSync(live, '{"type":"user"}\n');
    appendFileSync(live, claudeRec() + "\n");
    assert.ok(await waitFor(() => walls.length >= 1), "Claude wall seen");
    appendFileSync(live, claudeRec() + "\n"); // the same wall again: no second notification
    const roll = join(codex, "2026", "12", "16", "rollout-x.jsonl");
    writeFileSync(roll, codexMeta("/work/api") + "\n" + codexTok(30) + "\n");
    appendFileSync(roll, codexTok(100) + "\n");
    assert.ok(await waitFor(() => walls.length >= 2), "Codex wall seen");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(walls.length, 2, "one notification per wall; the old file's history is ignored");
    assert.equal(walls[0].tool, "claude");
    assert.equal(walls[1].tool, "codex");
    assert.equal(walls[1].cwd, "/work/api");
    // A line split across two writes is put back together.
    const split = claudeRec({ quotaLimits: { status: "rejected", resetsAt: Math.floor(NOW / 1000) + 99, rateLimitType: "weekly" } });
    appendFileSync(live, split.slice(0, 40));
    await new Promise((r) => setTimeout(r, 200));
    appendFileSync(live, split.slice(40) + "\n");
    assert.ok(await waitFor(() => walls.length === 3), "a wall written in two pieces is still seen");
  } finally { w.close(); }
});

test("watchWalls: walls still arrive when native file events are missed (the sweep backs them up)", async () => {
  // macOS FSEvents can drop events for files written just after the watch starts. With native
  // events off entirely, every wall must still come through the sweep alone.
  const root = mkdtempSync(join(tmpdir(), "watch-sweep-"));
  const claude = join(root, "claude"), codex = join(root, "codex");
  mkdirSync(join(claude, "proj"), { recursive: true });
  mkdirSync(join(codex, "2026", "12"), { recursive: true });
  const old = join(claude, "proj", "old.jsonl");
  writeFileSync(old, claudeRec({ timestamp: new Date(NOW - 86400000).toISOString() }) + "\n");
  const pinned = Math.floor(Date.now() / 1000) - 60; // whole seconds, so the pin is exact everywhere
  utimesSync(join(claude, "proj"), pinned, pinned);
  const walls = [];
  const w = watchWalls({ dirs: { claude, codex }, onWall: (x) => walls.push(x), now: () => NOW, events: false, pollMs: 100 });
  try {
    assert.equal(w.watching, 2);
    const live = join(claude, "proj", "live.jsonl");
    writeFileSync(live, '{"type":"user"}\n' + claudeRec() + "\n");
    // Windows CI showed a folder whose mtime didn't move when a log appeared in it. Pin the old
    // mtime so every platform takes that path: the periodic full listing must still find the log.
    utimesSync(join(claude, "proj"), pinned, pinned);
    assert.ok(await waitFor(() => walls.length >= 1, 5000), "a new Claude log is found by the sweep");
    // A new day's folder appears with a rollout in it: found through the parent folder's mtime.
    mkdirSync(join(codex, "2026", "12", "17"));
    const roll = join(codex, "2026", "12", "17", "rollout-y.jsonl");
    writeFileSync(roll, codexMeta("/work/api") + "\n" + codexTok(30) + "\n");
    await new Promise((r) => setTimeout(r, 300));
    appendFileSync(roll, codexTok(100) + "\n"); // an append to a tailed file: found by its size
    assert.ok(await waitFor(() => walls.length >= 2, 5000), "Codex wall seen through the sweep");
    assert.equal(walls[1].cwd, "/work/api");
    appendFileSync(old, '{"type":"assistant","message":{"content":"ok"}}\n');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(walls.length, 2, "the old file's history is never news");
    w.sweep(); // a manual sweep with nothing new does nothing
    assert.equal(walls.length, 2);
  } finally { w.close(); }
  // pollMs: 0 and no events: nothing is watched at all, and nothing throws.
  const idle = watchWalls({ dirs: { claude, codex }, onWall: () => assert.fail("no walls"), events: false, pollMs: 0 });
  idle.close();
});

test("watch cost: scanning a burst of ordinary log lines is cheap (substring test before any JSON parse)", () => {
  const root = mkdtempSync(join(tmpdir(), "watch-cost-"));
  const f = join(root, "big.jsonl");
  const line = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(400) }] } });
  writeFileSync(f, "");
  const walls = [];
  const w = watchWalls({ dirs: { claude: join(root, "none"), codex: join(root, "none") }, onWall: (x) => walls.push(x) });
  try {
    w.scan(f, "claude");
    appendFileSync(f, `${line}\n`.repeat(20000)); // ~9 MB, more than one read: the tail is kept
    const t0 = performance.now();
    w.scan(f, "claude");
    const ms = performance.now() - t0;
    assert.equal(walls.length, 0);
    assert.ok(ms < 250, `scan took ${ms.toFixed(1)} ms`);
  } finally { w.close(); }
});

test("actOnWall: cools that agent until the reset, notifies, and starts a relay unless one is running", async () => {
  const stand = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async () => ({ text: "ok" }) });
  const gw = await createGateway({ adapters: [stand("claude"), stand("codex")], detect: false, stateDir: false, sharedStateDir: false,
    config: { targets: { "claude-a": { adapter: "claude", provider: "anthropic" }, cx: { adapter: "codex", provider: "openai" } } } });
  try {
    const notes = [], started = [];
    const cwd = mkdtempSync(join(tmpdir(), "watch-act-"));
    const until = Date.now() + 3600000;
    const r = actOnWall(gw, { tool: "claude", until, cwd, reason: "limit" }, { notify: (n) => notes.push(n), startRelay: (w) => { started.push(w.cwd); return true; } });
    assert.deepEqual(r.cooled, ["claude-a"]);
    assert.equal(gw.status().targets.find((t) => t.target === "claude-a").state !== "ready", true);
    assert.equal(gw.status().targets.find((t) => t.target === "cx").state, "ready");
    assert.equal(r.relay, "started");
    assert.deepEqual(started, [cwd]);
    assert.match(notes[0].message, /Starting a relay to finish the task/);
    // A live relay in that folder: don't start another one.
    mkdirSync(join(cwd, ".clibaton"), { recursive: true });
    writeFileSync(join(cwd, ".clibaton", "relay.json"), JSON.stringify({ status: "running", pid: process.pid, turns: [] }));
    assert.equal(actOnWall(gw, { tool: "codex", until, cwd, reason: "limit" }, { startRelay: () => assert.fail("not twice") }).relay, "running");
    // A dead one (stale file) doesn't block a new relay.
    writeFileSync(join(cwd, ".clibaton", "relay.json"), JSON.stringify({ status: "running", pid: 2 ** 22 + 12345, turns: [] }));
    assert.equal(actOnWall(gw, { tool: "codex", until, cwd, reason: "limit" }, { startRelay: () => true }).relay, "started");
    // A folder without git: nothing is started, and the message says why and what to do (D-295).
    const no = actOnWall(gw, { tool: "codex", until, cwd, reason: "limit" }, { startRelay: () => assert.fail("it could only refuse"), refuse: (w) => relayPlace(w.cwd) });
    assert.equal(no.relay, "skipped");
    assert.doesNotMatch(no.message, /run this again/);
    assert.match(no.message, /Codex hit its limit .*can't finish the task by itself: .* isn't a git project, and a relay needs one.*git init.*To carry on now with another agent: cli-baton continue/);
    // Without --relay: just the hint.
    assert.match(actOnWall(gw, { tool: "codex", until, cwd: null, reason: "limit" }, { notify: (n) => notes.push(n) }).message, /relay --pickup/);
  } finally { await gw.close(); }
});

// D-227: the shapes below are from real Codex logs. Four of eight real cut-offs never logged 100%.
const codexStop = (text = "You\u2019ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 6:45 AM.", over = {}) => JSON.stringify({ timestamp: new Date(NOW).toISOString(), type: "event_msg", payload: { type: "task_complete", turn_id: "t", last_agent_message: null, error: { message: text, codex_error_info: "usage_limit_exceeded" }, ...over } });

test("a Codex turn cut off by the limit is a wall even when 100% was never logged", () => {
  const w = codexLine(codexStop());
  assert.equal(w.tool, "codex");
  assert.equal(w.stopped, true);
  assert.ok(w.until > NOW && w.until <= NOW + 24 * 3600000);
  assert.equal(new Date(w.until).getMinutes(), 45);
  assert.equal(codexLine(codexStop("x", { error: null, last_agent_message: 'about "usage_limit_exceeded"' })), null);
  assert.equal(codexLine(codexStop("x", { error: { message: "x", codex_error_info: "other" }, note: "usage_limit_exceeded" })), null);
  const file = join(mkdtempSync(join(tmpdir(), "wall-log-")), "r.jsonl");
  writeFileSync(file, `${codexMeta("/w")}\n${codexTok(100)}\n${codexStop("You've hit your usage limit.")}\n`);
  const f = wallInLog(file, "codex");
  assert.equal(f.cwd, "/w");
  assert.equal(f.until, (Math.floor(NOW / 1000) + 7200) * 1000, "no time in the error: the window's own reset is kept");
});

test("Codex at 100% only warns; the cut-off starts the relay, once, with the session's own log", () => {
  const root = mkdtempSync(join(tmpdir(), "watch-cut-")), codex = join(root, "codex");
  mkdirSync(codex, { recursive: true });
  const walls = [];
  const w = watchWalls({ dirs: { claude: join(root, "none"), codex }, onWall: (x) => walls.push(x), now: () => NOW, events: false, pollMs: 0 });
  try {
    const file = join(codex, "rollout-1.jsonl");
    writeFileSync(file, `${codexMeta("/work/a")}\n${codexTok(100)}\n`);
    w.scan(file, "codex");
    assert.deepEqual(walls.map((x) => [x.stopped, x.followUp ?? false]), [[false, false]]);
    appendFileSync(file, `${codexStop("You've hit your usage limit.")}\n${codexStop("You've hit your usage limit.")}\n${codexTok(100)}\n`);
    w.scan(file, "codex");
    assert.deepEqual(walls.map((x) => [x.stopped, x.followUp ?? false]), [[false, false], [true, true]]);
    assert.equal(walls[1].file, file);
    assert.equal(walls[1].cwd, "/work/a");
  } finally { w.close(); }
});

test("actOnWall: nothing is started for work that was not cut off, and one wall notifies once", async () => {
  const stand = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async () => ({ text: "ok" }) });
  const gw = await createGateway({ adapters: [stand("codex")], detect: false, stateDir: false, sharedStateDir: false, config: { targets: { cx: { adapter: "codex", provider: "openai" } } } });
  try {
    const cwd = mkdtempSync(join(tmpdir(), "watch-full-")), until = Date.now() + 3600000, notes = [];
    const notify = (n) => notes.push(n);
    assert.equal(actOnWall(gw, { tool: "codex", until, cwd, reason: "x", stopped: false }, { notify, startRelay: () => assert.fail("the session may have finished") }).relay, null);
    assert.equal(notes.length, 1);
    actOnWall(gw, { tool: "codex", until, cwd, reason: "x", stopped: true, followUp: true }, { notify });
    assert.equal(notes.length, 1, "the same wall again, and nothing started: no second notification");
    assert.equal(actOnWall(gw, { tool: "codex", until, cwd, reason: "x", stopped: true, followUp: true }, { notify, startRelay: () => true }).relay, "started");
    assert.equal(notes.length, 2);
  } finally { await gw.close(); }
});

test("a relay that refuses to start gives its reason; one that started doesn't", () => {
  const no = relayRefusal("Imported your session\n[INVALID_REQUEST] C:\\x is not a git repository\nhint: Run `git init` first.\n");
  assert.equal(no.why, "C:\\x is not a git repository");
  assert.match(no.hint, /git init/);
  assert.equal(relayRefusal("Relay started on branch baton/relay-1 (session s)\n[QUOTA_LIMIT] later trouble\n"), null);
  assert.equal(relayRefusal(""), null);
});

test("D-236: an agent used for the first time while the watcher runs is watched too", async () => {
  const root = mkdtempSync(join(tmpdir(), "watch-first-")), claude = join(root, "claude"), codex = join(root, "codex"), walls = [];
  const w = watchWalls({ dirs: { claude, codex }, onWall: (x) => walls.push(x), now: () => NOW, pollMs: 50 });
  try {
    assert.equal(w.watching, 0);
    mkdirSync(join(claude, "proj"), { recursive: true });
    writeFileSync(join(claude, "proj", "first.jsonl"), claudeRec() + "\n");
    assert.ok(await waitFor(() => walls.length === 1), "its first session's limit is seen");
    assert.equal(w.watching, 1);
  } finally { w.close(); }
});

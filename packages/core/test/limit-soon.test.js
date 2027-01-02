// A warning before the limit (D-269): the watcher says when a session you're using is close to its usage
// limit, with the time left when the pace tells, and offers a clean handover. It never stops or edits the
// session. Codex from its own log records (the shapes of real logs, values changed); Claude from
// cli-baton's own last reading. Temp folders and stand-in logs only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { codexUsage, soonWatcher, soonMessage, claudeReading } from "../src/limit-soon.js";
import { watchWalls } from "../src/watch.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const RESET = Math.floor(Date.now() / 1000) + 7200;
const tok = (pct, at = Date.now(), weekly = 40) => JSON.stringify({ timestamp: new Date(at).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: pct, window_minutes: 300, resets_at: RESET }, secondary: { used_percent: weekly, window_minutes: 10080, resets_at: RESET + 86400 * 3 } } } });
const meta = (cwd, at = Date.now()) => JSON.stringify({ timestamp: new Date(at).toISOString(), type: "session_meta", payload: { id: "thread-1", cwd } });

test("Codex's own records give how full each window is", () => {
  const u = codexUsage(tok(62));
  assert.deepEqual(u.windows.map((w) => [w.name, w.usedPercent]), [["5-hour", 62], ["weekly", 40]]);
  assert.equal(u.windows[0].resetsAt, RESET * 1000);
  assert.equal(codexUsage('{"type":"event_msg","payload":{"type":"agent_message"}}'), null);
  assert.equal(codexUsage("not json \"rate_limits\""), null);
});

test("a reading from before the reset that is read after it gives no warning (found for real: Codex copies old records into a new log)", () => {
  const warned = [], t0 = Date.now(), old = { ...codexUsage(tok(99, t0)), cwd: "/work/shop" };
  let clock = t0 + 60000;
  const s = soonWatcher({ threshold: () => 85, warn: (w) => warned.push(w), now: () => clock });
  assert.ok(s.feed(old), "before the reset it warns");
  clock = RESET * 1000 + 27 * 60000;
  s.sweep();
  assert.equal(s.feed(old), null, "the window has reset since");
  assert.equal(warned.length, 1);
});

test("one warning per window, at the switch-at percent, with the time left from the pace", () => {
  const warned = [], t0 = Date.now();
  const s = soonWatcher({ threshold: () => 85, warn: (w) => warned.push(w) });
  const at = (pct, min) => ({ ...codexUsage(tok(pct, t0 + min * 60000)), cwd: "/work/shop" });
  assert.equal(s.feed(at(70, 0)), null, "not yet");
  const w = s.feed(at(85, 30));
  assert.ok(w, "at 85%");
  assert.equal(w.usedPercent, 85);
  assert.equal(w.window, "5-hour");
  // 15 points in 30 minutes: the last 15 take about 30 more.
  assert.ok(Math.abs(w.wallAt - (t0 + 60 * 60000)) < 60000, `predicted at ${new Date(w.wallAt).toISOString()}`);
  assert.equal(s.feed(at(90, 40)), null, "once per window");
  assert.equal(warned.length, 1);
  // Another folder is another session.
  assert.ok(s.feed({ ...at(88, 41), cwd: "/work/other" }));
  // After the reset the next fill is warned about again.
  s.sweep(RESET * 1000 + 1);
  assert.ok(s.feed({ ...codexUsage(tok(86, t0 + 50 * 60000)), cwd: "/work/shop" }));
  // 100 turns it off; at 100% it's a wall, which the watcher already handles.
  const off = soonWatcher({ threshold: () => 100, warn: () => assert.fail("no warning") });
  assert.equal(off.feed(at(99, 0)), null);
  const full = soonWatcher({ threshold: () => 85, warn: () => assert.fail("a wall, not a warning") });
  assert.equal(full.feed({ ...codexUsage(tok(100, t0, 10)), cwd: "/w" }), null);
});

test("a reset time that moves by a few seconds is the same window: still one warning, still a pace", () => {
  const warned = [], t0 = Date.now(), reset = t0 + 7200000;
  const s = soonWatcher({ threshold: () => 85, warn: (w) => warned.push(w) });
  // Codex's records of one window name resets that differ by seconds (D-227).
  const at = (pct, min, off) => ({ tool: "codex", cwd: "/w", at: t0 + min * 60000, windows: [{ name: "5-hour", usedPercent: pct, resetsAt: reset + off * 1000 }] });
  s.feed(at(70, 0, 0));
  s.feed(at(86, 30, 3));
  s.feed(at(88, 32, -2));
  s.feed(at(90, 34, 5));
  assert.equal(warned.length, 1);
  assert.ok(warned[0].wallAt, "the pace was read across the moving reset");
});

test("a week that is nearly used up doesn't hide the 5-hour window filling after it", () => {
  const warned = [], t0 = Date.now();
  const s = soonWatcher({ threshold: () => 85, warn: (w) => warned.push(w.window) });
  const at = (five, week, min) => ({ ...codexUsage(tok(five, t0 + min * 60000, week)), cwd: "/w" });
  s.feed(at(20, 95, 0));
  s.feed(at(70, 95, 10));
  s.feed(at(87, 95, 20));
  s.feed(at(91, 96, 25));
  assert.deepEqual(warned, ["weekly", "5-hour"]);
});

test("cli-baton's own relay isn't a session you use: no warning, and yours in that folder still gets one", () => {
  let relay = true;
  const warned = [];
  const s = soonWatcher({ threshold: () => 85, warn: (w) => warned.push(w), skip: () => relay });
  assert.equal(s.feed({ ...codexUsage(tok(90)), cwd: "/w" }), null);
  relay = false;
  assert.ok(s.feed({ ...codexUsage(tok(91)), cwd: "/w" }));
  assert.equal(warned.length, 1);
});

test("the message: how full, the time left or the reset, a clean handover, and that the session is left alone", () => {
  const now = Date.now();
  const m = soonMessage({ tool: "codex", cwd: "/work/shop", window: "5-hour", usedPercent: 88, wallAt: now + 25 * 60000, resetsAt: now + 3 * 3600000 }, { now });
  assert.match(m.title, /Codex is close to its limit/);
  assert.match(m.message, /^Codex has used 88% of its 5-hour limit in shop \(about 25 minutes left at this pace; it resets at /);
  assert.match(m.message, /let it finish its current step, then run: cli-baton continue \(in \/work\/shop\)/);
  assert.match(m.message, /Your session is left as it is\./);
  const t = soonMessage({ tool: "claude", cwd: null, window: "weekly", usedPercent: 90, wallAt: null, resetsAt: null }, { takeover: true, now });
  assert.equal(t.message, "Claude Code has used 90% of its weekly limit. If it stops there, cli-baton finishes the task on your other agents (takeover is on). Your session is left as it is.");
});

test("Claude: only a fresh reading of cli-baton's own counts", () => {
  const now = Date.now();
  const snap = { provider: "anthropic", at: now - 60000, allowed: true, windows: [{ name: "five_hour", usedPercent: 91, resetsAt: now + 3600000 }] };
  assert.deepEqual(claudeReading(snap, now).windows, [{ name: "5-hour", usedPercent: 91, resetsAt: now + 3600000 }]);
  assert.equal(claudeReading({ ...snap, at: now - 3600000 }, now), null, "an hour old");
  assert.equal(claudeReading({ ...snap, allowed: false }, now), null, "already at the wall");
  assert.equal(claudeReading(null, now), null);
});

test("the tailer passes each Codex reading on, and only reads: the log isn't changed", async () => {
  const root = tmp("soon-codex-"), day = join(root, "2026", "12", "27");
  mkdirSync(day, { recursive: true });
  const file = join(day, "rollout-1.jsonl");
  writeFileSync(file, meta("/work/shop") + "\n");
  const got = [];
  const w = watchWalls({ dirs: { claude: join(root, "none"), codex: root }, onWall: () => assert.fail("not a wall"), onUsage: (u) => got.push(u), events: false, pollMs: 0 });
  try {
    w.scan(file, "codex");
    appendFileSync(file, tok(70) + "\n" + tok(86) + "\n");
    const size = statSync(file).size;
    w.scan(file, "codex");
    assert.deepEqual(got.map((u) => [u.cwd, u.windows[0].usedPercent]), [["/work/shop", 70], ["/work/shop", 86]]);
    assert.equal(statSync(file).size, size, "nothing written to the session's log");
  } finally { w.close(); }
});

test("the running watcher warns before Codex's limit, once, and says how to hand over", { timeout: 90000 }, async () => {
  const home = tmp("soon-watch-home-"), codex = join(home, ".codex"), day = join(codex, "sessions", "2026", "12", "27");
  mkdirSync(day, { recursive: true });
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  const work = tmp("soon-watch-work-"), file = join(day, "rollout-2.jsonl");
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: codex, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1" };
  const log = join(home, "watch.log");
  const child = spawn(process.execPath, [CLI, "watch", "--log", log], { env, stdio: "ignore" });
  const read = () => { try { return readFileSync(log, "utf8"); } catch { return ""; } };
  const waitFor = async (re, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(read())) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
  try {
    assert.ok(await waitFor(/Watching Claude Code, Codex, Antigravity and OpenCode/), read());
    const t0 = Date.now();
    writeFileSync(file, meta(work, t0) + "\n" + tok(70, t0) + "\n");
    await new Promise((r) => setTimeout(r, 2500));
    appendFileSync(file, tok(87, t0 + 1000) + "\n");
    assert.ok(await waitFor(/Codex has used 87% of its 5-hour limit/), read());
    assert.match(read(), /left at this pace/);
    assert.match(read(), /cli-baton continue/);
    appendFileSync(file, tok(93, t0 + 2000) + "\n");
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal(read().match(/has used \d+% of its 5-hour limit/g).length, 1, "once");
  } finally { child.kill(); }
});

// Use leftover usage (D-320): tasks saved with `cli-baton later`, started only on usage that would otherwise go
// unused, each "don't start" and "stop now" rule on its own with a fake clock. Stand-in agents, temp folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { addLater, removeLater, laterFor, readLater, updateLater, usageAllows, leftoverVerdict, leftoverStop, usageUsed, inHours, renderLater, LEFTOVER, windowsOf, taskState, editLater, leftoverGuard } from "../src/later.js";
import { interruptedRelays, registerRelay, resumeArgsFor } from "../src/supervise.js";
import { resolveSettings } from "../src/settings.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, WEEK = 7 * DAY;
const NOW = Date.parse("2026-12-20T12:00:00Z");
/** A reading: the 5-hour window `five`% used resetting in `fiveIn`, the week `week`% used resetting in `weekIn`. */
const reading = ({ five = 40, fiveIn = 30 * MIN, week = 30, weekIn = 4 * DAY, age = 0 } = {}) => ({ at: NOW - age, windows: [{ name: "five_hour", usedPercent: five, resetsAt: NOW + fiveIn }, { name: "seven_day", usedPercent: week, resetsAt: NOW + weekIn }] });
const row = (rows, n) => rows.find((r) => r.name === n);

test("the list: saved per project, numbered from 1, removed by number; an empty task is refused", () => {
  const dir = tmp("later-list-"), a = tmp("later-a-"), b = tmp("later-b-");
  addLater(dir, a, "add a dark mode");
  addLater(dir, b, "fix the footer");
  addLater(dir, a, "  write the changelog  ");
  assert.deepEqual(laterFor(dir, a).map((t) => t.task), ["add a dark mode", "write the changelog"]);
  assert.throws(() => addLater(dir, a, "   "), /say the task/);
  symlinkSync(a, join(b, "a by another name"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(laterFor(dir, join(b, "a by another name")).length, 2, "one folder, whatever it is called");
  assert.equal(removeLater(dir, a, 2).task, "write the changelog");
  assert.equal(removeLater(dir, a, 5), null);
  assert.equal(readLater(dir).length, 2);
  const id = laterFor(dir, b)[0].id;
  assert.equal(updateLater(dir, id, { task: "fix the footer on mobile" }).task, "fix the footer on mobile");
  assert.match(renderLater(laterFor(dir, a), { others: 1, on: false }), /1\. add a dark mode[\s\S]*1 more in other projects[\s\S]*use-leftover is off/);
  assert.match(renderLater([], { on: true, watching: false }), /watcher isn't running.*watch --install/, "on, but nothing would start them");
});

test("settings: use-leftover off by default, any time; a project can turn it off, never on", () => {
  assert.equal(row(resolveSettings({ user: {} }), "use-leftover").value, false);
  assert.equal(row(resolveSettings({ user: {} }), "leftover-hours").value, null);
  assert.equal(row(resolveSettings({ user: {}, project: { "use-leftover": true } }), "use-leftover").value, false);
  assert.equal(row(resolveSettings({ user: { "use-leftover": true }, project: { "use-leftover": false } }), "use-leftover").value, false);
  assert.equal(inHours(null, new Date(NOW)), true);
  assert.equal(inHours("01:00-07:00", new Date(2026, 11, 20, 3, 0)), true);
  assert.equal(inHours("01:00-07:00", new Date(2026, 11, 20, 12, 0)), false);
  assert.equal(inHours("22:00-06:00", new Date(2026, 11, 20, 23, 0)), true);
});

test("the readings, each rule on its own", () => {
  const ok = (r, why) => { const u = usageAllows(r, { now: NOW }); assert.equal(u.ok, !why, `${JSON.stringify(r)}: ${u.why}`); if (why) assert.match(u.why, why); };
  ok(reading());                                                     // resets in 30 min, 40% used, week on pace
  ok(null, /unknown/);
  ok(reading({ age: 16 * MIN }), /unknown/);                         // older than 15 minutes
  ok({ at: NOW, windows: [{ name: "seven_day", usedPercent: 10, resetsAt: NOW + DAY * 3 }] }, /5-hour window is unknown/);
  ok({ at: NOW, windows: [{ name: "five_hour", usedPercent: 10, resetsAt: NOW + MIN }] }, /week is unknown/);
  ok(reading({ fiveIn: 61 * MIN }), /not within the hour/);
  ok(reading({ five: 70 }), /70% used/);
  ok(reading({ five: 69 }));
  // 4 days left: 3 days (43%) of the week gone.
  ok(reading({ week: 44 }), /ahead of pace/);
  ok(reading({ week: 42 }));
  // The week's last day: any 5-hour window, 40% of it kept free.
  ok(reading({ fiveIn: 4 * HOUR, five: 50, week: 80, weekIn: 20 * HOUR }));
  ok(reading({ fiveIn: 4 * HOUR, five: 60, week: 80, weekIn: 20 * HOUR }), /40% of it is kept free/);
  ok(reading({ fiveIn: 4 * HOUR, five: 10, week: 99.5, weekIn: 2 * HOUR }), /ahead of pace/);
  // Codex's names for the same windows.
  ok({ at: NOW, windows: [{ name: "5h", usedPercent: 20, resetsAt: NOW + 10 * MIN, windowMins: 300 }, { name: "weekly", usedPercent: 5, resetsAt: NOW + 5 * DAY, windowMins: 10080 }] });
});

test("whether a saved task starts, each rule on its own", () => {
  const tasks = [{ id: "t1", cwd: "/work/shop", task: "dark mode" }];
  const base = { on: true, inHours: true, paused: false, relayRunning: false, lastUserActivity: NOW - 31 * MIN, tasks, agents: [{ agent: "claude", snapshot: reading() }], now: NOW };
  const v = leftoverVerdict(base);
  assert.equal(v.start, true);
  assert.equal(v.agent, "claude");
  assert.equal(v.task.id, "t1");
  for (const [change, why] of [
    [{ on: false }, /use-leftover is off/],
    [{ tasks: [] }, /no task is saved/],
    [{ paused: true }, /paused/],
    [{ inHours: false }, /leftover-hours/],
    [{ relayRunning: true }, /another relay/],
    [{ lastUserActivity: NOW - 29 * MIN }, /at work with one of your agents in the last 30 minutes/],
    [{ lastUserActivity: null }, /hasn't yet seen 30 minutes/],
    [{ neverTouch: () => "/work" }, /never-touch/],
    [{ paidKey: () => "ANTHROPIC_API_KEY" }, /ANTHROPIC_API_KEY is set/],
    [{ agents: [{ agent: "claude", snapshot: null }] }, /Claude Code: its usage is unknown/],
    [{ agents: [] }, /no agent/]
  ]) {
    const x = leftoverVerdict({ ...base, ...change });
    assert.equal(x.start, false, JSON.stringify(change));
    assert.match(x.why, why);
  }
  // The first agent the readings allow, in your order.
  const two = leftoverVerdict({ ...base, agents: [{ agent: "claude", snapshot: reading({ five: 90 }) }, { agent: "codex", snapshot: reading() }] });
  assert.equal(two.agent, "codex");
});

test("before each turn: stop at 90% (60% in the week's last day), at the reset, over the week's pace, once you are back, or unknown", () => {
  const start = reading(), startedAt = NOW - 10 * MIN;
  const stop = (snapshot, more = {}) => leftoverStop({ start, snapshot, startedAt, now: NOW, ...more });
  assert.equal(stop(reading({ five: 89 })), null);
  assert.match(stop(reading({ five: 90 })), /90% used/);
  assert.match(stop(reading({ five: 61 }), { lastDay: true }), /61% used/);
  assert.match(stop(reading({ five: 5, fiveIn: 5 * HOUR })), /has reset/);
  assert.match(stop(reading(), { now: start.windows[0].resetsAt + 1 }), /unknown|has reset/);
  assert.match(stop(reading({ week: 50 })), /ahead of pace/);
  assert.match(stop(reading(), { lastUserActivity: NOW - MIN }), /you are back/);
  assert.equal(stop(reading(), { lastUserActivity: startedAt - MIN }), null, "activity from before it started");
  assert.match(stop(null), /unknown/);
  assert.match(stop(reading({ age: 20 * MIN })), /unknown/);
  assert.equal(LEFTOVER.stopAt, 90);
});

test("how much it used, in words", () => {
  assert.equal(usageUsed(reading({ five: 41, week: 30 }), reading({ five: 64, week: 33 })), "it used 23% of the 5-hour window (41% → 64%) and 3% of the week");
  assert.equal(usageUsed(null, null), "how much usage it used is unknown");
  assert.deepEqual(Object.keys(windowsOf(reading())), ["five", "week", "at"]);
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function repo() {
  const dir = tmp("later-repo-");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "Test"); git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nif (n >= 3) { console.log('# pass 1\\n# fail 0'); } else { console.log('not ok 1 - needs 3 steps\\n# pass 0\\n# fail 1'); process.exit(1); }\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "init");
  return dir;
}

test("a relay on leftover usage stops cleanly before a turn its usage doesn't allow, paused with its work saved", async () => {
  const dir = repo(), log = [];
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }), async invoke(req) { log.push(req.prompt); const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}step\n`); return { text: "a step", usage: { input: 1, output: 1 } }; } };
  const gw = await createGateway({ adapters: [a], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  try {
    let n = 0;
    const turnGate = async (st) => { st.leftover ??= { agent: "aa" }; n++; return n > 2 ? "its 5-hour window is 91% used" : null; };
    const r = await relay(gw, { verifyRequirements: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Write three steps.", verify: "node check.js", turnGate, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "paused");
    assert.equal(r.leftover, "its 5-hour window is 91% used");
    assert.equal(log.length, 2, "two turns, then no new one");
    const st = readRelay(gw);
    assert.equal(st.status, "paused");
    assert.equal(st.leftoverStop, "its 5-hour window is 91% used");
    assert.equal(st.turns.length, 2, "its turns are saved on its branch");
    assert.ok(git(dir, "rev-parse", "--verify", st.branch), "the branch is there to go on from");
  } finally { await gw.close(); }
});

test("which saved task may start: one that failed never starts again by itself, a finished one goes", () => {
  const t = { id: "t1", relayId: "r1" }, lo = { agent: "claude" }, is = (task, st, alive) => taskState(task, st, () => Boolean(alive)).state;
  assert.equal(is({ id: "t1" }, null), "new");
  assert.equal(is(t, { status: "done", leftover: lo }), "done", "also when the watcher that started it is gone");
  assert.equal(is(t, { status: "running", leftover: lo }, true), "running");
  assert.equal(is(t, { status: "running", leftover: lo }, false), "again", "cut off");
  assert.equal(is(t, { status: "paused", leftover: lo, leftoverStop: "x" }), "again");
  assert.equal(is(t, { status: "paused", leftover: lo, pausedAll: true }), "again");
  // Started every 5 minutes otherwise, spending usage each time.
  for (const status of ["stuck", "limit", "unavailable", "needs-review", "paused"]) assert.equal(is(t, { status, leftover: lo }), "ended", status);
  assert.equal(is(t, null), "ended", "it never started: a folder with a problem, say");
  assert.equal(is(t, { status: "running" }, false), "ended", "you resumed it yourself: it is yours");
  assert.equal(is({ ...t, ended: "its relay ended stuck" }, { status: "done" }), "ended");
  const dir = tmp("later-edit-"), saved = addLater(dir, dir, "a");
  updateLater(dir, saved.id, { relayId: "r1", ended: "its relay ended stuck", last: "x" });
  assert.match(renderLater(laterFor(dir, dir), { on: true }), /not started again: its relay ended stuck/);
  editLater(dir, saved.id, "a, but smaller");
  assert.equal(is(readLater(dir)[0], null), "new", "new words start it afresh");
});

test("while a turn runs: it stops within one look of you coming back, the reset, 90%, or the watcher ending", async () => {
  const run = async (change, over = {}) => {
    let at = NOW, snap = reading(), user = NOW - HOUR, up = true, stops = 0;
    const g = leftoverGuard({ agent: "claude", read: async () => snap, lastUser: () => user, watching: () => up, stop: () => stops++, now: () => at, checkMs: 5, ...over });
    const st = {};
    try {
      assert.equal(await g.gate(st), null);
      assert.equal(st.leftover.agent, "claude");
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(stops, 0, "nothing changed");
      change({ later: (ms) => { at += ms; }, user: () => { user = at + 1; }, use: (p) => { snap = { ...reading({ five: p }), at }; }, watcher: (v) => { up = v; } });
      for (let i = 0; i < 100 && !g.why; i++) await new Promise((r) => setTimeout(r, 5));
      assert.equal(stops, g.why ? 1 : 0);
      return g.why;
    } finally { g.close(); }
  };
  assert.match(await run((x) => { x.later(MIN); x.user(); }), /you are back/);
  assert.match(await run((x) => { x.later(4 * MIN); x.use(93); }), /93% used/);
  assert.match(await run((x) => { x.later(31 * MIN); x.use(41); }), /has reset/);
  assert.match(await run((x) => x.watcher(false)), /watcher/);
  // The first look, in the relay itself: started after a restart of the computer, or you came meanwhile.
  const first = async (user, snap) => { const g = leftoverGuard({ agent: "claude", read: async () => snap, lastUser: () => user, stop: () => {}, now: () => NOW }); try { return await g.gate({}); } finally { g.close(); } };
  assert.match(await first(NOW - 5 * MIN, reading()), /last 30 minutes/);
  assert.match(await first(NOW - HOUR, reading({ fiveIn: 3 * HOUR })), /not within the hour/);
  assert.match(await first(NOW - HOUR, null), /unknown/);
  assert.equal(await first(NOW - HOUR, reading()), null);
});

test("you come back in the middle of a turn: the turn stops, its work is saved, and it can go on", async () => {
  const dir = repo(), events = [];
  let back = null, why = null;
  const ac = new AbortController();
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }), async invoke(req, ctx) {
    writeFileSync(join(req.cwd, "steps.txt"), "half\n");
    setTimeout(() => { why = back = "you are back at work with one of your agents"; ac.abort(); }, 50);
    await new Promise((_, no) => { const end = () => no(Object.assign(new Error("cancelled"), { code: "CANCELLED" })); if (ctx.signal?.aborted) end(); else ctx.signal?.addEventListener("abort", end, { once: true }); });
  } };
  const gw = await createGateway({ adapters: [a], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  try {
    const r = await relay(gw, { verifyRequirements: false, out: { write() {} }, info: (m) => events.push(m), cwd: dir, goal: "Write three steps.", verify: "node check.js", signal: ac.signal, turnGate: async (st) => { st.leftover ??= { agent: "aa" }; return null; }, leftoverWhy: () => why, sleep: async () => {} });
    assert.ok(back);
    assert.equal(r.status, "paused");
    const st = readRelay(gw);
    assert.match(st.leftoverStop, /you are back/);
    assert.equal(taskState({ relayId: "x" }, st).state, "again");
    assert.match(events.join("\n"), /goes on another time/);
    assert.match(readFileSync(join(dir, "steps.txt"), "utf8") + git(dir, "show", `${st.branch}:steps.txt`), /half/, "what it wrote is kept");
  } finally { await gw.close(); }
});

test("cut off by a restart of the computer, a leftover task comes back with its rules, never as an ordinary relay", () => {
  const shared = tmp("later-cut-"), cwd = tmp("later-cut-p-");
  registerRelay(shared, cwd, { id: "r1" });
  const st = { status: "running", pid: 1, branch: "b", startedAt: Date.now(), turns: [], leftover: { agent: "codex" } };
  const [r] = interruptedRelays(shared, () => st, () => false);
  assert.deepEqual(r.args, ["--resume", "--id", "r1", "--leftover", "codex"]);
  assert.deepEqual(resumeArgsFor([...r.args, "--supervise"]), ["--resume", "--id", "r1", "--leftover", "codex"]);
});

test("cli-baton later: add, list, remove, in a git project; status says why nothing started", () => {
  const home = tmp("later-cli-home-"), work = repo();
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1", CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex") };
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: work, env, encoding: "utf8" });
  let r = run("later", "add a dark mode");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Saved as 1: add a dark mode/);
  assert.match(r.stdout, /use-leftover is off/);
  r = run("later");
  assert.match(r.stdout, /1\. add a dark mode/);
  r = run("status");
  assert.match(r.stdout, /1 task saved for leftover usage[\s\S]*use-leftover is off/);
  r = run("later", "remove", "1");
  assert.match(r.stdout, /Removed: add a dark mode/);
  assert.match(run("later", "remove", "1").stderr, /No task 1 here/);
  const notGit = tmp("later-nogit-");
  assert.match(spawnSync(process.execPath, [CLI, "later", "x"], { cwd: notGit, env, encoding: "utf8" }).stderr, /git project/);
});

test("relay --leftover refuses when a pay-per-use key is set, or the agent isn't there", () => {
  const home = tmp("later-relay-home-"), work = repo();
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1", CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex") };
  const r1 = spawnSync(process.execPath, [CLI, "relay", "x", "--leftover", "claude", "--verify", "node check.js"], { cwd: work, env: { ...env, ANTHROPIC_API_KEY: "sk-test-not-real" }, encoding: "utf8" });
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /ANTHROPIC_API_KEY is set|isn't set up here/);
  const r2 = spawnSync(process.execPath, [CLI, "relay", "x", "--leftover", "nope"], { cwd: work, env, encoding: "utf8" });
  assert.match(r2.stderr, /--leftover takes claude, codex, agy/);
});

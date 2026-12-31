// D-330: the dashboard serves the Windows app's screen at /app, and its report carries what that
// screen draws: when each turn ran on which agent (spans), and whether cli-baton is paused. The page
// and its files hold no data; the data stays behind the token, as for the dashboard itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRelay } from "../src/relay.js";
import { dashboardReport, serveDashboard, turnSpans } from "../src/dashboard.js";
import { pause } from "../src/pause.js";
import { lastStretch } from "../src/continue.js";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const fakeGw = (sharedDir = null) => ({ env: { HOME: tmp("app-home-") }, stateDir: null, sharedDir, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } });
const H = 3600000;

test("a relay's turns become spans: each from the end of the one before, the live turn to now, a wait to its reset", () => {
  const now = 10 * H;
  const st = { startedAt: 1 * H, status: "running", turns: [{ n: 1, target: "sonnet", at: 3 * H }, { n: 2, target: "codex", at: 5 * H }], inFlight: { target: "codex", startedAt: 5 * H }, waitingUntil: null };
  assert.deepEqual(turnSpans(st, now, true), [{ agent: "sonnet", from: 1 * H, to: 3 * H }, { agent: "codex", from: 3 * H, to: 5 * H }, { agent: "codex", from: 5 * H, to: now, live: true }]);
  const waiting = { startedAt: 1 * H, status: "waiting", turns: [{ n: 1, target: "sonnet", at: 3 * H }], waitingUntil: 12 * H };
  assert.deepEqual(turnSpans(waiting, now, true), [{ agent: "sonnet", from: 1 * H, to: 3 * H }, { wait: true, from: 3 * H, to: 12 * H }]);
  // A dead process's turn isn't drawn to now: nobody knows when it stopped.
  assert.deepEqual(turnSpans({ ...st, status: "running" }, now, false).at(-1), { agent: "codex", from: 3 * H, to: 5 * H });
  assert.deepEqual(turnSpans({ startedAt: null, turns: [] }, now, false), []);
});

test("a relay that took over a session shows the agent that stopped first, up to where the relay begins", () => {
  const now = 10 * H, st = { startedAt: 3 * H, status: "done", turns: [{ n: 1, target: "codex", startedAt: 3 * H, at: 4 * H }], pickedUp: { tool: "claude", worked: { from: 1 * H, to: 3 * H + 5000 } } };
  assert.deepEqual(turnSpans(st, now, false), [{ agent: "claude", from: 1 * H, to: 3 * H }, { agent: "codex", from: 3 * H, to: 4 * H }]);
  assert.deepEqual(turnSpans({ ...st, pickedUp: { tool: "claude" } }, now, false), [{ agent: "codex", from: 3 * H, to: 4 * H }], "an older record knows no times");
});

test("how long a session was at work: back from its last record to the last pause of half an hour", () => {
  const line = (min) => JSON.stringify({ type: "user", timestamp: new Date(min * 60000).toISOString() });
  assert.deepEqual(lastStretch([line(0), line(5), line(100), "not a record", line(120), line(149)].join("\n")), { from: 100 * 60000, to: 149 * 60000 });
  assert.equal(lastStretch("no times here"), null);
});

test("before the first turn the time is getting ready, and a turn runs from when it started", () => {
  const now = 10 * H;
  // The project's tests run once before any agent works (here for a minute): that is getting ready, not nothing.
  assert.deepEqual(turnSpans({ startedAt: 9 * H, status: "running", turns: [] }, now, true), [{ ready: true, from: 9 * H, to: now, live: true }]);
  assert.deepEqual(turnSpans({ startedAt: 9 * H, status: "running", turns: [] }, now, false), [], "a dead process isn't drawn to now");
  // A turn that started after a wait is drawn from its own start, not from the end of the turn before.
  const st = { startedAt: 1 * H, status: "done", turns: [{ n: 1, target: "sonnet", startedAt: 1.5 * H, at: 3 * H }, { n: 2, target: "codex", startedAt: 7 * H, at: 8 * H }] };
  assert.deepEqual(turnSpans(st, now, false), [{ ready: true, from: 1 * H, to: 1.5 * H }, { agent: "sonnet", from: 1.5 * H, to: 3 * H }, { agent: "codex", from: 7 * H, to: 8 * H }]);
  // A wait for a reset is recorded, so once the task is done it is still drawn as a wait, not an empty gap.
  const waited = { ...st, waits: [{ from: 3 * H, to: 7 * H }] };
  assert.deepEqual(turnSpans(waited, now, false), [{ ready: true, from: 1 * H, to: 1.5 * H }, { agent: "sonnet", from: 1.5 * H, to: 3 * H }, { wait: true, from: 3 * H, to: 7 * H }, { agent: "codex", from: 7 * H, to: 8 * H }]);
  // With no tests in the project, getting ready says so.
  assert.deepEqual(turnSpans({ ...st, verifyFrom: "none" }, now, false)[0], { ready: true, noTests: true, from: 1 * H, to: 1.5 * H });
});

test("the report says a relay is getting ready, and whether the project's tests run first", async () => {
  const proj = tmp("app-proj-"), shared = tmp("app-shared-");
  const t0 = Date.now() - 60000;
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, id: "r2", repo: proj, goal: "Add retries", branch: "baton/relay-r2", status: "running", pid: process.pid, startedAt: t0, verify: "npm test", turns: [] });
  const r = await dashboardReport(fakeGw(shared), { cwds: [proj], quota: false, sessions: false, learnMerges: false, events: false, alive: () => true });
  assert.equal(r.relays[0].preparing, "tests");
  assert.equal(r.relays[0].spans[0].ready, true);
});

test("the report carries spans on each relay, and the pause", async () => {
  const proj = tmp("app-proj-"), shared = tmp("app-shared-");
  const t0 = Date.now() - 4 * H;
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, id: "r1", repo: proj, goal: "Add retries", branch: "baton/relay-r1", status: "done", startedAt: t0, endedAt: t0 + 2 * H, turns: [{ n: 1, target: "sonnet", at: t0 + H }, { n: 2, target: "codex", at: t0 + 2 * H }] });
  const before = await dashboardReport(fakeGw(shared), { cwds: [proj], quota: false, sessions: false, learnMerges: false, events: false, alive: () => false });
  assert.equal(before.paused, null);
  assert.deepEqual(before.finished[0].spans, [{ agent: "sonnet", from: t0, to: t0 + H }, { agent: "codex", from: t0 + H, to: t0 + 2 * H }]);
  const at = pause(shared);
  const after = await dashboardReport(fakeGw(shared), { cwds: [proj], quota: false, sessions: false, learnMerges: false, events: false, alive: () => false });
  assert.equal(after.paused, at);
});

test("the report carries a stopped relay's reason written for the app (D-358)", async () => {
  const proj = tmp("app-why-");
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, repo: proj, goal: "Change x", branch: "baton/relay-w", status: "stuck", startedAt: 1, endedAt: 2, turns: [{ n: 1, target: "codex", at: 2 }], summary: "No progress in 4 turns.", why: "the agents made no progress in 4 turns" });
  const d = await dashboardReport(fakeGw(), { cwds: [proj], quota: false, events: false, alive: () => false });
  assert.equal(d.finished[0].why, "the agents made no progress in 4 turns");
});

test("Dismiss can be undone: the same request with undo brings the task back", async () => {
  const proj = tmp("app-undo-");
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, id: "u1", worktree: true, repo: proj, goal: "Undo me", branch: "baton/relay-u1", status: "done", startedAt: 1, endedAt: 2, turns: [{ n: 1, target: "codex", at: 2 }] });
  const s = await serveDashboard({ gateway: fakeGw(), token: "app-page-token-0123456789abcd", port: 0, cwds: () => [proj], alive: () => false });
  const post = (body) => fetch(s.url + "/dismiss", { method: "POST", headers: { authorization: "Bearer app-page-token-0123456789abcd", "content-type": "application/json", origin: s.url }, body: JSON.stringify(body) });
  const row = async () => (await dashboardReport(fakeGw(), { cwds: [proj], quota: false, events: false, alive: () => false })).finished[0];
  try {
    assert.equal((await post({ project: proj, id: "u1" })).status, 200);
    assert.equal((await row()).dismissed, true);
    assert.equal((await post({ project: proj, id: "u1", undo: true })).status, 200);
    assert.equal((await row()).dismissed, false);
  } finally { await s.close(); }
});

test("a question is answered from the page: Accept resumes with the changes accepted, Not this way with a correction", async () => {
  const proj = tmp("app-proj-");
  const question = { kind: "test-changes", tests: 1, changes: [{ file: "a.test.js", old: "expect(x).toBe(1)", new: "expect(x).toBe(2)", oldMark: [15, 16], newMark: [15, 16] }, { file: "b.test.js", old: "a", new: "b", oldMark: [0, 9], newMark: ["0", 1] }] };
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, id: "q1", repo: proj, goal: "Change x", branch: "baton/relay-q1", status: "stuck", startedAt: 1, endedAt: 2, turns: [{ n: 1, target: "codex", at: 2 }], question });
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, id: "s1", worktree: true, repo: proj, goal: "Other", branch: "baton/relay-s1", status: "stuck", startedAt: 1, endedAt: 2, turns: [{ n: 1, target: "codex", at: 2 }] });
  const calls = [];
  const s = await serveDashboard({ gateway: fakeGw(), token: "app-page-token-0123456789abcd", port: 0, cwds: () => [proj], alive: () => false, launch: (x) => { calls.push(x); return { pid: 4242 }; } });
  try {
    const post = (body) => fetch(s.url + "/answer", { method: "POST", headers: { authorization: "Bearer app-page-token-0123456789abcd", "content-type": "application/json", origin: s.url }, body: JSON.stringify(body) });
    const report = await (await fetch(s.url + "/dashboard.json", { headers: { authorization: "Bearer app-page-token-0123456789abcd" } })).json();
    const q = report.finished.find((r) => r.ref === "q1").question;
    assert.deepEqual([q.changed, q.removed, q.more], [1, 0, 0]);
    assert.deepEqual(q.changes, [
      { kind: "changed", file: "a.test.js", old: "expect(x).toBe(1)", new: "expect(x).toBe(2)", name: null, oldMark: [15, 16], newMark: [15, 16] },
      { kind: "changed", file: "b.test.js", old: "a", new: "b", name: null, oldMark: null, newMark: null }
    ], "the differing part is passed on only where it fits its line");
    assert.equal((await post({ project: proj, id: "q1", answer: "accept" })).status, 200);
    assert.deepEqual(calls[0], { cwd: proj, id: "q1", extra: ["--allow-test-changes"] });
    assert.equal((await post({ project: proj, id: "q1", answer: "refuse" })).status, 200);
    assert.equal(calls[1].extra.length, 1, "the words as one argument");
    assert.match(calls[1].extra[0], /^--correct=.*existing tests/s);
    assert.equal((await post({ project: proj, id: "s1", answer: "accept" })).status, 409, "only a relay that asks a question takes an answer");
    assert.equal((await post({ project: proj, id: "q1", answer: "maybe" })).status, 400);
  } finally { await s.close(); }
});

test("the report lists what was asked of a finished task and how each was shown, from its requirements", async () => {
  const proj = tmp("app-asked-");
  const ledger = { rev: 1, next: 4, items: [
    { id: "R1", text: "Show zero without a sign.", status: "open", kind: "behaviour", evidence: [{ tree: "t", rev: 1, kind: "quote", ok: true, detail: "shown at src/money.js:12", quotes: [{ file: "src/money.js", line: 12, quote: "x" }] }] },
    { id: "R2", text: "Keep npm test passing.", status: "open", kind: "constraint", evidence: [{ tree: "t", rev: 1, kind: "check", ok: true, command: "npm test", detail: "`npm test` passes" }] },
    { id: "R3", text: "Old wording.", status: "superseded", supersededBy: "R1", evidence: [] }
  ] };
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, repo: proj, goal: "Zero", branch: "baton/relay-z", status: "done", startedAt: 1, endedAt: 2, turns: [{ n: 1, target: "codex", at: 2 }], ledger });
  const d = await dashboardReport(fakeGw(), { cwds: [proj], quota: false, events: false, alive: () => false });
  assert.deepEqual(d.finished[0].asked, [
    { text: "Show zero without a sign.", met: true, how: "shown in src/money.js line 12" },
    { text: "Keep npm test passing.", met: true, how: "npm test passes" }
  ]);
});

test("/app serves the screen, its own files and the font, with no data and no inline script", async () => {
  const s = await serveDashboard({ gateway: fakeGw(), token: "app-page-token-0123456789abcd", port: 0, cwds: () => [] });
  try {
    const page = await fetch(s.url + "/app");
    assert.equal(page.status, 200);
    const csp = page.headers.get("content-security-policy");
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline'[^;]*;?\s*$|script-src[^;]*unsafe-inline/, "no inline script for the app");
    assert.match(csp, /font-src 'self'/);
    const html = await page.text();
    assert.doesNotMatch(html, /<script>(?!<\/script>)/, "scripts come from files");
    assert.match(html, /<script type="module" src="\/app\/app\.js"><\/script>/);
    for (const [path, type] of [["/app/app.js", "text/javascript"], ["/app/lib/app-view.js", "text/javascript"], ["/app/lib/words.js", "text/javascript"], ["/app/lib/question.js", "text/javascript"], ["/app/looks/night.css", "text/css"], ["/app/fonts/lexend-latin-wght-normal.woff2", "font/woff2"], ["/app/fonts/OFL.txt", "text/plain"]]) {
      const r = await fetch(s.url + path);
      assert.equal(r.status, 200, path);
      assert.match(r.headers.get("content-type"), new RegExp(type.replace("/", "\\/")), path);
    }
  } finally { await s.close(); }
});

test("/app serves only its own files: no other module, no way out of its folder", async () => {
  const s = await serveDashboard({ gateway: fakeGw(), token: "app-page-token-0123456789abcd", port: 0, cwds: () => [] });
  try {
    for (const path of ["/app/lib/dashboard.js", "/app/lib/settings.js", "/app/../src/dashboard.js", "/app/%2e%2e/package.json", "/app/looks/..%2f..%2fpackage.json", "/app/fonts/nothing.woff2", "/app/lib/../../package.json"]) {
      const r = await fetch(s.url + path);
      assert.equal(r.status, 404, path);
    }
  } finally { await s.close(); }
});

test("pause and resume from the app: the pause file at once, resume through `cli-baton resume`; this computer only", async () => {
  const shared = tmp("app-pause-");
  const ran = [];
  const s = await serveDashboard({ gateway: fakeGw(shared), token: "app-page-token-0123456789abcd", port: 0, cwds: () => [], launchCli: (args) => { ran.push(args); return { pid: 4242 }; } });
  const post = (body, auth = true) => fetch(s.url + "/pause", { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: "Bearer app-page-token-0123456789abcd" } : {}) }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ paused: true }, false)).status, 401, "the token is needed");
    const p = await post({ paused: true });
    assert.equal(p.status, 200);
    assert.equal((await import("../src/pause.js")).pausedSince(shared) > 0, true);
    assert.deepEqual(ran, [], "pausing needs no process: every relay sees the file");
    const r = await post({ paused: false });
    assert.equal(r.status, 200);
    assert.deepEqual(ran, [["resume"]], "resuming is `cli-baton resume`, which also restarts what the pause stopped");
    assert.equal((await post({ paused: "yes" })).status, 400);
  } finally { await s.close(); }
});

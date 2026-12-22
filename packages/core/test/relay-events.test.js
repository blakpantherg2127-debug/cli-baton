// Relay events for other tools (D-187): the event log, its cap and cursor, the MCP tool
// baton_events, `cli-baton events`, and signed webhooks. Nothing here touches the network: webhooks
// go to a fake fetch or to a server on 127.0.0.1, and no agent or model runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { makeEvent, appendEvent, readEvents, eventsSince, eventsFile, renderEvent, MAX_EVENTS, shortGoal } from "../src/events.js";
import { addWebhook, removeWebhook, listWebhooks, readHooks, webhookUrlProblem, signature, createWebhookSender, BACKOFF_MS } from "../src/webhooks.js";
import { toolDefinitions, callTool } from "../src/mcp.js";
import { createGateway } from "../src/index.js";
import { relay } from "../src/relay.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

test("an event holds only its kind's fields, a goal of 200 characters at most and an https PR link", () => {
  const goal = `Add rotate(n) to FixedDeque. ${"x".repeat(400)}`;
  const e = makeEvent("relay-started", { relay: 7, project: "widget", goal, branch: "baton/relay-7", summary: "SECRET", diff: "+code" }, 1766300000000);
  assert.deepEqual(Object.keys(e), ["id", "at", "type", "relay", "project", "goal", "branch"]);
  assert.equal(e.relay, "7");
  assert.equal(e.goal.length, 200);
  assert.equal(e.goal, shortGoal(goal));
  assert.match(e.id, /^01766300000000-[0-9a-f]{6}$/);
  const t = makeEvent("turn-finished", { turn: 2, agent: "codex", tests: `# pass 3 # fail 0 ${"y".repeat(300)}`, tokens: { input: "120", output: 30, cached: 9 }, apiUsd: 0.42, code: "x" });
  assert.deepEqual(t.tokens, { input: 120, output: 30 });
  assert.equal(t.tests.length, 120);
  assert.equal(t.code, undefined);
  const d = makeEvent("done", { verified: true, turns: 3, apiUsd: NaN, pr: "javascript:alert(1)" });
  assert.equal(d.pr, undefined, "only an https link");
  assert.equal(d.apiUsd, undefined);
  assert.equal(makeEvent("needs-you", { reason: "limit", until: 5, pr: "https://github.com/a/b/pull/1" }).pr, "https://github.com/a/b/pull/1");
  assert.throws(() => makeEvent("something-else"), /unknown event kind/);
  for (const ev of [e, t, d, makeEvent("agent-switched", { from: "a", to: "b", reason: "limit" }), makeEvent("needs-you", { reason: "stuck" })]) assert.equal(typeof renderEvent(ev), "string");
});

test("the log keeps the last 1,000 events, and the cursor pages through them", () => {
  const dir = tmp("events-cap-");
  assert.deepEqual(readEvents(dir), []);
  assert.deepEqual(eventsSince(dir, null), { events: [], cursor: null, more: false });
  const ids = [];
  for (let i = 0; i < MAX_EVENTS + 60; i++) ids.push(appendEvent(dir, makeEvent("needs-you", { reason: "stuck" }, 1766300000000 + i)).id);
  const kept = readEvents(dir);
  assert.equal(kept.length, MAX_EVENTS);
  assert.equal(kept[0].id, ids[60], "the oldest went");
  assert.equal(readFileSync(eventsFile(dir), "utf8").split("\n").filter(Boolean).length, MAX_EVENTS, "the file itself is trimmed");

  const page1 = eventsSince(dir, null, { limit: 400 });
  assert.equal(page1.events.length, 400);
  assert.equal(page1.more, true);
  const page2 = eventsSince(dir, page1.cursor, { limit: 400 });
  assert.equal(page2.events[0].id, ids[460]);
  const page3 = eventsSince(dir, page2.cursor, { limit: 400 });
  assert.equal(page3.events.length, 200);
  assert.equal(page3.more, false);
  const none = eventsSince(dir, page3.cursor);
  assert.deepEqual(none.events, []);
  assert.equal(none.cursor, page3.cursor, "with nothing new the cursor stays");
  // A cursor for an event that was trimmed away still works: ids sort by time.
  const old = eventsSince(dir, ids[3], { limit: 5 });
  assert.equal(old.events[0].id, ids[60]);
  // A damaged line is skipped, not fatal.
  writeFileSync(eventsFile(dir), "not json\n", { flag: "a" });
  appendEvent(dir, makeEvent("done", { verified: true, turns: 1 }, 1766400000000));
  assert.equal(eventsSince(dir, page3.cursor).events.map((e) => e.type).join(), "done");
});

test("baton_events is a read-only MCP tool that returns new events and the next cursor", async () => {
  const dir = tmp("events-mcp-");
  const tool = toolDefinitions().find((t) => t.name === "baton_events");
  assert.ok(tool);
  assert.equal(tool.annotations.readOnlyHint, true);
  const gw = await createGateway({ adapters: [], detect: false, stateDir: false, sharedStateDir: dir, config: { targets: {} } });
  try {
    const empty = await callTool(gw, "baton_events", {});
    assert.deepEqual(empty.structuredContent, { events: [], cursor: null, more: false });
    assert.match(empty.content[0].text, /No new relay events/);
    appendEvent(dir, makeEvent("relay-started", { relay: "1", project: "w", goal: "Fix the build" }, 1766300000000));
    appendEvent(dir, makeEvent("turn-finished", { relay: "1", project: "w", turn: 1, agent: "claude" }, 1766300001000));
    const first = await callTool(gw, "baton_events", {});
    assert.deepEqual(first.structuredContent.events.map((e) => e.type), ["relay-started", "turn-finished"]);
    appendEvent(dir, makeEvent("done", { relay: "1", project: "w", verified: true, turns: 1 }, 1766300002000));
    const next = await callTool(gw, "baton_events", { since: first.structuredContent.cursor });
    assert.deepEqual(next.structuredContent.events.map((e) => e.type), ["done"]);
    assert.equal(next.structuredContent.cursor, next.structuredContent.events[0].id);
    assert.equal((await callTool(gw, "baton_events", { since: next.structuredContent.cursor })).structuredContent.events.length, 0);
    assert.equal((await callTool(gw, "baton_events", { limit: 1 })).structuredContent.events[0].type, "done", "without a cursor, the newest");
  } finally { await gw.close(); }
});

test("a webhook URL is https, or http to localhost only, with no credentials; the secret is stored but never listed", () => {
  assert.equal(webhookUrlProblem("https://hooks.example.com/relay"), null);
  for (const ok of ["http://localhost:8080/x", "http://127.0.0.1:9/x", "http://[::1]:9/x"]) assert.equal(webhookUrlProblem(ok), null, ok);
  assert.match(webhookUrlProblem("http://example.com/x"), /https/);
  assert.match(webhookUrlProblem("http://192.168.1.5/x"), /https/);
  assert.match(webhookUrlProblem("ftp://example.com/x"), /https/);
  assert.match(webhookUrlProblem("https://user:pw@example.com/x"), /user name or password/);
  assert.match(webhookUrlProblem("nope"), /not a URL/);
  const dir = tmp("events-hooks-");
  assert.throws(() => addWebhook(dir, "http://example.com/x"), /https/);
  const { secret } = addWebhook(dir, "https://hooks.example.com/relay");
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.deepEqual(listWebhooks(dir).map((h) => h.url), ["https://hooks.example.com/relay"]);
  assert.doesNotMatch(JSON.stringify(listWebhooks(dir)), new RegExp(secret));
  if (process.platform !== "win32") assert.equal(statSync(join(dir, "webhooks.json")).mode & 0o777, 0o600);
  assert.notEqual(addWebhook(dir, "https://hooks.example.com/relay").secret, secret, "adding it again gives a new secret");
  assert.equal(readHooks(dir).length, 1);
  assert.equal(removeWebhook(dir, "https://hooks.example.com/relay"), true);
  assert.equal(removeWebhook(dir, "https://hooks.example.com/relay"), false);
});

test("a webhook delivery is a JSON POST signed with HMAC-SHA256 over the timestamp and the body", async () => {
  const got = [];
  const server = createServer((req, res) => { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => { got.push({ headers: req.headers, body: b }); res.end("ok"); }); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const dir = tmp("events-sign-");
    const { secret } = addWebhook(dir, `http://127.0.0.1:${server.address().port}/hook`);
    const notes = [];
    const sender = createWebhookSender({ dir, onNote: (m) => notes.push(m) });
    const ev = makeEvent("done", { relay: "3", project: "widget", verified: true, turns: 2 });
    sender.send(ev);
    await sender.drain(5000);
    assert.equal(got.length, 1);
    const h = got[0].headers;
    assert.equal(h["content-type"], "application/json");
    assert.equal(h["x-cli-baton-event"], "done");
    assert.equal(h["x-cli-baton-delivery"], ev.id);
    const expected = `sha256=${createHmac("sha256", secret).update(`${h["x-cli-baton-timestamp"]}.${got[0].body}`).digest("hex")}`;
    assert.equal(h["x-cli-baton-signature"], expected);
    assert.equal(signature(secret, h["x-cli-baton-timestamp"], got[0].body), expected);
    assert.deepEqual(JSON.parse(got[0].body), ev);
    assert.deepEqual(notes, []);
  } finally { server.close(); }
});

test("a failed delivery is retried with backoff, dropped after 3 tries with a note, and a refusal isn't retried", async () => {
  const dir = tmp("events-retry-");
  addWebhook(dir, "https://hooks.example.com/relay?token=PATH-SECRET");
  const run = async (statuses) => {
    const calls = [], waits = [], notes = [];
    const fetch = async (url, init) => { calls.push(init); const s = statuses[calls.length - 1] ?? 500; if (s instanceof Error) throw s; return { ok: s < 300, status: s }; };
    const sender = createWebhookSender({ dir, fetch, sleep: async (ms) => { waits.push(ms); }, onNote: (m) => notes.push(m) });
    sender.send(makeEvent("needs-you", { reason: "stuck" }));
    await sender.drain(5000);
    return { calls, waits, notes };
  };
  const recovers = await run([500, new Error("ECONNRESET"), 200]);
  assert.equal(recovers.calls.length, 3);
  assert.deepEqual(recovers.waits, BACKOFF_MS);
  assert.deepEqual(recovers.notes, []);
  assert.notEqual(recovers.calls[0].headers["x-cli-baton-signature"], undefined);
  assert.equal(recovers.calls[0].redirect, "error", "a redirect isn't followed");

  const fails = await run([500, 502, 503, 200]);
  assert.equal(fails.calls.length, 3, "three tries, then it's dropped");
  assert.equal(fails.notes.length, 1);
  assert.match(fails.notes[0], /needs-you event wasn't delivered to the webhook at https:\/\/hooks\.example\.com \(HTTP 503, 3 tries\); it was dropped \(the relay goes on\)/);
  assert.doesNotMatch(fails.notes[0], /PATH-SECRET/, "only the origin, never the path or query");

  const refused = await run([404]);
  assert.equal(refused.calls.length, 1, "a 4xx refusal isn't retried");
  assert.match(refused.notes[0], /HTTP 404, 1 try/);
  assert.equal((await run([429, 429, 200])).calls.length, 3, "429 is retried");
});

function repo() {
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const dir = tmp("events-relay-");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nconsole.log('# pass ' + Math.min(n, 2) + '\\n# fail ' + Math.max(0, 2 - n)); if (n < 2) process.exit(1);\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "init");
  return dir;
}
const stepper = (id, mode = "solve") => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
  async invoke(req) { if (mode === "solve") { const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}step\n`); } else writeFileSync(join(req.cwd, "n.md"), "same\n"); return { text: "ok" }; } });
const gateway = (dir) => createGateway({ adapters: [stepper("aa"), stepper("spin", "spin")], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" }, spin: { adapter: "spin", provider: "spin" } } } });
const goal = `Write two steps. ${"G".repeat(300)}`;

test("relay: a finished relay records started, each turn, done and done-not-merged, with no goal past 200 characters and no code; the phone still gets one done", async () => {
  const dir = repo(), events = tmp("events-dir-"), sent = [];
  const gw = await gateway(dir);
  try {
    const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, cwd: dir, goal, verify: "node check.js", on: ["aa"], eventsDir: events, sleep: async () => assert.fail("no wait"), notifyPhone: async (m) => { sent.push(m); return []; } });
    assert.equal(r.status, "done");
    const log = readEvents(events);
    assert.deepEqual(log.map((e) => e.type), ["relay-started", "turn-finished", "turn-finished", "done", "needs-you"]);
    const [start, t1, , done, waits] = log;
    assert.equal(start.goal.length, 200);
    assert.equal(start.project, dir.split(/[\\/]/).at(-1));
    assert.ok(log.every((e) => e.relay && e.relay === start.relay), "every event names its relay");
    assert.equal(t1.agent, "aa");
    assert.equal(t1.turn, 1);
    assert.match(t1.tests ?? "", /pass|fail|1/);
    assert.equal(done.verified, true);
    assert.equal(done.turns, 2);
    assert.equal(waits.reason, "done-not-merged");
    assert.equal(waits.branch, done.branch);
    assert.doesNotMatch(readFileSync(eventsFile(events), "utf8"), /step\\n|require\(|G{201}/, "no code, no long goal");
    assert.deepEqual(sent.map((m) => m.status), ["done"], "phone notifications are unchanged: one, for done");
  } finally { await gw.close(); }
});

test("relay: stuck and waiting at a limit are needs-you events, with the phone told exactly as before", async () => {
  {
    const dir = repo(), events = tmp("events-dir-"), sent = [];
    const gw = await gateway(dir);
    try {
      const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Write two steps.", verify: "node check.js", on: ["spin"], eventsDir: events, sleep: async () => assert.fail("no wait"), notifyPhone: async (m) => { sent.push(m); return []; } });
      assert.equal(r.status, "stuck");
      const last = readEvents(events).at(-1);
      assert.equal(last.type, "needs-you");
      assert.equal(last.reason, "stuck");
      assert.deepEqual(sent.map((m) => m.status), ["stuck"]);
    } finally { await gw.close(); }
  }
  {
    const dir = repo(), events = tmp("events-dir-"), sent = [];
    const gw = await gateway(dir);
    gw.recordQuota(gw.config.targets.aa, { source: "test", at: Date.now(), allowed: false, windows: [{ name: "five_hour", usedPercent: 100, resetsAt: Date.now() + 3600000 }] });
    try {
      const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Write two steps.", verify: "node check.js", on: ["aa"], eventsDir: events, yieldOnWait: true, notifyPhone: async (m) => { sent.push(m); return []; } });
      assert.equal(r.status, "waiting");
      const waits = readEvents(events).filter((e) => e.type === "needs-you");
      assert.equal(waits.length, 1);
      assert.equal(waits[0].reason, "limit");
      assert.ok(waits[0].until > Date.now(), "it says until when");
      assert.deepEqual(sent.map((m) => m.status), ["waiting"]);
      assert.match(sent[0].summary, /usage limit/);
    } finally { await gw.close(); }
  }
});

test("relay: a webhook that never answers doesn't slow the relay; deliveries go on in the background", async () => {
  const dir = repo(), events = tmp("events-dir-");
  addWebhook(events, "https://hooks.example.com/never");
  const calls = [];
  const hooks = createWebhookSender({ dir: events, fetch: (url, init) => { calls.push(init.headers["x-cli-baton-event"]); return new Promise(() => {}); }, sleep: async () => {} });
  const gw = await gateway(dir);
  try {
    const started = Date.now();
    const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Write two steps.", verify: "node check.js", on: ["aa"], eventsDir: events, webhooks: hooks, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    // A webhook that never answers would hold the relay forever, so any finite bound shows it didn't
    // wait; 20 s was exceeded on a busy Windows machine (21.9 s, several suites at once).
    assert.ok(Date.now() - started < 60000);
    assert.deepEqual(calls, ["relay-started", "turn-finished", "turn-finished", "done", "needs-you"], "every event was handed to the webhook");
    assert.equal(hooks.pending(), 5, "and the relay finished without waiting for any of them");
  } finally { await gw.close(); }
});

test("cli: events lists the log as text or JSON, from a cursor; --webhook shows the secret once and refuses plain http", () => {
  const home = tmp("events-cli-");
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "state"), LOCALAPPDATA: join(home, "local") };
  const run = (...a) => spawnSync(process.execPath, [CLI, "events", ...a], { cwd: home, encoding: "utf8", env });
  const empty = run();
  assert.equal(empty.status, 0);
  assert.match(empty.stdout, /No relay events yet/);
  // Where the CLI keeps its shared state on this platform, with this environment.
  const dir = process.platform === "win32" ? join(home, ".cli-baton", "state") : process.platform === "darwin" ? join(home, "Library", "Caches", "cli-baton") : join(home, "state", "cli-baton");
  const a = appendEvent(dir, makeEvent("relay-started", { relay: "9", project: "widget", goal: "Fix the build" }, 1766300000000));
  appendEvent(dir, makeEvent("done", { relay: "9", project: "widget", verified: false, turns: 4 }, 1766300060000));
  const text = run();
  assert.match(text.stdout, /started .*widget · relay 9: Fix the build/);
  assert.match(text.stdout, /done .*not verified · 4 turn\(s\)/);
  const json = run("--json", "--since", a.id).stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(json.map((e) => e.type), ["done"]);
  assert.equal(run("--json", "--limit", "1").stdout.trim().split("\n").length, 1);

  const refused = run("--webhook", "http://example.com/hook");
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /https/);
  const added = run("--webhook", "https://hooks.example.com/relay");
  assert.equal(added.status, 0);
  const secret = added.stdout.match(/Secret \(shown once[^)]*\): ([0-9a-f]{64})/)?.[1];
  assert.ok(secret, added.stdout);
  const listed = run("--webhooks");
  assert.match(listed.stdout, /https:\/\/hooks\.example\.com\/relay/);
  assert.doesNotMatch(listed.stdout, new RegExp(secret));
  assert.ok(existsSync(join(dir, "webhooks.json")));
  assert.match(run("--webhook", "https://hooks.example.com/relay", "--remove").stdout, /Removed/);
});

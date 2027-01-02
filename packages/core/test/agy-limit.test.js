// A person's Antigravity session that stops at its limit is noticed and finished like Claude Code's and Codex's (D-398).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { continueSession, pickUp } from "../src/continue.js";
import { appView } from "../src/app-view.js";
import { renderDashboardText, serveDashboard } from "../src/dashboard.js";
import { stoppedSessions, toldToStop } from "../src/stopped-sessions.js";
import { fakeAdapter } from "../src/testing/index.js";
import { actOnWall, watchWalls } from "../src/watch.js";
import { addConversation } from "./fakes/agy-store.mjs";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const MIN = 60000, HOUR = 60 * MIN, now = () => Math.floor(Date.now() / 1000) * 1000;
function place() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "agy-limit-"))), cwd = join(home, "shop"), other = join(home, "blog");
  mkdirSync(cwd); mkdirSync(other);
  return { home, cwd, other, env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_APP_COPIES: "1", CLI_BATON_NO_TIP: "1", NO_COLOR: "1" } };
}
const until = async (ok, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 30)); } return ok(); };
/** A Claude Code log of this folder, last written `ago` ms ago. */
function claudeLog({ home, cwd }, ago, words) {
  const dir = join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-")), file = join(dir, "c1a0de00-0000-4000-8000-000000000001.jsonl"), t = Date.now() - ago;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ type: "user", sessionId: "c1a0de00-0000-4000-8000-000000000001", cwd, timestamp: new Date(t).toISOString(), message: { role: "user", content: words } }) + "\n");
  utimesSync(file, t / 1000, t / 1000);
}

test("the watcher notices a limit in Antigravity's app and terminal, once, and none of a program's calls", async () => {
  const p = place(), walls = [], t = now(), resets = t + 5 * HOUR;
  const w = watchWalls({ env: p.env, events: false, pollMs: 40, agyMs: 0, onWall: (x) => walls.push(x), onError: (e) => assert.fail(e) });
  try {
    // Its first session ever: the folders weren't there when the watcher started.
    addConversation(p.home, { id: "app-1", app: true, cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + 1000, said: "Looking." }] });
    addConversation(p.home, { id: "robot", cwd: p.other, steps: [{ at: t, asked: "You are the translation engine" }, { at: t + 1000, limit: resets }] });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(walls, [], "at work, or a program's");
    assert.equal(w.busy({ tool: "claude", cwd: p.cwd, file: "x.jsonl" }), true, "a session at work there counts as one");
    addConversation(p.home, { id: "app-1", app: true, cwd: p.cwd, steps: [{ at: t + 2000, limit: resets }] });
    addConversation(p.home, { id: "term-1", cwd: p.other, typed: ["write a post"], steps: [{ at: t, asked: "write a post" }, { at: t + 1000, limit: resets, model: "claude-opus-4-6-thinking" }] });
    assert.ok(await until(() => walls.length >= 2), JSON.stringify(walls));
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(walls.map((x) => [x.tool, x.cwd, x.sessionId, x.until]).sort(), [["agy", p.other, "term-1", resets], ["agy", p.cwd, "app-1", resets]].sort());
  } finally { w.close(); }
});

test("a limit written just after the list of sessions was saved is noticed too", async () => {
  const p = place(), walls = [], t = now(), looks = [];
  addConversation(p.home, { id: "app-1", app: true, cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }] });
  const w = watchWalls({ env: p.env, events: false, pollMs: 0, agyMs: 0, onWall: (x) => walls.push(x), onError: (e) => assert.fail(e) });
  try {
    w.sweep(); looks.push(walls.length);
    addConversation(p.home, { id: "app-1", app: true, cwd: p.cwd, listed: false, steps: [{ at: t + 1000, limit: t + HOUR }] });
    w.sweep(); looks.push(walls.length);
    for (let i = 0; i < 4; i++) w.sweep();
    assert.deepEqual([looks, walls.map((x) => x.sessionId)], [[0, 1], ["app-1"]], "once");
    // The list is saved again a minute later, with nothing new in it: it is still a stopped session, not one at work.
    addConversation(p.home, { id: "app-1", app: true, cwd: p.cwd, steps: [], savedAt: t + MIN });
    w.sweep();
    assert.equal(w.busy({ tool: "claude", cwd: p.cwd, file: "x.jsonl" }), false);
  } finally { w.close(); }
});

test("a limit rests the models it is about, and the message says who, until when and where", async () => {
  const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, config: { targets: { "agy-best": { adapter: "agy", provider: "google-subscription", model: "gemini-helium-high", bin: process.execPath }, codex: { adapter: "codex", provider: "openai", bin: process.execPath } } } });
  try {
    const wall = { tool: "agy", until: Date.now() + 100 * HOUR, cwd: "/shop", sessionId: "s", model: "claude-opus-4-6-thinking", reason: "Antigravity usage limit reached" };
    assert.deepEqual(actOnWall(gw, wall).cooled, [], "its Gemini models have a limit of their own");
    const r = actOnWall(gw, { ...wall, model: "gemini-helium-high" });
    assert.deepEqual(r.cooled, ["agy-best"]);
    // Four days from now isn't "resets 4:29 PM".
    assert.match(r.message, /^Antigravity hit its limit \(resets (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]* [^)]+\)\. Continue elsewhere: .*\/shop/);
  } finally { await gw.close(); }
});

test("a stopped session is offered to be finished, with what was last asked, until it goes on", () => {
  const p = place(), t = now() - 10 * MIN, resets = now() + 2 * HOUR;
  const { file } = addConversation(p.home, { id: "app-1", app: true, cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + MIN, said: "Done. Next?" }, { at: t + 2 * MIN, asked: "Now the cart" }, { at: t + 3 * MIN, limit: resets }] });
  addConversation(p.home, { id: "robot", cwd: p.other, steps: [{ at: t, asked: "You are the translation engine" }, { at: t + MIN, limit: resets }] });
  assert.deepEqual(stoppedSessions({ env: p.env }), [{ tool: "agy", file, sessionId: "app-1", cwd: p.cwd, window: null, until: resets, at: t + 3 * MIN, ask: "Now the cart" }]);
  assert.deepEqual(stoppedSessions({ env: p.env, handled: (tool, id) => tool === "agy" && id === "app-1" }), []);
  assert.equal(toldToStop(file, "agy"), false);
  addConversation(p.home, { id: "app-1", app: true, cwd: p.cwd, steps: [{ at: t + 4 * MIN, asked: "ok stop" }, { at: t + 5 * MIN, limit: resets }] });
  assert.equal(toldToStop(file, "agy"), true, "nothing goes on by itself after a stop");
  addConversation(p.home, { id: "app-1", app: true, cwd: p.cwd, steps: [{ at: t + 6 * MIN, said: "Going on." }] });
  assert.deepEqual(stoppedSessions({ env: p.env }), []);
});

test("the app offers it: Finish it starts with that very conversation, and Not now leaves it out", async () => {
  const p = place(), t = now() - 10 * MIN, token = "agy-limit-token-0123456789", started = [], id = "dddd0004-0000-4000-8000-000000000004";
  spawnSync("git", ["init", "-q"], { cwd: p.cwd });
  const { file } = addConversation(p.home, { id, app: true, cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + MIN, limit: now() + 100 * HOUR }] });
  const gw = { env: p.env, stateDir: join(p.home, "state"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [], alive: () => true, launchPickup: async (o) => { started.push(o); return { pid: 4242 }; } });
  const ask = (path, body) => fetch(s.url + path, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", authorization: `Bearer ${token}` } });
  try {
    const report = await (await ask("/dashboard.json")).json(), card = appView(report).needs.find((x) => x.kind === "stopped");
    assert.equal(card.title, "Antigravity stopped at its limit in shop");
    assert.equal(card.line, "\u201cShow the delivery date\u201d");
    assert.match(renderDashboardText(report), /stopped {5}Antigravity at its usage limit in .*shop: Show the delivery date \(finish it: cli-baton relay --pickup --from agy\)/);
    const [finish, later] = card.actions;
    assert.deepEqual([finish.label, later.label], ["Finish it", "Not now"]);
    assert.equal((await ask(finish.path, finish.body)).status, 200);
    assert.deepEqual(started, [{ cwd: p.cwd, tool: "agy", file }]);
    assert.equal((await ask(later.path, later.body)).status, 200);
    assert.deepEqual((await (await ask("/dashboard.json")).json()).stopped, []);
  } finally { await s.close(); }
});

test("continue takes the newest session a person used here: Antigravity's app or terminal, never a program's", async () => {
  const p = place(), t = now() - 20 * MIN, agents = Object.fromEntries(["claude", "codex"].map((a) => [a, { adapter: a, provider: a }]));
  const gw = await createGateway({ env: { ...p.env, AGY_BIN: "", PATH: "" }, cwd: p.cwd, detect: false, stateDir: join(p.cwd, ".clibaton"), sharedStateDir: false, config: { targets: agents }, adapters: Object.keys(agents).map((id) => fakeAdapter({ id, kind: "cli", capabilities: { agentMode: true }, respond: () => "went on." })) });
  const pick = (o = {}) => pickUp(gw, { cwd: p.cwd, env: p.env, ...o });
  const words = (r) => r.session.turns.map((x) => x.text);
  try {
    claudeLog(p, 30 * MIN, "An older Claude Code task");
    const app = addConversation(p.home, { id: "aaaa0001-0000-4000-8000-000000000001", app: true, cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + MIN, limit: now() + HOUR }] });
    for (let i = 0; i < 4; i++) addConversation(p.home, { id: `robot-${i}`, cwd: p.cwd, steps: [{ at: t + 5 * MIN + i, asked: "You are the translation engine for the shop." }, { at: t + 6 * MIN + i, said: "ok" }] });
    const one = await pick();
    assert.equal(one.switchFrom, "agy"); assert.equal(one.id, "agy-aaaa0001"); assert.deepEqual(words(one), ["Show the delivery date"]);
    assert.match(one.message, /^Imported your Antigravity session from .* \(1 turn\) as agy-aaaa0001/);
    // It went on there, and stopped again: the new turns come along, in the same cli-baton session.
    addConversation(p.home, { id: "aaaa0001-0000-4000-8000-000000000001", app: true, cwd: p.cwd, steps: [{ at: t + 8 * MIN, asked: "And the cart" }, { at: t + 9 * MIN, limit: now() + HOUR }] });
    const two = await pick();
    assert.equal(two.id, one.id); assert.deepEqual(words(two), ["Show the delivery date", "And the cart"]); assert.match(two.message, /with 1 new turn from your Antigravity session/);
    // That very one, whatever is newer; and the terminal's, once a person typed there.
    addConversation(p.home, { id: "bbbb0002-0000-4000-8000-000000000002", cwd: p.cwd, typed: ["fix the footer"], steps: [{ at: t + 10 * MIN, asked: "fix the footer" }] });
    assert.deepEqual(words(await pick()), ["fix the footer"]);
    const named = await pick({ from: "agy", file: app.file });
    assert.deepEqual([named.id, named.source.mtime], [one.id, t + 9 * MIN], "its last step's time: while it is open, the file's own is older");
    claudeLog(p, 0, "A newer Claude Code task");
    assert.deepEqual(words(await pick()), ["A newer Claude Code task"]);
    assert.deepEqual(words(await pick({ from: "agy" })), ["fix the footer"]);
    await assert.rejects(pick({ from: "agy", file: join(p.home, "state", "no.db") }), (e) => e.code === "INVALID_REQUEST" && /Antigravity/.test(e.message));
    // Run from a folder inside the project, as with the others (D-216).
    const inside = join(p.cwd, "src"); mkdirSync(join(p.cwd, ".git")); mkdirSync(inside);
    assert.deepEqual(words(await pick({ cwd: inside, from: "agy" })), ["fix the footer"]);
    assert.deepEqual(words(await pick({ cwd: inside })), ["A newer Claude Code task"]);
    const r = await continueSession(gw, { cwd: p.cwd, env: p.env, from: "agy", file: app.file, allowEdits: true, out: { write() {} }, info: () => {} });
    assert.equal(r.target, "codex");
  } finally { await gw.close(); }
});

test("Antigravity's app stops at its limit: another agent finishes the task", { timeout: 120000 }, () => {
  const p = place(), bins = join(p.home, "bins"), t = now() - 10 * MIN;
  mkdirSync(bins);
  const stand = (kind) => { const f = join(bins, `${kind}.mjs`); writeFileSync(f, `process.env.FAKE_CLI_KIND = "${kind}";\nawait import(${JSON.stringify(new URL("../src/testing/fake-cli.mjs", import.meta.url).href)});\n`); return f; };
  const verdict = { requirements: [{ id: "R1", met: true, evidence: [{ file: "notes.txt", line: 1, quote: "fake step" }] }], approve: true, issues: [] };
  writeFileSync(join(p.home, "scenario.json"), JSON.stringify({ agy: { default: "quota" }, claude: { default: { mode: "ok", append: "notes.txt", text: JSON.stringify(verdict) } } }));
  const env = { ...p.env, CLAUDE_BIN: stand("claude"), AGY_BIN: stand("agy"), FAKE_CLI_SCENARIO: join(p.home, "scenario.json"), FAKE_CLI_STATE: join(p.home, "fake") };
  const run = (file, args) => { const r = spawnSync(file, args, { cwd: p.cwd, env, encoding: "utf8", timeout: 100000 }); return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` }; };
  writeFileSync(join(p.cwd, "package.json"), JSON.stringify({ name: "shop", private: true, scripts: { test: "node test.js" } }));
  writeFileSync(join(p.cwd, "test.js"), "console.log('ok 1 - a date'); console.log('# pass 1'); console.log('# fail 0');\n");
  for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=shop", "-c", "user.email=shop@example.invalid", "commit", "-qm", "start"]]) assert.equal(run("git", a).status, 0);
  // It had begun: its own edit is the relay's first checkpoint; an edit it never made would be yours.
  writeFileSync(join(p.cwd, "date.js"), "export const date = 1;\n");
  const { file } = addConversation(p.home, { id: "cccc0003-0000-4000-8000-000000000003", app: true, cwd: p.cwd, steps: [
    { at: t, asked: "Show the delivery date at checkout." }, { at: t + MIN, tool: "write_to_file", with: { TargetFile: join(p.cwd, "date.js") } }, { at: t + 2 * MIN, limit: now() + 3 * HOUR }] });
  const r = run(process.execPath, [CLI, "relay", "--pickup", "--from", "agy", "--file", file]);
  assert.equal(r.status, 0, r.out.slice(-2500));
  assert.match(r.out, /Imported your Antigravity session/);
  assert.match(r.out, /turn 1 on claude/);
  assert.match(run("git", ["log", "--all", "-p", "--", "notes.txt"]).out, /fake step/);
  assert.match(run("git", ["log", "--all", "--format=%s", "--", "date.js"]).out, /work in progress from the agy session/);
});

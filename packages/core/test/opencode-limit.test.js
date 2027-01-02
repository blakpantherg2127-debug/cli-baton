// A person's OpenCode session that stops at its limit is noticed (D-413), when OpenCode gave up and when it only waits:
// told to come back in some hours, it waits that long by itself and then goes on, in the same folder.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pickUp } from "../src/continue.js";
import { createGateway } from "../src/index.js";
import { appView } from "../src/app-view.js";
import { serveDashboard } from "../src/dashboard.js";
import { openCodeWalls } from "../src/opencode-db.js";
import { stoppedSessions, toldToStop } from "../src/stopped-sessions.js";
import { actOnWall, watchWalls } from "../src/watch.js";
import { addSession, refuse } from "./fakes/opencode-store.mjs";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, FREE = { message: "Free usage exceeded", statusCode: 429 };
const now = () => Math.floor(Date.now() / 1000) * 1000;
function place() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "oc-limit-"))), cwd = join(home, "shop"), other = join(home, "blog");
  mkdirSync(cwd); mkdirSync(other);
  return { home, cwd, other, env: { ...process.env, HOME: home, USERPROFILE: home, XDG_DATA_HOME: join(home, "data"), CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_APP_COPIES: "1", CLI_BATON_NO_TIP: "1", NO_COLOR: "1" } };
}
const until = async (ok, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 30)); } return ok(); };

test("only a person's sessions, only at a limit, and only while nothing came after it", () => {
  const p = place(), t = now() - 30 * MIN, at = (id) => openCodeWalls(p.env).find((w) => w.sessionId === id);
  addSession(p.home, { id: "ses_gaveup", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + MIN, refused: FREE }] });
  addSession(p.home, { id: "ses_waits", cwd: p.other, model: "openai/gpt-5", steps: [{ at: t, asked: "write a post" }, { at: t + MIN, waits: "The usage limit has been reached" }] });
  addSession(p.home, { id: "ses_script", cwd: p.other, script: true, steps: [{ at: t, asked: "Translate" }, { at: t + MIN, refused: FREE }] });
  addSession(p.home, { id: "ses_ours", cwd: p.other, title: "cli-baton", steps: [{ at: t, asked: "Go on" }, { at: t + MIN, refused: FREE }] });
  addSession(p.home, { id: "ses_key", cwd: p.other, steps: [{ at: t, asked: "Hello" }, { at: t + MIN, refused: { message: "Invalid API key", statusCode: 401 } }] });
  addSession(p.home, { id: "ses_busy", cwd: p.other, steps: [{ at: t, asked: "Hello" }, { at: t + MIN, waits: "Overloaded" }] });
  addSession(p.home, { id: "ses_wenton", cwd: p.other, steps: [{ at: t, asked: "Hello" }, { at: t + MIN, waits: "The usage limit has been reached" }, { at: t + 2 * MIN, said: "Here it is." }] });
  const title = { at: t, asked: "Hello" };
  addSession(p.home, { id: "ses_title", cwd: p.other, steps: [title] });
  refuse(p.home, { id: "ses_title", at: t + SEC, says: "The usage limit has been reached", small: true });
  assert.deepEqual(openCodeWalls(p.env).map((w) => w.sessionId).sort(), ["ses_gaveup", "ses_waits"]);
  assert.deepEqual([at("ses_gaveup").tool, at("ses_gaveup").waits, at("ses_gaveup").until, at("ses_gaveup").ts, at("ses_gaveup").model], ["opencode", false, null, t + MIN, "opencode/glm-5"]);
  assert.deepEqual([at("ses_waits").waits, at("ses_waits").cwd.replace(/\//g, "\\"), at("ses_waits").model], [true, p.other.replace(/\//g, "\\"), "openai/gpt-5"]);
});

test("Esc in OpenCode: it no longer waits, and the task is still stopped at its limit, unless it had gone on", () => {
  const p = place(), t = now() - 30 * MIN, seen = () => openCodeWalls(p.env).map((w) => [w.sessionId, w.waits, w.byHand]);
  addSession(p.home, { id: "ses_waits", cwd: p.cwd, steps: [{ at: t, asked: "write a post" }, { at: t + MIN, waits: "The usage limit has been reached" }] });
  addSession(p.home, { id: "ses_wenton", cwd: p.cwd, steps: [{ at: t, asked: "Hello" }, { at: t + MIN, waits: "The usage limit has been reached" }, { at: t + MIN + 2 * SEC, writing: "Here it" }] });
  assert.deepEqual(seen(), [["ses_waits", true, false]]);
  for (const id of ["ses_waits", "ses_wenton"]) addSession(p.home, { id, cwd: p.cwd, steps: [{ at: t + 9 * MIN, stopped: true }] });
  assert.deepEqual(seen(), [["ses_waits", false, true]]);
  // Asking on while it waits only queues that: it still waits.
  addSession(p.home, { id: "ses_queued", cwd: p.other, steps: [{ at: t, asked: "Hello" }, { at: t + MIN, waits: "The usage limit has been reached" }, { at: t + 5 * MIN, asked: "Are you there?" }] });
  assert.deepEqual(seen(), [["ses_queued", true, false], ["ses_waits", false, true]]);
  // "Too many requests" for a few seconds is no limit yet: Esc there says nothing about one.
  addSession(p.home, { id: "ses_short", cwd: p.cwd, steps: [{ at: t, asked: "Hello" }, { at: t + MIN, waits: "Too many requests" }, { at: t + MIN + 9 * SEC, stopped: true }] });
  assert.deepEqual(seen(), [["ses_queued", true, false], ["ses_waits", false, true]]);
});

test("a pickup says that an OpenCode still waiting for its limit goes on by itself, and no longer once Esc stopped it", async () => {
  const p = place(), t = now() - 30 * MIN, gw = await createGateway({ detect: false, stateDir: join(p.home, "gw"), sharedStateDir: false, env: p.env, config: { targets: { codex: { adapter: "codex", bin: process.execPath } } } });
  const said = async () => (await pickUp(gw, { cwd: p.cwd, env: p.env })).message, NOTE = /If OpenCode is still open, it goes on by itself when the limit resets: press Esc there first\./;
  try {
    addSession(p.home, { id: "ses_waits", cwd: p.cwd, steps: [{ at: t, asked: "write a post" }, { at: t + MIN, waits: "The usage limit has been reached" }] });
    assert.match(await said(), NOTE);
    assert.match(await said(), NOTE, "picked up again");
    addSession(p.home, { id: "ses_waits", cwd: p.cwd, steps: [{ at: t + 9 * MIN, stopped: true }] });
    assert.doesNotMatch(await said(), NOTE);
    addSession(p.home, { id: "ses_justnow", cwd: p.cwd, steps: [{ at: now() - 5 * SEC, asked: "and a title" }, { at: now() - 3 * SEC, waits: "The usage limit has been reached" }] });
    assert.match(await said(), NOTE, "at once, too: picking it up is often the first thing you do");
  } finally { await gw.close(); }
});

test("a helper agent's limit is its session's, and OpenCode's own short waits are none", () => {
  const p = place(), t = now() - 30 * SEC;
  addSession(p.home, { id: "ses_main", cwd: p.cwd, steps: [{ at: t - MIN, asked: "Tidy the cart" }, { at: t - MIN, waits: "x" }] });
  addSession(p.home, { id: "ses_helper", cwd: p.cwd, helperOf: "ses_main", steps: [{ at: t, asked: "Look for carts" }, { at: t, waits: "The usage limit has been reached" }] });
  assert.deepEqual(openCodeWalls(p.env), [], "30 seconds: it may be trying again");
  assert.deepEqual(openCodeWalls(p.env, { now: t + 2 * MIN }).map((w) => [w.sessionId, w.waits]), [["ses_main", true]]);
  // Another helper is still at work: the session isn't stopped. Once that one is done, all of it waits.
  addSession(p.home, { id: "ses_helper2", cwd: p.cwd, helperOf: "ses_main", model: "openai/gpt-5", steps: [{ at: t, asked: "Look for prices" }, { at: t + 100 * SEC, said: "Found them." }] });
  assert.deepEqual(openCodeWalls(p.env, { now: t + 2 * MIN }), []);
  assert.deepEqual(openCodeWalls(p.env, { now: t + 4 * MIN }).map((w) => w.sessionId), ["ses_main"]);
});

test("when it resets: from the answer's own words, else it isn't claimed", () => {
  const p = place(), t = now() - 10 * MIN, until = (refused) => { addSession(p.home, { id: "ses_1", cwd: p.cwd, steps: [{ at: t, refused }] }); const w = openCodeWalls(p.env)[0]; return w.until && Math.round((w.until - t) / MIN); };
  assert.equal(until({ message: "The usage limit has been reached", statusCode: 429, responseBody: JSON.stringify({ error: { type: "usage_limit_reached", resets_in_seconds: 7200 } }) }), 120);
  assert.equal(until({ message: "Usage limit reached", statusCode: 429, responseHeaders: { "retry-after": "5400" } }), 90);
  assert.equal(until({ message: "5 hour usage limit reached. It will reset in 2 hours 10 minutes.", statusCode: 429 }), 130);
  assert.equal(until({ message: "Usage limit reached. Resets in 3 hours", statusCode: 429, responseHeaders: { "retry-after": "0" }, responseBody: JSON.stringify({ error: { resets_at: null, resets_in_seconds: null } }) }), 180);
  assert.equal(until(FREE), null);
});

test("the watcher tells of it once, and while OpenCode waits by itself it starts nothing in that folder", async () => {
  const p = place(), walls = [], t = now();
  let ahead = 0;
  const w = watchWalls({ env: p.env, events: false, pollMs: 40, agyMs: 0, now: () => Date.now() + ahead, onWall: (x) => walls.push(x), onError: (e) => assert.fail(e) });
  try {
    addSession(p.home, { id: "ses_gaveup", cwd: p.cwd, steps: [{ at: t - 3 * HOUR, asked: "Show the delivery date" }, { at: t, edited: join(p.cwd, "date.js") }] }); // at work for hours
    addSession(p.home, { id: "ses_waits", cwd: p.other, steps: [{ at: t, asked: "write a post" }, { at: t + 1, waits: "The usage limit has been reached" }] });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(walls, [], "at work, or a short wait");
    addSession(p.home, { id: "ses_gaveup", cwd: p.cwd, steps: [{ at: t + 2, refused: FREE }] });
    assert.ok(await until(() => walls.length === 1), JSON.stringify(walls));
    // Nothing is written while it waits: the watcher looks again by itself.
    ahead = 2 * MIN;
    assert.ok(await until(() => walls.length === 2), JSON.stringify(walls));
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(walls.map((x) => [x.tool, x.sessionId, x.waits]), [["opencode", "ses_gaveup", false], ["opencode", "ses_waits", true]]);
    assert.equal(w.busy(walls[0]), false, "the session that stopped is no other one at work");
    // With no reset known: the same limit again is no news, another company's is, and so is one some hours later.
    const again = async (id, model, at, n) => { addSession(p.home, { id, cwd: p.cwd, model, steps: [{ at, asked: "More" }, { at: at + 1, refused: FREE }] }); await until(() => walls.length > n, n === 2 ? 400 : 8000); return walls.slice(n).map((x) => x.sessionId); };
    assert.deepEqual(await again("ses_same", "opencode/glm-5", t + 5 * MIN, 2), []);
    assert.deepEqual(await again("ses_other", "openai/gpt-5", t + 6 * MIN, 2), ["ses_other"]);
    ahead = 3 * HOUR;
    assert.deepEqual(await again("ses_later", "opencode/glm-5", t + 3 * HOUR, 3), ["ses_later"]);
  } finally { w.close(); }
  const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, config: { targets: { glm: { adapter: "opencode", model: "opencode/glm-5", bin: process.execPath }, direct: { adapter: "opencode", model: "openai/gpt-5", bin: process.execPath }, codex: { adapter: "codex", bin: process.execPath } } } });
  try {
    const started = [], act = (wall) => actOnWall(gw, wall, { startRelay: (x) => { started.push(x.sessionId); return true; } });
    const gaveUp = act(walls[0]), waits = act(walls[1]);
    assert.deepEqual(started, ["ses_gaveup"]);
    assert.deepEqual(gaveUp.cooled, ["glm"], "only that company's models rest");
    assert.match(gaveUp.message, /^OpenCode hit its limit on opencode\/glm-5\. Starting a relay to finish the task on your other agents in /, "no reset is named when none is known");
    const byHand = act({ ...walls[1], waits: false, byHand: true });
    assert.deepEqual(started, ["ses_gaveup"], "you stopped it: nothing goes on by itself");
    assert.match(byHand.message, /^OpenCode hit its limit on opencode\/glm-5, and you stopped it there\. To let another agent finish the task: cli-baton relay --pickup --from opencode in .*blog\.$/);
    assert.match(waits.message, /^OpenCode hit its limit on opencode\/glm-5\. It waits for the reset by itself and then goes on.* To let another agent finish it now, press Esc in OpenCode, then: cli-baton relay --pickup --from opencode in .*blog\.$/);
  } finally { await gw.close(); }
});

test("the app lists it with what was last asked: Finish it starts with that very session, and Not now leaves it out", async () => {
  const p = place(), t = now() - 30 * MIN, token = "oc-limit-token-0123456789", started = [];
  spawnSync("git", ["init", "-q"], { cwd: p.cwd });
  addSession(p.home, { id: "ses_a1B2", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + MIN, said: "Done. Next?" }, { at: t + 2 * MIN, asked: "Now the cart" }, { at: t + 3 * MIN, waits: "The usage limit has been reached" }] });
  const gw = { env: p.env, stateDir: join(p.home, "state"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [], alive: () => true, launchPickup: async (o) => { started.push(o); return { pid: 4242 }; } });
  const ask = (path, body) => fetch(s.url + path, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", authorization: `Bearer ${token}` } });
  try {
    const report = await (await ask("/dashboard.json")).json(), card = appView(report).needs.find((x) => x.kind === "stopped");
    assert.equal(card.title, "OpenCode stopped at its limit in shop");
    assert.equal(card.line, "\u201cNow the cart\u201d If OpenCode is still open, it goes on by itself when the limit resets: press Esc there first.");
    const [finish, later] = card.actions;
    assert.equal((await ask(finish.path, finish.body)).status, 200);
    assert.equal(started[0].tool, "opencode");
    assert.ok(existsSync(started[0].file), started[0].file);
    assert.equal(toldToStop(started[0].file, "opencode"), false);
    assert.equal((await ask(later.path, later.body)).status, 200);
    assert.deepEqual((await (await ask("/dashboard.json")).json()).stopped, []);
  } finally { await s.close(); }
  addSession(p.home, { id: "ses_a1B2", cwd: p.cwd, steps: [{ at: t + 9 * MIN, said: "Going on." }] });
  assert.deepEqual(stoppedSessions({ env: p.env }), []);
});

test("OpenCode gives up at its limit: another agent finishes the task", { timeout: 120000 }, () => {
  const p = place(), bins = join(p.home, "bins"), t = now() - 10 * MIN;
  mkdirSync(bins);
  const stand = (kind) => { const f = join(bins, `${kind}.mjs`); writeFileSync(f, `process.env.FAKE_CLI_KIND = "${kind}";\nawait import(${JSON.stringify(new URL("../src/testing/fake-cli.mjs", import.meta.url).href)});\n`); return f; };
  const verdict = { requirements: [{ id: "R1", met: true, evidence: [{ file: "notes.txt", line: 1, quote: "fake step" }] }], approve: true, issues: [] };
  writeFileSync(join(p.home, "scenario.json"), JSON.stringify({ claude: { default: { mode: "ok", append: "notes.txt", text: JSON.stringify(verdict) } } }));
  const env = { ...p.env, CLAUDE_BIN: stand("claude"), FAKE_CLI_SCENARIO: join(p.home, "scenario.json"), FAKE_CLI_STATE: join(p.home, "fake") };
  const run = (file, args) => { const r = spawnSync(file, args, { cwd: p.cwd, env, encoding: "utf8", timeout: 100000 }); return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` }; };
  writeFileSync(join(p.cwd, "package.json"), JSON.stringify({ name: "shop", private: true, scripts: { test: "node test.js" } }));
  writeFileSync(join(p.cwd, "test.js"), "console.log('ok 1 - a date'); console.log('# pass 1'); console.log('# fail 0');\n");
  for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=shop", "-c", "user.email=shop@example.invalid", "commit", "-qm", "start"]]) assert.equal(run("git", a).status, 0);
  // It had begun: its own edit is the relay's first checkpoint.
  writeFileSync(join(p.cwd, "date.js"), "export const date = 1;\n");
  addSession(p.home, { id: "ses_a1B2", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date at checkout." }, { at: t + MIN, edited: join(p.cwd, "date.js") }, { at: t + 2 * MIN, refused: FREE }] });
  const [s] = stoppedSessions({ env: p.env }), r = run(process.execPath, [CLI, "relay", "--pickup", "--from", "opencode", "--file", s.file]);
  assert.equal(r.status, 0, r.out.slice(-2500));
  assert.match(r.out, /Imported your OpenCode session/);
  assert.match(r.out, /turn 1 on claude/);
  assert.match(run("git", ["log", "--all", "-p", "--", "notes.txt"]).out, /fake step/);
  assert.match(run("git", ["log", "--all", "--format=%s", "--", "date.js"]).out, /work in progress from the opencode session/);
});

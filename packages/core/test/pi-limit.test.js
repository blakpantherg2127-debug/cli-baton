// A Pi session that stops at a limit is noticed (D-414). Pi never waits for one: it tries again three times and gives
// up, and the company's own words are in the session's file.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import pi from "../src/adapters/pi.js";
import { appView } from "../src/app-view.js";
import { serveDashboard } from "../src/dashboard.js";
import { latestSession } from "../src/locate.js";
import { piWall } from "../src/pi-sessions.js";
import { runProcess } from "../src/process.js";
import { stoppedSessions, toldToStop } from "../src/stopped-sessions.js";
import { actOnWall, watchWalls } from "../src/watch.js";
import { piSession } from "./fakes/pi-store.mjs";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN;
const LIMIT = '429: {"message":"The usage limit has been reached","type":"usage_limit_reached","resets_in_seconds":10800}', CREDIT = '402: {"message":"Insufficient credits. Add more using https://example.invalid/credits","code":402}';
const now = () => Math.floor(Date.now() / 1000) * 1000;
function place() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "pi-limit-"))), cwd = join(home, "shop"), other = join(home, "blog");
  mkdirSync(cwd); mkdirSync(other);
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_DATA_HOME: join(home, "data"), CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_APP_COPIES: "1", CLI_BATON_NO_TIP: "1", NO_COLOR: "1" };
  delete env.PI_CODING_AGENT_DIR; delete env.PI_CODING_AGENT_SESSION_DIR;
  return { home, cwd, other, env };
}
const until = async (ok, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 30)); } return ok(); };

test("a refusal counts once Pi gave up, with the company, the reset it named and your last request's folder", () => {
  const p = place(), t = now() - 10 * MIN, look = (steps, o = {}) => piWall(piSession(p.home, { id: `s${Math.random()}`, cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, ...steps], ...o }), { now: t + 2 * MIN });
  const { wall } = look([{ at: t + MIN, refused: LIMIT }]);
  assert.deepEqual([wall.tool, wall.cwd, wall.ts, wall.until, wall.model, wall.typed, wall.byHand], ["pi", p.cwd, t + MIN, t + MIN + 3 * HOUR, "google/gemini-3.5-flash", true, false]);
  assert.match(wall.reason, /^Pi: The usage limit has been reached/);
  assert.equal(look([{ at: t + MIN, refused: CREDIT }]).wall.until, null, "no reset is claimed when none is named");
  assert.equal(look([{ at: t + MIN, refused: "You have hit your ChatGPT usage limit (plus plan). Try again in ~143 min." }]).wall.until, t + MIN + 143 * MIN);
  for (const other of ['401: {"message":"Invalid API key"}', '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', "terminated"]) assert.equal(look([{ at: t + MIN, refused: other }]).wall, null, other);
  assert.equal(look([{ at: t + MIN, refused: LIMIT }, { at: t + 2 * MIN, asked: "Go on with the other model" }]).wall, null, "you went on");
  // A wait of seconds is over by the time anyone could take over; Google names one also when the day's quota is used up.
  assert.equal(look([{ at: t + MIN, refused: "429 Rate limit reached for gpt-5 on tokens per min (TPM): Limit 30000. Please try again in 8.2s." }]).wall, null);
  assert.match(new Date(look([{ at: t + MIN, refused: '{"error":{"code":429,"message":"You exceeded your current quota. Please retry in 8.2s.","status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]},{"retryDelay":"8s"}]}}' }]).wall.until).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles" }), /^12:00:0\d AM$/);
  // A request worded like one of cli-baton's is still yours; a session it began is its own.
  assert.ok(look([{ at: t + 1, said: "Done." }, { at: t + 2, asked: "Continue the task." }, { at: t + MIN, refused: LIMIT }]).wall);
  assert.equal(piWall(piSession(p.home, { id: "ours", cwd: p.cwd, steps: [{ at: t, asked: "### System\nYou are one of several agents." }, { at: t + MIN, refused: LIMIT }] }), { now: t + 2 * MIN }).wall, null);
  assert.equal(look([{ at: t + MIN, refused: LIMIT, again: true }, { at: t + MIN + 2 * SEC, said: "Here it is." }]).wall, null, "it got over it");
});

test("a session cli-baton continue opened Pi with is yours, though its request came on the command line", () => {
  const p = place(), t = now() - 10 * MIN, look = (asked) => piWall(piSession(p.home, { id: `s${Math.random()}`, cwd: p.cwd, wait: 300, steps: [{ at: t, asked }, { at: t + MIN, refused: LIMIT }] }), { now: t + 2 * MIN }).wall.typed;
  assert.equal(look("Translate this page"), false);
  assert.equal(look("Read .clibaton/handoff.md first: it's the handoff from the previous agent on this task. Then check the current state of the repo and continue the task."), true);
});

test("while Pi tries again it isn't over; Esc there is you stopping it", () => {
  const p = place(), t = now() - 10 * MIN, file = piSession(p.home, { id: "s1", cwd: p.cwd, steps: [{ at: t, asked: "Hello" }, { at: t + SEC, refused: LIMIT, again: true }] });
  assert.deepEqual(piWall(file, { now: t + 5 * SEC }), { wall: null, soon: true });
  assert.equal(piWall(file, { now: t + 9 * MIN }).wall.byHand, true);
  const just = piSession(p.home, { id: "s2", cwd: p.cwd, steps: [{ at: t, asked: "Hello" }, { at: t + SEC, refused: LIMIT }] });
  assert.deepEqual(piWall(just, { now: t + SEC + 200 }), { wall: null, soon: true }, "it may be about to try again");
  assert.equal(piWall(just, { now: t + 4 * SEC }).wall.byHand, false);
});

test("the watcher tells of it once; only in a session you typed in does a relay start by itself", async () => {
  const p = place(), walls = [], t = Date.now();
  const w = watchWalls({ env: p.env, events: false, pollMs: 40, agyMs: 0, onWall: (x) => walls.push(x), onError: (e) => assert.fail(e) });
  try {
    // The first session ever: Pi's folder wasn't there when the watcher started.
    piSession(p.home, { id: "typed", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + 1, edited: join(p.cwd, "date.js") }] });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(walls, [], "at work");
    assert.equal(w.busy({ tool: "claude", cwd: p.cwd, file: "x.jsonl" }), true, "a session at work there counts as one");
    piSession(p.home, { id: "typed", cwd: p.cwd, opened: t - 20 * SEC, steps: [{ at: Date.now(), refused: LIMIT }] });
    piSession(p.home, { id: "atonce", cwd: p.other, wait: 90, steps: [{ at: Date.now(), asked: "Translate this" }, { at: Date.now(), refused: LIMIT }] });
    piSession(p.home, { id: "ours", cwd: p.other, model: "openai/gpt-5", name: "cli-baton", steps: [{ at: Date.now(), asked: "Go on" }, { at: Date.now(), refused: LIMIT }] });
    assert.ok(await until(() => walls.length >= 2), JSON.stringify(walls));
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(walls.map((x) => [x.tool, x.sessionId, x.typed]).sort(), [["pi", "atonce", false], ["pi", "typed", true]]);
    assert.equal(w.busy(walls.find((x) => x.typed)), false);
  } finally { w.close(); }
  const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, config: { targets: { pi: { adapter: "pi", bin: process.execPath }, codex: { adapter: "codex", bin: process.execPath } } } });
  try {
    const started = [], act = (id) => actOnWall(gw, walls.find((x) => x.sessionId === id), { startRelay: (x) => { started.push(x.sessionId); return true; } });
    const typed = act("typed"), atOnce = act("atonce");
    assert.deepEqual(started, ["typed"]);
    assert.deepEqual(typed.cooled, ["pi"]);
    assert.match(typed.message, /^Pi hit its limit on google\/gemini-3\.5-flash \(resets [^)]+\)\. Starting a relay to finish the task on your other agents in /);
    assert.match(atOnce.message, /^Pi hit its limit on google\/gemini-3\.5-flash \(resets [^)]+\)\. To let another agent finish the task: cli-baton relay --pickup --from pi in .*blog\.$/);
  } finally { await gw.close(); }
});

test("a script's limit doesn't hide yours in the same folder, and no relay is started on a script's request", async () => {
  const p = place(), walls = [], t = Date.now();
  const w = watchWalls({ env: p.env, events: false, pollMs: 40, agyMs: 0, onWall: (x) => walls.push(x), onError: (e) => assert.fail(e) });
  try {
    const script = (id) => piSession(p.home, { id, cwd: p.cwd, wait: 90, steps: [{ at: Date.now(), asked: "Translate this" }, { at: Date.now(), refused: CREDIT }] });
    script("script");
    assert.ok(await until(() => walls.length === 1), JSON.stringify(walls));
    const claude = { tool: "claude", cwd: p.cwd, file: join(p.home, "c.jsonl") };
    assert.equal(w.lastStopped(claude), claude, "what a waiting relay finishes is your task");
    piSession(p.home, { id: "mine", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: Date.now(), refused: CREDIT }] });
    assert.ok(await until(() => walls.length === 2), JSON.stringify(walls));
    script("script-2");
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(walls.map((x) => x.sessionId), ["script", "mine"], "and the script's next one is no news");
    assert.equal(w.lastStopped(claude).sessionId, "mine");
  } finally { w.close(); }
});

test("the app lists it: a program's calls take one line per folder, and Finish it starts with that very session", async () => {
  const p = place(), t = now() - 10 * MIN, token = "pi-limit-token-0123456789", started = [];
  spawnSync("git", ["init", "-q"], { cwd: p.cwd });
  const file = piSession(p.home, { id: "typed", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + MIN, said: "Done. Next?" }, { at: t + 2 * MIN, asked: "Now the cart" }, { at: t + 3 * MIN, refused: LIMIT }] });
  for (const i of [1, 2, 3]) piSession(p.home, { id: `call${i}`, cwd: p.other, wait: 90, steps: [{ at: t + i * MIN, asked: `Translate ${i}` }, { at: t + i * MIN + SEC, refused: LIMIT }] });
  assert.deepEqual(stoppedSessions({ env: p.env }).map((s) => [s.sessionId, s.ask]), [["call3", "Translate 3"], ["typed", "Now the cart"]]);
  assert.equal(toldToStop(file, "pi"), false);
  const gw = { env: p.env, stateDir: join(p.home, "state"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [], alive: () => true, launchPickup: async (o) => { started.push(o); return { pid: 4242 }; } });
  const ask = (path, body) => fetch(s.url + path, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", authorization: `Bearer ${token}` } });
  try {
    const card = appView(await (await ask("/dashboard.json")).json()).needs.find((x) => x.kind === "stopped" && /shop/.test(x.title));
    assert.equal(card.title, "Pi stopped at its limit in shop");
    const [finish, later] = card.actions;
    assert.equal((await ask(finish.path, finish.body)).status, 200);
    assert.deepEqual(started, [{ cwd: p.cwd, tool: "pi", file }]);
    assert.equal((await ask(later.path, later.body)).status, 200);
    assert.deepEqual((await (await ask("/dashboard.json")).json()).stopped.map((x) => x.sessionId), ["call3"]);
  } finally { await s.close(); }
  piSession(p.home, { id: "typed", cwd: p.cwd, opened: t - 20 * SEC, steps: [{ at: t + 9 * MIN, asked: "ok stop" }, { at: t + 9 * MIN, refused: LIMIT }] });
  assert.equal(toldToStop(file, "pi"), true, "nothing goes on by itself after a stop");
});

test("continue finds the Pi session you typed in without being told, a program's only by name", () => {
  const p = place(), t = now() - 10 * MIN;
  piSession(p.home, { id: "typed", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }] });
  piSession(p.home, { id: "atonce", cwd: p.cwd, wait: 90, steps: [{ at: t + MIN, asked: "Translate this" }] });
  assert.equal(latestSession(p.cwd, { env: p.env })?.id, "typed");
  assert.equal(latestSession(p.cwd, { env: p.env, from: "pi" })?.id, "atonce");
});

test("Pi gives up at its limit: another agent finishes the task", { timeout: 120000 }, () => {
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
  piSession(p.home, { id: "typed", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date at checkout." }, { at: t + MIN, edited: join(p.cwd, "date.js") }, { at: t + 2 * MIN, refused: LIMIT }] });
  const r = run(process.execPath, [CLI, "relay", "--pickup"]); // found by itself
  assert.equal(r.status, 0, r.out.slice(-2500));
  assert.match(r.out, /Imported your Pi session/);
  assert.match(r.out, /turn 1 on claude/);
  assert.match(run("git", ["log", "--all", "-p", "--", "notes.txt"]).out, /fake step/);
  assert.match(run("git", ["log", "--all", "--format=%s", "--", "date.js"]).out, /work in progress from the pi session/);
});

test("cli-baton's own Pi turns carry its name, when this Pi can name a session", async () => {
  const p = place(), rec = join(p.home, "args.json");
  const args = async (help, req) => {
    const bin = join(p.home, `pi-${help ? "new" : "old"}.mjs`);
    writeFileSync(bin, `import { writeFileSync } from "node:fs"; const a = process.argv.slice(2);\nif (a[0] === "--version") console.log("1.11.0"); else if (a[0] === "--help") console.log("--mode <mode> text (default), json, or rpc\\n--no-tools\\n${help}"); else { process.stdin.resume(); process.stdin.on("end", () => { writeFileSync(${JSON.stringify(rec)}, JSON.stringify(a)); console.log(JSON.stringify({ type: "session", id: "s1" })); console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" } })); }); }\n`);
    await pi.invoke({ prompt: "x", cwd: p.cwd, target: { bin }, ...req }, { env: p.env, workDir: p.home, signal: new AbortController().signal, spawn: (o) => runProcess({ ...o, env: p.env, timeoutMs: 30000 }) });
    return JSON.parse(readFileSync(rec, "utf8")).join(" ");
  };
  assert.match(await args("--name, -n <name>  Set session display name", { mode: "agent", allowEdits: true }), /--name cli-baton/);
  assert.doesNotMatch(await args("", { mode: "agent", allowEdits: true }), /--name/);
});

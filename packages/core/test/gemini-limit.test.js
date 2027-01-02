// A Gemini CLI session that stops at a limit is noticed, and any of its sessions can be picked up (D-415). What its window
// showed is in the session's file, the limit too; a program's `gemini -p` leaves nothing about one.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { fromGeminiSession } from "../src/agent-logs.js";
import { appView } from "../src/app-view.js";
import { continuationTargets } from "../src/continue.js";
import { serveDashboard } from "../src/dashboard.js";
import { geminiWall } from "../src/gemini-sessions.js";
import { latestSession } from "../src/locate.js";
import { agentsWorking, stoppedSessions } from "../src/stopped-sessions.js";
import { actOnWall, watchWalls } from "../src/watch.js";
import { geminiSession } from "./fakes/gemini-store.mjs";
import { piSession } from "./fakes/pi-store.mjs";
import { addSession } from "./fakes/opencode-store.mjs";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN;
const LIMIT = "You have exhausted your capacity on this model. Your quota will reset after 3h12m5s.", DAILY = "You have exhausted your daily quota on this model.";
const now = () => Math.floor(Date.now() / 1000) * 1000;
function place() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "gemini-limit-"))), cwd = join(home, "Shop"), other = join(home, "blog");
  mkdirSync(cwd); mkdirSync(other);
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_DATA_HOME: join(home, "data"), CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1" };
  for (const k of ["GEMINI_CLI_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"]) delete env[k];
  return { home, cwd, other, env };
}
const until = async (ok, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 30)); } return ok(); };

test("the limit its window showed counts, with the reset Google named, until you went on", () => {
  const p = place(), t = now() - 10 * MIN, look = (steps, o = {}) => geminiWall(geminiSession(p.home, { id: `${Math.random()}`.slice(2, 10) + "-1", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, ...steps], ...o })).wall;
  const w = look([{ at: t + MIN, refused: LIMIT }]);
  assert.deepEqual([w.tool, w.cwd, w.ts, w.until], ["gemini", p.cwd, t + MIN, t + MIN + 3 * HOUR + 12 * MIN + 5 * SEC]);
  assert.equal(w.reason, `Gemini CLI: ${LIMIT}`);
  const day = look([{ at: t + MIN, refused: DAILY }]);
  assert.match(new Date(day.until).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles" }), /^12:00:0\d AM$/, "Google's day ends at midnight in California");
  assert.equal(look([{ at: t + MIN, refused: "Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing." }]).until, null, "no reset is claimed when none is named");
  for (const other of ["fetch failed", "No capacity available for model gemini-3-pro on the server", "API key not valid. Please pass a valid API key."]) assert.equal(look([{ at: t + MIN, refused: other }]), null, other);
  assert.equal(look([{ at: t + MIN, refused: LIMIT }, { at: t + 2 * MIN, asked: "Go on with the other model" }]), null, "you went on");
  // Only Google's own refusal is one: its window shows other errors the same way, before and after it.
  assert.equal(look([{ at: t + MIN, said: "Done." }, { at: t + 2 * MIN, error: "Error during discovery for MCP server 'github': 429 Too Many Requests" }]), null);
  assert.equal(look([{ at: t + MIN, refused: LIMIT }, { at: t + 2 * MIN, error: "Unknown command: /quota" }]).ts, t + MIN);
  // A request worded like one of cli-baton's is still yours; a session cli-baton began is its own, until you go on in it.
  assert.ok(look([{ at: t + 1, said: "Done." }, { at: t + 2, asked: "Continue the task." }, { at: t + MIN, refused: LIMIT }]));
  assert.ok(look([{ at: t + MIN, refused: LIMIT }], { kind: "main" }));
  assert.equal(look([{ at: t + MIN, refused: LIMIT }], { kind: "subagent" }), null);
  assert.equal(look([{ at: t + MIN, refused: LIMIT }], { typed: false }), null, "a program's leaves nothing about it");
});

test("its session as a transcript: each message once, in its last version, without what Gemini CLI says to itself", () => {
  const p = place(), t = now() - 10 * MIN, file = geminiSession(p.home, { id: "5d5c314b-1", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + SEC, edited: join(p.cwd, "date.js") }, { at: t + 2 * SEC, ran: "npm test" }, { at: t + 3 * SEC, said: "It shows now." }, { at: t + 4 * SEC, asked: "No, forget that" }, { at: t + 5 * SEC, back: true }, { at: t + 6 * SEC, asked: "Now the cart" }, { at: t + 7 * SEC, refused: LIMIT }] });
  // Taken back is taken back, whatever its window showed next; only a request Google refused at once stays (the last one).
  const back = geminiSession(p.home, { id: "7e5c314b-1", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + SEC, said: "It shows now." }, { at: t + 2 * SEC, asked: "Delete the old orders" }, { at: t + 3 * SEC, said: "Gone." }, { at: t + 4 * SEC, back: true }, { at: t + 5 * SEC, error: "Unknown command: /quota" }] });
  assert.deepEqual(fromGeminiSession(readFileSync(back, "utf8")).filter((x) => x.type === "turn" && x.role === "user").map((x) => x.text), ["Show the delivery date"]);
  appendFileSync(file, `${JSON.stringify({ id: "x1", timestamp: new Date(t + 8 * SEC).toISOString(), type: "gemini", content: [{ text: "[The previous response was interrupted before it completed.]" }] })}\n${JSON.stringify({ id: "x2", timestamp: new Date(t + 9 * SEC).toISOString(), type: "future_kind", content: "?" })}\n`);
  const r = fromGeminiSession(readFileSync(file, "utf8"));
  assert.deepEqual(r.filter((x) => x.type === "turn").map((x) => [x.role, x.text]), [["user", "Show the delivery date"], ["assistant", "I'll do that."], ["assistant", "I'll do that."], ["assistant", "It shows now."], ["user", "Now the cart"]]);
  assert.deepEqual(r.filter((x) => x.type === "file" || x.type === "command").map((x) => x.path ?? x.command), [join(p.cwd, "date.js"), "npm test"]);
  assert.deepEqual([r[0].id, r[0].ended, r.find((x) => x.type === "turn" && x.role === "assistant").actor], ["gemini-5d5c314b", "asked", { tool: "gemini", model: "gemini-3-pro" }]);
  assert.deepEqual(r.unknownRecords.types, ["future_kind"]);
  assert.throws(() => fromGeminiSession("{\"type\":\"session\"}\n"), /not a Gemini CLI session/);
});

test("the watcher tells of it once, rests Gemini CLI and starts a relay on another agent", async () => {
  const p = place(), walls = [], t = Date.now();
  const w = watchWalls({ env: p.env, events: false, pollMs: 40, agyMs: 0, onWall: (x) => walls.push(x), onError: (e) => assert.fail(e) });
  try {
    geminiSession(p.home, { id: "aaaaaaaa-1", cwd: p.cwd, opened: t, steps: [{ at: t, asked: "Show the delivery date" }] });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(walls, [], "at work");
    assert.equal(w.busy({ tool: "claude", cwd: p.cwd, file: "x.jsonl" }), true, "a session at work there counts as one");
    geminiSession(p.home, { id: "aaaaaaaa-1", cwd: p.cwd, opened: t, steps: [{ at: Date.now(), refused: LIMIT }] });
    geminiSession(p.home, { id: "bbbbbbbb-1", cwd: p.other, typed: false, steps: [{ at: Date.now(), asked: "Translate this" }, { at: Date.now(), refused: LIMIT }] });
    assert.ok(await until(() => walls.length >= 1));
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(walls.map((x) => [x.tool, x.sessionId, x.cwd]), [["gemini", "aaaaaaaa-1", p.cwd]]);
    assert.equal(w.busy(walls[0]), false);
  } finally { w.close(); }
  const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, config: { targets: { "gemini-cli": { adapter: "gemini-cli", bin: process.execPath }, codex: { adapter: "codex", bin: process.execPath } } } });
  try {
    assert.deepEqual(continuationTargets(gw, "gemini"), ["codex"], "never the agent that stopped");
    const act = (x) => actOnWall(gw, x, { startRelay: () => true });
    const r = act(walls[0]);
    assert.deepEqual([r.cooled, r.relay], [["gemini-cli"], "started"]);
    assert.match(r.message, /^Gemini CLI hit its limit \(resets [^)]+\)\. Starting a relay to finish the task on your other agents in .*Shop\.$/);
    assert.match(act({ ...walls[0], until: null }).message, /^Gemini CLI hit its limit\. Starting/, "no time is named when Google named none");
  } finally { await gw.close(); }
});

test("another agent at work in that folder counts as one, also by another name of the folder", async () => {
  const p = place(), link = join(p.home, "by another name"), claude = join(p.home, ".claude", "projects", "shop");
  symlinkSync(p.cwd, link, process.platform === "win32" ? "junction" : "dir");
  mkdirSync(claude, { recursive: true });
  const w = watchWalls({ env: p.env, events: false, pollMs: 40, agyMs: 0, onWall: () => {}, onError: (e) => assert.fail(e) });
  try {
    writeFileSync(join(claude, "c1a0de00-0000-4000-8000-000000000002.jsonl"), JSON.stringify({ type: "user", cwd: link, sessionId: "c2", timestamp: new Date().toISOString(), message: { role: "user", content: "Hello" } }) + "\n");
    assert.ok(await until(() => w.busy({ tool: "gemini", cwd: p.cwd, file: join(p.home, "g.jsonl") }), 3000), "no relay starts beside it");
    assert.equal(w.busy({ tool: "gemini", cwd: p.other, file: join(p.home, "g.jsonl") }), false);
  } finally { w.close(); }
});

test("many Gemini CLI projects don't keep Claude Code's new sessions from being noticed", async () => {
  const p = place(), walls = [], t = now();
  for (let i = 0; i < 9; i++) mkdirSync(join(p.home, ".gemini", "tmp", `p${i}`, "chats"), { recursive: true });
  const claude = join(p.home, ".claude", "projects", "shop");
  mkdirSync(claude, { recursive: true });
  const w = watchWalls({ env: p.env, events: false, pollMs: 40, agyMs: 0, maxDirs: 6, onWall: (x) => walls.push(x), onError: (e) => assert.fail(e) });
  try {
    writeFileSync(join(claude, "c1a0de00-0000-4000-8000-000000000001.jsonl"), JSON.stringify({ type: "assistant", error: "rate_limit", cwd: p.cwd, sessionId: "c1", timestamp: new Date().toISOString(), quotaLimits: { status: "rejected", resetsAt: (t + HOUR) / 1000 }, message: { content: [] } }) + "\n");
    assert.ok(await until(() => walls.length === 1, 3000), "told");
  } finally { w.close(); }
});

test("the app lists it, and Finish it starts with that very session", async () => {
  const p = place(), t = now() - 10 * MIN, token = "gemini-limit-token-0123456789", started = [];
  spawnSync("git", ["init", "-q"], { cwd: p.cwd });
  const file = geminiSession(p.home, { id: "aaaaaaaa-1", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }, { at: t + MIN, said: "Done. Next?" }, { at: t + 2 * MIN, asked: "Now the cart" }, { at: t + 3 * MIN, refused: LIMIT }] });
  assert.deepEqual(stoppedSessions({ env: p.env }).map((s) => [s.tool, s.sessionId, s.ask]), [["gemini", "aaaaaaaa-1", "Now the cart"]]);
  const gw = { env: p.env, stateDir: join(p.home, "state"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [], alive: () => true, launchPickup: async (o) => { started.push(o); return { pid: 4242 }; } });
  const ask = (path, body) => fetch(s.url + path, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", authorization: `Bearer ${token}` } });
  try {
    const card = appView(await (await ask("/dashboard.json")).json()).needs.find((x) => x.kind === "stopped");
    assert.equal(card.title, "Gemini CLI stopped at its limit in Shop");
    const [finish, later] = card.actions;
    assert.equal((await ask(finish.path, finish.body)).status, 200);
    assert.deepEqual(started, [{ cwd: p.cwd, tool: "gemini", file }]);
    assert.equal((await ask(later.path, later.body)).status, 200);
    assert.deepEqual((await (await ask("/dashboard.json")).json()).stopped, []);
  } finally { await s.close(); }
});

test("continue finds the Gemini CLI session you typed in without being told, a program's only by name", () => {
  const p = place(), t = now() - 10 * MIN;
  geminiSession(p.home, { id: "aaaaaaaa-1", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }] });
  geminiSession(p.home, { id: "bbbbbbbb-1", cwd: p.cwd, typed: false, steps: [{ at: t + MIN, asked: "Translate this" }] });
  geminiSession(p.home, { id: "cccccccc-1", cwd: p.other, steps: [{ at: t + 2 * MIN, asked: "Something else" }] });
  assert.equal(latestSession(p.cwd, { env: p.env })?.id, "aaaaaaaa-1");
  assert.equal(latestSession(p.cwd, { env: p.env, from: "gemini" })?.id, "bbbbbbbb-1");
});

test("Gemini CLI gives up at its limit: another agent finishes the task", { timeout: 120000 }, () => {
  const p = place(), bins = join(p.home, "bins"), t = now() - 10 * MIN;
  mkdirSync(bins);
  const stand = (kind) => { const f = join(bins, `${kind}.mjs`); writeFileSync(f, `process.env.FAKE_CLI_KIND = "${kind}";\nawait import(${JSON.stringify(new URL("../src/testing/fake-cli.mjs", import.meta.url).href)});\n`); return f; };
  const verdict = { requirements: [{ id: "R1", met: true, evidence: [{ file: "notes.txt", line: 1, quote: "fake step" }] }], approve: true, issues: [] };
  writeFileSync(join(p.home, "scenario.json"), JSON.stringify({ claude: { default: { mode: "ok", append: "notes.txt", text: JSON.stringify(verdict) } }, gemini: { default: { mode: "quota", resetText: LIMIT } } }));
  // Gemini CLI itself is there too, still at its limit: it never gets its own task back.
  const env = { ...p.env, CLAUDE_BIN: stand("claude"), GEMINI_CLI_BIN: stand("gemini"), FAKE_CLI_SCENARIO: join(p.home, "scenario.json"), FAKE_CLI_STATE: join(p.home, "fake") };
  const run = (file, args) => { const r = spawnSync(file, args, { cwd: p.cwd, env, encoding: "utf8", timeout: 100000 }); return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` }; };
  writeFileSync(join(p.cwd, "package.json"), JSON.stringify({ name: "shop", private: true, scripts: { test: "node test.js" } }));
  writeFileSync(join(p.cwd, "test.js"), "console.log('ok 1 - a date'); console.log('# pass 1'); console.log('# fail 0');\n");
  for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=shop", "-c", "user.email=shop@example.invalid", "commit", "-qm", "start"]]) assert.equal(run("git", a).status, 0);
  writeFileSync(join(p.cwd, "date.js"), "export const date = 1;\n");
  geminiSession(p.home, { id: "aaaaaaaa-1", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date at checkout." }, { at: t + MIN, edited: join(p.cwd, "date.js") }, { at: t + 2 * MIN, refused: LIMIT }] });
  const r = run(process.execPath, [CLI, "relay", "--pickup"]); // found by itself
  assert.equal(r.status, 0, r.out.slice(-2500));
  assert.match(r.out, /Imported your Gemini CLI session/);
  assert.match(r.out, /turn 1 on claude/);
  assert.match(run("git", ["log", "--all", "-p", "--", "notes.txt"]).out, /fake step/);
  assert.match(run("git", ["log", "--all", "--format=%s", "--", "date.js"]).out, /work in progress from the gemini session/);
});

test("Keep it and Undo it wait for any agent at work in the folder, not only Claude Code and Codex", () => {
  const p = place(), t = Date.now() - 20 * SEC, old = t - HOUR;
  const at = () => agentsWorking({ env: p.env }).filter((a) => a.cwd === p.cwd).map((a) => a.tool).sort();
  assert.deepEqual(at(), []);
  geminiSession(p.home, { id: "aaaaaaaa-1", cwd: p.cwd, steps: [{ at: old, asked: "Long ago" }] });
  piSession(p.home, { id: "old", cwd: p.cwd, steps: [{ at: old, asked: "Long ago" }] });
  assert.deepEqual(at(), [], "an hour ago isn't now");
  geminiSession(p.home, { id: "bbbbbbbb-1", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }] });
  piSession(p.home, { id: "p1", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }] });
  addSession(p.home, { id: "ses_1", cwd: p.cwd, steps: [{ at: t, asked: "Show the delivery date" }] });
  assert.deepEqual(at(), ["gemini", "opencode", "pi"]);
  // cli-baton's own, quiet since its relay ended, is finished.
  const q = place();
  piSession(q.home, { id: "ours", cwd: q.cwd, name: "cli-baton", steps: [{ at: t, asked: "Go on" }] });
  assert.equal(agentsWorking({ env: q.env, ended: t + SEC }).length, 0);
  assert.equal(agentsWorking({ env: q.env, ended: t - MIN }).length, 1, "it wrote after the relay ended: someone took it further");
});

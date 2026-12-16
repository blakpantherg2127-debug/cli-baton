// `cli-baton continue` / `run`: locating the agents' own logs, importing, and continuing elsewhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, mkdirSync, statSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeSlug, claudeSessions, codexSessions, latestSession } from "../src/locate.js";
import { continueSession, continuationTargets, pickUp, runPrompt, sessionIdOfFile } from "../src/continue.js";
import { createGateway, defineAdapter } from "../src/index.js";
import { validateSession } from "../src/spec.js";

const sink = () => { const o = { text: "", write: (s) => { o.text += s; } }; return o; };

// Dates are relative to the real clock: Codex rollouts are found by scanning the last 30 days of
// sessions/YYYY/MM/DD folders, so a fixed date would stop being found a month later.
const codexDayDir = (home, t) => { const d = new Date(t); return join(home, ".codex", "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")); };

function fakeHome() {
  const base = Date.now() - 2 * 3600_000;
  const iso = (ms) => new Date(base + ms).toISOString();
  const home = mkdtempSync(join(tmpdir(), "cont-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "cont-repo-"));
  // A Claude Code log for this folder.
  const cdir = join(home, ".claude", "projects", claudeSlug(cwd));
  mkdirSync(cdir, { recursive: true });
  const claudeLog = join(cdir, "11111111-aaaa-bbbb-cccc-000000000000.jsonl");
  writeFileSync(claudeLog, [
    { type: "user", sessionId: "11111111-aaaa", cwd, timestamp: iso(0), message: { role: "user", content: "Rename calc to computeTotals in src/inventory.js. The deadline is March 3." } },
    { type: "assistant", sessionId: "11111111-aaaa", cwd, timestamp: iso(5000), message: { role: "assistant", model: "claude-haiku", content: [{ type: "text", text: "Renamed calc to computeTotals; tests pass." }] } }
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  utimesSync(claudeLog, new Date(base + 5000), new Date(base + 5000));
  // A Codex rollout for the same folder (older) and one for another folder.
  const now = new Date(base + 2 * 3600_000);
  const xdir = codexDayDir(home, base);
  mkdirSync(xdir, { recursive: true });
  const codexLog = join(xdir, "rollout-t09-abc.jsonl");
  writeFileSync(codexLog, JSON.stringify({ timestamp: iso(-3600_000), type: "session_meta", payload: { id: "codex-sess-1", cwd } }) + "\n");
  utimesSync(codexLog, new Date(base - 3600_000), new Date(base - 3600_000));
  writeFileSync(join(xdir, "rollout-t0930-other.jsonl"), JSON.stringify({ type: "session_meta", payload: { id: "elsewhere", cwd: join(cwd, "..", "other") } }) + "\n");
  writeFileSync(join(xdir, "rollout-broken.jsonl"), "not json\n");
  return { home, cwd, env: { HOME: home, USERPROFILE: home }, now: now.getTime(), claudeLog, codexLog, xdir };
}

test("locate: Claude Code logs by folder slug, Codex rollouts by recorded cwd, newest first", () => {
  const f = fakeHome();
  assert.equal(claudeSessions(f.cwd, f.env).length, 1);
  const codex = codexSessions(f.cwd, f.env, { now: f.now });
  assert.deepEqual(codex.map((x) => x.id), ["codex-sess-1"], "other folders and broken files are skipped");
  assert.equal(latestSession(f.cwd, { env: f.env, now: f.now }).tool, "claude");
  assert.equal(latestSession(f.cwd, { from: "codex", env: f.env, now: f.now }).id, "codex-sess-1");
  assert.equal(latestSession(join(f.cwd, "nope"), { env: f.env, now: f.now }), null);
  // CLAUDE_CONFIG_DIR / CODEX_HOME override the defaults.
  assert.equal(claudeSessions(f.cwd, { ...f.env, CLAUDE_CONFIG_DIR: join(f.home, "elsewhere") }).length, 0);
  assert.equal(codexSessions(f.cwd, { ...f.env, CODEX_HOME: join(f.home, "elsewhere") }, { now: f.now }).length, 0);
});

const agent = (id, behavior) => defineAdapter({
  id, kind: "cli",
  capabilities: () => ({ contextWindow: 200000, maxOutput: 4096, agentMode: true, nativeResume: true, tokenFamily: "generic", cost: { billing: "subscription" } }),
  async invoke(req) { return behavior(req); }
});

async function gatewayFor(f, behaviors) {
  const adapters = Object.entries(behaviors).map(([id, b]) => agent(id, b));
  const targets = Object.fromEntries(Object.keys(behaviors).map((id) => [id, { adapter: id, provider: `p-${id}` }]));
  return createGateway({ stateDir: join(f.cwd, ".clibaton"), sharedStateDir: false, detect: false, env: f.env, adapters, config: { targets, aliases: { best: Object.keys(behaviors) } } });
}

test("continue: imports the latest Claude Code session and continues on a different agent with the handoff", async () => {
  const f = fakeHome();
  const seen = [];
  const gw = await gatewayFor(f, {
    claude: () => ({ text: "should not be used for a Claude session", usage: { input: 1, output: 1 } }),
    codex: (req) => { seen.push(req); return { text: "Continued: added validation.", usage: { input: 1, output: 1 } }; }
  });
  try {
    assert.deepEqual(continuationTargets(gw, "claude"), ["codex"]);
    const out = sink(), info = [];
    const r = await continueSession(gw, { cwd: f.cwd, env: f.env, out, info: (s) => info.push(s) });
    assert.equal(r.target, "codex");
    assert.match(out.text, /Continued: added validation/);
    assert.equal(seen[0].mode, "agent");
    assert.equal(seen[0].cwd, f.cwd);
    assert.match(seen[0].prompt, /computeTotals/, "the handoff carries the earlier work");
    assert.match(seen[0].prompt, /March 3/);
    assert.match(info.join("\n"), /Imported your Claude Code session/);
    // Running it again keeps going in the same cli-baton session; --show prints the handoff.
    const shown = sink();
    const s = await continueSession(gw, { cwd: f.cwd, env: f.env, out: shown, info: (x) => info.push(x), show: true });
    assert.equal(s.shown, true);
    assert.match(shown.text, /Session handoff/);
    assert.match(info.at(-1), /already imported/);
    await continueSession(gw, { cwd: f.cwd, env: f.env, out: sink(), info: (x) => info.push(x), show: true, fresh: true });
    assert.match(info.at(-1), /Imported your Claude Code session/, "--fresh re-reads the log");
  } finally { await gw.close(); }
});

test("a Claude preview stays current through a partial write, coarse mtime and repeated pickup", async () => {
  const f = fakeHome();
  const seen = [];
  const gw = await gatewayFor(f, { codex: (req) => { seen.push(req); return { text: "Changed the schedule." }; } });
  try {
    const opts = { cwd: f.cwd, env: f.env, from: "claude", info: () => {}, out: sink() };
    const first = await continueSession(gw, { ...opts, show: true });
    const t = statSync(f.claudeLog).mtime;
    const fix = "Correction: move the deadline to April 9.";
    const line = JSON.stringify({ type: "user", sessionId: "11111111-aaaa", timestamp: t.toISOString(), message: { role: "user", content: fix } });
    appendFileSync(f.claudeLog, line.slice(0, -4));
    assert.equal((await pickUp(gw, opts)).session.turns.length, 2, "do not import a partial last line");
    appendFileSync(f.claudeLog, line.slice(-4) + "\n");
    utimesSync(f.claudeLog, t, t);
    // A relay from watch passes the log explicitly. It must find the same import as --show.
    const next = await pickUp(gw, { ...opts, file: f.claudeLog });
    assert.equal(next.id, first.id);
    assert.equal(next.switchFrom, "claude");
    assert.deepEqual(next.session.natives, {}, "a source log never grants native resume");
    assert.equal(next.session.turns.at(-1).text, fix);
    const again = await pickUp(gw, opts);
    assert.equal(again.merged, 0);
    assert.equal(again.session.turns.length, 3);
    await continueSession(gw, opts);
    assert.match(seen[0].prompt, /Latest request from the user: Correction: move the deadline to April 9/);
    assert.equal(validateSession(gw.sessions.export(first.id)).ok, true);
  } finally { await gw.close(); }
});

test("Codex corrections survive intervening work and override stale checkpoints and native resumes", async () => {
  const f = fakeHome(), seen = [];
  const gw = await gatewayFor(f, { claude: (req) => {
    seen.push(req);
    return { text: "Added input validation.", nativeId: "owned-claude-thread" };
  } });
  try {
    const opts = { cwd: f.cwd, env: f.env, from: "codex", info: () => {}, out: sink() };
    const add = (text) => appendFileSync(f.codexLog, JSON.stringify({ timestamp: new Date(f.now).toISOString(), type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } }) + "\n");
    add("Fix validation in the CSV importer.");
    const first = await continueSession(gw, opts);
    gw.sessions.note(first.id, { kind: "file", text: "src/csv.js" });
    gw.sessionStore.append(first.id, { type: "checkpoint", target: "claude", reason: "pre-wall", turns: 3, sections: { next: "Use the old parser." } });
    add("Actually use the new parser and keep quoted fields.");
    const shown = sink();
    await continueSession(gw, { ...opts, show: true, out: shown });
    assert.match(shown.text, /keep quoted fields/);
    assert.doesNotMatch(shown.text, /Use the old parser/);
    const second = await continueSession(gw, { ...opts, file: f.codexLog });
    assert.equal(second.id, first.id, "the internal thread id also works for a renamed log");
    assert.equal(seen[1].native.resumeId, undefined, "the old native thread has never seen this correction");
    assert.match(seen[1].prompt, /keep quoted fields/);
    assert.doesNotMatch(seen[1].prompt, /Use the old parser/);
    assert.match(seen[1].prompt, /src\/csv.js/);
    const saved = gw.sessions.get(first.id);
    assert.equal(saved.turns.length, 6, "both cli-baton turns retained, correction appended only once");
    assert.equal(saved.checkpoints.length, 1);
    assert.equal(saved.natives.claude, "owned-claude-thread");
    assert.equal(saved.sources.codex, "codex-sess-1");
    assert.equal(validateSession(gw.sessions.export(first.id)).ok, true);
    await continueSession(gw, opts);
    assert.equal(seen[2].native.resumeId, "owned-claude-thread", "native resume works again once the agent has seen it");
  } finally { await gw.close(); }
});

test("repeated source records at identical timestamps count by occurrence after redaction", async () => {
  const f = fakeHome();
  f.env.TEST_TOKEN = "fixture-placeholder";
  const gw = await gatewayFor(f, { codex: () => assert.fail("pickup makes no model call") });
  try {
    const opts = { cwd: f.cwd, env: f.env, from: "claude" };
    const line = JSON.stringify({ type: "user", sessionId: "11111111-aaaa", timestamp: new Date().toISOString(), message: { content: f.env.TEST_TOKEN } }) + "\n";
    appendFileSync(f.claudeLog, line);
    const first = await pickUp(gw, opts);
    appendFileSync(f.claudeLog, line);
    assert.equal((await pickUp(gw, opts)).merged, 1);
    assert.equal((await pickUp(gw, opts)).merged, 0);
    assert.deepEqual(gw.sessions.get(first.id).turns.slice(2).map((t) => t.text), ["<redacted>", "<redacted>"]);
  } finally { await gw.close(); }
});

test("watch --file does not attach an unrelated same-prefix session to a preview or open UI", async () => {
  const f = fakeHome();
  const gw = await gatewayFor(f, { codex: () => assert.fail("pickup makes no model call") });
  try {
    const opts = { cwd: f.cwd, env: f.env, from: "claude" };
    const first = await pickUp(gw, opts);
    writeFileSync(join(f.cwd, ".clibaton", "continue.json"), JSON.stringify({ tool: "claude", sessionId: first.id, launchedAt: Date.now() }));
    const file = join(f.home, "11111111-bbbb.jsonl");
    writeFileSync(file, JSON.stringify({ type: "user", sessionId: "11111111-bbbb", timestamp: new Date().toISOString(), message: { content: "Unrelated task." } }) + "\n");
    const other = await pickUp(gw, { ...opts, file });
    assert.notEqual(other.id, first.id);
    assert.deepEqual(other.session.turns.map((t) => t.text), ["Unrelated task."]);
    assert.equal((await pickUp(gw, { ...opts, file })).id, other.id);
    assert.equal(gw.sessions.get(first.id).turns.length, 2);
  } finally { await gw.close(); }
});

test("agy replay refreshes a prior import even though ACP reassigns all timestamps", async () => {
  const { fromAcpHistory } = await import("../src/acp-sessions.js");
  const f = fakeHome();
  const gw = await gatewayFor(f, { codex: () => assert.fail("pickup makes no model call") });
  try {
    const recs = fromAcpHistory([{ sessionUpdate: "user_message_chunk", content: { type: "text", text: "old question" } }],
      { sessionId: "new-2", cwd: f.cwd, updatedAt: "2026-12-15T10:00:00Z", tool: "agy" });
    const { id } = gw.sessions.import(recs.map((r) => JSON.stringify(r)).join("\n"));
    const opts = { cwd: f.cwd, from: "agy", env: { ...f.env, AGY_BIN: fileURLToPath(new URL("./fakes/fake-acp.mjs", import.meta.url)), FAKE_ACP_MODE: "load" } };
    const next = await pickUp(gw, opts);
    assert.equal(next.id, id);
    assert.deepEqual(next.session.turns.map((t) => t.text), ["old question", "OLD HISTORY"]);
    assert.equal((await pickUp(gw, opts)).merged, 0);
  } finally { await gw.close(); }
});

test("continue: falls through to the next agent when one fails; clear errors when nothing can continue", async () => {
  const f = fakeHome();
  const gw = await gatewayFor(f, {
    claude: () => ({ text: "unused", usage: { input: 1, output: 1 } }),
    codex: () => { throw Object.assign(new Error("Not logged in"), {}); },
    "gemini-cli": () => ({ text: "Gemini continued.", usage: { input: 1, output: 1 } })
  });
  try {
    const out = sink(), info = [];
    const r = await continueSession(gw, { cwd: f.cwd, env: f.env, out, info: (s) => info.push(s) });
    assert.equal(r.target, "gemini-cli");
    assert.match(info.join("\n"), /codex could not continue: AUTH_REQUIRED/);
  } finally { await gw.close(); }
  const lonely = await gatewayFor(f, { claude: () => ({ text: "x", usage: { input: 1, output: 1 } }) });
  try {
    await assert.rejects(continueSession(lonely, { cwd: f.cwd, env: f.env, out: sink(), info: () => {}, fresh: true }), (e) => e.code === "ALL_TARGETS_UNAVAILABLE" && /Install and sign in/.test(e.hint));
    await assert.rejects(continueSession(lonely, { cwd: join(f.cwd, "elsewhere"), env: f.env, out: sink(), info: () => {} }), (e) => e.code === "INVALID_REQUEST" && /--file/.test(e.hint));
    await assert.rejects(continueSession(lonely, { cwd: f.cwd, env: f.env, file: f.claudeLog, out: sink(), info: () => {} }), /--from/);
  } finally { await lonely.close(); }
});

test("run: streams one prompt with failover; --json prints a machine-readable result", async () => {
  const f = fakeHome();
  const gw = await gatewayFor(f, { codex: () => ({ text: "four", usage: { input: 1, output: 1 } }) });
  try {
    const out = sink(), info = [];
    await runPrompt(gw, { prompt: "2+2 in words", out, info: (s) => info.push(s) });
    assert.match(out.text, /four/);
    assert.match(info[0], /codex/);
    const j = sink();
    await runPrompt(gw, { prompt: "again", json: true, sessionId: "s1", out: j });
    assert.deepEqual(JSON.parse(j.text).text, "four");
    await assert.rejects(runPrompt(gw, { prompt: "" }), (e) => e.code === "INVALID_REQUEST");
  } finally { await gw.close(); }
});

test("continue twice: the agent's own log from the last continue keeps the same cli-baton session and agent", async () => {
  const f = fakeHome();
  const calls = [];
  const gw = await gatewayFor(f, {
    claude: (req) => { calls.push(["claude", req]); return { text: "claude turn", usage: { input: 1, output: 1 } }; },
    codex: (req) => { calls.push(["codex", req]); return { text: "codex turn", usage: { input: 1, output: 1 }, nativeId: "codex-thread-9" }; }
  });
  try {
    const first = await continueSession(gw, { cwd: f.cwd, env: f.env, out: sink(), info: () => {} });
    assert.equal(first.target, "codex");
    // Codex wrote its own rollout for this folder; it is now the newest log here.
    writeFileSync(join(f.xdir, "rollout-t11-new.jsonl"), JSON.stringify({ type: "session_meta", payload: { id: "codex-thread-9", cwd: f.cwd } }) + "\n");
    const info = [];
    const second = await continueSession(gw, { cwd: f.cwd, env: { ...f.env }, out: sink(), info: (s) => info.push(s) });
    assert.equal(second.id, first.id, "same cli-baton session, not a new import");
    assert.equal(second.target, "codex", "stays with the agent doing the work");
    assert.match(info[0], /came from cli-baton's last run/);
    assert.equal(calls.filter(([t]) => t === "claude").length, 0);
  } finally { await gw.close(); }
});

test("MCP baton_pickup: imports the latest agent session for the folder and returns its handoff", async () => {
  const f = fakeHome();
  const { callTool } = await import("../src/mcp.js");
  const gw = await gatewayFor(f, { codex: () => ({ text: "x", usage: { input: 1, output: 1 } }) });
  try {
    const r = await callTool(gw, "baton_pickup", { cwd: f.cwd });
    assert.ok(!r.isError, JSON.stringify(r));
    assert.equal(r.structuredContent.from, "claude");
    assert.match(r.content[0].text, /computeTotals/);
    assert.match(r.content[0].text, /Continue the work from here/);
    const again = await callTool(gw, "baton_pickup", { cwd: f.cwd });
    assert.equal(again.structuredContent.sessionId, r.structuredContent.sessionId, "idempotent: the same session");
    const none = await callTool(gw, "baton_pickup", { cwd: join(f.cwd, "nowhere") });
    assert.equal(none.isError, true);
    assert.match(none.content[0].text, /INVALID_REQUEST/);
  } finally { await gw.close(); }
});

test("allowEdits maps to each vendor's official edit mode, only in agent mode; ACP approves edits only", async () => {
  const { createFakeCli } = await import("../src/testing/index.js");
  const { clearProbeCache } = await import("../src/probe.js");
  const { permissionAnswer } = await import("../src/adapters/acp.js");
  const cwd = mkdtempSync(join(tmpdir(), "edits-"));
  for (const [kind, flag] of [["claude", "acceptEdits"], ["codex", 'sandbox_mode="workspace-write"'], ["gemini", "auto_edit"]]) {
    clearProbeCache();
    const fake = createFakeCli();
    const adapter = kind === "gemini" ? "gemini-cli" : kind;
    const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: kind }, config: { targets: { t: { adapter, model: "m", bin: fake.bin } }, aliases: { a: ["t"] } } });
    try {
      await gw.run("a", "edit something", { mode: "agent", cwd, allowEdits: true });
      await gw.run("a", "just read", { mode: "agent", cwd });
      await gw.run("a", "plain question", { allowEdits: true });
      const calls = fake.calls().filter((c) => !c.args.includes("--version") && !c.args.includes("--help"));
      const has = (c) => c.args.join(" ").includes(flag);
      assert.equal(has(calls.at(-3)), true, `${kind}: allowEdits in agent mode`);
      assert.equal(has(calls.at(-2)), false, `${kind}: no edits unless asked`);
      assert.equal(has(calls.at(-1)), false, `${kind}: never outside agent mode`);
    } finally { await gw.close(); }
  }
  const opts = [{ optionId: "a1", kind: "allow_once" }, { optionId: "a2", kind: "allow_always" }];
  assert.deepEqual(permissionAnswer({ toolCall: { kind: "edit" }, options: opts }, true), { outcome: { outcome: "selected", optionId: "a1" } });
  assert.deepEqual(permissionAnswer({ toolCall: { kind: "execute" }, options: opts }, true), { outcome: { outcome: "cancelled" } }, "commands stay refused");
  assert.deepEqual(permissionAnswer({ toolCall: { kind: "edit" }, options: opts }, false), { outcome: { outcome: "cancelled" } });
});

test("interactive continue: writes the handoff, opens the next agent's UI, and merges that session back later", async () => {
  const f = fakeHome();
  const { readFileSync, existsSync } = await import("node:fs");
  const gw = await gatewayFor(f, {
    claude: () => ({ text: "x", usage: { input: 1, output: 1 } }),
    codex: () => ({ text: "x", usage: { input: 1, output: 1 } })
  });
  gw.config.targets.codex.bin = join(f.home, "codex.js");
  gw.config.targets.claude.bin = join(f.home, "claude.js");
  const launched = [];
  // Stands in for the user working in Codex's own UI: Codex writes its rollout for this folder.
  const spawnFn = (command, args, o) => {
    launched.push({ command, args, cwd: o.cwd, stdio: o.stdio });
    const t0 = Date.now();
    writeFileSync(join(f.xdir, "rollout-interactive.jsonl"), [
      { timestamp: new Date(t0).toISOString(), type: "session_meta", payload: { id: "codex-ui-1", cwd: f.cwd } },
      { timestamp: new Date(t0 + 1000).toISOString(), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: args.at(-1) }] } },
      { timestamp: new Date(t0 + 2000).toISOString(), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Added input validation in computeTotals." }] } }
    ].map((r) => JSON.stringify(r)).join("\n") + "\n");
    const { EventEmitter } = require("node:events");
    const child = new EventEmitter();
    setTimeout(() => child.emit("exit", 0), 5);
    return child;
  };
  const require = (await import("node:module")).createRequire(import.meta.url);
  try {
    const info = [];
    const r = await continueSession(gw, { cwd: f.cwd, env: f.env, interactive: true, spawnFn, prompt: "Add input validation.", out: sink(), info: (s) => info.push(s) });
    assert.equal(r.interactive, true);
    assert.equal(launched.length, 1);
    assert.equal(launched[0].stdio, "inherit", "the user gets the agent's own UI in this terminal");
    assert.equal(launched[0].cwd, f.cwd);
    assert.match(launched[0].args.at(-1), /Read \.clibaton\/handoff\.md first/);
    assert.ok(launched[0].args.includes(join(f.home, "codex.js")), "Codex chosen for a Claude session");
    const handoff = readFileSync(join(f.cwd, ".clibaton", "handoff.md"), "utf8");
    assert.match(handoff, /computeTotals/);
    assert.match(handoff, /March 3/);
    assert.match(readFileSync(join(f.cwd, ".clibaton", "transcript.md"), "utf8"), /Rename calc to computeTotals/);
    assert.ok(existsSync(join(f.cwd, ".clibaton", ".gitignore")), ".clibaton keeps itself out of git");
    // Back from Codex: the next continue merges Codex's turns into the same session and moves on.
    const info2 = [];
    const back = await continueSession(gw, { cwd: f.cwd, env: f.env, interactive: true, spawnFn, out: sink(), info: (s) => info2.push(s) });
    assert.equal(back.id, r.id, "one history across tools");
    assert.match(info2[0], /Merged 2 new turn\(s\) from your Codex session/);
    assert.ok(launched[1].args.includes(join(f.home, "claude.js")), "after Codex, it moves to another agent");
    const hist = readFileSync(join(f.cwd, ".clibaton", "transcript.md"), "utf8");
    assert.match(hist, /Added input validation/, "Codex's work is in the history Claude now reads");
    assert.doesNotMatch(hist, /### User\n\nRead \.clibaton\/handoff\.md/, "our own launch message is not history");
    assert.match(hist, /### User\n\nAdd input validation\./, "but the user's own next step inside it is");
  } finally { await gw.close(); }
});

test("--file uses the tool's own session id from the log name, like auto-discovery", () => {
  assert.equal(sessionIdOfFile("/x/rollout-2026-07-13T01-36-25-019f5a30-dacc-7071-8035-d3459de884e5.jsonl"), "019f5a30-dacc-7071-8035-d3459de884e5");
  assert.equal(sessionIdOfFile("C:\\Users\\u\\.claude\\projects\\p\\c2c8ddfa-07c6-4abe-85ef-70522d96f01e.jsonl"), "c2c8ddfa-07c6-4abe-85ef-70522d96f01e");
  assert.equal(sessionIdOfFile("/x/my-export.jsonl"), "my-export");
});

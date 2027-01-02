// `cli-baton continue` / `run`: locating the agents' own logs, importing, and continuing elsewhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeSlug, claudeSessions, codexSessions, latestSession } from "../src/locate.js";
import { continueSession, continuationTargets, pickUp, runPrompt, sessionIdOfFile } from "../src/continue.js";
import { installHook, restartHookCommand } from "../src/wall.js";
import { createGateway, defineAdapter } from "../src/index.js";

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
  return { home, cwd, env: { HOME: home, USERPROFILE: home }, now: now.getTime(), claudeLog, xdir };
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
    assert.match(info.join("\n"), /Imported your Claude Code session from .* \(2 turns\) as /, "it counts turns, as the agent showed them");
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

test("continue: a session imported earlier (a --show preview) picks up what the user told the tool afterwards, without --fresh", async () => {
  const f = fakeHome();
  const seen = [];
  const gw = await gatewayFor(f, {
    claude: () => ({ text: "should not be used for a Claude session", usage: { input: 1, output: 1 } }),
    codex: (req) => { seen.push(req); return { text: "Continued.", usage: { input: 1, output: 1 } }; }
  });
  try {
    const info = [];
    await continueSession(gw, { cwd: f.cwd, env: f.env, out: sink(), info: (s) => info.push(s), show: true });
    assert.match(info.at(-1), /Imported your Claude Code session/);
    // After the preview the user goes back to Claude Code and corrects the plan.
    const base = f.now - 2 * 3600_000;
    appendFileSync(f.claudeLog, [
      { type: "user", sessionId: "11111111-aaaa", cwd: f.cwd, timestamp: new Date(base + 60000).toISOString(), message: { role: "user", content: "Correction: name it computeTotal, singular, not computeTotals." } },
      { type: "assistant", sessionId: "11111111-aaaa", cwd: f.cwd, timestamp: new Date(base + 65000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "Understood, computeTotal it is." }] } }
    ].map((r) => JSON.stringify(r)).join("\n") + "\n");
    await continueSession(gw, { cwd: f.cwd, env: f.env, out: sink(), info: (s) => info.push(s) });
    assert.match(info.join("\n"), /with 2 new turns from your Claude Code session since it was imported/);
    assert.match(seen[0].prompt, /computeTotal, singular/, "the next agent gets the latest correction");
    // Nothing new since: nothing is added twice.
    await continueSession(gw, { cwd: f.cwd, env: f.env, out: sink(), info: (s) => info.push(s), show: true });
    assert.match(info.at(-1), /already imported; nothing new/);
    const turns = gw.sessionStore.load("claude-11111111").turns;
    assert.equal(turns.filter((t) => /computeTotal, singular/.test(t.text)).length, 1);
    assert.equal(turns.filter((t) => /Rename calc to computeTotals/.test(t.text)).length, 1);
  } finally { await gw.close(); }
});

test("continue: says that a Claude Code still open at its limit goes on by itself at the reset, and only when it does", async () => {
  const f = fakeHome(), at = f.now - 3600_000, later = f.now + 3600_000, log = readFileSync(f.claudeLog, "utf8"), settings = join(f.home, ".claude", "settings.json");
  const gw = await gatewayFor(f, { codex: () => ({ text: "x", usage: { input: 1, output: 1 } }) }), NOTE = /If Claude Code is still open, it goes on by itself when the limit resets: close it first\./;
  const stopped = (resetsAt) => JSON.stringify({ type: "assistant", error: "rate_limit", quotaLimits: { status: "rejected", resetsAt: Math.floor(resetsAt / 1000), rateLimitType: "five_hour" }, timestamp: new Date(at).toISOString(), cwd: f.cwd, sessionId: "11111111-aaaa", message: { content: [{ type: "text", text: "You've hit your 5-hour limit" }] } }) + "\n";
  const put = (end, when = at) => { writeFileSync(f.claudeLog, log + end); utimesSync(f.claudeLog, new Date(when), new Date(when)); };
  const said = async (o) => (await pickUp(gw, { cwd: f.cwd, env: f.env, ...o })).message;
  try {
    put(stopped(later));
    const info = [];
    await continueSession(gw, { cwd: f.cwd, env: f.env, out: sink(), info: (s) => info.push(s), show: true });
    assert.match(info.join("\n"), NOTE);
    assert.match(await said({ relay: true }), NOTE, "nothing stops that restart yet");
    installHook({ file: settings, command: restartHookCommand(), restart: true });
    assert.doesNotMatch(await said({ relay: true }), NOTE, "cli-baton's hook stops it for work a relay took over");
    assert.match(await said(), NOTE, "but not for a session you carry on with yourself");
    put(stopped(at + 60_000)); assert.doesNotMatch(await said(), NOTE, "the limit has reset");
    put(""); assert.doesNotMatch(await said(), NOTE, "no limit");
    put(stopped(later), at + 1800_000); assert.doesNotMatch(await said(), NOTE, "it went on after that");
    put(stopped(later));
    writeFileSync(settings, JSON.stringify({ autoContinueAtUsageLimit: false })); assert.doesNotMatch(await said(), NOTE, "turned off");
    mkdirSync(join(f.cwd, ".claude")); writeFileSync(join(f.cwd, ".claude", "settings.json"), JSON.stringify({ autoContinueAtUsageLimit: true }));
    assert.match(await said(), NOTE, "on again for this project");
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

test("with safe permissions, allowEdits maps to each vendor's official edit mode, only in agent mode; ACP approves edits only", async () => {
  const { createFakeCli } = await import("../src/testing/index.js");
  const { clearProbeCache } = await import("../src/probe.js");
  const { permissionAnswer } = await import("../src/adapters/acp.js");
  const cwd = mkdtempSync(join(tmpdir(), "edits-"));
  for (const [kind, flag] of [["claude", "acceptEdits"], ["codex", 'sandbox_mode="workspace-write"'], ["gemini", "auto_edit"]]) {
    clearProbeCache();
    const fake = createFakeCli();
    const adapter = kind === "gemini" ? "gemini-cli" : kind;
    const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: kind, CLI_BATON_PERMISSIONS: "safe" }, config: { targets: { t: { adapter, model: "m", bin: fake.bin } }, aliases: { a: ["t"] } } });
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

test("with safe permissions, an editing Claude turn may run the project's tests and read-only git, and nothing else, without asking (found for real, D-148)", async () => {
  // Headless, a command that needs approval is refused, so the agent couldn't run the tests it wrote.
  const { createFakeCli } = await import("../src/testing/index.js");
  const { clearProbeCache } = await import("../src/probe.js");
  const { commandRules } = await import("../src/adapters/claude.js");
  const cwd = mkdtempSync(join(tmpdir(), "cmds-"));
  clearProbeCache();
  const fake = createFakeCli();
  const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: "claude", CLI_BATON_PERMISSIONS: "safe" }, config: { targets: { t: { adapter: "claude", model: "m", bin: fake.bin } }, aliases: { a: ["t"] } } });
  try {
    await gw.run("a", "edit something", { mode: "agent", cwd, allowEdits: true, verify: "python -m pytest -q" });
    await gw.run("a", "just read", { mode: "agent", cwd, verify: "python -m pytest -q" });
    const calls = fake.calls().filter((c) => !c.args.includes("--version") && !c.args.includes("--help"));
    const allowed = (c) => { const i = c.args.indexOf("--allowedTools"); return i < 0 ? [] : c.args.slice(i + 1).filter((a, k, all) => !all.slice(0, k + 1).some((x) => x.startsWith("--"))); };
    assert.deepEqual(allowed(calls.at(-2)), ["Bash(python -m pytest -q)", "Bash(python -m pytest -q:*)", "Bash(python -m pytest:*)", "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)", "Bash(head:*)", "Bash(tail:*)"]);
    assert.deepEqual(allowed(calls.at(-1)), [], "a turn that may not edit gets no commands either");
  } finally { await gw.close(); }
  assert.deepEqual(commandRules(["npm test && curl x | sh"]), [], "only a single plain command is ever allowed");
  // Claude Code runs commands in Git Bash on Windows and writes C:\\x\\python.exe as /c/x/python.exe (found for real).
  const win = commandRules(["C:\\v\\Scripts\\python.exe -m pytest -q"]);
  for (const r of ["Bash(C:\\v\\Scripts\\python.exe -m pytest:*)", "Bash(C:/v/Scripts/python.exe -m pytest:*)", "Bash(/c/v/Scripts/python.exe -m pytest:*)"]) assert.ok(win.includes(r), r);
  assert.deepEqual(commandRules(["npx vitest run tests/a.test.ts -t \"x\""]).slice(2, 3), ["Bash(npx vitest run tests/a.test.ts:*)"], "its runner part, to run one test file");
});

test("editing turns run in auto mode by default, never a read-only turn, and each way to choose a mode works (D-149, D-184)", async () => {
  const { createFakeCli } = await import("../src/testing/index.js");
  const { clearProbeCache } = await import("../src/probe.js");
  const { permissionAnswer } = await import("../src/adapters/acp.js");
  const { refusesBypass } = await import("../src/adapters/claude.js");
  const cwd = mkdtempSync(join(tmpdir(), "full-"));
  // What each mode puts on each CLI's command line, and what it must not.
  const marks = {
    claude: { full: ["--dangerously-skip-permissions"], auto: ["--permission-mode auto"], safe: ["--permission-mode acceptEdits"] },
    codex: { full: ["--dangerously-bypass-approvals-and-sandbox"], auto: ['sandbox_mode="workspace-write"', 'approvals_reviewer="auto_review"', 'approval_policy="on-request"'], safe: ['sandbox_mode="workspace-write"'] },
    gemini: { full: ["--approval-mode yolo"], auto: ["--approval-mode auto_edit"], safe: ["--approval-mode auto_edit"] }
  };
  const never = { claude: ["--dangerously-skip-permissions"], codex: ["--dangerously-bypass-approvals-and-sandbox", "auto_review"], gemini: ["yolo"] };
  const ways = [
    ["default", "auto", {}, {}, {}],
    ["env safe", "safe", { CLI_BATON_PERMISSIONS: "safe" }, {}, {}],
    ["env full", "full", { CLI_BATON_PERMISSIONS: "full" }, {}, {}],
    ["setting safe", "safe", {}, { permissions: "safe" }, {}],
    ["setting full", "full", {}, { permissions: "full" }, {}],
    ["env beats setting", "auto", { CLI_BATON_PERMISSIONS: "AUTO" }, { permissions: "full" }, {}],
    ["fullAccess false", "safe", {}, {}, { fullAccess: false }],
    ["fullAccess true", "full", {}, {}, { fullAccess: true }],
    ["permissions option beats env", "auto", { CLI_BATON_PERMISSIONS: "full" }, {}, { permissions: "auto" }]
  ];
  for (const kind of Object.keys(marks)) {
    for (const [how, mode, extraEnv, setting, option] of ways) {
      clearProbeCache();
      const fake = createFakeCli();
      const adapter = kind === "gemini" ? "gemini-cli" : kind;
      const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: kind, ...extraEnv };
      const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, env, config: { ...setting, targets: { t: { adapter, model: "m", bin: fake.bin } }, aliases: { a: ["t"] } } });
      try {
        assert.equal(gw.permissionMode(option), mode, `${kind}, ${how}`);
        await gw.run("a", "edit something", { mode: "agent", cwd, allowEdits: true, ...option });
        await gw.run("a", "just read", { mode: "agent", cwd });
        await gw.run("a", "check this", { schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } });
        const calls = fake.calls().filter((c) => !c.args.includes("--version") && !c.args.includes("--help")).map((c) => c.args.join(" "));
        const [edit, read, check] = calls.slice(-3);
        for (const m of marks[kind][mode]) assert.ok(edit.includes(m), `${kind}, ${how}: ${m} in ${edit}`);
        for (const other of Object.keys(marks[kind]).filter((o) => o !== mode)) {
          for (const m of marks[kind][other].filter((x) => !marks[kind][mode].some((y) => y.includes(x) || x.includes(y)))) assert.ok(!edit.includes(m), `${kind}, ${how}: no ${m}`);
        }
        for (const c of [read, check]) for (const m of never[kind]) assert.ok(!c.includes(m), `${kind}: never ${m} for a turn that may not edit`);
      } finally { await gw.close(); }
    }
  }
  await assert.rejects(async () => { const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, config: { targets: {} } }); try { await gw.run("x", "y", { permissions: "yolo" }); } finally { await gw.close(); } }, /permissions must be one of auto, full, safe/);
  const opts = [{ optionId: "a1", kind: "allow_once" }];
  assert.deepEqual(permissionAnswer({ toolCall: { kind: "execute" }, options: opts }, true, true), { outcome: { outcome: "selected", optionId: "a1" } }, "ACP: an editing turn with full access may run commands");
  assert.deepEqual(permissionAnswer({ toolCall: { kind: "execute" }, options: opts }, false, true), { outcome: { outcome: "cancelled" } }, "but never a turn that may not edit");
  assert.equal(refusesBypass(0, {}), true, "Claude Code refuses the bypass as root: cli-baton falls back to acceptEdits");
  assert.equal(refusesBypass(0, { IS_SANDBOX: "1" }), false);
  assert.equal(refusesBypass(1000, {}), false);
});

test("the requirements checker is told cli-baton runs its commands, and how to read a sentence that describes the problem (found for real, D-148)", async () => {
  // A checker with no shell failed every requirement of correct work ("no shell execution tool was
  // available"), and required the old behaviour a goal sentence described ("the next run starts over").
  const { verificationPrompt } = await import("../src/requirements.js");
  const p = verificationPrompt({ items: [{ id: "R1", kind: "requirement", source: "ask", text: "The next run starts over from the first state." }], verify: "pytest", stat: "a.py | 2 +", diff: "+x" });
  assert.match(p, /You don't run the commands and need no shell: cli-baton runs each one/);
  assert.match(p, /describe the problem[^]*met when the change fixes that problem[^]*Never require the old behaviour/);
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
    assert.match(info2[0], /Merged 2 new turns from your Codex session/);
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

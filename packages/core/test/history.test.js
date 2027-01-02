// Every exact turn reachable on demand (D-175): `cli-baton hist`, the MCP tool baton_history, and the
// line at the end of every handoff that says how. Temporary folders only; never the real home folder
// or the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway, estimateTokens } from "../src/index.js";
import { fakeAdapter, testGatewayOptions } from "../src/testing/index.js";
import { resolveHistory, selectTurns, renderHistory, historyJson, parseHistArgs, historyLine, hasBatonMcp, shorten, logTurns, numberTurns } from "../src/history.js";
import { renderHandoff, handoffVariants, buildSkeleton } from "../src/handoff.js";
import { callTool } from "../src/mcp.js";
import { claudeSlug } from "../src/locate.js";
import { addConversation } from "./fakes/agy-store.mjs";
import { geminiSession } from "./fakes/gemini-store.mjs";
import { addSession } from "./fakes/opencode-store.mjs";
import { piSession } from "./fakes/pi-store.mjs";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const FIX = (f) => fileURLToPath(new URL(`./fixtures/vendor-logs/${f}`, import.meta.url));
const CLAUDE_ID = "6f1c2d3e-0000-4000-8000-00000000c1a0";
const CODEX_ID = "0193c2d4-0000-7000-8000-00000000cdx1";

/** A temp home with a Claude Code log for `cwd` and a Codex rollout. */
function home(cwd) {
  const h = mkdtempSync(join(tmpdir(), "hist-home-"));
  const proj = join(h, ".claude", "projects", claudeSlug(cwd));
  mkdirSync(proj, { recursive: true });
  copyFileSync(FIX("claude-code-2.1.jsonl"), join(proj, `${CLAUDE_ID}.jsonl`));
  const day = join(h, ".codex", "sessions", "2026", "12", "18");
  mkdirSync(day, { recursive: true });
  copyFileSync(FIX("codex-rollout-0.77.jsonl"), join(day, `rollout-2026-12-18T11-00-00-${CODEX_ID}.jsonl`));
  return { home: h, env: { HOME: h, USERPROFILE: h } };
}

async function gateway(env, extra = {}) {
  return createGateway(testGatewayOptions({ targets: {}, env, ...extra }));
}

test("a Claude Code log: turns numbered as an import numbers them, with each tool call and its output", async () => {
  const turns = logTurns("claude", readFileSync(FIX("claude-code-2.1.jsonl"), "utf8"));
  assert.deepEqual(turns.map((t) => `${t.n}:${t.role}`), ["1:system", "2:user", "3:assistant", "4:assistant", "5:user", "6:assistant"]);
  assert.equal(turns[2].tools[0].name, "Read");
  assert.equal(turns[2].tools[0].output, "export function ExportButton() {}");
  assert.equal(turns[3].tools[0].output, "# pass 41");
});

test("a Codex rollout: shell calls carry their output, read from Codex's JSON wrapper", () => {
  const turns = logTurns("codex", readFileSync(FIX("codex-rollout-0.77.jsonl"), "utf8"));
  const withTool = turns.find((t) => t.tools.length);
  assert.match(withTool.tools[0].input, /sed -n 1,80p src\/export\.js/);
  assert.equal(withTool.tools[0].output, "export function exportCsv() {}");
});

test("turn numbers are the same in the agent's log and in cli-baton's stored copy of it", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "hist-proj-"))); // macOS: /var is /private/var
  const { env } = home(cwd);
  const gw = await gateway(env);
  try {
    gw.sessions.import(readFileSync(FIX("claude-code-2.1.jsonl"), "utf8"), { from: "claude", id: "claude-6f1c2d3e" });
    const stored = numberTurns(gw.sessionStore.records("claude-6f1c2d3e"));
    const viaId = await resolveHistory(gw, "claude-6f1c2d3e", { cwd, env });
    assert.equal(viaId.from, "log", "the imported session reads the log while it is on this machine");
    assert.deepEqual(viaId.turns.map((t) => [t.n, t.role, t.text]), stored.map((t) => [t.n, t.role, t.text]));
    // By the tool's own id, or its first characters, the same session, named by its cli-baton id.
    const viaPrefix = await resolveHistory(gw, "6f1c2d3e", { cwd, env });
    assert.equal(viaPrefix.id, "claude-6f1c2d3e");
    assert.deepEqual(viaPrefix.turns.map((t) => t.n), viaId.turns.map((t) => t.n));
    // "latest": this folder's newest log.
    assert.equal((await resolveHistory(gw, "latest", { cwd, env })).turns.length, 6);
  } finally { await gw.close(); }
});

test("\"latest\" is this folder's newest session of whichever agent, read as that agent writes it", async () => {
  const cwd = join(realpathSync.native(mkdtempSync(join(tmpdir(), "hist-proj-"))), "shop"), { home: h, env } = home(cwd), t = Date.now() + 60000;
  mkdirSync(cwd);
  Object.assign(env, { XDG_DATA_HOME: join(h, "data") });
  const steps = (at) => [{ at, asked: "Add a CSV export" }, { at: at + 1000, said: "Done: src/export.js writes it." }];
  const gw = await gateway(env), seen = [];
  try {
    for (const [i, add] of [
      (at) => piSession(h, { id: "0194a1b2-0000-7000-8000-00000000c0a1", cwd, steps: steps(at) }),
      (at) => geminiSession(h, { id: "5c1d2e3f-0000-4000-8000-00000000c0a2", cwd, steps: steps(at) }),
      (at) => addConversation(h, { id: "agy-session-1", cwd, app: true, steps: steps(at) }),
      (at) => addSession(h, { id: "ses_latest", cwd, steps: steps(at) })
    ].entries()) {
      add(t + i * 60000);
      const r = await resolveHistory(gw, "latest", { cwd, env });
      seen.push([r.label, ...r.turns.filter((x) => x.role !== "system").map((x) => `${x.role}: ${x.text}`)]);
    }
  } finally { await gw.close(); }
  assert.deepEqual(seen, ["Pi", "Gemini CLI", "Antigravity", "OpenCode"].map((name) => [`${name} log`, "user: Add a CSV export", "assistant: Done: src/export.js writes it."]));
});

test("with the log gone, the stored session answers, with the same numbers", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "hist-proj-"))); // macOS: /var is /private/var
  const gw = await gateway({ HOME: mkdtempSync(join(tmpdir(), "hist-empty-")) });
  try {
    gw.sessions.import(readFileSync(FIX("claude-code-2.1.jsonl"), "utf8"), { from: "claude", id: "claude-6f1c2d3e" });
    const h = await resolveHistory(gw, "claude-6f1c2d3e", { cwd, env: gw.env });
    assert.equal(h.from, "store");
    assert.deepEqual(h.turns.map((t) => `${t.n}:${t.role}`), ["1:system", "2:user", "3:assistant", "4:assistant", "5:user", "6:assistant"]);
    // The original tool id still finds it.
    assert.equal((await resolveHistory(gw, "6f1c2d3e-0000", { cwd, env: gw.env })).id, "claude-6f1c2d3e");
  } finally { await gw.close(); }
});

test("selection: the prompts by default, one turn in full, a range, a search; out-of-range turns are refused", () => {
  const records = [
    { type: "turn", role: "user", ts: "2026-12-20T10:00:00Z", text: "Add CSV export." },
    { type: "turn", role: "assistant", ts: "2026-12-20T10:01:00Z", text: "Added it." },
    { type: "command", ts: "2026-12-20T10:01:30Z", command: "npm test" },
    { type: "turn", role: "user", ts: "2026-12-20T10:02:00Z", text: "Keep the header row in UTF-8." }
  ];
  const turns = numberTurns(records);
  assert.deepEqual(selectTurns(turns).turns.map((t) => t.n), [1, 3]);
  assert.equal(selectTurns(turns, { n: 2 }).turns[0].tools[0].input, "npm test");
  assert.deepEqual(selectTurns(turns, { from: 3, to: 1 }).turns.map((t) => t.n), [1, 2, 3]);
  assert.deepEqual(selectTurns(turns, { grep: "utf-8" }).turns.map((t) => t.n), [3]);
  assert.deepEqual(selectTurns(turns, { grep: "NPM TEST" }).turns.map((t) => t.n), [2], "the search covers the tools too");
  assert.throws(() => selectTurns(turns, { n: 4 }), /turn 4 is out of range: this session has turns 1 to 3/);
  const text = renderHistory({ id: "s1", label: "cli-baton's stored session", turns }, selectTurns(turns));
  assert.match(text, /^Session s1 \(cli-baton's stored session, 3 turns\)/);
  assert.match(text, /#1 .*Add CSV export\./);
  assert.match(text, /#3 .*Keep the header row in UTF-8\./);
});

test("long tool output is shortened with a marker, more in a range than for one turn", () => {
  const big = `${"a".repeat(5000)}MIDDLE${"z".repeat(5000)}`;
  const s = shorten(big, 600);
  assert.match(s.text, /\[… \d+ characters of output shortened …\]/);
  assert.ok(s.text.length < 800);
  assert.equal(shorten("short", 600).cut, 0);
  const turns = [{ n: 1, role: "assistant", ts: null, text: "ran it", by: null, tools: [{ name: "Bash", input: "npm test", output: big }] }];
  const one = historyJson({ id: "s", from: "store", turns }, { mode: "full", turns });
  const range = historyJson({ id: "s", from: "store", turns }, { mode: "range", turns });
  assert.ok(one.turns[0].tools[0].output.length > range.turns[0].tools[0].output.length);
  assert.equal(range.turns[0].tools[0].shortened, true);
});

test("arguments: N, a range, --grep, --json; anything else is refused", () => {
  assert.deepEqual(parseHistArgs(["12"]), { json: false, n: 12 });
  assert.deepEqual(parseHistArgs(["3", "9", "--json"]), { json: true, from: 3, to: 9 });
  assert.deepEqual(parseHistArgs(["--grep", "Postgres 17"]), { json: false, grep: "Postgres 17" });
  assert.throws(() => parseHistArgs(["x"]), /not a turn number/);
  assert.throws(() => parseHistArgs(["1", "2", "3"]), /one turn number, or a range/);
  assert.throws(() => parseHistArgs(["--grep"]), /needs the text/);
});

test("a prefix that matches two sessions is refused, naming both", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "hist-proj-"))); // macOS: /var is /private/var
  const { home: h, env } = home(cwd);
  const proj = join(h, ".claude", "projects", claudeSlug(cwd));
  copyFileSync(FIX("claude-code-2.1.jsonl"), join(proj, "6f1c2d3e-1111-4000-8000-00000000c1a0.jsonl"));
  const gw = await gateway(env);
  try {
    await assert.rejects(() => resolveHistory(gw, "6f1c2d3e", { cwd, env }), /matches 2 sessions/);
    await assert.rejects(() => resolveHistory(gw, "6f1", { cwd, env }), /too short/);
    await assert.rejects(() => resolveHistory(gw, "nothing-like-this", { cwd, env }), /no session "nothing-like-this" here/);
  } finally { await gw.close(); }
});

test("the handoff's last line says how to get exact earlier turns, in under 40 tokens", () => {
  const line = historyLine("claude-6f1c2d3e", { mcp: true });
  assert.match(line, /^Exact earlier turns: .*hist claude-6f1c2d3e N \(or --grep text; MCP baton_history\)\.$/);
  assert.ok(estimateTokens(line) <= 40, `${estimateTokens(line)} tokens`);
  assert.ok(estimateTokens(historyLine("relay-20261220-abcdef12", { mcp: true })) <= 40, "with a relay's longer session id too");
  const sk = buildSkeleton({ turns: [{ role: "user", text: "Add CSV export." }, { role: "assistant", text: "We decided to use streams." }], notes: [], workspace: null });
  assert.ok(renderHandoff(sk, { history: line }).endsWith(line));
  for (const v of handoffVariants(sk, { history: line })) assert.ok(v.endsWith(line), "every smaller rendering keeps the line");
  // The gateway gives the compact renderings a shorter line (a tight budget pays a fact per line).
  const both = { full: line, compact: historyLine("claude-6f1c2d3e", { mcp: true, compact: true }) };
  assert.ok(renderHandoff(sk, { history: both }).endsWith(both.full));
  for (const v of handoffVariants(sk, { history: both })) assert.ok(v.endsWith(both.compact));
  assert.match(both.compact, /^Exact turns: .*hist claude-6f1c2d3e N \(MCP baton_history\)\.$/);
  assert.ok(estimateTokens(both.compact) < estimateTokens(both.full));
  assert.ok(!renderHandoff(sk, {}).includes("hist"));
});

test("the MCP tool is named in the line only when the agent has cli-baton's MCP server", () => {
  const h = mkdtempSync(join(tmpdir(), "hist-mcp-"));
  assert.equal(hasBatonMcp("claude", { HOME: h }), false);
  writeFileSync(join(h, ".claude.json"), JSON.stringify({ mcpServers: { "cli-baton": { command: "cli-baton", args: ["mcp"] } } }));
  assert.equal(hasBatonMcp("claude", { HOME: h }), true);
  mkdirSync(join(h, ".codex"));
  writeFileSync(join(h, ".codex", "config.toml"), "[mcp_servers.other]\ncommand = \"x\"\n");
  assert.equal(hasBatonMcp("codex", { HOME: h }), false);
  writeFileSync(join(h, ".codex", "config.toml"), "[mcp_servers.cli-baton]\ncommand = \"cli-baton\"\n");
  assert.equal(hasBatonMcp("codex", { HOME: h }), true);
  assert.equal(hasBatonMcp("gemini", { HOME: h }), false);
});

test("a fact the budget dropped from the handoff comes back word for word through hist", async () => {
  // 40 user facts, each a numbered constraint. The target's small window forces the handoff to its
  // compact renderings, which drop the oldest facts first.
  const facts = Array.from({ length: 40 }, (_, i) => `Constraint ${i + 1}: the export must keep column ${i + 1} named col_${i + 1}_${"q".repeat(6)} exactly.`);
  const tiny = fakeAdapter({ id: "tiny", capabilities: { contextWindow: 1100, maxOutput: 100, agentMode: true } });
  const gw = await createGateway(testGatewayOptions({ targets: { t: { adapter: "tiny" } }, adapters: [tiny], env: { HOME: mkdtempSync(join(tmpdir(), "hist-empty-")) } }));
  try {
    gw.sessionStore.append("dropped", { type: "turn", role: "user", ts: "2026-12-20T09:59:00Z", text: "Build the CSV export for the reports page." },
      ...facts.map((f, i) => ({ type: "turn", role: "user", ts: new Date(Date.UTC(2026, 11, 20, 10, i)).toISOString(), text: f })),
      { type: "turn", role: "assistant", ts: "2026-12-20T11:00:00Z", text: "Noted all of them.", actor: { tool: "fake", target: "other" } });
    await gw.run("@t", "Carry on.", { sessionId: "dropped" });
    const req = tiny.requests[0];
    const prompt = [req.system ?? "", ...req.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))].join("\n");
    assert.ok(!prompt.includes(facts[0]), "the oldest fact was left out of the handoff by the budget");
    assert.match(prompt, /Exact turns: .*hist dropped N\.$/m, "the compact handoff's shorter line says how to get it back");
    const h = await resolveHistory(gw, "dropped", { cwd: tmpdir(), env: gw.env });
    const found = selectTurns(h.turns, { grep: "Constraint 1:" }).turns;
    assert.equal(found.length, 1);
    assert.equal(found[0].text, facts[0], "word for word");
    assert.equal(selectTurns(h.turns, { n: found[0].n }).turns[0].text, facts[0]);
  } finally { await gw.close(); }
});

test("MCP baton_history: the same selection as hist, read-only", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "hist-proj-"))); // macOS: /var is /private/var
  const { env } = home(cwd);
  const gw = await gateway(env);
  try {
    const r = await callTool(gw, "baton_history", { session: "latest", cwd, grep: "250 ms" });
    assert.equal(r.isError, undefined);
    assert.deepEqual(r.structuredContent.turns.map((t) => t.n), [5, 6]);
    const one = await callTool(gw, "baton_history", { session: CLAUDE_ID, turn: 3 });
    assert.equal(one.structuredContent.mode, "full");
    assert.equal(one.structuredContent.turns[0].tools[0].output, "export function ExportButton() {}");
    const bad = await callTool(gw, "baton_history", { session: CLAUDE_ID, turn: 99 });
    assert.equal(bad.isError, true);
    const { toolDefinitions } = await import("../src/mcp.js");
    assert.equal(toolDefinitions().find((t) => t.name === "baton_history").annotations.readOnlyHint, true);
  } finally { await gw.close(); }
});

test("cli-baton hist on the command line: the prompts, one turn, --json, and a usage line", () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "hist-proj-"))); // macOS: /var is /private/var
  const { env } = home(cwd);
  const run = (...a) => spawnSync(process.execPath, [CLI, "hist", ...a], { cwd, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env, CLI_BATON_NO_TIP: "1", CLI_BATON_STATE_DIR: join(cwd, ".clibaton") }, encoding: "utf8" });
  const list = run("latest");
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /Session 6f1c2d3e-0000-4000-8000-00000000c1a0 \(Claude Code log, 6 turns\)/);
  assert.match(list.stdout, /#2 .*Add a progress bar to the export button\./);
  const one = run(CODEX_ID, "--json");
  assert.equal(one.status, 0, one.stderr);
  const j = JSON.parse(one.stdout);
  assert.equal(j.mode, "list");
  assert.ok(j.turns.length >= 1);
  const usage = run();
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage: .*hist <session>/);
  assert.equal(resolve(cwd), resolve(cwd));
});

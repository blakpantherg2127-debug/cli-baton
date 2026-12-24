// Milestone 2: the open session format cli-baton/session/1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { fakeAdapter } from "../src/testing/index.js";
import { SPEC_ID, SCHEMA, EXAMPLES_DIR, validateSession, parseSessionText, upgradeRecord, exportSession, fromClaudeCode, fromCodexRollout } from "../src/spec-kit.js";
import { parseJsonPayload, validateSchema } from "../src/schema.js";
import { VERIFY_SCHEMA } from "../src/requirements.js";

const read = (p) => readFileSync(p, "utf8");
const gwWith = async (stateDir, respond) => {
  const a = fakeAdapter({ id: "fa", respond, capabilities: { nativeResume: false } });
  return createGateway({ config: { targets: { t: { adapter: "fa" } } }, adapters: [a], detect: false, stateDir, sharedStateDir: false, env: {} });
};

test("conformance: every valid example passes, every invalid one is rejected", () => {
  for (const f of readdirSync(join(EXAMPLES_DIR, "valid"))) {
    const v = validateSession(read(join(EXAMPLES_DIR, "valid", f)));
    assert.equal(v.ok, true, `${f}: ${JSON.stringify(v.errors)}`);
  }
  const invalid = readdirSync(join(EXAMPLES_DIR, "invalid"));
  assert.ok(invalid.length >= 8);
  for (const f of invalid) assert.equal(validateSession(read(join(EXAMPLES_DIR, "invalid", f))).ok, false, f);
});

test("readers ignore and preserve unknown fields and x- records; a torn last line is tolerated", () => {
  const text = read(join(EXAMPLES_DIR, "valid", "full.jsonl"));
  const v = validateSession(text);
  assert.ok(v.warnings.some((w) => /x-example-trace/.test(w.message)));
  const out = exportSession(parseSessionText(text), { id: "csv-importer" });
  assert.ok(out.includes('"x-confidence":0.8'), "unknown field preserved");
  assert.ok(out.includes('"type":"x-example-trace"'), "extension record preserved");
  assert.deepEqual(parseSessionText(out), parseSessionText(text), "round trip is lossless");
  assert.equal(parseSessionText(read(join(EXAMPLES_DIR, "valid", "torn-last-line.jsonl"))).length, 2);
  assert.throws(() => parseSessionText('{"a":1}\nbad\n{"b":2}'), (e) => e.code === "SESSION_CORRUPT");
});

test("the schema copy next to the spec is identical to the shipped one", () => {
  const docs = JSON.parse(read(fileURLToPath(new URL("../../../docs/spec/session-v1.schema.json", import.meta.url))));
  assert.deepEqual(docs, SCHEMA);
  assert.match(read(fileURLToPath(new URL("../../../docs/spec/session-v1.md", import.meta.url))), new RegExp(SPEC_ID.replace(/\//g, "\\/")));
});

test("0.1 records upgrade to v1", () => {
  assert.deepEqual(upgradeRecord({ type: "turn", ts: 0, role: "assistant", text: "x", target: "codex", model: "m", tokensEst: 3 }, { toolOf: () => "codex" }), { type: "turn", ts: "1970-01-01T00:00:00.000Z", role: "assistant", text: "x", actor: { tool: "codex", target: "codex", model: "m" }, tokens: 3 });
  assert.deepEqual(upgradeRecord({ type: "native", ts: 0, target: "claude-haiku", nativeId: "abc" }, { toolOf: () => "claude" }), { type: "native", ts: "1970-01-01T00:00:00.000Z", actor: { tool: "claude", target: "claude-haiku" }, id: "abc", kind: "session" });
  assert.equal(upgradeRecord({ type: "meta", createdAt: 0, mode: "agent" }).type, "session");
});

test("a 0.1 session file loads, continues and exports as valid v1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "clibaton-legacy-"));
  mkdirSync(join(dir, "sessions"), { recursive: true });
  const old = [
    { type: "meta", id: "old", createdAt: 1797000000000, mode: "completion", ts: 1797000000000 },
    { type: "turn", role: "user", text: "We use Postgres 16.", ts: 1797000000001, tokensEst: 5 },
    { type: "turn", role: "assistant", text: "Noted.", target: "t", model: "m", ts: 1797000000002, tokensEst: 2 },
    { type: "native", target: "t", nativeId: "native-1", ts: 1797000000002 }
  ];
  writeFileSync(join(dir, "sessions", "old.jsonl"), old.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const gw = await gwWith(dir);
  const s = gw.sessions.get("old");
  assert.equal(s.lastTarget, "t");
  assert.equal(s.natives.t, "native-1");
  await gw.run("@t", "Actually, Postgres 17.", { sessionId: "old" });
  const v = validateSession(gw.sessions.export("old"));
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.records[0].type, "session");
  assert.equal(v.records[0].mode, "completion");
  assert.equal(v.records.filter((r) => r.type === "turn").length, 4);
  await gw.close();
});

test("new sessions are written as v1 with exactly one header", async () => {
  const dir = mkdtempSync(join(tmpdir(), "clibaton-v1-"));
  const gw = await gwWith(dir);
  await gw.run("@t", "one", { sessionId: "s1" });
  await gw.run("@t", "two", { sessionId: "s1" });
  const raw = parseSessionText(read(join(dir, "sessions", "s1.jsonl")));
  assert.equal(raw.filter((r) => r.type === "session").length, 1);
  assert.equal(raw[0].spec, SPEC_ID);
  assert.ok(raw.filter((r) => r.type === "turn").every((r) => typeof r.ts === "string"));
  assert.equal(raw.find((r) => r.role === "assistant").actor.tool, "fa");
  assert.equal(validateSession(raw).ok, true);
  await gw.close();
  const mem = await gwWith(false);
  await mem.run("@t", "x", { sessionId: "m" });
  assert.equal(validateSession(mem.sessions.export("m")).ok, true);
  await mem.close();
});

test("export strips absolute paths on request; import validates and refuses duplicates", async () => {
  const dir = mkdtempSync(join(tmpdir(), "clibaton-imp-"));
  const gw = await gwWith(dir);
  const text = read(join(EXAMPLES_DIR, "valid", "full.jsonl")).replace('"mode":"agent"', '"mode":"agent","cwd":"/home/someone/project"');
  const r = gw.sessions.import(text, { id: "copy" });
  assert.equal(r.records, 14);
  assert.ok(r.warnings.length >= 1);
  assert.ok(!gw.sessions.export("copy", { stripPaths: true }).includes("/home/someone"));
  assert.ok(gw.sessions.export("copy").includes("/home/someone"));
  assert.throws(() => gw.sessions.import(text, { id: "copy" }), (e) => /already exists/.test(e.message));
  assert.throws(() => gw.sessions.import(read(join(EXAMPLES_DIR, "invalid", "bad-role.jsonl")), { id: "bad" }), (e) => e.code === "INVALID_REQUEST");
  assert.throws(() => gw.sessions.export("missing"), (e) => e.code === "INVALID_REQUEST");
  // Imported state drives the next call: notes and the checkpoint reach the rehydrated prompt.
  const seen = [];
  const gw2 = await gwWith(dir, (req) => { seen.push(req.prompt); return "ok"; });
  await gw2.run("@t", "What's the buffer size?", { sessionId: "copy" });
  assert.match(seen[0], /256 KB/);
  assert.match(seen[0], /Build a streaming CSV importer/);
  await gw.close(); await gw2.close();
});

test("converters: Claude Code log and Codex rollout (synthetic, same shapes as real logs)", () => {
  const claude = [
    { type: "custom-title", customTitle: "x", sessionId: "cc-1" },
    { type: "user", sessionId: "cc-1", timestamp: "2026-12-11T10:00:00.000Z", cwd: "/work/p", gitBranch: "main", message: { role: "user", content: "Rename the helper." } },
    { type: "assistant", sessionId: "cc-1", timestamp: "2026-12-11T10:00:05.000Z", message: { role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "thinking", thinking: "..." }, { type: "text", text: "Renaming now." }, { type: "tool_use", name: "Bash", input: { command: "npm test" } }, { type: "tool_use", name: "TodoWrite", input: { todos: [{ content: "rename", status: "in_progress" }] } }] } },
    { type: "user", sessionId: "cc-1", timestamp: "2026-12-11T10:00:06.000Z", message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } },
    { type: "assistant", isSidechain: true, sessionId: "cc-1", timestamp: "2026-12-11T10:00:07.000Z", message: { content: [{ type: "text", text: "sidechain" }] } }
  ].map((l) => JSON.stringify(l)).join("\n");
  const c = fromClaudeCode(claude);
  assert.equal(validateSession(c).ok, true);
  assert.equal(c[0].id, "cc-1");
  assert.deepEqual(c.filter((r) => r.type === "turn").map((r) => r.text), ["Rename the helper.", "Renaming now."]);
  assert.equal(c.find((r) => r.type === "command").command, "npm test");
  assert.equal(c.find((r) => r.todos).todos[0].text, "rename");
  assert.equal(c.find((r) => r.type === "native").id, "cc-1");
  assert.equal(c.find((r) => r.branch).branch, "main");
  const codex = [
    { type: "session_meta", timestamp: "2026-12-11T09:00:00.000Z", payload: { id: "019b-thread", cwd: "/work/p", cli_version: "0.162.1", git: { branch: "feat", commit_hash: "abc" } } },
    { type: "response_item", timestamp: "2026-12-11T09:00:01.000Z", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>skip</environment_context>" }] } },
    { type: "response_item", timestamp: "2026-12-11T09:00:02.000Z", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Fix the delimiter." }] } },
    { type: "response_item", timestamp: "2026-12-11T09:00:03.000Z", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["npm", "test"] }) } },
    { type: "response_item", timestamp: "2026-12-11T09:00:04.000Z", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fixed." }] } },
    { type: "event_msg", timestamp: "2026-12-11T09:00:05.000Z", payload: { type: "token_count", rate_limits: { primary: { used_percent: 42, resets_at: 1797070800 } } } }
  ].map((l) => JSON.stringify(l)).join("\n");
  const x = fromCodexRollout(codex);
  assert.equal(validateSession(x).ok, true, JSON.stringify(validateSession(x).errors));
  assert.deepEqual(x.filter((r) => r.type === "turn").map((r) => r.text), ["Fix the delimiter.", "Fixed."]);
  assert.equal(x.find((r) => r.type === "command").command, "npm test");
  assert.equal(x.find((r) => r.type === "quota").windows[0].usedPercent, 42);
  assert.equal(x.find((r) => r.type === "native").kind, "thread");
  assert.equal(x.find((r) => r.head).head, "abc");
});

test("Claude Code import keeps only what the user said (shapes seen in real logs)", () => {
  const at = (n) => `2026-12-11T10:00:${String(n).padStart(2, "0")}.000Z`;
  const u = (n, content, extra = {}) => ({ type: "user", sessionId: "cc-2", timestamp: at(n), message: { role: "user", content }, ...extra });
  const log = [
    u(1, "<command-name>/goal</command-name>\n  <command-message>goal</command-message>\n  <command-args>Migrate the importer to streams</command-args>"),
    u(2, "A session-scoped Stop hook is now active with condition: ...", { isMeta: true }),
    u(3, "<command-name>/clear</command-name><command-message>clear</command-message><command-args></command-args>"),
    u(4, "<local-command-caveat>The command below was run directly in Claude Code</local-command-caveat>", { isMeta: true }),
    u(5, "<local-command-stdout>Cleared</local-command-stdout>"),
    u(6, [{ type: "text", text: "[Image: source: C:\\Users\\someone\\images\\1.png]" }], { isMeta: true }),
    u(7, "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status></task-notification>"),
    u(8, "[Request interrupted by user]"),
    u(9, "<!-- reply 1 -->\n> the delimiter\n\nUse tabs, not commas. [Image #1]<system-reminder>internal</system-reminder>"),
    u(10, "<pasted_content id=\"a1\">Error: bad row 4</pasted_content>"),
    u(11, "This session is being continued from a previous conversation. Summary: rows are TSV.", { isCompactSummary: true }),
    u(12, "<command-name>/review</command-name><command-message>review</command-message><command-args>src/import.js</command-args>")
  ].map((l) => JSON.stringify(l)).join("\n");
  const c = fromClaudeCode(log);
  assert.equal(validateSession(c).ok, true, JSON.stringify(validateSession(c).errors));
  assert.deepEqual(c.filter((r) => r.type === "turn").map((r) => [r.role, r.text]), [
    ["user", "Migrate the importer to streams"],
    ["user", "> the delimiter\n\nUse tabs, not commas."],
    ["user", "Error: bad row 4"],
    ["system", "This session is being continued from a previous conversation. Summary: rows are TSV."],
    ["user", "/review src/import.js"]
  ]);
  assert.doesNotMatch(JSON.stringify(c), /someone|internal|Cleared|task-id/);
});

test("Codex import keeps the user's request, not injected context (shapes seen in real rollouts)", () => {
  const at = (n) => `2026-12-11T09:00:${String(n).padStart(2, "0")}.000Z`;
  const u = (n, text) => ({ type: "response_item", timestamp: at(n), payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
  const log = [
    { type: "session_meta", timestamp: at(0), payload: { id: "019f-thread", cwd: "/work/p" } },
    u(1, "# AGENTS.md instructions for /work/p\n\n<INSTRUCTIONS>\nBe brief.\n</INSTRUCTIONS>"),
    u(2, "<environment_context>\n  <cwd>/work/p</cwd>\n</environment_context>"),
    u(3, "Add a queue screen."),
    u(4, "<turn_aborted>\nThe user interrupted the previous turn on purpose.\n</turn_aborted>"),
    u(5, "\n# In app browser:\n- Current URL: http://127.0.0.1:5173/\n\n## My request for Codex:\nThe client id is in .env.local now\n"),
    u(6, "\n# Selected text:\n\n## Selection 1\nnpm run precache -- --only-queue\n\n## My request for Codex:\nShould this be a button?\n"),
    u(7, "\n# Files pasted by the user:\n\n## \"notes\": /home/someone/.codex/attachments/p.txt\n\n## My request:\nUse these notes.\n"),
    u(8, "\n# Response annotations:\nEach item contains text selected from an earlier Codex response.\n<response-annotations>\n[{\"text\":\"429 during song 3/7\",\"comment\":\"why?\"}]\n</response-annotations>\n\n## My request for Codex:\nthen shift to codex\n"),
    u(9, "<send_user_message_question_reply>\n[{\"questionItemId\":\"q1\",\"question\":\"Keep the add-on or restore Steam?\",\"answer\":\"Keep the add-on\"}]\n</send_user_message_question_reply>"),
    u(10, "<external_codex_apps_open_page>{\"page_id\":null}</external_codex_apps_open_page>")
  ].map((l) => JSON.stringify(l)).join("\n");
  const x = fromCodexRollout(log);
  assert.equal(validateSession(x).ok, true, JSON.stringify(validateSession(x).errors));
  assert.deepEqual(x.filter((r) => r.type === "turn").map((r) => r.text), [
    "Add a queue screen.",
    "The client id is in .env.local now",
    "Should this be a button?\n\n(Referring to \"npm run precache -- --only-queue\")",
    "Use these notes.",
    "then shift to codex\n\n(Referring to \"429 during song 3/7 (why?)\")",
    "Answer to \"Keep the add-on or restore Steam?\": Keep the add-on"
  ]);
  assert.doesNotMatch(JSON.stringify(x), /someone|INSTRUCTIONS|127\.0\.0\.1|turn_aborted/);
});

test("export --strip-paths scrubs the working folder and home in every spelling, incl. JSON-escaped", async () => {
  const { homedir } = await import("node:os");
  const home = homedir();
  const cwd = join(home, "AppData", "Local", "Temp", "repo-xyz");
  const recs = [
    { type: "session", spec: SPEC_ID, id: "p", created: "2026-12-14T00:00:00Z", cwd },
    { type: "turn", ts: "2026-12-14T00:00:01Z", role: "assistant", text: `Edited [a.js](${cwd.replace(/\\/g, "/")}/src/a.js) and ${cwd}\\src\\b.js`, actor: { tool: "codex" } },
    { type: "command", ts: "2026-12-14T00:00:02Z", command: JSON.stringify({ cwd, note: JSON.stringify({ home }) }) }
  ];
  const out = exportSession(recs, { stripPaths: true });
  for (const variant of [cwd, cwd.replace(/\\/g, "/"), home, home.replace(/\\/g, "/"), home.replace(/\\/g, "\\\\")]) assert.ok(!out.toLowerCase().includes(variant.toLowerCase()), `leaked ${variant}`);
  assert.match(out, /\.\/src\/a\.js/);
  assert.equal(validateSession(out).ok, true);
});

test("committed evidence (fixtures, demo results) has no personal paths in any spelling", () => {
  const roots = [fileURLToPath(new URL("../fixtures/", import.meta.url)), fileURLToPath(new URL("../../../examples/coding-handoff/results/", import.meta.url)), fileURLToPath(new URL("../bench/results/", import.meta.url))];
  const files = roots.flatMap((r) => readdirSync(r, { recursive: true }).map((f) => join(r, String(f)))).filter((f) => /\.(jsonl?|json)$/.test(f));
  assert.ok(files.length >= 3);
  for (const f of files) assert.ok(!/[A-Za-z]:(\\{1,4}|\/)Users(\\{1,4}|\/)(?!user\b)|AppData|@gmail\.com/i.test(read(f)), f);
});

test("JSONL reading: CRLF, blank lines, a truncated last line; a corrupt middle line is SESSION_CORRUPT", async () => {
  const { jsonLines } = await import("../src/spec.js");
  assert.deepEqual([...jsonLines('{"a":1}\r\n\r\n{"a":2}\r\n{"a":3}')], [{ a: 1 }, { a: 2 }, { a: 3 }], "no newline after the last record");
  assert.deepEqual([...jsonLines('{"a":1}\n{"a":2\n\n')], [{ a: 1 }], "a log cut mid-write keeps what's complete");
  assert.throws(() => [...jsonLines('{"a":1}\nnot json\n{"a":3}\n')], (e) => e.code === "SESSION_CORRUPT" && /line 2/.test(e.message));
  assert.deepEqual([...jsonLines('{"k":"x"}\n{"k":"y"}\n', (l) => l.includes('"y"'))], [{ k: "y" }], "only kept lines are parsed");
});

test("imports skip what they never read, without missing anything", async () => {
  const { fromClaudeCode, fromCodexRollout } = await import("../src/spec.js");
  const ts = "2026-12-16T10:00:00Z";
  const claude = [
    { type: "user", timestamp: ts, sessionId: "s", cwd: "/w", message: { role: "user", content: "Fix the bug in a.js" } },
    { type: "user", timestamp: ts, sessionId: "s", toolUseResult: { stdout: "huge" }, message: { role: "user", content: [{ type: "tool_result", content: "huge output" }] } },
    { type: "attachment", timestamp: ts, attachment: { body: "x".repeat(1000) } },
    "not json, but not a turn either: \"type\":\"api-request-blob\"",
    { type: "assistant", timestamp: ts, message: { role: "assistant", content: [{ type: "text", text: "Fixed it." }] } }
  ].map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n");
  const c = fromClaudeCode(claude);
  assert.deepEqual(c.filter((r) => r.type === "turn").map((r) => r.text), ["Fix the bug in a.js", "Fixed it."]);
  const codex = [
    { timestamp: ts, type: "session_meta", payload: { id: "t1", cwd: "/w" } },
    { timestamp: ts, type: "compacted", payload: { replacement_history: [{ type: "message", role: "user", content: [{ type: "input_text", text: "OLD" }] }] } },
    { timestamp: ts, type: "response_item", payload: { type: "reasoning", summary: [] } },
    { timestamp: ts, ordinal: 7, type: "response_item", payload: { type: "function_call_output", output: "big" } },
    { timestamp: ts, ordinal: 8, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Looking." }] } },
    { timestamp: ts, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Rename calc" }] } },
    // A different key order (a future format): parsed anyway, so it isn't missed.
    { payload: { role: "assistant", type: "message", content: [{ type: "output_text", text: "Renamed." }] }, type: "response_item", timestamp: ts }
  ].map((r) => JSON.stringify(r)).join("\n");
  const x = fromCodexRollout(codex);
  assert.deepEqual(x.filter((r) => r.type === "turn").map((r) => r.text), ["Looking.", "Rename calc", "Renamed."]);
  assert.equal(x[0].cwd, "/w");
});

test("Claude import drops context the apps inject into a user message (an artifact viewer's state, seen for real)", async () => {
  const { fromClaudeCode } = await import("../src/spec.js");
  const ts = "2026-12-18T10:00:00Z";
  const text = '<artifact-view-context artifact="914443f0">\n{"context":{"mode":"edit"}}\n(The JSON line above is this viewer\'s live state.)\n</artifact-view-context>\n\nhow about for a home car business';
  const recs = fromClaudeCode([
    { type: "user", timestamp: ts, sessionId: "s", message: { role: "user", content: text } },
    { type: "user", timestamp: ts, sessionId: "s", message: { role: "user", content: '<desktop-app-activity while="x">\n- The user ran commands.\n</desktop-app-activity>\nfix the login page' } }
  ].map((r) => JSON.stringify(r)).join("\n"));
  assert.deepEqual(recs.filter((r) => r.type === "turn").map((r) => r.text), ["how about for a home car business", "fix the login page"]);
});

test("Claude Code's PowerShell commands, task list and the user's answers reach the next agent (D-227)", () => {
  const ts = (n) => new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString();
  const use = (n, id, name, input) => ({ type: "assistant", timestamp: ts(n), sessionId: "s", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const res = (n, id, toolUseResult) => ({ type: "user", timestamp: ts(n), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, toolUseResult });
  const rows = [
    { type: "user", timestamp: ts(1), sessionId: "s", message: { role: "user", content: "build the export" } },
    use(2, "p", "PowerShell", { command: "npm test" }), res(3, "p", { stdout: "secret output", stderr: "" }),
    use(4, "a", "TaskCreate", { subject: "Write the CSV" }), res(5, "a", { task: { id: "1", subject: "Write the CSV" } }),
    use(6, "b", "TaskCreate", { subject: "Add the button" }), res(7, "b", { task: { id: "2", subject: "Add the button" } }),
    use(8, "c", "TaskCreate", { subject: "Dropped" }), res(9, "c", { task: { id: "3", subject: "Dropped" } }),
    use(10, "d", "TaskUpdate", { taskId: "1", status: "completed" }), use(11, "e", "TaskUpdate", { taskId: "3", status: "deleted" }),
    use(12, "q", "AskUserQuestion", { questions: [{ question: "Commas or semicolons?" }] }), res(13, "q", { questions: [{ question: "Commas or semicolons?" }], answers: { "Commas or semicolons?": "Semicolons" } }),
    { type: "assistant", timestamp: ts(14), sessionId: "s", message: { role: "assistant", content: [{ type: "text", text: "Writing it now." }] } },
    { type: "assistant", timestamp: ts(15), sessionId: "s", error: "rate_limit", isApiErrorMessage: true, message: { role: "assistant", content: [{ type: "text", text: "You've hit your 5-hour limit" }] } }
  ];
  const recs = fromClaudeCode(rows.map((r) => JSON.stringify(r)).join("\n"));
  assert.deepEqual(recs.filter((r) => r.type === "command").map((r) => r.command), ["npm test"]);
  assert.deepEqual(recs.find((r) => r.todos).todos, [{ text: "Write the CSV", status: "completed" }, { text: "Add the button", status: "pending" }]);
  assert.match(recs.find((r) => r.type === "note").text, /Commas or semicolons\?.*Semicolons/);
  assert.equal(recs[0].ended, "work", "the limit notice is not the session's answer");
  assert.deepEqual(recs.filter((r) => r.type === "turn" && r.role === "user").map((r) => r.text), ["build the export"]);
});

test("a Codex turn the limit cut off after a message did not finish (D-227)", () => {
  const row = (type, payload) => JSON.stringify({ timestamp: "2026-12-01T00:00:01.000Z", type, payload });
  const said = [row("session_meta", { id: "t", cwd: "/w" }), row("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Next I'll add the test." }] })];
  assert.equal(fromCodexRollout(said.join("\n"))[0].ended, "answer");
  assert.equal(fromCodexRollout([...said, row("event_msg", { type: "task_complete", error: { message: "limit", codex_error_info: "usage_limit_exceeded" } })].join("\n"))[0].ended, "work");
});

test("the JSON in an answer: past code blocks and drafts, the last value that fits the schema (D-227)", () => {
  const fits = (d) => !validateSchema(d, VERIFY_SCHEMA).length;
  const verdict = (met, n) => JSON.stringify({ requirements: [{ id: "R1", met, evidence: Array.from({ length: n }, (_, i) => ({ file: "calc.py", line: i + 1, quote: "def f(a): return {a}" })) }] });
  // As Antigravity answered for real: prose, code blocks, then the JSON twice.
  const real = `**R1: met**\n\n  \`\`\`python\n  def subtract(a, b): return {a: [b]}\n  \`\`\`\n${verdict(false, 1)}\n${verdict(true, 9)}`;
  assert.equal(parseJsonPayload(real, fits).requirements[0].met, true);
  assert.equal(parseJsonPayload(real, fits).requirements[0].evidence.length, 9);
  assert.deepEqual(parseJsonPayload('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonPayload('Here: {"a":1} and more'), { a: 1 });
  assert.deepEqual(parseJsonPayload('{"other":1}', fits), { other: 1 }, "nothing fits: the value itself, so the error names what is wrong");
  assert.throws(() => parseJsonPayload("no json here", fits));
  assert.throws(() => parseJsonPayload("", fits), /empty output/);
});

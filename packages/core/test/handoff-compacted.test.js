// Handoffs of compacted and renamed real session logs (D-154). Found handing a real Claude Code
// session to Codex: on a compacted session the Goal was a mid-session message, the decisions were
// the summarizer's notes on code and errors, and a renamed copy of the log got the id "claude-session-".
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session } from "../src/sessions.js";
import { buildSkeleton, summarySections, isCompactSummary } from "../src/handoff.js";
import { fromClaudeCode } from "../src/spec-kit.js";
import { sessionIdOfLog, importedId } from "../src/continue.js";

// Laid out the way Claude Code writes the summary that opens a compacted session.
const SUMMARY = `This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.

Summary:
1. Primary Request and Intent:
   The user asked to add CSV export to the reports page. Later they asked that exports stream so large reports don't run out of memory.

2. Key Technical Concepts:
   - Node streams instead of buffering the whole file
   - We switched to fast-csv instead of papaparse for streaming.

3. Files and Code Sections:
   - src/export.js: the new streaming exporter
   - src/routes/reports.js: the export endpoint

4. Errors and fixes:
   - A memory blowup on 2M rows: fixed by using pipeline() instead of concat.

5. Problem Solving:
   Decided to keep the old /export.json endpoint for one release.

6. All user messages:
   - "Add CSV export to the reports page"
   - "Make it stream, the big ones crash"

7. Pending Tasks:
   - Add a progress bar to the export button
   - Document the --stream flag

8. Current Work:
   Wiring the stream into the endpoint; the tests pass.

9. Optional Next Step:
   Wire the progress bar into ExportButton.tsx.`;

const session = (turns) => { const s = new Session("t"); for (const [role, text] of turns) s.apply({ type: "turn", role, text, ...(role === "assistant" ? { target: "x" } : {}) }); return s; };

test("compacted session: the goal comes from the summary, and the first message after it is the latest request", () => {
  const sk = buildSkeleton(session([["system", SUMMARY], ["user", "Can you also make the export button blue?"], ["assistant", "Made the export button blue in ExportButton.tsx."]]));
  assert.match(sk.goal, /^The user asked to add CSV export to the reports page\./);
  assert.match(sk.latest ?? "", /make the export button blue/);
  assert.deepEqual(sk.open, ["Add a progress bar to the export button", "Document the --stream flag"]);
  assert.equal(sk.next, "Wire the progress bar into ExportButton.tsx.");
  // Only the summary's outright decision is a decision; its notes on concepts and errors aren't.
  assert.deepEqual(sk.decisions, ["Decided to keep the old /export.json endpoint for one release."]);
  assert.ok(sk.files.includes("src/export.js") && sk.files.includes("src/routes/reports.js"));
});

test("compacted session: a session that isn't compacted keeps its first message as the goal", () => {
  const sk = buildSkeleton(session([["user", "Add CSV export to the reports page."], ["assistant", "Added src/export.js with a streaming exporter."], ["user", "Now make the button blue."]]));
  assert.equal(sk.goal, "Add CSV export to the reports page.");
  // A summary that comes after the user's own first message doesn't replace it.
  const later = buildSkeleton(session([["user", "Add CSV export to the reports page."], ["system", SUMMARY], ["user", "Make the button blue."]]));
  assert.equal(later.goal, "Add CSV export to the reports page.");
});

test("compacted session: summary sections parse, with bold or plain numbered titles", () => {
  const secs = summarySections(SUMMARY);
  assert.match(secs["primary request and intent"], /^The user asked/);
  assert.match(secs["optional next step"], /ExportButton\.tsx/);
  assert.match(summarySections("**1. Primary Request and Intent:**\n   Fix the login.\n**2. Pending Tasks:**\n   - none")["primary request and intent"], /^Fix the login\./);
  assert.equal(isCompactSummary({ role: "system", text: SUMMARY }), true);
  assert.equal(isCompactSummary({ role: "user", text: SUMMARY }), false);
});

test("compacted session: imported from a real-shaped Claude Code log", () => {
  const at = (n) => `2026-12-19T09:${String(n).padStart(2, "0")}:00Z`;
  const log = [
    { type: "user", sessionId: "c2c8ddfa-07c6-4abe-85ef-70522d96f01e", timestamp: at(1), isCompactSummary: true, message: { role: "user", content: SUMMARY } },
    { type: "user", sessionId: "c2c8ddfa-07c6-4abe-85ef-70522d96f01e", timestamp: at(2), message: { role: "user", content: "Can you also make the export button blue?" } }
  ].map((l) => JSON.stringify(l)).join("\n");
  const s = new Session("t");
  for (const r of fromClaudeCode(log)) if (r.type === "turn") s.apply(r);
  const sk = buildSkeleton(s);
  assert.match(sk.goal, /add CSV export/);
  assert.match(sk.latest ?? "", /button blue/);
});

test("renamed log: the id comes from inside the log, and an id is never a cut-off word", () => {
  const dir = mkdtempSync(join(tmpdir(), "renamed-log-"));
  const claude = join(dir, "session-copy.jsonl");
  writeFileSync(claude, JSON.stringify({ type: "user", sessionId: "c2c8ddfa-07c6-4abe-85ef-70522d96f01e", timestamp: "2026-12-19T09:00:00Z", message: { role: "user", content: "hi" } }) + "\n");
  assert.equal(sessionIdOfLog(claude, "claude"), "c2c8ddfa-07c6-4abe-85ef-70522d96f01e");
  const codex = join(dir, "copy.jsonl");
  writeFileSync(codex, JSON.stringify({ timestamp: "2026-12-19T09:00:00Z", type: "session_meta", payload: { id: "019f5a30-dacc-7071-8035-d3459de884e5", cwd: "/x" } }) + "\n");
  assert.equal(sessionIdOfLog(codex, "codex"), "019f5a30-dacc-7071-8035-d3459de884e5");
  const none = join(dir, "my-export.jsonl");
  writeFileSync(none, "{}\n");
  assert.equal(sessionIdOfLog(none, "claude"), "my-export");
  assert.equal(importedId("claude", "c2c8ddfa-07c6-4abe-85ef-70522d96f01e"), "claude-c2c8ddfa");
  assert.equal(importedId("claude", "session-copy"), "claude-session-copy");
  assert.equal(importedId("claude", "session-"), "claude-session");
  assert.equal(importedId("codex", "!!!"), "codex-session");
});

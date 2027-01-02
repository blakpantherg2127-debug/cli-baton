// Picking up an ACP agent's (agy's) session through session/list + session/load, against the
// scripted agent. The real agy 1.5.32 list/load were verified on the maintainer's machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { latestAgySession, loadAgySession, fromAcpHistory, agyActivityMs } from "../src/acp-sessions.js";
import { validateSession } from "../src/spec.js";

const FAKE = fileURLToPath(new URL("./fakes/fake-acp.mjs", import.meta.url));
const agent = (mode) => ({ bin: process.execPath, args: [FAKE], env: { ...process.env, FAKE_ACP_MODE: mode }, cwd: process.cwd() });

test("ACP history → session records: turns by role, tool calls summarized, valid cli-baton/session/1", () => {
  const recs = fromAcpHistory([
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Fix the date bug. " } },
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Holidays come from src/holidays.js." } },
    { sessionUpdate: "tool_call", toolCallId: "1", title: "Read dates.js", kind: "read" },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fixed daysBetween in UTC." } },
    { sessionUpdate: "available_commands_update", availableCommands: [] },
    { sessionUpdate: "user_message_chunk", content: [{ type: "text", text: "Now weekends." }] },
    { sessionUpdate: "tool_call", toolCallId: "2", title: "Edit dates.js", kind: "edit" }
  ], { sessionId: "abc-123", cwd: "/w", updatedAt: "2026-12-16T09:00:00Z", tool: "agy" });
  const turns = recs.filter((r) => r.type === "turn");
  assert.deepEqual(turns.map((t) => t.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(turns[0].text, "Fix the date bug. Holidays come from src/holidays.js.");
  assert.equal(turns[1].text, "Fixed daysBetween in UTC.");
  assert.match(turns[3].text, /worked without a message: Edit dates\.js/);
  assert.ok(turns.every((t, i) => i === 0 || t.ts > turns[i - 1].ts), "ascending times");
  assert.equal(turns.at(-1).ts < "2026-12-16T09:00:00.001Z", true);
  assert.deepEqual(recs.at(-1), { type: "native", ts: turns.at(-1).ts, actor: { tool: "agy" }, id: "abc-123", kind: "session" });
  assert.equal(validateSession(recs).ok, true);
});

test("latestAgySession picks the newest session of this folder; loadAgySession replays it as records", async () => {
  const s = await latestAgySession(agent("normal"));
  assert.equal(s.id, "new-2", "newest for this folder; another folder's newer session is ignored");
  assert.equal(s.tool, "agy");
  const recs = await loadAgySession({ ...agent("load"), sessionId: s.id, updatedAt: "2026-12-16T09:00:00Z" });
  const turns = recs.filter((r) => r.type === "turn");
  assert.deepEqual(turns.map((t) => [t.role, t.text]), [["user", "old question"], ["assistant", "OLD HISTORY"]]);
  assert.equal(recs.at(-1).id, "new-2");
});

test("agy activity gate is a stat call: 0 when there is no Antigravity folder", () => {
  assert.equal(agyActivityMs({ HOME: "/nonexistent-home", USERPROFILE: "/nonexistent-home" }), 0);
});

test("the gate opens for work done in Antigravity's app and in the terminal, each with a store of its own, also while it is still open", () => {
  const at = (ms) => new Date(ms), now = Math.floor(Date.now() / 1000) * 1000;
  for (const [where, file] of [["antigravity", "conversation_summaries.db"], ["antigravity-cli", "conversation_summaries.db"], ["antigravity-cli", "conversation_summaries.db-wal"]]) {
    const home = mkdtempSync(join(tmpdir(), "agy-store-"));
    for (const d of ["antigravity", "antigravity-cli"]) {
      mkdirSync(join(home, ".gemini", d, "conversations"), { recursive: true });
      for (const f of ["conversation_summaries.db", "conversation_summaries.db-wal"]) { writeFileSync(join(home, ".gemini", d, f), "x"); utimesSync(join(home, ".gemini", d, f), at(now - 9e6), at(now - 9e6)); }
      utimesSync(join(home, ".gemini", d, "conversations"), at(now - 9e6), at(now - 9e6));
    }
    utimesSync(join(home, ".gemini", where, file), at(now), at(now));
    assert.equal(agyActivityMs({ HOME: home, USERPROFILE: home }), now, `${where}/${file}`);
  }
});

test("continue offers Antigravity's own UI for interactive pickup; headless still needs agent mode", async () => {
  const { createGateway } = await import("../src/index.js");
  const { continuationTargets } = await import("../src/continue.js");
  const { interactiveCommand } = await import("../src/interactive.js");
  const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, config: { targets: { "agy-fast": { adapter: "agy", provider: "google-subscription", bin: process.execPath, model: "gemini-4-hydrogen-low" } } } });
  try {
    assert.deepEqual(continuationTargets(gw, "claude", { interactive: true }), ["agy-fast"]);
    assert.deepEqual(continuationTargets(gw, "claude"), [], "headless agent mode on agy needs driver acp + allowEdits");
    assert.deepEqual(continuationTargets(gw, "agy", { interactive: true }), [], "never back to the tool the session came from");
    const cmd = interactiveCommand(gw, "agy-fast", "Read .clibaton/handoff.md first");
    assert.equal(cmd.name, "Antigravity");
    assert.deepEqual(cmd.args.slice(-4), ["--model", "gemini-4-hydrogen-low", "-i", "Read .clibaton/handoff.md first"]);
  } finally { await gw.close(); }
});

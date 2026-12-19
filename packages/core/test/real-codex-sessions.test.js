// Handoffs from real Codex sessions (found for real, D-157): a log with a damaged stretch, and an
// answer that links to an article about usage limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Session } from "../src/sessions.js";
import { buildSkeleton } from "../src/handoff.js";
import { fromCodexRollout } from "../src/spec.js";

const line = (o) => JSON.stringify(o);
const meta = line({ timestamp: "2026-12-16T15:28:58Z", type: "session_meta", payload: { id: "t1", cwd: "C:\\proj", timestamp: "2026-12-16T15:28:58Z" } });
const msg = (role, text, ts) => line({ timestamp: ts, type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } });

test("a Codex log with a damaged stretch (NUL bytes from a crash mid-write) still imports, and says what it read past", () => {
  const log = [
    meta,
    msg("user", "Make the importer faster.", "2026-12-16T15:29:00Z"),
    "\u0000".repeat(4000) + msg("assistant", "Profiled it; the parser is the hot spot.", "2026-12-16T15:30:00Z"),
    "{\"timestamp\":\"2026-12-16T15:30:30Z\",\"type\":\"response_item\",\"payl",
    msg("user", "Now cache the results.", "2026-12-16T15:31:00Z"),
    msg("assistant", "Added a cache keyed on the file hash.", "2026-12-16T15:32:00Z")
  ].join("\n");
  const records = fromCodexRollout(log);
  const turns = records.filter((r) => r.type === "turn").map((r) => r.text);
  assert.deepEqual(turns, ["Make the importer faster.", "Profiled it; the parser is the hot spot.", "Now cache the results.", "Added a cache keyed on the file hash."], "the line behind the NUL bytes is recovered");
  assert.deepEqual(records.damagedLines, [4], "the line that can't be read is counted, not fatal");
});

test("a link about usage limits in the agent's answer is not the agent hitting one", () => {
  const s = new Session("t");
  for (const [role, text] of [
    ["user", "Can it start up again as soon as the usage resets?"],
    ["assistant", "Yes: a local loop can watch for the reset and run `codex resume`. See ([Usage limit best practices](https://support.example.com/articles/usage-limit-best-practices))."]
  ]) s.apply({ type: "turn", role, text, ...(role === "assistant" ? { target: "codex" } : {}) });
  assert.equal(buildSkeleton(s).stopped ?? null, null);
  const walled = new Session("w");
  for (const [role, text] of [["user", "Fix the parser."], ["assistant", "You've hit your usage limit."]]) walled.apply({ type: "turn", role, text, ...(role === "assistant" ? { target: "codex" } : {}) });
  assert.match(buildSkeleton(walled).stopped ?? "", /usage limit/, "a real limit message still counts");
});

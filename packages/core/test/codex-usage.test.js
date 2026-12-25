import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexSessionTotal, codexTurnUsage } from "../src/adapters/codex-usage.js";

const ID = "01a2ab57-8a0c-74d3-af19-9b1e03769d3b";
const line = (i, c, o) => JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: i, cached_input_tokens: c, output_tokens: o } } } });

test("a resumed Codex turn counts only what that turn used, not the whole session again (D-237)", async () => {
  const home = mkdtempSync(join(tmpdir(), "codex-usage-")), day = join(home, "sessions", "2026", "12", "24");
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, `rollout-2026-12-24T22-08-40-${ID}.jsonl`), `${line(100, 50, 5)}\n${line(450927, 426029, 2270)}\n{"type":"other"}\n`);
  // A stand-in Codex that reports the running total, as the real one does.
  const bin = join(home, "codex.mjs");
  writeFileSync(bin, `process.stdin.resume(); process.stdin.on("end", () => { for (const e of [{ type: "thread.started", thread_id: "${ID}" }, { type: "item.completed", item: { type: "agent_message", text: "ok" } }, { type: "turn.completed", usage: { input_tokens: 865081, cached_input_tokens: 830433, output_tokens: 4793 } }]) console.log(JSON.stringify(e)); });\n`);
  const adapter = (await import("../src/adapters/codex.js")).default ?? (await import("../src/adapters/codex.js")).codex;
  const { runProcess } = await import("../src/process.js");
  const env = { ...process.env, CODEX_HOME: home, CODEX_API_KEY: "" };
  const ctx = { env, now: Date.now, workDir: home, tmpDir: async () => mkdtempSync(join(tmpdir(), "codex-usage-t-")), spawn: (o) => runProcess({ ...o, bin: process.execPath, args: [bin, ...o.args], env }) };
  const req = (native) => ({ prompt: "go", mode: "agent", cwd: home, target: { bin, model: "gpt-6.1-sol" }, native });
  const resumed = await adapter.invoke(req({ resumeId: ID }), ctx);
  assert.deepEqual(resumed.usage, { input: Math.round(414154 - 0.9 * 404404), output: 2523 });
  const fresh = await adapter.invoke(req({ newId: true }), ctx);
  assert.deepEqual(fresh.usage, { input: Math.round(865081 - 0.9 * 830433), output: 4793 }, "a new session counts in full");
});

test("without the session's log, or with a report for the turn alone, the report stands", () => {
  assert.equal(codexSessionTotal("no-such-id", { CODEX_HOME: mkdtempSync(join(tmpdir(), "codex-usage-")) }), null);
  const u = { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 };
  assert.equal(codexTurnUsage(u, null), u);
  assert.equal(codexTurnUsage(u, { input_tokens: 500, cached_input_tokens: 0, output_tokens: 9 }), u);
});

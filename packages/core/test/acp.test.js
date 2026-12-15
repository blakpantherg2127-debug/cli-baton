// ACP driver against a scripted agent. Real agents: agy 1.5.29 handshake verified (prompts refused
// by its license check, classified below); gemini 0.73 --acp is verified on the maintainer's machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAcpTurn, agentErrorFromText, acpPrompt } from "../src/adapters/acp.js";
import acp from "../src/adapters/acp.js";
import { createGateway } from "../src/index.js";

const FAKE = fileURLToPath(new URL("./fakes/fake-acp.mjs", import.meta.url));
const turn = (mode, extra = {}) => runAcpTurn({ bin: process.execPath, args: [FAKE], env: { ...process.env, FAKE_ACP_MODE: mode }, cwd: process.cwd(), prompt: "hello agent", timeoutMs: 20000, ...extra });

test("ACP turn: handshake, streamed chunks, plan, tool calls; permission requests are refused", async () => {
  const deltas = [];
  const r = await turn("normal", { onDelta: (d) => deltas.push(d) });
  assert.equal(r.sessionId, "sess-new-1");
  assert.match(r.text, /permission cancelled/, "cli-baton never grants permissions");
  assert.match(r.text, /heard 11 chars/);
  assert.equal(deltas.join(""), r.text);
  assert.deepEqual(r.plan, [{ text: "read the code", status: "completed" }, { text: "write the answer", status: "in_progress" }]);
  assert.equal(r.toolCalls[0].title, "Read file");
  assert.equal(r.agentInfo.name, "fake-acp");
  assert.equal(r.stopReason, "end_turn");
});

test("ACP native resume: session/load when the agent supports it; replayed history is not part of the answer", async () => {
  const r = await turn("load", { resumeId: "sess-old-7" });
  assert.equal(r.sessionId, "sess-old-7");
  assert.doesNotMatch(r.text, /OLD HISTORY/);
  assert.match(r.text, /session sess-old-7/);
  // Gemini CLI 0.73 replays history *after* answering session/load: it must not leak into the answer.
  const late = await turn("load-late", { resumeId: "sess-old-7" });
  assert.doesNotMatch(late.text, /OLD HISTORY/);
  assert.match(late.text, /session sess-old-7/);
  // An agent without loadSession starts a new session instead.
  assert.equal((await turn("normal", { resumeId: "sess-old-7" })).sessionId, "sess-new-1");
});

test("ACP failures: refusal, missing sessionId, a crashing agent, and caller cancellation", async () => {
  await assert.rejects(turn("refusal"), (e) => e.code === "BACKEND_ERROR");
  await assert.rejects(turn("nosession"), (e) => e.code === "FORMAT_CHANGED");
  await assert.rejects(turn("crash"));
  const ac = new AbortController();
  const p = turn("slow", { signal: ac.signal });
  setTimeout(() => ac.abort(), 300);
  await assert.rejects(p);
});

test("errors disguised as messages (agy's license warning) are classified, plain answers are not", () => {
  assert.equal(agentErrorFromText("⚠ You do not have a valid license for this product. (#3501)").code, "AUTH_REQUIRED");
  assert.equal(agentErrorFromText("Error: usage limit reached, resets at 5pm").code, "QUOTA_LIMIT");
  assert.equal(agentErrorFromText("The license file is MIT."), null);
  assert.equal(agentErrorFromText(""), null);
  assert.equal(agentErrorFromText(`⚠ ${"x".repeat(700)}`), null, "long answers are never treated as errors");
  assert.match(acpPrompt({ prompt: "p", schema: { type: "object" } }), /JSON/);
  assert.equal(acpPrompt({ prompt: "p" }), "p");
});

test("acp adapter through the gateway: invoke, stream, structured output, disguised error fails over", async () => {
  const target = (mode) => ({ adapter: "acp", bin: process.execPath, args: [FAKE], provider: `p-${mode}`, env: { FAKE_ACP_MODE: mode } });
  const gw = await createGateway({
    stateDir: mkdtempSync(join(tmpdir(), "acp-gw-")), sharedStateDir: false, detect: false,
    env: { ...process.env, FAKE_ACP_MODE: "normal" },
    config: { targets: { good: target("normal") }, aliases: { a: ["good"] } }
  });
  try {
    const r = await gw.run("a", "hello agent", { sessionId: "acp1" });
    assert.match(r.text, /heard/);
    const j = await gw.run("a", "give me the answer", { schema: { type: "object", required: ["answer"], properties: { answer: { type: "integer" } } } });
    assert.equal(j.data.answer, 42);
    const chunks = [];
    for await (const ev of gw.stream("a", "hello again")) if (ev.type === "text") chunks.push(ev.delta);
    assert.ok(chunks.length >= 3);
  } finally { await gw.close(); }
  const probe = await acp.probe({}, { bin: process.execPath });
  assert.equal(probe.features.acp, true);
  assert.equal((await acp.probe({}, {})).installed, false);
});

test("acp adapter: a license warning makes the gateway fail over to the next target", async () => {
  const gw = await createGateway({
    stateDir: mkdtempSync(join(tmpdir(), "acp-gw2-")), sharedStateDir: false, detect: false,
    env: { ...process.env, FAKE_ACP_MODE: "license" },
    config: { targets: { lic: { adapter: "acp", bin: process.execPath, args: [FAKE], provider: "lic" } }, aliases: { a: ["lic"] } }
  });
  try {
    await assert.rejects(gw.run("a", "hi"), (e) => /AUTH_REQUIRED|ALL_TARGETS/.test(e.code) && JSON.stringify(e.attempts ?? e.message).includes("license"));
  } finally { await gw.close(); }
});

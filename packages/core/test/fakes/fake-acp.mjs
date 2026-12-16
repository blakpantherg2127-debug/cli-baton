#!/usr/bin/env node
// A scripted ACP agent (JSON-RPC 2.0 over stdio, newline-delimited) for CI. Real agents (agy acp,
// gemini --acp) are verified on the maintainer's machine; this covers the paths they can't trigger
// on demand. FAKE_ACP_MODE: normal | load | license | refusal | nosession | slow | crash
import { createInterface } from "node:readline";

const mode = process.env.FAKE_ACP_MODE ?? "normal";
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
let nextId = 1000;
const pending = new Map();
const ask = (method, params) => new Promise((resolve) => { const id = nextId++; pending.set(id, resolve); send({ id, method, params }); });
let cancelled = null;
let currentMode = "default";
const MODES = [{ id: "default", name: "Default" }, { id: "accept-edits", name: "Accept edits" }];

async function handle(msg) {
  if (msg.method === undefined && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? msg.error); pending.delete(msg.id); return; }
  const { id, method, params } = msg;
  if (method === "initialize") {
    if (mode === "crash") process.exit(3);
    return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: mode === "load" || mode === "load-late" }, agentInfo: { name: "fake-acp", version: "0.0.1" } } });
  }
  if (method === "session/new") return send({ id, result: mode === "nosession" ? {} : { sessionId: "sess-new-1", modes: { currentModeId: currentMode, availableModes: MODES } } });
  if (method === "session/load") {
    // Agents replay the old conversation as updates. Most do it before answering; Gemini CLI 0.73
    // answers first and replays afterwards (mode "load-late"), seen for real.
    const replay = () => { update(params.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "old question" } }); update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OLD HISTORY " } }); };
    if (mode === "load-late") { send({ id, result: null }); setTimeout(replay, 60); return; }
    replay();
    return send({ id, result: null });
  }
  if (method === "session/list") {
    return send({ id, result: { sessions: [
      { sessionId: "old-1", cwd: params.cwd, title: "older", updatedAt: "2026-12-01T10:00:00Z" },
      { sessionId: "new-2", cwd: params.cwd, title: "newest here", updatedAt: "2026-12-16T09:00:00Z" },
      { sessionId: "else-3", cwd: "/somewhere/else", title: "other folder", updatedAt: "2026-12-17T00:00:00Z" }
    ] } });
  }
  if (method === "session/set_mode") { currentMode = params.modeId; return send({ id, result: {} }); }
  if (method === "session/cancel") { cancelled?.(); return; }
  if (method === "session/prompt") {
    const sid = params.sessionId;
    const said = params.prompt.map((p) => p.text).join("");
    if (mode === "load-late") await new Promise((r) => setTimeout(r, 250)); // model time: the late replay lands mid-turn
    if (mode === "license") {
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ You do not have a valid license for this product. (#3501)" } });
      return send({ id, result: { stopReason: "end_turn" } });
    }
    if (mode === "refusal") return send({ id, result: { stopReason: "refusal" } });
    if (mode === "slow") {
      await new Promise((r) => { cancelled = r; });
      return send({ id, result: { stopReason: "cancelled" } });
    }
    update(sid, { sessionUpdate: "plan", entries: [{ content: "read the code", status: "completed" }, { content: "write the answer", status: "in_progress" }] });
    update(sid, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read file", kind: "read", status: "pending" });
    const perm = await ask("session/request_permission", { sessionId: sid, toolCall: { toolCallId: "t1" }, options: [{ optionId: "allow", kind: "allow_once", name: "Allow" }] });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `session ${sid}; mode ${currentMode}; ` } });
    update(sid, { sessionUpdate: "agent_message_chunk", content: [{ type: "text", text: `permission ${perm?.outcome?.outcome}; ` }] });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: /JSON/.test(said) ? "{\"answer\":42}" : `heard ${said.length} chars` } });
    return send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 120, outputTokens: 7, cachedReadTokens: 30 } } });
  }
  if (id !== undefined) send({ id, error: { code: -32601, message: `unknown method ${method}` } });
}

createInterface({ input: process.stdin }).on("line", (line) => { if (line.trim()) handle(JSON.parse(line)); });

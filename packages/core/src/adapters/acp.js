// Agent Client Protocol (ACP) driver: one adapter for any ACP agent over stdio JSON-RPC 2.0
// (agy `acp`, Gemini CLI `--experimental-acp`, Claude Code / Codex through Zed's ACP adapters, …).
// Flow per turn: initialize → session/load (native resume, when supported) or session/new →
// session/prompt, collecting `session/update` notifications (message chunks, plan, tool calls).
// Permission requests are refused (outcome "cancelled") unless the caller passed allowEdits, and
// then only for file edits. A session mode and model are set only when an adapter asks for them (agy
// in agent mode with allowEdits: its auto mode, or "accept-edits").
import { defineAdapter } from "../adapter.js";
import { GatewayError, classifyText } from "../errors.js";
import { RpcClient } from "../rpc.js";
import { estimateTokens } from "../tokens.js";
import { schemaInstructions } from "../prompt.js";

export const ACP_PROTOCOL_VERSION = 1;

function textOf(content) {
  if (!content) return "";
  if (Array.isArray(content)) return content.map(textOf).join("");
  return content.type === "text" ? String(content.text ?? "") : "";
}

/**
 * Runs one ACP turn. Returns { text, sessionId, plan, toolCalls, stopReason, model, agentInfo }.
 * onDelta receives text chunks as they arrive. `modeId` is a session mode, or several in the order to
 * take them: the first the agent offers. `modelId` is set when the agent lists it; otherwise the agent
 * keeps its own.
 */
export async function runAcpTurn({ bin, args = [], env, cwd, prompt, resumeId, signal, timeoutMs = 300000, onDelta, allowEdits = false, fullAccess = false, modeId, modelId }) {
  let text = "", plan = null, lastUpdate = 0, modes = null, models = null;
  const toolCalls = [];
  const rpc = new RpcClient({
    bin, args, env, cwd, jsonrpc: true, label: "acp agent",
    onNotification: (method, params) => {
      if (method !== "session/update") return;
      lastUpdate = Date.now();
      const u = params?.update ?? {};
      const kind = u.sessionUpdate ?? u.session_update;
      if (kind === "agent_message_chunk") { const t = textOf(u.content); if (t) { text += t; onDelta?.(t); } }
      else if (kind === "plan" && Array.isArray(u.entries)) plan = u.entries.map((e) => ({ text: e.content ?? "", status: e.status ?? "pending" }));
      else if (kind === "tool_call") toolCalls.push({ id: u.toolCallId, title: u.title, kind: u.kind, status: u.status });
      else if (kind === "tool_call_update") { const t = toolCalls.find((c) => c.id === u.toolCallId); if (t && u.status) t.status = u.status; }
    },
    // Permission requests: refuse. Other client methods (fs, terminal) were not advertised.
    onRequest: (method, params) => (method === "session/request_permission" ? permissionAnswer(params, allowEdits, fullAccess) : Promise.reject(new Error(`cli-baton does not provide ${method}`)))
  });
  const onAbort = () => { if (sessionId) rpc.notify("session/cancel", { sessionId }); };
  let sessionId = null;
  try {
    const init = await rpc.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, { timeoutMs: 30000, signal });
    const caps = init?.agentCapabilities ?? {};
    if (resumeId && (caps.loadSession || caps.load_session)) {
      const l = await rpc.request("session/load", { sessionId: resumeId, cwd, mcpServers: [] }, { timeoutMs: 60000, signal });
      modes = l?.modes ?? null; models = l?.models ?? null;
      sessionId = resumeId;
      // load replays the old conversation as updates, and some agents (Gemini CLI 0.73, seen for
      // real) send that replay after answering. Wait until the replay goes quiet, then start clean:
      // only this turn's output counts.
      await settle(() => lastUpdate, { quietMs: 300, maxMs: 5000, signal });
      text = ""; plan = null; toolCalls.length = 0;
    } else {
      const s = await rpc.request("session/new", { cwd, mcpServers: [] }, { timeoutMs: 60000, signal });
      sessionId = s?.sessionId;
      modes = s?.modes ?? null; models = s?.models ?? null;
      if (!sessionId) throw new GatewayError("ACP agent did not return a sessionId from session/new", { code: "FORMAT_CHANGED" });
    }
    // A caller-chosen session mode (agy: "auto", else "accept-edits"), set only when the agent offers it.
    if (modeId) {
      const wanted = [modeId].flat(), mode = wanted.find((id) => (modes?.availableModes ?? []).some((m) => m.id === id));
      if (!mode) throw new GatewayError(`the ACP agent has no ${wanted.map((id) => `"${id}"`).join(" or ")} mode`, { code: "FORMAT_CHANGED" });
      if (modes.currentModeId !== mode) await rpc.request("session/set_mode", { sessionId, modeId: mode }, { timeoutMs: 30000, signal });
    }
    // For this session only: agy's own choice of model stays as the person left it (checked for real).
    let model = models?.currentModelId ?? null;
    if (modelId && model !== modelId && (models?.availableModels ?? []).some((m) => m.modelId === modelId)) {
      await rpc.request("session/set_model", { sessionId, modelId }, { timeoutMs: 30000, signal });
      model = modelId;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    const res = await rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] }, { timeoutMs, signal });
    const stopReason = res?.stopReason ?? res?.stop_reason ?? null;
    if (stopReason === "refusal") throw new GatewayError("the ACP agent refused the prompt", { code: "BACKEND_ERROR" });
    if (stopReason === "cancelled" && signal?.aborted) throw new GatewayError("cancelled by the caller", { code: "CANCELLED" });
    const u = res?.usage;
    const usage = u && Number.isFinite(u.inputTokens) ? { input: u.inputTokens + (u.cachedReadTokens ?? 0), output: u.outputTokens ?? 0 } : null;
    return { text, sessionId, plan, toolCalls, stopReason, usage, model, agentInfo: init?.agentInfo ?? null };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await rpc.close();
  }
}

/**
 * Permission requests are refused, except file edits when the caller opted in with allowEdits:
 * then the agent's own "allow once" option is chosen for edit-kind tool calls only. Commands,
 * fetches and everything else stay refused, unless the turn has full access (D-149): then every
 * request of an editing turn is allowed once.
 */
export function permissionAnswer(params, allowEdits, fullAccess = false) {
  if (allowEdits && (fullAccess || params?.toolCall?.kind === "edit")) {
    const once = (params.options ?? []).find((o) => o.kind === "allow_once");
    if (once) return { outcome: { outcome: "selected", optionId: once.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

async function settle(last, { quietMs, maxMs, signal }) {
  const start = Date.now();
  await new Promise((r) => setTimeout(r, quietMs));
  while (!signal?.aborted && Date.now() - start < maxMs && Date.now() - last() < quietMs) await new Promise((r) => setTimeout(r, 50));
}

/**
 * Some agents report account problems as an ordinary message ("⚠ You do not have a valid license
 * … (#3501)") with a normal stop reason. Treat a short warning message that matches an auth or
 * quota pattern as the error it is, so the gateway fails over instead of recording it as an answer.
 * At a limit in the middle of its work, agy's warning comes after what it had said so far: only its own
 * words ("⚠ Individual quota reached. …") at the very end count then, never a warning in an answer.
 */
export function agentErrorFromText(text) {
  const all = String(text ?? "").trim(), t = /⚠\s*Individual quota reached\b[^⚠]{0,400}$/.exec(all)?.[0] ?? all;
  if (!t || t.length > 600 || !/^(⚠|❌|Error:|ERROR:)/.test(t)) return null;
  const c = classifyText(t);
  if (c.cls === "auth" || c.cls === "quota") return new GatewayError(`the agent reported: ${t}`, { code: c.code });
  return null;
}

/**
 * The turn's answer text. In agent mode an agent may finish its work (edits, reads) and end the turn
 * without a closing message (agy 1.5.32, seen for real in HandoffBench). That is a completed turn,
 * not an empty one: the result says what it did. Plain prompts still need a message.
 */
export function acpTurnText(r, req) {
  const text = String(r.text ?? "").trim();
  if (text || req.mode !== "agent" || r.stopReason !== "end_turn" || !r.toolCalls?.length) return text;
  const done = r.toolCalls.filter((t) => t.status !== "failed").map((t) => t.title || t.kind || "tool call");
  return `(The agent finished the turn without a message. Tool calls: ${done.slice(0, 20).join("; ")}${done.length > 20 ? `; … ${done.length - 20} more` : ""}.)`;
}

function toResult(r, req, prompt) {
  const text = acpTurnText(r, req);
  if (!text) throw new GatewayError(`ACP agent returned no message (stopReason=${r.stopReason ?? "unknown"})`, { code: "EMPTY_OUTPUT" });
  const disguised = agentErrorFromText(text);
  if (disguised) throw disguised;
  return { text, usage: r.usage ?? { input: estimateTokens(prompt), output: estimateTokens(text) }, nativeId: r.sessionId, model: req.target.model ?? r.agentInfo?.name ?? null, todos: r.plan, driver: "acp" };
}

/** Builds the prompt for an ACP turn: the schema contract goes in the text (ACP has no schema field). */
export function acpPrompt(req) {
  return req.schema ? `${req.prompt}\n\n${schemaInstructions(req.schema)}` : req.prompt;
}

export default defineAdapter({
  id: "acp",
  kind: "cli",
  capabilities(target) {
    return { contextWindow: target.contextWindow ?? 200000, maxOutput: 32000, structuredOutput: "prompt", nativeResume: true, streaming: true, agentMode: true, tokenFamily: target.tokenFamily ?? "generic", cost: { billing: "subscription" }, quotaScope: "provider" };
  },
  async probe(ctx, target = {}) {
    if (!target.bin) return { tool: "acp", installed: false, reason: "set `bin` (and `args`, e.g. [\"acp\"] or [\"--experimental-acp\"]) on an acp target" };
    return { tool: "acp", installed: true, bin: target.bin, version: null, drivers: [{ id: "acp", available: true, reason: "Agent Client Protocol over stdio" }], selected: "acp", features: { nativeResume: true, structuredOutput: false, streaming: true, quotaSignal: null, agentMode: true, acp: true } };
  },
  async invoke(req, ctx) {
    if (!req.target.bin) throw new GatewayError(`acp target ${req.target.id} has no bin`, { code: "CONFIG_INVALID" });
    const prompt = acpPrompt(req);
    const r = await runAcpTurn({ bin: req.target.bin, args: req.target.args ?? [], env: ctx.env, cwd: req.mode === "agent" ? req.cwd : ctx.workDir, prompt, resumeId: req.native?.resumeId, signal: ctx.signal, timeoutMs: ctx.timeoutMs, allowEdits: req.allowEdits === true, fullAccess: req.fullAccess === true });
    return toResult(r, req, prompt);
  },
  async *stream(req, ctx) {
    const prompt = acpPrompt(req);
    const queue = [];
    let wake = null, done = false, result, failure;
    runAcpTurn({ bin: req.target.bin, args: req.target.args ?? [], env: ctx.env, cwd: req.mode === "agent" ? req.cwd : ctx.workDir, prompt, resumeId: req.native?.resumeId, signal: ctx.signal, timeoutMs: ctx.timeoutMs, allowEdits: req.allowEdits === true, fullAccess: req.fullAccess === true, onDelta: (d) => { queue.push(d); wake?.(); } })
      .then((r) => { result = toResult(r, req, prompt); done = true; wake?.(); }, (e) => { failure = e; done = true; wake?.(); });
    for (;;) {
      while (queue.length) yield { type: "text", delta: queue.shift() };
      if (done) break;
      await new Promise((r) => (wake = r));
      wake = null;
    }
    if (failure) throw failure;
    yield { type: "result", result };
  }
});

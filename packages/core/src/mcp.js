// MCP server over stdio (newline-delimited JSON-RPC 2.0), so Claude Code, Codex, Gemini CLI or any
// MCP host can delegate to another model or continue a session elsewhere through cli-baton.
// Zero dependencies (see D-42). Read-only by default: agent mode needs --allow-agent, and the
// called CLI keeps its own permission settings.
import { createGateway } from "./gateway.js";
import { GatewayError } from "./errors.js";
import { PICKED_UP } from "./locate.js";
import { redactDeep } from "./redact.js";
import { VERSION } from "./version.js";

export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "cli-baton", title: "cli-baton", version: VERSION };

const INSTRUCTIONS = "cli-baton runs prompts on the user's own AI CLIs and APIs (claude, codex, agy, gemini, …) with quota-aware failover and portable sessions. Use baton_status or baton_quota to see what is available, baton_run to ask another model, baton_handoff to continue a session on a different backend, baton_history for any exact earlier turn of a session, baton_events for what relays did since your last look, and baton_pickup to pick up where Claude Code or Codex left off in this folder. Sessions keep their context across backends.";

export function toolDefinitions({ allowAgent = false } = {}) {
  const runProps = {
    model: { type: "string", description: "An alias (best, fast, cheap, code, long-context) or a pinned target \"@<target-id>\" from baton_status." },
    prompt: { type: "string", description: "The prompt to send." },
    sessionId: { type: "string", description: "Optional portable session id: context is kept across calls and across backends." },
    schema: { type: "object", description: "Optional JSON Schema; the answer is validated and returned as structured data." },
    timeoutMs: { type: "integer", minimum: 1000, description: "Optional timeout per backend attempt." }
  };
  if (allowAgent) {
    runProps.mode = { type: "string", enum: ["completion", "agent"], description: "agent: the CLI works in cwd with its own tools and permissions." };
    runProps.cwd = { type: "string", description: "Working directory for agent mode." };
  }
  return [
    {
      name: "baton_run",
      title: "Run a prompt on another model",
      description: "Run a prompt through cli-baton on the user's own CLIs/APIs, with failover across the alias's targets and quota-aware cooldowns. Returns the answer, the target that answered and every attempt.",
      inputSchema: { type: "object", properties: runProps, required: ["model", "prompt"], additionalProperties: false },
      annotations: { readOnlyHint: !allowAgent, openWorldHint: true }
    },
    {
      name: "baton_handoff",
      title: "Continue a session on another backend",
      description: "Continue an existing cli-baton session on a different target. With a prompt, runs it there (the session is rehydrated with a structured handoff). Without a prompt, returns the handoff that target would receive.",
      inputSchema: { type: "object", properties: { sessionId: { type: "string" }, to: { type: "string", description: "Target id or alias to continue on." }, prompt: { type: "string" }, timeoutMs: { type: "integer", minimum: 1000 } }, required: ["sessionId"], additionalProperties: false },
      annotations: { readOnlyHint: !allowAgent, openWorldHint: true }
    },
    {
      name: "baton_pickup",
      title: "Pick up where another agent left off",
      description: "Finds the newest session an agent (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode or Pi) had in a folder (default: this server's working directory), imports it into cli-baton, and returns its handoff: the goal, decisions, corrections, files changed, workspace state and recent turns. Read it and continue the work yourself. Use when the user says something like \"continue where Claude left off\".",
      inputSchema: { type: "object", properties: { from: { type: "string", enum: Object.keys(PICKED_UP), description: "Which agent's session to pick up; default: the most recent one." }, cwd: { type: "string", description: "The project folder; default: the server's working directory." }, fresh: { type: "boolean", description: "Re-read the agent's log even if it was imported before." } }, additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    {
      name: "baton_history",
      title: "Exact earlier turns of a session",
      description: "Every exact turn of a session, also what a handoff left out: with no turn, the user's prompts numbered by turn; `turn` for one turn in full; `from` and `to` for a range; `grep` for the turns containing a text. `session` is \"latest\" (this folder), a cli-baton session id, or a Claude Code / Codex session id or its start.",
      inputSchema: { type: "object", properties: { session: { type: "string" }, turn: { type: "integer", minimum: 1 }, from: { type: "integer", minimum: 1 }, to: { type: "integer", minimum: 1 }, grep: { type: "string" }, cwd: { type: "string", description: "The project folder for \"latest\"; default: the server's working directory." } }, required: ["session"], additionalProperties: false },
      annotations: { readOnlyHint: true }
    },
    {
      name: "baton_sessions",
      title: "List, read, annotate or export sessions",
      description: "action=list | get | note | export. note pins a fact that every future handoff carries verbatim. export returns a cli-baton/session/1 file.",
      inputSchema: { type: "object", properties: { action: { type: "string", enum: ["list", "get", "note", "export"] }, sessionId: { type: "string" }, kind: { type: "string", enum: ["goal", "decision", "fact", "done", "open", "next", "file"] }, text: { type: "string" } }, required: ["action"], additionalProperties: false },
      annotations: { readOnlyHint: false, idempotentHint: false }
    },
    {
      name: "baton_status",
      title: "Backends and aliases",
      description: "Every target's state (ready, cooling until …, unavailable, over budget) and which aliases can answer now.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true }
    },
    {
      name: "baton_quota",
      title: "Quota per subscription",
      description: "Usage, next reset and the blocking window per provider, from official signals (Codex is read live; Claude reports during calls).",
      inputSchema: { type: "object", properties: { refresh: { type: "boolean", description: "Read live where an official account read exists (default true)." } }, additionalProperties: false },
      annotations: { readOnlyHint: true }
    },
    {
      name: "baton_events",
      title: "What relays did since a cursor",
      description: "Relay events, oldest first: relay-started, turn-finished (agent, tests, tokens, API-price cost), agent-switched, needs-you (limit, interrupted, stuck, done-not-merged, …) and done (verified or not). Pass the cursor from the last answer as `since` to get only what is new.",
      inputSchema: { type: "object", properties: { since: { type: "string", description: "The cursor from the previous answer; leave out for the latest events." }, limit: { type: "integer", minimum: 1, maximum: 500, description: "At most this many events (default 50)." } }, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false }
    }
  ];
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

function summarizeRun(r) {
  return {
    text: r.text,
    data: r.data ?? null,
    target: r.target,
    model: r.model,
    sessionId: r.sessionId ?? null,
    handoff: r.handoff ?? null,
    attempts: r.attempts.map((a) => ({ target: a.target, outcome: a.outcome, code: a.code ?? null, until: iso(a.until), reason: a.reason ?? null })),
    latencyMs: r.latencyMs
  };
}

function errorResult(e) {
  const g = e instanceof GatewayError ? e : new GatewayError(String(e?.message ?? e), { code: "INTERNAL" });
  const lines = [`${g.code ?? "ERROR"}: ${g.message}`];
  if (g.hint) lines.push(`hint: ${g.hint}`);
  if (g.retryAt) lines.push(`retry at: ${iso(g.retryAt)}`);
  for (const a of g.attempts ?? []) lines.push(`- ${a.target}: ${a.outcome} ${a.code ?? a.state ?? ""} ${a.reason ? `(${String(a.reason).slice(0, 160)})` : ""}`.trim());
  return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: { error: { code: g.code, class: g.cls, message: g.message, hint: g.hint, retryAt: iso(g.retryAt) } }, isError: true };
}

const ok = (structured, text) => ({ content: [{ type: "text", text: text ?? JSON.stringify(structured, null, 1) }], structuredContent: structured });

/** Handles one tools/call against a gateway. Exported for tests. */
export async function callTool(gw, name, args = {}, { allowAgent = false, signal } = {}) {
  try {
    switch (name) {
      case "baton_run": {
        if (typeof args.model !== "string" || typeof args.prompt !== "string") throw new GatewayError("baton_run needs model and prompt", { code: "INVALID_REQUEST" });
        if (args.mode === "agent" && !allowAgent) throw new GatewayError("agent mode over MCP is disabled; start the server with `cli-baton mcp --allow-agent`", { code: "INVALID_REQUEST" });
        const r = await gw.run(args.model, args.prompt, { sessionId: args.sessionId, schema: args.schema, timeoutMs: args.timeoutMs, mode: args.mode, cwd: args.cwd, signal });
        const s = summarizeRun(r);
        return ok(s, `${r.text}\n\n— answered by ${r.target}${r.handoff ? ` (continued from ${r.handoff.from})` : ""}${r.attempts.length > 1 ? `; tried ${r.attempts.map((a) => `${a.target}:${a.outcome}`).join(", ")}` : ""}`);
      }
      case "baton_handoff": {
        if (!args.sessionId) throw new GatewayError("baton_handoff needs sessionId", { code: "INVALID_REQUEST" });
        if (!gw.sessions.get(args.sessionId)) throw new GatewayError(`no session ${args.sessionId}`, { code: "INVALID_REQUEST", hint: "Start one with baton_run and a sessionId, or list them with baton_sessions." });
        if (!args.prompt) {
          const h = await gw.sessions.handoff(args.sessionId);
          return ok({ sessionId: args.sessionId, sections: h.sections, text: h.text }, h.text);
        }
        if (!args.to) throw new GatewayError("baton_handoff with a prompt needs `to` (a target id or alias)", { code: "INVALID_REQUEST" });
        const model = gw.config.aliases[args.to] ? args.to : args.to.startsWith("@") ? args.to : `@${args.to}`;
        const r = await gw.run(model, args.prompt, { sessionId: args.sessionId, timeoutMs: args.timeoutMs, signal });
        return ok(summarizeRun(r), `${r.text}\n\n— continued on ${r.target}${r.handoff ? ` (handoff from ${r.handoff.from}, ${r.handoff.tokens} tokens of context)` : " (native resume)"}`);
      }
      case "baton_pickup": {
        const { pickUp } = await import("./continue.js");
        const p = await pickUp(gw, { cwd: args.cwd ?? gw.cwd ?? process.cwd(), from: args.from, fresh: args.fresh === true, env: gw.env });
        const h = await gw.sessions.handoff(p.id);
        const text = `${p.message}\n\n${h.text}\n\nContinue the work from here. cli-baton session: ${p.id}.`;
        return ok({ sessionId: p.id, from: p.source.tool, nativeId: p.source.id, turns: p.session.turns.length, sections: h.sections, text: h.text }, text);
      }
      case "baton_history": {
        const { resolveHistory, selectTurns, renderHistory, historyJson } = await import("./history.js");
        if (typeof args.session !== "string" || !args.session) throw new GatewayError("baton_history needs session", { code: "INVALID_REQUEST" });
        const h = await resolveHistory(gw, args.session, { cwd: args.cwd ?? gw.cwd ?? process.cwd(), env: gw.env });
        const sel = selectTurns(h.turns, { n: args.turn, from: args.from, to: args.to, grep: args.grep });
        return ok(redactDeep(historyJson(h, sel), gw.redact), gw.redact(renderHistory(h, sel)));
      }
      case "baton_sessions": {
        const a = args.action;
        // What each was for, newest first (D-216): an agent showing them to its user needs more than ids.
        if (a === "list") { const { sessionSummaries } = await import("./continue.js"); return ok({ sessions: sessionSummaries(gw, { limit: 50 }) }); }
        if (!args.sessionId) throw new GatewayError(`baton_sessions ${a} needs sessionId`, { code: "INVALID_REQUEST" });
        if (a === "get") { const s = gw.sessions.get(args.sessionId); if (!s) throw new GatewayError(`no session ${args.sessionId}`, { code: "INVALID_REQUEST" }); return ok({ id: s.id, lastTarget: s.lastTarget, turns: s.turns.length, notes: s.notes, natives: s.natives, recent: s.turns.slice(-6).map((t) => ({ role: t.role, text: t.text.slice(0, 2000), by: t.actor?.target ?? null })) }); }
        if (a === "note") { gw.sessions.note(args.sessionId, { kind: args.kind, text: args.text }); return ok({ ok: true }, `pinned ${args.kind}: ${args.text}`); }
        if (a === "export") { const text = gw.sessions.export(args.sessionId, { stripPaths: true }); return ok({ spec: "cli-baton/session/1", records: text.split("\n").filter(Boolean).length }, text); }
        throw new GatewayError(`unknown action ${a}`, { code: "INVALID_REQUEST" });
      }
      case "baton_status": {
        const s = gw.status();
        return ok({ targets: s.targets.map((t) => ({ target: t.target, adapter: t.adapter, model: t.model, state: t.state, until: iso(t.until), code: t.code ?? null })), aliases: s.aliases.map((a) => ({ alias: a.alias, targets: a.targets, ready: a.ready, nextReadyAt: iso(a.nextReadyAt) })) });
      }
      case "baton_quota": {
        const rows = await gw.quota({ refresh: args.refresh !== false });
        return ok({ providers: rows.map((r) => ({ provider: r.provider, allowed: r.snapshot?.allowed ?? null, source: r.snapshot?.source ?? null, windows: (r.snapshot?.windows ?? []).map((w) => ({ name: w.name, usedPercent: w.usedPercent, resetsAt: iso(w.resetsAt) })), cooldowns: r.cooldowns.map((c) => ({ target: c.target, until: iso(c.until), code: c.code ?? null })), error: r.error })) });
      }
      case "baton_events": {
        const { eventsSince, readEvents, renderEvent } = await import("./events.js");
        const dir = gw.state?.dir ?? null;
        const limit = Math.max(1, Math.min(500, Number(args.limit) || 50));
        let r;
        if (typeof args.since === "string" && args.since) r = eventsSince(dir, args.since, { limit });
        else { const all = readEvents(dir); const events = all.slice(-limit); r = { events, cursor: all.at(-1)?.id ?? null, more: false }; }
        return ok({ events: r.events, cursor: r.cursor, more: r.more }, r.events.length ? r.events.map(renderEvent).join("\n") : "No new relay events.");
      }
      default:
        throw new GatewayError(`unknown tool ${name}`, { code: "INVALID_REQUEST" });
    }
  } catch (e) { return errorResult(e); }
}

/**
 * Runs the MCP server on the given streams (stdin/stdout by default). Resolves when the input ends.
 * Everything that is not protocol goes to stderr: stdout carries only JSON-RPC messages.
 */
export async function runMcpServer({ input = process.stdin, output = process.stdout, gatewayOptions = {}, allowAgent = false, log = (m) => process.stderr.write(`[cli-baton mcp] ${m}\n`) } = {}) {
  const gw = await createGateway({ ...gatewayOptions, logger: { debug() {}, info() {}, warn: (m) => log(m), error: (m) => log(m) } });
  const send = (m) => output.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const inflight = new Map(); // request id -> AbortController
  let initialized = false;

  async function handle(msg) {
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    try {
      if (method === "initialize") {
        const requested = params?.protocolVersion;
        const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSIONS[0];
        initialized = true;
        return send({ id, result: { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS } });
      }
      if (method === "notifications/initialized" || method === "initialized") return;
      if (method === "notifications/cancelled") { inflight.get(params?.requestId)?.abort(new GatewayError("cancelled by the MCP client", { code: "CANCELLED" })); return; }
      if (method === "ping") return isRequest ? send({ id, result: {} }) : undefined;
      if (!initialized && isRequest) return send({ id, error: { code: -32002, message: "server not initialized" } });
      if (method === "tools/list") return send({ id, result: { tools: toolDefinitions({ allowAgent }) } });
      if (method === "tools/call") {
        const ac = new AbortController();
        inflight.set(id, ac);
        try {
          const result = await callTool(gw, params?.name, params?.arguments ?? {}, { allowAgent, signal: ac.signal });
          return send({ id, result });
        } finally { inflight.delete(id); }
      }
      if (isRequest) send({ id, error: { code: -32601, message: `method not found: ${method}` } });
    } catch (e) {
      log(`error handling ${method}: ${gw.redact(String(e?.message ?? e))}`);
      if (isRequest) send({ id, error: { code: -32603, message: gw.redact(String(e?.message ?? e)) } });
    }
  }

  await new Promise((resolve) => {
    let buf = "";
    input.setEncoding?.("utf8");
    input.on("data", (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: "parse error" } }); continue; }
        if (Array.isArray(msg)) for (const m of msg) handle(m); else handle(msg);
      }
    });
    input.on("end", resolve);
    input.on("close", resolve);
  });
  for (const ac of inflight.values()) ac.abort(new GatewayError("MCP client disconnected", { code: "CANCELLED" }));
  await gw.close();
}

// Picking up sessions from an ACP agent (agy) through its own protocol: `session/list` finds the
// newest session for a folder, `session/load` replays its history as structured updates. No log
// parsing and no model call. A one-stat gate keeps `continue` fast: agy is asked only when its
// conversation store changed after the newest Claude Code / Codex session for the folder.
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { RpcClient } from "./rpc.js";
import { SPEC_ID, KNOWN_RECORDS } from "./spec.js";
import { ACP_PROTOCOL_VERSION } from "./adapters/acp.js";
import { homeOf } from "./home.js";

const PRODUCER = { name: "cli-baton", importedFrom: "agy" };

/**
 * Last time Antigravity wrote a conversation store (ms), or 0. One stat call per file, no parsing. Its app and its
 * terminal version keep one each ("antigravity", "antigravity-cli"), and while it is open the newest is in the -wal file.
 */
export function agyActivityMs(env = process.env) {
  const home = join(homeOf(env), ".gemini");
  let t = 0;
  for (const dir of ["antigravity", "antigravity-cli"]) for (const f of ["conversation_summaries.db", "conversation_summaries.db-wal", "conversations"]) {
    try { t = Math.max(t, statSync(join(home, dir, f)).mtimeMs); } catch { /* not there */ }
  }
  return t;
}

const samePath = (a, b) => {
  const n = (p) => resolve(String(p ?? "")).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

async function withAcp({ bin, args = ["acp"], env, timeoutMs = 30000 }, fn) {
  const updates = [];
  let last = 0;
  // The folder travels as a protocol parameter; the agent process itself needn't start in it.
  const rpc = new RpcClient({ bin, args, env, cwd: homedir(), jsonrpc: true, label: "agy acp",
    onNotification: (method, params) => { if (method === "session/update" && params?.update) { updates.push(params.update); last = Date.now(); } },
    onRequest: () => Promise.reject(new Error("cli-baton only reads sessions here")) });
  try {
    await rpc.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, { timeoutMs });
    return await fn(rpc, { updates, lastUpdate: () => last, timeoutMs });
  } finally { await rpc.close(); }
}

/**
 * Sessions a person started, without those a program opened by calling agy (found for real, D-218: a
 * project's worker opened one every 30 minutes, each titled "You are the transliteration engine for
 * …", and the newest was picked up as the user's). agy marks neither, so a "You are …" opening that
 * repeats on three or more sessions is taken for a program's.
 */
export function peopleSessions(sessions) {
  const count = new Map();
  for (const s of sessions) { const t = String(s.title ?? "").trim(); count.set(t, (count.get(t) ?? 0) + 1); }
  // A health ping ("Reply with just: ok", "Reply with exactly the JSON {"ok":true}…") isn't work either.
  const ping = (t) => t.length < 100 && /^(?:reply|respond|answer|say|return|print)\b/i.test(t) && /\b(?:ok|json|pong|hello)\b/i.test(t);
  return sessions.filter((s) => { const t = String(s.title ?? "").trim(); return !(/^you are\b/i.test(t) && count.get(t) >= 3) && !ping(t); });
}

/** The newest agy session whose folder is `cwd`, or null: { tool, id, mtime, title }. */
export async function latestAgySession({ bin, args, env, cwd }) {
  return withAcp({ bin, args, env }, async (rpc, { timeoutMs }) => {
    const r = await rpc.request("session/list", { cwd }, { timeoutMs });
    const mine = peopleSessions((r?.sessions ?? []).filter((s) => s.sessionId && samePath(s.cwd, cwd)));
    if (!mine.length) return null;
    const best = mine.reduce((a, b) => ((Date.parse(b.updatedAt) || 0) > (Date.parse(a.updatedAt) || 0) ? b : a));
    return { tool: "agy", id: best.sessionId, mtime: Date.parse(best.updatedAt) || 0, title: best.title ?? null };
  });
}

/**
 * One connection for the whole pickup: list, and when the newest session for `cwd` is newer than
 * `since` and `wantRecords(source)` says it isn't imported yet, load it too.
 * @returns {Promise<{source: object, records: object[]|null}|null>}
 */
export async function pickAgySession({ bin, args, env, cwd, since = 0, wantRecords = () => true }) {
  return withAcp({ bin, args, env }, async (rpc, ctx) => {
    const r = await rpc.request("session/list", { cwd }, { timeoutMs: ctx.timeoutMs });
    const mine = peopleSessions((r?.sessions ?? []).filter((s) => s.sessionId && samePath(s.cwd, cwd)));
    if (!mine.length) return null;
    const best = mine.reduce((a, b) => ((Date.parse(b.updatedAt) || 0) > (Date.parse(a.updatedAt) || 0) ? b : a));
    const source = { tool: "agy", id: best.sessionId, mtime: Date.parse(best.updatedAt) || 0, title: best.title ?? null };
    if (source.mtime <= since) return null;
    if (!wantRecords(source)) return { source, records: null };
    await replay(rpc, ctx, best.sessionId, cwd);
    return { source, records: fromAcpHistory(ctx.updates, { sessionId: best.sessionId, cwd, updatedAt: best.updatedAt, tool: "agy" }) };
  });
}

async function replay(rpc, ctx, sessionId, cwd) {
  await rpc.request("session/load", { sessionId, cwd, mcpServers: [] }, { timeoutMs: 60000 });
  // The replay can trail the response (seen with Gemini CLI): wait until it goes quiet.
  const start = Date.now();
  await new Promise((r) => setTimeout(r, 250));
  while (Date.now() - start < 5000 && Date.now() - ctx.lastUpdate() < 250) await new Promise((r) => setTimeout(r, 50));
}

/** Replays an agy session and returns it as cli-baton/session/1 records. */
export async function loadAgySession({ bin, args, env, cwd, sessionId, updatedAt, id }) {
  const updates = await withAcp({ bin, args, env }, async (rpc, ctx) => { await replay(rpc, ctx, sessionId, cwd); return ctx.updates; });
  return fromAcpHistory(updates, { sessionId, cwd, updatedAt, id, tool: "agy" });
}

/**
 * ACP history updates → session records. Consecutive chunks of one role form one turn; tool calls
 * are summarized on the assistant turn they belong to. Updates carry no times, so turns get
 * ascending times ending at the session's `updatedAt`.
 */
export function fromAcpHistory(updates, { sessionId, cwd, updatedAt, id, tool = "acp" } = {}) {
  const turns = [];
  let cur = null;
  const open = (role) => { cur = { role, text: "", tools: [] }; turns.push(cur); };
  // Updates of a kind cli-baton doesn't know are counted, so a change in what the agent sends is said (D-163).
  const unknown = new Map();
  for (const u of updates) {
    const kind = u?.sessionUpdate ?? u?.session_update;
    if (!KNOWN_RECORDS.acp.has(kind)) unknown.set(String(kind ?? "(no kind)"), (unknown.get(String(kind ?? "(no kind)")) ?? 0) + 1);
    if (kind === "user_message_chunk" || kind === "agent_message_chunk") {
      const role = kind === "user_message_chunk" ? "user" : "assistant";
      if (cur?.role !== role) open(role);
      const c = u.content;
      cur.text += Array.isArray(c) ? c.map((x) => (x?.type === "text" ? x.text ?? "" : "")).join("") : c?.type === "text" ? c.text ?? "" : "";
    } else if (kind === "tool_call") {
      if (cur?.role !== "assistant") open("assistant");
      const what = u.title || u.toolSummary || u.args?.toolSummary || u.name || u.kind;
      if (what) cur.tools.push(String(what).slice(0, 120));
    }
  }
  const end = Date.parse(updatedAt) || Date.now();
  const kept = turns.map((t) => ({ ...t, text: t.text.trim() })).filter((t) => t.text || t.tools.length);
  const records = kept.map((t, i) => ({
    type: "turn", ts: new Date(end - (kept.length - i) * 1000).toISOString(), role: t.role,
    text: t.text || `(worked without a message: ${t.tools.join("; ")})`,
    ...(t.role === "assistant" ? { actor: { tool } } : {})
  }));
  const created = records[0]?.ts ?? new Date(end).toISOString();
  const header = { type: "session", spec: SPEC_ID, id: id ?? `${tool}-${String(sessionId ?? "session").slice(0, 8)}`, created, producer: { ...PRODUCER, importedFrom: tool }, ...(cwd ? { cwd } : {}) };
  const tail = sessionId ? [{ type: "native", ts: records.at(-1)?.ts ?? created, actor: { tool }, id: String(sessionId), kind: "session" }] : [];
  const out = [header, ...records, ...tail];
  Object.defineProperty(out, "unknownRecords", { value: { count: [...unknown.values()].reduce((a, b) => a + b, 0), types: [...unknown.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k) }, enumerable: false });
  return out;
}

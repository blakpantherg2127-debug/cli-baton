// Converters from Pi's and OpenCode's own session records to cli-baton/session/1 (experimental,
// D-181). Checked against real sessions of OpenCode 1.18.18 and Pi 1.11.0 (D-228).
//   Pi:       one JSONL file per session. A header { type: "session", id, cwd, timestamp }, then
//             entries with id and parentId. The entries form a tree: the conversation is the path
//             from the newest entry back to the root.
//   OpenCode: `opencode export <id>` prints { info, messages }, each message { info, parts } with a
//             role in info (1.x, what is released). The 2.x source types its messages instead:
//             user { text }, assistant { content: [text | reasoning | tool], model }, compaction
//             { status, summary }, shell { command }, and others that carry no conversation.
import { SPEC_ID, PRODUCER, KNOWN_RECORDS, fromClaudeCode, fromCodexRollout, jsonLines } from "./spec.js";
import { GatewayError } from "./errors.js";

KNOWN_RECORDS.pi = new Set(["session", "message", "model_change", "thinking_level_change", "usage", "compaction", "context_edit", "branch_summary", "custom", "custom_message", "label", "session_info"]);
KNOWN_RECORDS.piRoles = new Set(["user", "assistant", "toolResult", "system", "bashExecution", "custom", "branchSummary", "compactionSummary"]);
KNOWN_RECORDS.opencode = new Set(["user", "assistant", "compaction", "shell", "synthetic", "system", "skill", "agent-switched", "model-switched", "location-switched", "idle"]);

KNOWN_RECORDS.gemini = new Set(["user", "gemini", "info", "warning", "error"]);

/** An agent's own log as cli-baton's records: `FROM_LOG[tool](text, { id })`. Antigravity's is a database: `agyRecords`. */
export const FROM_LOG = { claude: fromClaudeCode, codex: fromCodexRollout, gemini: fromGeminiSession, opencode: fromOpenCodeExport, pi: fromPiSession };

const iso = (t) => (typeof t === "number" && Number.isFinite(t) ? new Date(t).toISOString() : typeof t === "string" && t ? t : null);
const blockText = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n") : "");

function census() {
  const seen = new Map();
  return { add: (k) => seen.set(k, (seen.get(k) ?? 0) + 1), result: () => ({ count: [...seen.values()].reduce((a, b) => a + b, 0), types: [...seen.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k]) => k) }) };
}
function finish(records, unknown, damaged = []) {
  Object.defineProperty(records, "unknownRecords", { value: unknown.result(), enumerable: false });
  Object.defineProperty(records, "damagedLines", { value: damaged, enumerable: false });
  return records;
}

/** The active branch of a Pi session: from the newest entry back to the root, oldest first. */
export function piBranch(entries) {
  const byId = new Map(entries.filter((e) => e?.id).map((e) => [e.id, e]));
  const leaf = entries.findLast((e) => e?.id && e.type !== "session");
  const out = [];
  const seen = new Set();
  for (let e = leaf; e && !seen.has(e.id); e = byId.get(e.parentId)) { seen.add(e.id); out.unshift(e); }
  return out;
}

/** A Pi session file (JSONL) as cli-baton records. */
export function fromPiSession(text, { id } = {}) {
  const damaged = { lines: [] };
  const unknown = census();
  const all = [...jsonLines(text, () => true, { damaged })];
  const head = all.find((e) => e?.type === "session");
  if (!head) throw new GatewayError("not a Pi session: its first record should be { \"type\": \"session\" }", { code: "INVALID_REQUEST" });
  for (const e of all) if (typeof e?.type === "string" && !KNOWN_RECORDS.pi.has(e.type)) unknown.add(e.type);
  const out = [];
  let model = null, ended = null;
  for (const e of piBranch(all.filter((x) => x !== head))) {
    const ts = iso(e.timestamp) ?? iso(e.message?.timestamp);
    if (!ts) continue;
    if (e.type === "model_change") { model = e.modelId ? (e.provider ? `${e.provider}/${e.modelId}` : e.modelId) : model; continue; }
    if (e.type === "compaction" && String(e.summary ?? "").trim()) {
      out.push({ type: "turn", ts, role: "system", text: `Summary of the earlier conversation (Pi's own):\n${String(e.summary).trim()}`, compaction: "pi" });
      continue;
    }
    if (e.type === "branch_summary" && String(e.summary ?? "").trim()) {
      out.push({ type: "turn", ts, role: "system", text: `Summary of an abandoned branch (Pi's own):\n${String(e.summary).trim()}` });
      continue;
    }
    if (e.type !== "message" || !e.message) continue;
    const m = e.message;
    if (typeof m.role === "string" && !KNOWN_RECORDS.piRoles.has(m.role)) { unknown.add(`message ${m.role}`); continue; }
    if (m.role === "user") {
      const t = blockText(m.content).trim();
      if (t) out.push({ type: "turn", ts, role: "user", text: t });
      ended = "asked";
    } else if (m.role === "assistant") {
      if (m.model) model = m.provider ? `${m.provider}/${m.model}` : m.model;
      ended = m.stopReason === "stop" && blockText(m.content).trim() ? "answer" : "work";
      const t = blockText(m.content).trim();
      if (t) out.push({ type: "turn", ts, role: "assistant", text: t, actor: { tool: "pi", model } });
      for (const c of Array.isArray(m.content) ? m.content : []) {
        if (c?.type === "toolCall" && c.name === "bash" && c.arguments?.command) out.push({ type: "command", ts, command: String(c.arguments.command) });
        if (c?.type === "toolCall" && (c.name === "edit" || c.name === "write") && c.arguments?.path) out.push({ type: "file", ts, path: String(c.arguments.path) });
      }
    } else if (m.role === "bashExecution" && m.command) {
      out.push({ type: "command", ts, command: String(m.command), ...(Number.isInteger(m.exitCode) ? { exitCode: m.exitCode } : {}) });
    }
  }
  const header = { type: "session", spec: SPEC_ID, id: id ?? `pi-${String(head.id ?? "session").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8) || "session"}`, created: iso(head.timestamp) ?? out[0]?.ts ?? new Date().toISOString(), producer: { ...PRODUCER, importedFrom: "pi" }, ...(head.cwd ? { cwd: head.cwd } : {}), ...(ended ? { ended } : {}) };
  const tail = head.id ? [{ type: "native", ts: out.at(-1)?.ts ?? header.created, actor: { tool: "pi" }, id: String(head.id), kind: "session" }] : [];
  return finish([header, ...out, ...tail], unknown, damaged.lines);
}

/**
 * A Gemini CLI session file (JSONL) as Gemini CLI itself reads it: { head, messages, damaged }. A message is written again
 * under the same id as it grows, and its last version counts; what the person took back is gone; a patch or a whole list
 * replaces what was there. One thing is kept that it forgets: a request refused at once, taken out right before the error.
 */
export function geminiMessages(text) {
  const damaged = { lines: [] }, by = new Map(), all = (list) => { by.clear(); for (const m of list) if (m?.id) by.set(m.id, m); };
  let head = null, out = [];
  const remove = (ids) => { for (const id of ids) { const m = by.get(id); if (m?.type === "user" && geminiText(m)) out.push(m); by.delete(id); } };
  const patch = (p) => { const m = by.get(p?.id); if (m) by.set(p.id, { ...m, ...(p.content !== undefined ? { content: p.content } : {}) }); };
  for (const r of jsonLines(text, () => true, { damaged })) {
    if (typeof r?.$rewindTo === "string") { const ids = [...by.keys()]; remove(ids.slice(Math.max(0, ids.indexOf(r.$rewindTo)))); }
    else if (r?.$patch) { for (const p of [r.$patch, ...(r.$patch.updates ?? [])]) patch(p); remove(r.$patch.removeIds ?? []); }
    else if (r?.$set) { if (Array.isArray(r.$set.messages)) all(r.$set.messages); }
    else if (typeof r?.sessionId === "string" && typeof r.projectHash === "string") { head ??= r; if (Array.isArray(r.messages)) all(r.messages); }
    else if (typeof r?.id === "string") { if (geminiRefusal(r)) for (const m of out) by.set(m.id, m); out = []; by.set(r.id, r); }
  }
  return { head, messages: [...by.values()], damaged: damaged.lines };
}

/** The words of a Gemini CLI message, without tool results and without what Gemini CLI says to itself. */
export function geminiText(m) {
  const t = (typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((c) => (typeof c === "string" ? c : c?.text ?? "")).filter(Boolean).join("\n") : "").trim();
  return /^<session_context>|^\[The previous response was interrupted before it completed\.\]$/.test(t) ? "" : t;
}

/** Google's words, when the message is an error from it; null for any other error its window showed (a command's, an MCP server's). */
export const geminiRefusal = (m) => (m?.type === "error" && /^\[API Error: ([\s\S]*?)\](?:\n|$)/.exec(geminiText(m))?.[1].trim()) || null;

/** A Gemini CLI session file as cli-baton records (D-415). */
export function fromGeminiSession(text, { id } = {}) {
  const { head, messages, damaged } = geminiMessages(text), unknown = census(), out = [];
  if (!head) throw new GatewayError("not a Gemini CLI session: its first record should have a sessionId and a projectHash", { code: "INVALID_REQUEST" });
  let ended = null;
  for (const m of messages) {
    const ts = iso(m.timestamp), t = geminiText(m);
    if (!KNOWN_RECORDS.gemini.has(m.type)) { unknown.add(String(m.type)); continue; }
    if (!ts) continue;
    if (m.type === "user") { if (t) { out.push({ type: "turn", ts, role: "user", text: t }); ended = "asked"; } else if (Array.isArray(m.content) && m.content.some((c) => c?.functionResponse)) ended = "work"; }
    if (m.type !== "gemini") continue;
    const calls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
    if (t) out.push({ type: "turn", ts, role: "assistant", text: t, actor: { tool: "gemini", model: m.model ?? null } });
    if (t || calls.length) ended = calls.length ? "work" : "answer";
    for (const c of calls) {
      if (c?.name === "run_shell_command" && c.args?.command) out.push({ type: "command", ts, command: String(c.args.command) });
      if ((c?.name === "write_file" || c?.name === "replace") && c.args?.file_path) out.push({ type: "file", ts, path: String(c.args.file_path) });
    }
  }
  const header = { type: "session", spec: SPEC_ID, id: id ?? `gemini-${head.sessionId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8) || "session"}`, created: iso(head.startTime) ?? out[0]?.ts ?? new Date().toISOString(), producer: { ...PRODUCER, importedFrom: "gemini" }, ...(ended ? { ended } : {}) };
  return finish([header, ...out, { type: "native", ts: out.at(-1)?.ts ?? header.created, actor: { tool: "gemini" }, id: head.sessionId, kind: "session" }], unknown, damaged);
}

/** OpenCode 1.x messages ({ info: { role }, parts }) in the typed shape the importer reads. */
function typedMessages(messages) {
  return messages.map((m) => {
    if (!m?.info?.role || m.type) return m;
    const { role, time, modelID, providerID, summary, finish, error } = m.info;
    const parts = Array.isArray(m.parts) ? m.parts : [];
    const base = { id: m.info.id, time };
    if (role === "user") return { ...base, type: "user", text: parts.filter((p) => p?.type === "text" && !p.synthetic).map((p) => p.text ?? "").join("\n") };
    if (role !== "assistant") return { ...base, type: String(role) };
    const content = parts.filter((p) => p?.type === "text" || p?.type === "tool").map((p) => (p.type === "text" ? p : { type: "tool", name: p.tool, state: p.state ?? {} }));
    if (summary === true) return { ...base, type: "compaction", status: "completed", summary: content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n") };
    return { ...base, type: "assistant", finish: error ? "error" : finish ?? null, ...(modelID ? { model: { id: modelID, providerID: providerID ?? null } } : {}), content };
  });
}

/** An OpenCode session export (`opencode export <id>`) as cli-baton records. */
export function fromOpenCodeExport(text, { id } = {}) {
  let j;
  try { j = JSON.parse(String(text ?? "")); } catch { throw new GatewayError("not an OpenCode export: the file is not JSON", { code: "INVALID_REQUEST" }); }
  const data = j?.data?.info ? j.data : j;
  if (!data?.info || !Array.isArray(data.messages)) throw new GatewayError("not an OpenCode export: expected { info, messages } from `opencode export <id>`", { code: "INVALID_REQUEST" });
  const unknown = census();
  let ended = null;
  const info = data.info;
  const out = [];
  let model = info.model?.id ? `${info.model.providerID ? `${info.model.providerID}/` : ""}${info.model.id}` : null;
  for (const m of typedMessages(data.messages)) {
    if (!m || typeof m.type !== "string") continue;
    if (!KNOWN_RECORDS.opencode.has(m.type)) { unknown.add(m.type); continue; }
    const ts = iso(m.time?.created);
    if (!ts) continue;
    if (m.type === "model-switched" && m.model?.id) { model = `${m.model.providerID ? `${m.model.providerID}/` : ""}${m.model.id}`; continue; }
    if (m.type === "user") {
      const t = String(m.text ?? "").trim();
      if (t) { out.push({ type: "turn", ts, role: "user", text: t }); ended = "asked"; }
    } else if (m.type === "assistant") {
      if (m.model?.id) model = `${m.model.providerID ? `${m.model.providerID}/` : ""}${m.model.id}`;
      const parts = Array.isArray(m.content) ? m.content : [];
      const t = parts.filter((c) => c?.type === "text").map((c) => c.text ?? "").join("\n").trim();
      // How it ended (D-215), as for the other agents. Only 1.x says why a message stopped.
      if ("finish" in m) ended = m.finish === "stop" && t ? "answer" : "work";
      if (t) out.push({ type: "turn", ts, role: "assistant", text: t, actor: { tool: "opencode", model } });
      for (const c of parts) {
        if (c?.type !== "tool") continue;
        const input = c.state?.input ?? {}, exit = c.state?.metadata?.exit;
        if (c.name === "bash" && input.command) out.push({ type: "command", ts, command: String(input.command), ...(Number.isInteger(exit) ? { exitCode: exit } : {}) });
        // A refused or failed edit changed nothing.
        if ((c.name === "edit" || c.name === "write") && input.filePath && c.state?.status !== "error") out.push({ type: "file", ts, path: String(input.filePath) });
        if (c.name === "todowrite" && Array.isArray(input.todos)) out.push({ type: "workspace", ts, todos: input.todos.map((x) => ({ text: x.content ?? "", status: x.status ?? "pending" })) });
      }
    } else if (m.type === "compaction" && m.status === "completed" && String(m.summary ?? "").trim()) {
      out.push({ type: "turn", ts, role: "system", text: `Summary of the earlier conversation (OpenCode's own):\n${String(m.summary).trim()}`, compaction: "opencode" });
    } else if (m.type === "shell" && m.command) {
      out.push({ type: "command", ts, command: String(m.command), ...(Number.isInteger(m.exit) ? { exitCode: m.exit } : {}) });
    }
  }
  const created = iso(info.time?.created) ?? out[0]?.ts ?? new Date().toISOString();
  const cwd = info.location?.directory ?? info.directory ?? null;
  const header = { type: "session", spec: SPEC_ID, id: id ?? `opencode-${String(info.id ?? "session").replace(/[^A-Za-z0-9_-]/g, "").slice(-12) || "session"}`, created, producer: { ...PRODUCER, importedFrom: "opencode" }, ...(cwd ? { cwd } : {}), ...(info.title ? { title: String(info.title) } : {}), ...(ended ? { ended } : {}) };
  const tail = info.id ? [{ type: "native", ts: out.at(-1)?.ts ?? created, actor: { tool: "opencode" }, id: String(info.id), kind: "session" }] : [];
  return finish([header, ...out, ...tail], unknown);
}

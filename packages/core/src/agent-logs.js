// Converters from Pi's and OpenCode's own session records to cli-baton/session/1 (experimental,
// D-181). Built from each tool's documentation and source; the fixtures in test/fixtures/vendor-logs
// follow those documented formats. Neither has been checked against a real log yet.
//   Pi:       one JSONL file per session. A header { type: "session", id, cwd, timestamp }, then
//             entries with id and parentId. The entries form a tree: the conversation is the path
//             from the newest entry back to the root.
//   OpenCode: `opencode session export <id>` prints { info, messages } (2.x). Messages are typed:
//             user { text }, assistant { content: [text | reasoning | tool], model }, compaction
//             { status, summary }, shell { command }, and others that carry no conversation.
import { SPEC_ID, PRODUCER, KNOWN_RECORDS, jsonLines } from "./spec.js";
import { GatewayError } from "./errors.js";

KNOWN_RECORDS.pi = new Set(["session", "message", "model_change", "thinking_level_change", "usage", "compaction", "context_edit", "branch_summary", "custom", "custom_message", "label", "session_info"]);
KNOWN_RECORDS.piRoles = new Set(["user", "assistant", "toolResult", "system", "bashExecution", "custom", "branchSummary", "compactionSummary"]);
KNOWN_RECORDS.opencode = new Set(["user", "assistant", "compaction", "shell", "synthetic", "system", "skill", "agent-switched", "model-switched", "location-switched", "idle"]);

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
  let model = null;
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
    } else if (m.role === "assistant") {
      if (m.model) model = m.provider ? `${m.provider}/${m.model}` : m.model;
      const t = blockText(m.content).trim();
      if (t) out.push({ type: "turn", ts, role: "assistant", text: t, actor: { tool: "pi", model } });
      for (const c of Array.isArray(m.content) ? m.content : []) {
        if (c?.type === "toolCall" && c.name === "bash" && c.arguments?.command) out.push({ type: "command", ts, command: String(c.arguments.command) });
      }
    } else if (m.role === "bashExecution" && m.command) {
      out.push({ type: "command", ts, command: String(m.command), ...(Number.isInteger(m.exitCode) ? { exitCode: m.exitCode } : {}) });
    }
  }
  const header = { type: "session", spec: SPEC_ID, id: id ?? `pi-${String(head.id ?? "session").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8) || "session"}`, created: iso(head.timestamp) ?? out[0]?.ts ?? new Date().toISOString(), producer: { ...PRODUCER, importedFrom: "pi" }, ...(head.cwd ? { cwd: head.cwd } : {}) };
  const tail = head.id ? [{ type: "native", ts: out.at(-1)?.ts ?? header.created, actor: { tool: "pi" }, id: String(head.id), kind: "session" }] : [];
  return finish([header, ...out, ...tail], unknown, damaged.lines);
}

/** An OpenCode 2.x session export (`opencode session export <id>`) as cli-baton records. */
export function fromOpenCodeExport(text, { id } = {}) {
  let j;
  try { j = JSON.parse(String(text ?? "")); } catch { throw new GatewayError("not an OpenCode export: the file is not JSON", { code: "INVALID_REQUEST" }); }
  const data = j?.data?.info ? j.data : j;
  if (!data?.info || !Array.isArray(data.messages)) throw new GatewayError("not an OpenCode export: expected { info, messages } from `opencode session export <id>`", { code: "INVALID_REQUEST" });
  // OpenCode 1.x exported { info, parts } per message, with roles instead of types: not read (yet).
  if (data.messages.some((m) => m?.info?.role && !m.type)) throw new GatewayError("this looks like an OpenCode 1.x export, which cli-baton doesn't read; export it again with OpenCode 2", { code: "INVALID_REQUEST" });
  const unknown = census();
  const info = data.info;
  const out = [];
  let model = info.model?.id ? `${info.model.providerID ? `${info.model.providerID}/` : ""}${info.model.id}` : null;
  for (const m of data.messages) {
    if (!m || typeof m.type !== "string") continue;
    if (!KNOWN_RECORDS.opencode.has(m.type)) { unknown.add(m.type); continue; }
    const ts = iso(m.time?.created);
    if (!ts) continue;
    if (m.type === "model-switched" && m.model?.id) { model = `${m.model.providerID ? `${m.model.providerID}/` : ""}${m.model.id}`; continue; }
    if (m.type === "user") {
      const t = String(m.text ?? "").trim();
      if (t) out.push({ type: "turn", ts, role: "user", text: t });
    } else if (m.type === "assistant") {
      if (m.model?.id) model = `${m.model.providerID ? `${m.model.providerID}/` : ""}${m.model.id}`;
      const parts = Array.isArray(m.content) ? m.content : [];
      const t = parts.filter((c) => c?.type === "text").map((c) => c.text ?? "").join("\n").trim();
      if (t) out.push({ type: "turn", ts, role: "assistant", text: t, actor: { tool: "opencode", model } });
      for (const c of parts) {
        if (c?.type !== "tool" || c.name !== "bash" || !c.state?.input?.command) continue;
        out.push({ type: "command", ts, command: String(c.state.input.command) });
      }
    } else if (m.type === "compaction" && m.status === "completed" && String(m.summary ?? "").trim()) {
      out.push({ type: "turn", ts, role: "system", text: `Summary of the earlier conversation (OpenCode's own):\n${String(m.summary).trim()}`, compaction: "opencode" });
    } else if (m.type === "shell" && m.command) {
      out.push({ type: "command", ts, command: String(m.command), ...(Number.isInteger(m.exit) ? { exitCode: m.exit } : {}) });
    }
  }
  const created = iso(info.time?.created) ?? out[0]?.ts ?? new Date().toISOString();
  const cwd = info.location?.directory ?? info.directory ?? null;
  const header = { type: "session", spec: SPEC_ID, id: id ?? `opencode-${String(info.id ?? "session").replace(/[^A-Za-z0-9_-]/g, "").slice(-12) || "session"}`, created, producer: { ...PRODUCER, importedFrom: "opencode" }, ...(cwd ? { cwd } : {}), ...(info.title ? { title: String(info.title) } : {}) };
  const tail = info.id ? [{ type: "native", ts: out.at(-1)?.ts ?? created, actor: { tool: "opencode" }, id: String(info.id), kind: "session" }] : [];
  return finish([header, ...out, ...tail], unknown);
}

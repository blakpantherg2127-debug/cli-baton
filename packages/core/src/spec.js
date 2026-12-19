// cli-baton/session/1: the open session format (docs/spec/session-v1.md).
// Validation, upgrade of 0.1 records, export/import, and converters from tools' own session logs.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { compileSchema } from "./schema.js";
import { GatewayError } from "./errors.js";

export const SPEC_ID = "cli-baton/session/1";
export const RECORD_TYPES = ["session", "turn", "native", "note", "handoff", "checkpoint", "workspace", "command", "quota"];
export const SCHEMA = JSON.parse(readFileSync(fileURLToPath(new URL("../spec/session-v1.schema.json", import.meta.url)), "utf8"));
const PRODUCER = { name: "cli-baton", version: "0.2.0" };

const validators = new Map();
function validatorFor(type) {
  if (!validators.has(type)) validators.set(type, compileSchema({ definitions: SCHEMA.definitions, $ref: `#/definitions/${type}` }));
  return validators.get(type);
}

const iso = (t) => (typeof t === "number" ? new Date(t).toISOString() : t);

/**
 * Upgrades one record to v1 (0.1 wrote numeric ts, `target`/`model` on turns and
 * `{ target, nativeId }` natives). v1 records pass through unchanged; unknown fields are kept.
 * The 0.1 `meta` record becomes a header patch: { type: "session", ... } without spec/id.
 */
export function upgradeRecord(r, { toolOf = (t) => t } = {}) {
  if (!r || typeof r !== "object") return r;
  const out = { ...r };
  if (out.ts != null) out.ts = iso(out.ts);
  if (out.type === "meta") {
    const { type, ts, createdAt, id, ...rest } = out;
    return { type: "session", ...(createdAt ? { created: iso(createdAt) } : {}), ...rest, legacyMeta: true };
  }
  if (out.type === "turn" && !out.actor && (out.target || out.model)) {
    out.actor = { tool: toolOf(out.target) ?? out.target ?? "unknown", ...(out.target ? { target: out.target } : {}), ...(out.model !== undefined ? { model: out.model } : {}) };
    delete out.target; delete out.model;
  }
  if (out.type === "turn" && out.tokensEst != null && out.tokens == null) { out.tokens = out.tokensEst; delete out.tokensEst; }
  if (out.type === "native" && out.nativeId != null) {
    out.actor = { tool: toolOf(out.target) ?? out.target ?? "unknown", target: out.target };
    out.id = out.nativeId;
    out.kind = out.kind ?? "session";
    delete out.nativeId; delete out.target;
  }
  if (out.type === "handoff" && !out.source) out.source = "skeleton";
  if (out.type === "quota" && Array.isArray(out.windows)) out.windows = out.windows.map((w) => ({ ...w, resetsAt: w.resetsAt == null ? null : iso(w.resetsAt) }));
  return out;
}

/** Parses NDJSON. A torn final line is ignored; a malformed line elsewhere is an error. */
export function parseSessionText(text) {
  return [...jsonLines(text)];
}

/**
 * Validates a v1 session (text or records). Errors make it non-conforming; warnings (unknown
 * record types) do not, since readers must ignore and preserve them.
 * @returns {{ ok: boolean, errors: Array<{line:number, message:string}>, warnings: Array<{line:number, message:string}>, records: object[] }}
 */
export function validateSession(input) {
  let records;
  try { records = typeof input === "string" ? parseSessionText(input) : input; } catch (e) { return { ok: false, errors: [{ line: 0, message: e.message }], warnings: [], records: [] }; }
  const errors = [], warnings = [];
  if (!records.length) errors.push({ line: 1, message: "empty session: the first line must be the session header" });
  records.forEach((r, i) => {
    const line = i + 1;
    if (!r || typeof r !== "object" || Array.isArray(r) || typeof r.type !== "string") { errors.push({ line, message: "every record must be an object with a string `type`" }); return; }
    if (i === 0 && r.type !== "session") errors.push({ line, message: "the first record must be the header (type \"session\")" });
    if (i > 0 && r.type === "session") errors.push({ line, message: "only one header is allowed, on the first line" });
    if (r.type === "session" && r.spec && r.spec !== SPEC_ID) {
      const major = String(r.spec).match(/\/(\d+)$/)?.[1];
      errors.push({ line, message: `unsupported spec ${r.spec}${major && major !== "1" ? " (a different major version)" : ""}` });
      return;
    }
    if (!RECORD_TYPES.includes(r.type)) {
      warnings.push({ line, message: r.type.startsWith("x-") ? `extension record ${r.type} (preserved)` : `unknown record type ${r.type} (ignored and preserved)` });
      return;
    }
    const v = validatorFor(r.type);
    if (!v(r)) for (const e of v.errors.slice(0, 5)) errors.push({ line, message: `${r.type}${e.instancePath}: ${e.keyword === "required" ? `missing ${e.params.missingProperty}` : e.message}` });
  });
  return { ok: errors.length === 0, errors, warnings, records };
}

/**
 * Builds a conforming v1 file from stored records (0.1 or v1). Unknown fields and records are kept.
 * stripPaths drops absolute paths (header cwd, absolute changedFiles) for sharing.
 */
export function exportSession(records, { id, producer = PRODUCER, stripPaths = false, toolOf, now = Date.now() } = {}) {
  const up = records.map((r) => upgradeRecord(r, { toolOf }));
  const headerIn = up.find((r) => r.type === "session" && !r.legacyMeta) ?? {};
  const patches = up.filter((r) => r.type === "session" && r.legacyMeta);
  const firstTs = up.find((r) => r.ts)?.ts ?? new Date(now).toISOString();
  const header = { type: "session", spec: SPEC_ID, id: headerIn.id ?? id, created: headerIn.created ?? patches[0]?.created ?? firstTs, producer: headerIn.producer ?? producer };
  for (const p of [headerIn, ...patches]) for (const [k, v] of Object.entries(p)) if (!["type", "spec", "legacyMeta", "id", "created", "producer"].includes(k) && v !== undefined) header[k] = v;
  if (!header.id) throw new GatewayError("export needs a session id", { code: "INVALID_REQUEST" });
  const cwd = header.cwd;
  if (stripPaths) delete header.cwd;
  let body = up.filter((r) => r.type !== "session").map((r) => {
    if (stripPaths && r.type === "workspace" && Array.isArray(r.changedFiles)) return { ...r, changedFiles: r.changedFiles.filter((f) => !/^([A-Za-z]:[\\/]|\/)/.test(f.path)) };
    return r;
  });
  if (stripPaths) {
    const scrub = pathScrubber([[cwd, "."], [tmpdir(), "<tmp>"], [homedir(), "~"]]);
    body = body.map((r) => deepMapStrings(r, scrub));
  }
  return [header, ...body].map((r) => JSON.stringify(r)).join("\n") + "\n";
}

/**
 * Replaces absolute roots inside any string, in every spelling they appear in agent output:
 * native, forward-slash, and JSON-escaped (\\ and \\\\) backslashes; case-insensitive on Windows.
 */
export function pathScrubber(pairs) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rules = [];
  for (const [root, to] of pairs) {
    if (!root || root.length < 3) continue;
    const norm = root.replace(/[\\/]+$/, "");
    const parts = norm.split(/[\\/]+/).map(esc);
    // A separator in any spelling: /, \, \\, \\\\ (escaped once or twice).
    const sep = "(?:/|\\\\{1,4})";
    rules.push([new RegExp(parts.join(sep), "gi"), to]);
  }
  return (s) => rules.reduce((acc, [re, to]) => acc.replace(re, to), s);
}

function deepMapStrings(v, fn) {
  if (typeof v === "string") return fn(v);
  if (Array.isArray(v)) return v.map((x) => deepMapStrings(x, fn));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepMapStrings(x, fn)]));
  return v;
}

// ---------------------------------------------------------------- converters (explicit import only)

const textOfBlocks = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter((c) => c?.type === "text" || c?.type === "input_text" || c?.type === "output_text").map((c) => c.text ?? "").join("\n") : "");

/** Claude Code local session log (one JSON object per line) -> v1 records. */
// Claude Code logs more than the user's words as "user" records: hook and skill injections
// (isMeta, which also carries pasted-image paths), background-task notices, local command output,
// slash-command markup and system reminders. Keep what the user said. A slash command becomes its
// arguments (for /goal, the goal itself); a bare one (/clear, /model) is dropped. A compaction
// summary becomes a system turn: it informs the handoff but is not the goal or the latest request.
const CLAUDE_NOISE = /^\s*(?:<(?:task-notification|local-command-(?:stdout|stderr|caveat)|bash-(?:input|stdout|stderr))>|\[Request interrupted)/;
export function claudeUserTurn(m, raw) {
  if (m.isMeta) return null;
  let t = String(raw ?? "");
  const cmd = t.match(/<command-name>\s*\/?([^<]*?)\s*<\/command-name>/);
  if (cmd) {
    const args = (t.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? "").trim();
    return args ? { role: "user", text: cmd[1] === "goal" ? args : `/${cmd[1]} ${args}` } : null;
  }
  if (CLAUDE_NOISE.test(t)) return null;
  // Context the Claude apps inject into a user message (the artifact viewer's state, desktop app
  // activity, an IDE selection) is theirs, not what the user typed (seen for real: a "latest request"
  // that was mostly an <artifact-view-context> block).
  t = t.replace(/<((?:[a-z]+[-_])*(?:context|activity)|ide_[a-z_]+)\b[^>]*>[\s\S]*?<\/\1>/g, "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/?pasted_content\b[^>]*>/g, "")
    .replace(/\[Image(?: #\d+)?(?::[^\]\n]*)?\]/g, "")
    .trim();
  // A compaction summary can open with a notice the app injects (seen for real: a self-closing
  // <artifact-content-authored-by-others/> tag and a sentence about it). Claude Code flags the record,
  // so the summary is what starts at its first line (D-156).
  if (m.isCompactSummary) {
    t = t.replace(/<[a-z][\w-]*\/>/g, "").trim();
    const at = t.search(/this session is being continued from a previous conversation|summary of (?:the )?(?:earlier|previous) conversation/i);
    if (at > 0) t = t.slice(at);
  }
  if (!t) return null;
  return { role: m.isCompactSummary ? "system" : "user", text: t };
}

/**
 * Yields the parsed records of a JSONL text whose line passes `keep(line)`, walking the text by
 * index (no array of every line) and parsing only the lines kept. A bad line is SESSION_CORRUPT,
 * except a truncated last line (a log still being written).
 */
export function* jsonLines(text, keep = () => true, { damaged = null } = {}) {
  const s = String(text ?? "");
  let i = 0, n = 0;
  while (i < s.length) {
    let j = s.indexOf("\n", i);
    if (j < 0) j = s.length;
    n++;
    let line = s.slice(i, s.charCodeAt(j - 1) === 13 ? j - 1 : j);
    i = j + 1;
    // A vendor's log can hold a damaged stretch: NUL bytes left by a crash mid-write, with the
    // log carrying on after it (found for real in a Codex log). Its lines are read past, counted.
    if (damaged && line.includes("\u0000")) line = line.replace(/\u0000+/g, "");
    if (!line.trim() || !keep(line)) continue;
    try { yield JSON.parse(line); } catch {
      if (!s.slice(i).trim()) return; // a truncated last line: a log still being written
      if (damaged) { damaged.lines.push(n); continue; }
      throw new GatewayError(`session line ${n} is not valid JSON`, { code: "SESSION_CORRUPT" });
    }
  }
}

// Claude Code logs are mostly records an import never reads (API request blobs, attachments,
// snapshots, tool output). Only user and assistant records are parsed; tool results (user records
// carrying toolUseResult) are skipped before parsing too. Claude writes compact JSON, so a
// record's own type always appears as "type":"user" / "type":"assistant".
const claudeTurnLine = (l) => (l.includes('"type":"assistant"') || (l.includes('"type":"user"') && !l.includes('"toolUseResult"')));

/** The records, with the line numbers an import read past (a damaged stretch of the vendor's log). */
function withDamage(records, damaged) {
  Object.defineProperty(records, "damagedLines", { value: damaged.lines, enumerable: false });
  return records;
}

export function fromClaudeCode(text, { id } = {}) {
  const out = [];
  let sessionId = null, created = null, cwd = null, branch = null, lastModel = null;
  const damaged = { lines: [] };
  for (const m of jsonLines(text, claudeTurnLine, { damaged })) {
    if (m.type !== "user" && m.type !== "assistant") continue;
    const ts = m.timestamp ?? null;
    if (m.sessionId) sessionId ??= m.sessionId;
    if (ts) created ??= ts;
    if (m.cwd) cwd ??= m.cwd;
    if (m.gitBranch) branch = m.gitBranch;
    if (!ts || m.isSidechain) continue;
    if (m.type === "user" && m.message) {
      const u = claudeUserTurn(m, textOfBlocks(m.message.content));
      if (u) out.push({ type: "turn", ts, ...u });
    } else if (m.type === "assistant" && m.message) {
      lastModel = m.message.model ?? lastModel;
      const t = textOfBlocks(m.message.content);
      if (t.trim()) out.push({ type: "turn", ts, role: "assistant", text: t, actor: { tool: "claude", model: lastModel } });
      for (const c of Array.isArray(m.message.content) ? m.message.content : []) {
        if (c.type !== "tool_use") continue;
        if (c.name === "Bash" && c.input?.command) out.push({ type: "command", ts, command: String(c.input.command) });
        if (c.name === "TodoWrite" && Array.isArray(c.input?.todos)) out.push({ type: "workspace", ts, todos: c.input.todos.map((x) => ({ text: x.content ?? "", status: x.status ?? "pending" })) });
      }
    }
  }
  const header = { type: "session", spec: SPEC_ID, id: id ?? sessionId ?? "imported-claude", created: created ?? new Date().toISOString(), producer: { ...PRODUCER, importedFrom: "claude" }, ...(cwd ? { cwd } : {}) };
  const tail = [];
  if (sessionId) tail.push({ type: "native", ts: out.at(-1)?.ts ?? header.created, actor: { tool: "claude" }, id: sessionId, kind: "session" });
  if (branch) tail.push({ type: "workspace", ts: out.at(-1)?.ts ?? header.created, branch });
  return withDamage([header, ...out, ...tail], damaged);
}

// Codex logs injected context as user messages too: AGENTS.md text, environment and permission
// blocks, aborted-turn notices, app events. The Codex app wraps what the user typed after a
// "## My request for Codex:" heading, below context (selected text, pasted files, the in-app
// browser). Keep the request, plus a short quote of a selection or annotation it refers to; drop
// attachment paths and browser state. An answer to the agent's question keeps question and answer.
const CODEX_NOISE = /^(?:<(?:environment_context|user_instructions|permissions|turn_aborted|external_[a-z_]+)\b|# AGENTS\.md instructions\b)/;
export function codexUserText(raw) {
  const t = String(raw ?? "").trim();
  if (!t || CODEX_NOISE.test(t)) return null;
  const reply = /^<send_user_message_question_reply>([\s\S]*?)<\/send_user_message_question_reply>$/.exec(t);
  if (reply) {
    try {
      const items = JSON.parse(reply[1]);
      const lines = (Array.isArray(items) ? items : []).filter((x) => x && x.answer != null).map((x) => `Answer to "${clipText(x.question ?? "", 200)}": ${x.answer}`);
      return lines.join("\n") || null;
    } catch { return null; }
  }
  const at = t.search(/^## My request(?: for Codex)?:\s*$/m);
  if (at < 0) return t;
  const request = t.slice(at).replace(/^## My request(?: for Codex)?:\s*/, "").trim();
  const context = t.slice(0, at);
  const quotes = [];
  const sel = /# Selected text:\s*([\s\S]*)/.exec(context)?.[1];
  if (sel) quotes.push(sel.replace(/^## Selection \d+\s*$/gm, "").trim());
  const ann = /<response-annotations>([\s\S]*?)<\/response-annotations>/.exec(context)?.[1];
  if (ann) { try { for (const a of JSON.parse(ann)) if (a?.text) quotes.push(String(a.text) + (a.comment ? ` (${a.comment})` : "")); } catch { /* not JSON */ } }
  const about = quotes.filter(Boolean).map((q) => `"${clipText(q.replace(/\s+/g, " "), 400)}"`).join(", ");
  return [request, about && `(Referring to ${about})`].filter(Boolean).join("\n\n") || null;
}
function clipText(s, n) { const x = String(s).trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; }

/** Codex rollout file (~/.codex/sessions/**\/rollout-*.jsonl) -> v1 records. */
// Codex rollouts are mostly compaction snapshots, tool output and reasoning, none of which an
// import reads. Codex writes each record's type (and its payload's) at the start of the line, so
// the first bytes decide; a line in any other shape is parsed, so nothing is missed.
// Only the exact shapes Codex writes are trusted: {"timestamp":"…",["ordinal":N,]"type":"…","payload":{"type":"…"
// (the ordinal arrived in later versions; seen in real rollouts).
const CODEX_HEAD = /^\{"timestamp":"[^"]*",(?:"ordinal":\d+,)?"type":"(\w+)"(?:,"payload":\{"type":"(\w+)")?/;
const CODEX_ITEMS = new Set(["message", "function_call", "custom_tool_call"]);
function codexTurnLine(l) {
  const m = CODEX_HEAD.exec(l.slice(0, 160));
  if (!m) return true;
  const [, t, pt] = m;
  if (t === "session_meta") return true;
  if (t === "response_item") return pt === undefined || CODEX_ITEMS.has(pt);
  if (t === "event_msg") return pt === undefined || pt === "token_count";
  return false;
}

export function fromCodexRollout(text, { id } = {}) {
  const out = [];
  let threadId = null, created = null, cwd = null, git = null;
  const damaged = { lines: [] };
  for (const m of jsonLines(text, codexTurnLine, { damaged })) {
    const ts = m.timestamp ?? null;
    const p = m.payload ?? {};
    if (m.type === "session_meta") { threadId = p.id ?? p.session_id ?? threadId; created = p.timestamp ?? ts ?? created; cwd = p.cwd ?? cwd; git = p.git ?? git; continue; }
    if (!ts) continue;
    if (m.type === "response_item" && p.type === "message" && (p.role === "user" || p.role === "assistant")) {
      const t = p.role === "user" ? codexUserText(textOfBlocks(p.content)) : textOfBlocks(p.content);
      if (t && t.trim()) out.push({ type: "turn", ts, role: p.role, text: t, ...(p.role === "assistant" ? { actor: { tool: "codex" } } : {}) });
    } else if (m.type === "response_item" && (p.type === "function_call" || p.type === "custom_tool_call") && /shell|exec/.test(p.name ?? "")) {
      let cmd = p.input ?? p.arguments ?? "";
      try { const a = JSON.parse(p.arguments ?? "{}"); cmd = Array.isArray(a.command) ? a.command.join(" ") : a.cmd ?? a.command ?? cmd; } catch { /* plain input */ }
      if (cmd) out.push({ type: "command", ts, command: String(cmd).slice(0, 2000) });
    } else if (m.type === "event_msg" && p.type === "token_count" && p.rate_limits) {
      const r = p.rate_limits;
      const windows = [["primary", r.primary], ["secondary", r.secondary]].filter(([, w]) => w).map(([name, w]) => ({ name, usedPercent: w.used_percent ?? w.usedPercent ?? null, resetsAt: w.resets_at ? new Date(Number(w.resets_at) * 1000).toISOString() : null }));
      if (windows.length) out.push({ type: "quota", ts, provider: "openai", source: "codex rollout token_count", allowed: null, windows });
    }
  }
  const header = { type: "session", spec: SPEC_ID, id: id ?? threadId ?? "imported-codex", created: created ?? out[0]?.ts ?? new Date().toISOString(), producer: { ...PRODUCER, importedFrom: "codex" }, ...(cwd ? { cwd } : {}) };
  const tail = [];
  if (threadId) tail.push({ type: "native", ts: out.at(-1)?.ts ?? header.created, actor: { tool: "codex" }, id: threadId, kind: "thread" });
  if (git?.branch || git?.commit_hash) tail.push({ type: "workspace", ts: out.at(-1)?.ts ?? header.created, branch: git.branch ?? null, head: git.commit_hash ?? null });
  return withDamage([header, ...out, ...tail], damaged);
}

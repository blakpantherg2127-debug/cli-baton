// cli-baton/session/1: the open session format (docs/spec/session-v1.md).
// Validation, upgrade of 0.1 records, export/import, and converters from tools' own session logs.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { compileSchema } from "./schema.js";
import { GatewayError } from "./errors.js";
import { estimateTokens } from "./tokens.js";
import { VERSION } from "./version.js";

export const SPEC_ID = "cli-baton/session/1";
export const RECORD_TYPES = ["session", "turn", "native", "note", "handoff", "checkpoint", "workspace", "command", "quota"];
export const SCHEMA = JSON.parse(readFileSync(fileURLToPath(new URL("../spec/session-v1.schema.json", import.meta.url)), "utf8"));
export const PRODUCER = { name: "cli-baton", version: VERSION };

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

export const textOfBlocks = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter((c) => c?.type === "text" || c?.type === "input_text" || c?.type === "output_text").map((c) => c.text ?? "").join("\n") : "");

/** Claude Code local session log (one JSON object per line) -> v1 records. */
// Claude Code logs more than the user's words as "user" records: hook and skill injections
// (isMeta, which also carries pasted-image paths), background-task notices, local command output,
// slash-command markup and system reminders. Keep what the user said. A slash command becomes its
// arguments (for /goal, the goal itself); a bare one (/clear, /model) is dropped. A compaction
// summary becomes a system turn: it informs the handoff but is not the goal or the latest request.
/** Stands for a message that was only a picture (D-304): dropped, the next answer seemed to come from nowhere. */
export const PICTURE_ONLY = "(a picture, sent without words)";
const isPicture = (c) => c?.type === "image" || c?.type === "input_image" || c?.type === "document";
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

// ------------------------------------------------------------- record kinds each vendor writes (D-163)
// Claude Code and Codex change their log formats without notice. An import reads what it knows and
// counts every record of a kind it doesn't, so a format change is said once instead of silently
// losing what the new records hold. The lists are the kinds seen in real logs and in their docs.
export const KNOWN_RECORDS = {
  claude: new Set(["user", "assistant", "system", "summary", "file-history-snapshot", "queue-operation", "progress", "attachment", "custom-title", "x-cli-baton",
    // Bookkeeping Claude Code and the Claude apps write, seen in 25 real logs (D-165): no conversation text.
    "api-request", "api-request-blob", "api-request-shape", "api-request-route", "atis-latch", "last-prompt", "cost-state", "tools-used",
    "session-owner", "mode", "file-history-delta", "bridge-session", "agent-name", "derived-from", "data-flow-records", "data-flow-incomplete",
    "pr-link", "call-started", "relocated", "denial-counts", "ai-title", "artifact-autoreact-ledger"]),
  claudeBlocks: new Set(["text", "tool_use", "tool_result", "thinking", "redacted_thinking", "image", "document", "server_tool_use", "web_search_tool_result", "web_fetch_tool_result", "mcp_tool_use", "mcp_tool_result", "container_upload"]),
  codex: new Set(["session_meta", "response_item", "event_msg", "turn_context", "compacted", "token_usage_record", "world_state", "inter_agent_communication_metadata"]),
  codexItems: new Set(["message", "reasoning", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output", "local_shell_call", "web_search_call", "ghost_snapshot", "compaction_summary", "additional_tools", "agent_message", "configuration_update", "tool_search_call", "tool_search_output",
    // OpenAI's server-side compaction (D-176): an encrypted summary only OpenAI can read. Codex writes both to its rollout.
    "compaction", "context_compaction", "compaction_trigger"]),
  codexEvents: new Set(["token_count", "agent_message", "user_message", "agent_reasoning", "agent_reasoning_raw_content", "agent_reasoning_section_break", "task_started", "task_complete", "turn_aborted", "exec_command_begin", "exec_command_end", "patch_apply_begin", "patch_apply_end", "web_search_begin", "web_search_end", "mcp_tool_call_begin", "mcp_tool_call_end", "entered_review_mode", "exited_review_mode", "context_compacted", "turn_diff", "plan_update", "view_image_tool_call", "stream_error", "error", "background_event", "session_configured", "shutdown_complete", "item_completed", "thread_settings_applied", "thread_goal_updated"]),
  acp: new Set(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan", "available_commands_update", "current_mode_update", "session_info_update", "usage_update", "config_option_update"])
};

/** Counts records of kinds an import doesn't know. */
function census() {
  const seen = new Map();
  return { add: (kind) => seen.set(kind, (seen.get(kind) ?? 0) + 1), result: () => ({ count: [...seen.values()].reduce((a, b) => a + b, 0), types: [...seen.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k]) => k) }) };
}
function withUnknown(records, c) {
  Object.defineProperty(records, "unknownRecords", { value: c.result(), enumerable: false });
  return records;
}

/** The one line an import says about records it skipped as unknown, or null. */
export function unknownNote(u) {
  if (!u?.count) return null;
  const names = u.types.slice(0, 6).join(", ") + (u.types.length > 6 ? `, and ${u.types.length - 6} more` : "");
  return `${u.count} record${u.count === 1 ? "" : "s"} of a kind cli-baton doesn't know yet ${u.count === 1 ? "was" : "were"} skipped: ${names}`;
}

// Claude Code logs are mostly records an import never reads (API request blobs, attachments,
// snapshots, tool output). Only user and assistant records are parsed; tool results (user records
// carrying toolUseResult) are skipped before parsing too. Claude writes compact JSON, so a
// record's own type always appears as "type":"user" / "type":"assistant".
// Claude Code writes compact JSON; a log written by another tool may put spaces around the colon, and
// was then read as 0 turns (found on a hand-made log, D-217).
const CLAUDE_KEPT_RESULT = /"toolUseResult"\s*:\s*\{\s*"(?:questions"|task"\s*:\s*\{)/; // the user's answers, a new task's number (D-227)
export const claudeTurnLine = (l) => (CLAUDE_KEPT_RESULT.test(l) || l.includes('"type":"assistant"') || (l.includes('"type":"user"') && !l.includes('"toolUseResult"'))
  || (/"type"\s*:\s*"(?:assistant|user)"/.test(l) && !/"toolUseResult"\s*:/.test(l)));

/**
 * What the user typed while Claude Code was still working (D-303), as the user record it would have been, or
 * null. It is logged only as a queued_command attachment, not as a user record (found for real: 48 of 54
 * such messages in 200 logs never reached the next agent). The same queue carries notices of background
 * tasks and messages from other sessions, which aren't the user's.
 */
export function claudeQueuedMessage(r) {
  const a = r?.type === "attachment" && r.attachment?.type === "queued_command" ? r.attachment : null;
  if (!a || a.prompt == null || (a.commandMode ?? "prompt") !== "prompt" || (a.origin?.kind ?? "human") !== "human") return null;
  return { ...r, type: "user", attachment: undefined, message: { role: "user", content: a.prompt } };
}
/** Whether a line can hold one: cheap, before parsing. */
export const claudeQueuedLine = (l) => l.includes('"queued_command"') && /"type"\s*:\s*"queued_command"/.test(l);

/** The records, with the line numbers an import read past (a damaged stretch of the vendor's log). */
function withDamage(records, damaged) {
  Object.defineProperty(records, "damagedLines", { value: damaged.lines, enumerable: false });
  return records;
}

const clipTo = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export function fromClaudeCode(text, { id } = {}) {
  const tasks = new Map(), newTasks = new Map(); // Claude's task list: number → task; call id → subject
  let tasksTs = null;
  let out = [];
  let sessionId = null, created = null, cwd = null, branch = null, lastModel = null;
  // How it ended (D-215): "answer" (the agent's final reply), "work" (a tool call or its result: cut
  // off mid-work) or "asked" (the user's message, unanswered).
  let ended = null;
  const damaged = { lines: [] };
  const unknown = census();
  // A line that isn't a turn is skipped unparsed when its kind is known; one of an unknown kind is
  // parsed to be sure, and counted. Claude writes the record's own type before its message.
  const keep = (l) => {
    if (claudeTurnLine(l) || claudeQueuedLine(l)) return true;
    const first = /"type":"([\w-]+)"/.exec(l)?.[1];
    if (first && KNOWN_RECORDS.claude.has(first)) return false;
    try { const r = JSON.parse(l.replace(/\u0000+/g, "")); if (r && typeof r.type === "string" && !KNOWN_RECORDS.claude.has(r.type)) unknown.add(r.type); } catch { /* not a record: ignored, as before */ }
    return false;
  };
  const queued = new Set(); // turns typed while it worked
  for (const rec of jsonLines(text, keep, { damaged })) {
    const typed = claudeQueuedMessage(rec), m = typed ?? rec;
    if (m.type !== "user" && m.type !== "assistant") { if (typeof m.type === "string" && !KNOWN_RECORDS.claude.has(m.type)) unknown.add(m.type); continue; }
    for (const c of Array.isArray(m.message?.content) ? m.message.content : []) if (c && typeof c.type === "string" && !KNOWN_RECORDS.claudeBlocks.has(c.type)) unknown.add(`${m.type} content ${c.type}`);
    const ts = m.timestamp ?? null;
    if (m.sessionId) sessionId ??= m.sessionId;
    if (ts) created ??= ts;
    if (m.cwd) cwd ??= m.cwd;
    if (m.gitBranch) branch = m.gitBranch;
    if (!ts || m.isSidechain) continue;
    const blocks = Array.isArray(m.message?.content) ? m.message.content : [];
    // The notice that a limit was hit is written as an answer; the session was cut off, not finished (D-227).
    if (m.type === "assistant" && m.isApiErrorMessage) ended = ended === "answer" ? "work" : ended;
    else if (m.type === "assistant") ended = blocks.some((c) => c?.type === "tool_use" || c?.type === "server_tool_use" || c?.type === "mcp_tool_use") ? "work" : textOfBlocks(m.message?.content).trim() ? "answer" : ended;
    else if (m.type === "user") ended = blocks.some((c) => c?.type === "tool_result") ? "work" : (typeof m.message?.content === "string" || blocks.some((c) => c?.type === "text" || isPicture(c))) && !m.isMeta ? "asked" : ended;
    if (m.type === "user" && m.toolUseResult?.task?.id != null) {
      const call = blocks.find((c) => c?.type === "tool_result")?.tool_use_id;
      tasks.set(String(m.toolUseResult.task.id), { text: String(newTasks.get(call) ?? m.toolUseResult.task.subject ?? ""), status: "pending" });
      tasksTs = ts;
    }
    // What the user answered when Claude asked is their decision (D-227, found for real: none reached the next agent).
    if (m.type === "user" && m.toolUseResult?.questions && m.toolUseResult.answers && typeof m.toolUseResult.answers === "object") {
      for (const [q, a] of Object.entries(m.toolUseResult.answers)) {
        const said = (Array.isArray(a) ? a.join(", ") : String(a ?? "")).trim();
        if (said) out.push({ type: "note", ts, kind: "decision", text: `Asked "${clipTo(q, 240)}", the user answered: ${clipTo(said, 400)}` });
      }
    }
    if (m.type === "user" && m.message) {
      const words = textOfBlocks(m.message.content);
      const u = claudeUserTurn(m, words) ?? (!m.isMeta && !words.trim() && blocks.some(isPicture) ? { role: "user", text: PICTURE_ONLY } : null);
      if (u) { out.push({ type: "turn", ts, ...u, ...(typed ? { whileWorking: true } : {}) }); if (typed) queued.add(out.at(-1)); }
    } else if (m.type === "assistant" && m.message) {
      lastModel = m.message.model ?? lastModel;
      const t = textOfBlocks(m.message.content);
      if (t.trim()) out.push({ type: "turn", ts, role: "assistant", text: t, actor: { tool: "claude", model: lastModel } });
      for (const c of Array.isArray(m.message.content) ? m.message.content : []) {
        if (c.type !== "tool_use") continue;
        // Claude Code on Windows runs most commands with its PowerShell tool (D-227).
        if ((c.name === "Bash" || c.name === "PowerShell") && c.input?.command) out.push({ type: "command", ts, command: String(c.input.command) });
        // The files it edited (D-216): a pickup tells them from the user's own uncommitted edits.
        // Any tool that names a file and doesn't only read it (Edit, Write, MultiEdit, NotebookEdit, and later ones).
        const edited = !["Read", "Glob", "Grep", "LS", "NotebookRead", "WebFetch", "WebSearch"].includes(c.name) ? (c.input?.file_path ?? c.input?.notebook_path ?? null) : null;
        if (edited) out.push({ type: "file", ts, path: String(edited) });
        if (c.name === "TodoWrite" && Array.isArray(c.input?.todos)) out.push({ type: "workspace", ts, todos: c.input.todos.map((x) => ({ text: x.content ?? "", status: x.status ?? "pending" })) });
        // Newer Claude Code keeps its list with TaskCreate and TaskUpdate instead (D-227).
        if (c.name === "TaskCreate" && c.input?.subject) newTasks.set(c.id, String(c.input.subject));
        if (c.name === "TaskUpdate" && tasks.has(String(c.input?.taskId))) {
          const id = String(c.input.taskId), t = tasks.get(id);
          if (c.input.status === "deleted") tasks.delete(id);
          else tasks.set(id, { text: c.input.subject ? String(c.input.subject) : t.text, status: c.input.status ?? t.status });
          tasksTs = ts;
        }
      }
    }
  }
  // Sometimes Claude Code writes such a message down as an ordinary one too: that one is kept.
  if (queued.size) {
    const said = new Set(out.filter((x) => x.type === "turn" && x.role === "user" && !queued.has(x)).map((x) => x.text));
    out = out.filter((x) => !queued.has(x) || !said.has(x.text));
  }
  if (tasksTs) out.push({ type: "workspace", ts: tasksTs, todos: [...tasks.values()] });
  const header = { type: "session", spec: SPEC_ID, id: id ?? sessionId ?? "imported-claude", created: created ?? new Date().toISOString(), producer: { ...PRODUCER, importedFrom: "claude" }, ...(cwd ? { cwd } : {}), ...(ended ? { ended } : {}) };
  const tail = [];
  if (sessionId) tail.push({ type: "native", ts: out.at(-1)?.ts ?? header.created, actor: { tool: "claude" }, id: sessionId, kind: "session" });
  if (branch) tail.push({ type: "workspace", ts: out.at(-1)?.ts ?? header.created, branch });
  return withUnknown(withDamage([header, ...out, ...tail], damaged), unknown);
}

// Codex logs injected context as user messages too: AGENTS.md text, environment and permission
// blocks, aborted-turn notices, app events. The Codex app wraps what the user typed after a
// "## My request for Codex:" heading, below context (selected text, pasted files, the in-app
// browser). Keep the request, plus a short quote of a selection or annotation it refers to; drop
// attachment paths and browser state. An answer to the agent's question keeps question and answer.
const CODEX_NOISE = /^(?:<(?:environment_context|user_instructions|permissions|turn_aborted|external_[a-z_]+)\b|# AGENTS\.md instructions\b)/;
export function codexUserText(raw) {
  // Codex wraps a picture in tags of its own ("<image name=[Image #1] path=…>", seen in 0.180.0).
  const t = String(raw ?? "").replace(/<image name=\[[^\]\n]*\][^>\n]*>\s*(?:<\/image>\s*)?/g, "").trim();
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
const CODEX_ITEMS = new Set(["message", "function_call", "custom_tool_call", "function_call_output", "custom_tool_call_output"]);
function codexTurnLine(l, unknown) {
  const m = CODEX_HEAD.exec(l.slice(0, 160));
  if (!m) return true;
  const [, t, pt] = m;
  if (unknown) codexKind(t, pt, unknown);
  if (t === "session_meta" || t === "compacted") return true;
  if (t === "response_item") return pt === undefined || CODEX_ITEMS.has(pt);
  if (t === "event_msg") return pt === undefined || pt === "token_count" || pt === "thread_goal_updated" || (pt === "task_complete" && l.includes('"usage_limit_exceeded"'));
  return false;
}

/** HTML character references Codex leaves in a goal ("&#x20;go ahead…"). */
function decodeEntities(t) {
  return t.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** Counts a Codex record whose kind (or payload kind) isn't known. */
function codexKind(t, pt, unknown) {
  if (!KNOWN_RECORDS.codex.has(t)) unknown.add(t);
  else if (t === "response_item" && pt && !KNOWN_RECORDS.codexItems.has(pt)) unknown.add(`response_item ${pt}`);
  else if (t === "event_msg" && pt && !KNOWN_RECORDS.codexEvents.has(pt)) unknown.add(`event_msg ${pt}`);
}

// ---------------------------------------------------------------- Codex compaction (D-176)
// When Codex compacts a session, its rollout gets a `compacted` row: `message` is Codex's summary,
// and `replacement_history` the history the session goes on with. When OpenAI's servers compacted
// it, `message` is empty and the summary is an encrypted `compaction` item only OpenAI can read. The
// import then rebuilds a readable stand-in, marked as one: what the user asked (the messages Codex
// kept), the conversation just before the compaction, and the last reply. The turns before it stay
// in the rollout, so `cli-baton hist` still has them word for word.
export const CODEX_STAND_IN = "Codex's own summary is encrypted; rebuilt from what's readable.";
const STAND_IN_TOKENS = 12000;

/** A tool's output as Codex records it: plain text, or JSON with an `output` field. */
function codexOutput(v) {
  if (typeof v !== "string") return textOfBlocks(v);
  try { const o = JSON.parse(v); if (o && typeof o.output === "string") return o.output; } catch { /* plain text */ }
  return v;
}

/** The first line of a tool's output that says something (not blank, not only punctuation). */
export function firstMeaningfulLine(out) {
  for (const l of String(out ?? "").split(/\r?\n/)) {
    const t = l.trim();
    if (t && /[A-Za-z0-9]/.test(t) && !/^>\s/.test(t)) return clipText(t, 200);
  }
  return "";
}

/** The system turn a `compacted` row becomes: Codex's own summary when readable, else a stand-in. */
export function codexCompaction(p, convo, ts) {
  const summary = String(p?.message ?? "").trim();
  if (summary) return { type: "turn", ts, role: "system", text: `Summary of the earlier conversation (Codex's own):\n${summary}`, compaction: "codex" };
  const kept = [];
  for (const it of Array.isArray(p?.replacement_history) ? p.replacement_history : []) {
    if (it?.type !== "message" || it.role !== "user") continue;
    const t = codexUserText(textOfBlocks(it.content));
    if (t && !kept.includes(t)) kept.push(t);
  }
  const encrypted = (p?.replacement_history ?? []).some((it) => it?.type === "compaction" || it?.type === "context_compaction");
  // A row with neither a summary nor an encrypted one (older Codex versions) carries nothing to rebuild.
  if (!encrypted) return null;
  // The conversation just before the compaction, newest first until the budget is spent; the last
  // reply is always kept, whole.
  const lines = [];
  let used = 0;
  const lastReply = convo.findLastIndex((x) => x.role === "assistant");
  for (let i = convo.length - 1; i >= 0; i--) {
    const x = convo[i];
    const line = x.call ? `  → ${x.call}: ${clipText(String(x.input).replace(/\s+/g, " "), 200)}${x.output ? `\n    ${x.output}` : ""}` : `${x.role === "user" ? "User" : "Assistant"}: ${x.text}`;
    const cost = estimateTokens(line);
    if (used + cost > STAND_IN_TOKENS && i !== lastReply) { if (i < lastReply) break; continue; }
    lines.unshift(line);
    used += cost;
  }
  const parts = [CODEX_STAND_IN];
  if (kept.length) parts.push(`1. Primary Request and Intent:\n${kept[0]}`, `6. All User Messages:\n${kept.map((k) => `- ${k.replace(/\n+/g, " ")}`).join("\n")}`);
  if (lines.length) parts.push(`8. Current Work:\nThe conversation just before the compaction:\n${lines.join("\n")}`);
  return { type: "turn", ts, role: "system", text: parts.join("\n\n"), compaction: "codex-encrypted" };
}

// Codex names patched files relative to the folder it ran in. Kept as a full path, so a relay working
// from the repository's root still knows them when the session ran in a subfolder (D-217).
const inSession = (cwd, p) => (!cwd || /^(?:[A-Za-z]:[\\/]|[\\/])/.test(p) ? p : `${String(cwd).replace(/[\\/]+$/, "")}/${p}`);

/**
 * The files a patch names, as it spells them. In an exec call's code the patch is a string: its lines end in a
 * written-out \\n and a Windows path has doubled backslashes (found for real: 33 of 367 patches, each read as "C:",
 * so the session's own edits looked like someone else's, D-305). A patch as it is has real lines and single ones.
 */
export function patchedFiles(text) {
  if (!/\*\*\* Begin Patch/.test(text)) return [];
  const lines = /\*\*\* Begin Patch\r?\n/.test(text)
    ? text.matchAll(/^\*\*\* (?:Add|Update|Delete) File: ([^\n\r"]+)/gm)
    : text.matchAll(/\*\*\* (?:Add|Update|Delete) File: ((?:[^\n\r"\\]|\\\\)+?)(?=\\[nr]|[\n\r"]|$)/g);
  return [...lines].map((m) => m[1].replace(/\\\\/g, "\\").trim()).filter(Boolean);
}

export function fromCodexRollout(text, { id } = {}) {
  const out = [];
  let goal = null, goalTs = null;
  let threadId = null, created = null, cwd = null, git = null, cliVersion = null;
  const damaged = { lines: [] };
  const unknown = census();
  // Whether the line just kept was read by its first bytes (and so already counted). jsonLines parses
  // and yields a kept line right after asking about it, so this always describes the record in hand.
  let fast = false;
  const keep = (l) => { fast = CODEX_HEAD.test(l.slice(0, 160)); return codexTurnLine(l, unknown); };
  // What was said since the last compaction, for a stand-in when Codex's own summary is encrypted (D-176).
  let convo = [];
  let ended = null; // as for Claude Code (D-215): "answer", "work" or "asked"
  for (const m of jsonLines(text, keep, { damaged })) {
    const ts = m.timestamp ?? null;
    const p = m.payload ?? {};
    // A line in a shape the fast path didn't recognize is counted here, from what it parsed to.
    if (!fast) codexKind(String(m.type ?? "(no type)"), typeof p.type === "string" ? p.type : undefined, unknown);
    if (m.type === "session_meta") { threadId = p.id ?? p.session_id ?? threadId; created = p.timestamp ?? ts ?? created; cwd = p.cwd ?? cwd; git = p.git ?? git; cliVersion = p.cli_version ?? cliVersion; continue; }
    if (!ts) continue;
    if (m.type === "compacted") {
      const turn = codexCompaction(p, convo, ts ?? out.at(-1)?.ts ?? created);
      if (turn) out.push(turn);
      convo = [];
      continue;
    }
    if (m.type === "response_item" && p.type === "message" && (p.role === "user" || p.role === "assistant")) {
      const t = p.role === "user" ? codexUserText(textOfBlocks(p.content)) ?? (Array.isArray(p.content) && p.content.some(isPicture) ? PICTURE_ONLY : null) : textOfBlocks(p.content);
      if (t && t.trim()) { out.push({ type: "turn", ts, role: p.role, text: t, ...(p.role === "assistant" ? { actor: { tool: "codex" } } : {}) }); convo.push({ role: p.role, text: t }); ended = p.role === "assistant" ? "answer" : "asked"; }
    } else if (m.type === "response_item" && (p.type === "function_call_output" || p.type === "custom_tool_call_output")) {
      ended = "work";
      const call = convo.findLast((x) => x.call && x.id === p.call_id);
      if (call) call.output = firstMeaningfulLine(codexOutput(p.output));
    } else if (m.type === "response_item" && (p.type === "function_call" || p.type === "custom_tool_call")) {
      let cmd = p.input ?? p.arguments ?? "";
      try { const a = JSON.parse(p.arguments ?? "{}"); cmd = Array.isArray(a.command) ? a.command.join(" ") : a.cmd ?? a.command ?? cmd; } catch { /* plain input */ }
      convo.push({ call: p.name ?? p.type, id: p.call_id, input: typeof cmd === "string" ? cmd : JSON.stringify(cmd) });
      ended = "work";
      if (cmd && /shell|exec/.test(p.name ?? "")) out.push({ type: "command", ts, command: String(cmd).slice(0, 2000) });
      // The files a patch edited (D-216), as for Claude Code.
      // Newer Codex wraps the patch in an `exec` call's code, as a string with escaped newlines (found
      // for real), so the markers are matched anywhere in the input.
      const patchText = String(p.input ?? p.arguments ?? "");
      for (const f of patchedFiles(patchText)) out.push({ type: "file", ts, path: inSession(cwd, f) });
    } else if (m.type === "event_msg" && p.type === "thread_goal_updated" && p.goal) {
      // Codex's own /goal (D-165): the latest active objective is the session's goal.
      const o = decodeEntities(String(p.goal.objective ?? "")).trim();
      goal = p.goal.status && p.goal.status !== "active" ? null : (o || null);
      goalTs = ts;
    } else if (m.type === "event_msg" && p.type === "task_complete" && p.error?.codex_error_info === "usage_limit_exceeded") {
      if (ended === "answer") ended = "work"; // the limit cut the turn off after a message (D-227)
    } else if (m.type === "event_msg" && p.type === "token_count" && p.rate_limits) {
      const r = p.rate_limits;
      const windows = [["primary", r.primary], ["secondary", r.secondary]].filter(([, w]) => w).map(([name, w]) => ({ name, usedPercent: w.used_percent ?? w.usedPercent ?? null, resetsAt: w.resets_at ? new Date(Number(w.resets_at) * 1000).toISOString() : null }));
      if (windows.length) out.push({ type: "quota", ts, provider: "openai", source: "codex rollout token_count", allowed: null, windows });
    }
  }
  const header = { type: "session", spec: SPEC_ID, id: id ?? threadId ?? "imported-codex", created: created ?? out[0]?.ts ?? new Date().toISOString(), producer: { ...PRODUCER, importedFrom: "codex" }, ...(cwd ? { cwd } : {}), ...(ended ? { ended } : {}) };
  const tail = [];
  if (goal) tail.push({ type: "note", ts: goalTs ?? out.at(-1)?.ts ?? header.created, kind: "goal", text: goal.slice(0, 4000) });
  if (threadId) tail.push({ type: "native", ts: out.at(-1)?.ts ?? header.created, actor: { tool: "codex" }, id: threadId, kind: "thread" });
  if (git?.branch || git?.commit_hash) tail.push({ type: "workspace", ts: out.at(-1)?.ts ?? header.created, branch: git.branch ?? null, head: git.commit_hash ?? null });
  const records = withUnknown(withDamage([header, ...out, ...tail], damaged), unknown);
  Object.defineProperty(records, "cliVersion", { value: cliVersion, enumerable: false });
  return records;
}

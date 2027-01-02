// `cli-baton hist` and the MCP tool baton_history (D-175): every exact turn of a session, on demand.
// A handoff stays compact; what the budget left out is still one command away. Turns are numbered
// from 1 over the session's turn records (the user's, the agent's, and a compaction's system turn),
// using the same converters as an import, so a number means the same turn in the agent's own log
// and in cli-baton's stored copy of it. The agent's log is read while it is on this machine: it
// holds the tool calls and their output too, and every turn, also those before a compaction.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { GatewayError } from "./errors.js";
import { jsonLines } from "./spec.js";
import { FROM_LOG } from "./agent-logs.js";
import { agyRecords, agySessions } from "./agy-store.js";
import { exportFromDb, openCodeDbPath, openCodeDbSessions } from "./opencode-db.js";
import { PICKED_UP, claudeProjectsDir, codexSessionsDir, latestSession, samePath } from "./locate.js";
import { SELF } from "./self.js";
import { homeOf } from "./home.js";

const ID_IN_NAME = /([0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12})\.jsonl$/i;
const tsMs = (ts) => (typeof ts === "number" ? ts : Date.parse(ts));
const text = (v) => (typeof v === "string" ? v : Array.isArray(v) ? v.map((c) => (typeof c === "string" ? c : c?.text ?? (c?.type === "image" ? "[image]" : ""))).filter(Boolean).join("\n") : v == null ? "" : JSON.stringify(v));

/** The tool calls in a Claude Code log, with their output: [{ ts, name, input, output }]. */
function claudeTools(log) {
  const calls = [], byId = new Map();
  const keep = (l) => l.includes('"tool_use"') || l.includes('"tool_result"');
  for (const m of jsonLines(log, keep, { damaged: { lines: [] } })) {
    if (m.isSidechain || !m.timestamp) continue;
    for (const c of Array.isArray(m.message?.content) ? m.message.content : []) {
      if (m.type === "assistant" && c?.type === "tool_use") {
        const call = { ts: m.timestamp, name: c.name ?? "tool", input: toolInput(c.input), output: null };
        calls.push(call);
        if (c.id) byId.set(c.id, call);
      } else if (m.type === "user" && c?.type === "tool_result") {
        const call = byId.get(c.tool_use_id);
        if (call) call.output = text(c.content);
      }
    }
  }
  return calls;
}

/** The tool calls in a Codex rollout, with their output. */
function codexTools(log) {
  const calls = [], byId = new Map();
  const keep = (l) => /"type":"(?:function_call|custom_tool_call|local_shell_call|function_call_output|custom_tool_call_output)"/.test(l.slice(0, 200));
  for (const m of jsonLines(log, keep, { damaged: { lines: [] } })) {
    const p = m.payload ?? {};
    if (!m.timestamp) continue;
    if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
      let input = p.input ?? p.arguments ?? p.action ?? "";
      try { const a = JSON.parse(p.arguments ?? "null"); if (a) input = Array.isArray(a.command) ? a.command.join(" ") : a.cmd ?? a.command ?? a; } catch { /* plain input */ }
      const call = { ts: m.timestamp, name: p.name ?? p.type, input: toolInput(input), output: null };
      calls.push(call);
      if (p.call_id) byId.set(p.call_id, call);
    } else {
      const call = byId.get(p.call_id);
      if (!call) continue;
      let out = p.output;
      try { const o = JSON.parse(out); if (o && typeof o.output === "string") out = o.output; } catch { /* plain output */ }
      call.output = text(out);
    }
  }
  return calls;
}

/** A tool's input on one line: a command, a path, or compact JSON. */
function toolInput(v) {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object") return String(v ?? "");
  const one = v.command ?? v.cmd ?? v.file_path ?? v.path ?? v.pattern ?? v.url ?? v.query;
  return typeof one === "string" ? one : Array.isArray(one) ? one.join(" ") : JSON.stringify(v);
}

/**
 * Numbered turns from v1 records: [{ n, role, ts, text, by, tools: [] }]. Tool calls (or, from a
 * stored session, the commands it recorded) are attached to the turn they came after.
 */
export function numberTurns(records, tools = null) {
  const turns = records.filter((r) => r.type === "turn").map((r, i) => ({ n: i + 1, role: r.role, ts: r.ts ?? null, text: String(r.text ?? ""), by: r.actor?.target ?? r.actor?.tool ?? null, tools: [] }));
  const list = tools ?? records.filter((r) => r.type === "command" && r.command).map((r) => ({ ts: r.ts, name: "command", input: String(r.command), output: null }));
  for (const t of list) {
    const at = tsMs(t.ts);
    if (!Number.isFinite(at)) continue;
    let host = null;
    for (const turn of turns) { if (Number.isFinite(tsMs(turn.ts)) && tsMs(turn.ts) <= at) host = turn; else if (host) break; }
    (host ?? turns[0])?.tools.push(t);
  }
  return turns;
}

/** The turns of an agent's own log; Claude Code's and Codex's with what their tools printed. */
export const logTurns = (tool, log) => numberTurns(FROM_LOG[tool](log), { claude: claudeTools, codex: codexTools }[tool]?.(log));

/** A folder's newest session, of whichever agent, read where that agent keeps it: { tool, id, file, at, turns() }. */
async function newestHere(cwd, env) {
  const log = latestSession(cwd, { env }), agy = agySessions(env).find((s) => s.person && samePath(s.cwd, cwd)), [oc] = await openCodeDbSessions(cwd, env);
  return [
    log && { ...log, at: log.mtime, turns: () => logTurns(log.tool, readFileSync(log.file, "utf8")) },
    agy && { ...agy, tool: "agy", turns: () => numberTurns(agyRecords(agy.file, { cwd })) },
    oc && { ...oc, file: openCodeDbPath(env), at: oc.mtime, turns: async () => logTurns("opencode", JSON.stringify(await exportFromDb(oc.id, env))) }
  ].filter(Boolean).sort((a, b) => b.at - a.at)[0];
}

/** Every Claude Code log on this machine whose session id starts with `prefix`. */
function claudeLogs(prefix, env) {
  const root = claudeProjectsDir(env);
  if (!existsSync(root)) return [];
  const out = [];
  for (const d of safeList(root)) for (const f of safeList(join(root, d))) if (f.endsWith(".jsonl") && f.toLowerCase().startsWith(prefix.toLowerCase())) out.push({ tool: "claude", file: join(root, d, f), id: f.slice(0, -6) });
  return out;
}

/** Every Codex rollout on this machine whose thread id starts with `prefix` (sessions/YYYY/MM/DD). */
function codexLogs(prefix, env) {
  const root = codexSessionsDir(env);
  const out = [];
  const walk = (dir, depth) => {
    for (const f of safeList(dir)) {
      const p = join(dir, f);
      if (depth < 3) { walk(p, depth + 1); continue; }
      const id = ID_IN_NAME.exec(f)?.[1];
      if (f.startsWith("rollout-") && id && id.toLowerCase().startsWith(prefix.toLowerCase())) out.push({ tool: "codex", file: p, id });
    }
  };
  if (existsSync(root)) walk(root, 0);
  return out;
}

function safeList(dir) { try { return statSync(dir).isDirectory() ? readdirSync(dir) : []; } catch { return []; } }

/**
 * What `hist <session>` reads: { id, label, turns, from }. `session` is "latest" (this folder's newest
 * session of any agent), a cli-baton session id, or a Claude Code / Codex session id or its prefix.
 */
export async function resolveHistory(gw, session, { cwd = process.cwd(), env = process.env } = {}) {
  const want = String(session ?? "").trim();
  if (!want) throw new GatewayError(`usage: ${SELF} hist <session> [N | from to | --grep text] [--json]`, { code: "INVALID_REQUEST" });
  const store = gw.sessionStore;
  if (want === "latest") {
    const s = await newestHere(cwd, env);
    if (s) return { id: importedAs(store, s.id) ?? s.id, label: `${PICKED_UP[s.tool]} log`, from: "log", file: s.file, turns: await s.turns() };
    const own = store.list().find((s) => { try { return samePath(store.load(s.id).meta?.cwd, cwd); } catch { return false; } });
    if (own) return fromStore(store, own.id);
    throw new GatewayError(`no agent's session found for ${cwd}`, { code: "INVALID_REQUEST", hint: `Run it from the folder where you used the agent, or pass a session id (${SELF} sessions list).` });
  }
  if (/^[A-Za-z0-9._-]{1,128}$/.test(want) && store.exists(want)) {
    // An imported session reads from the agent's own log while it is here and still agrees with
    // the stored copy (same turns, in order): the log also has the tool output.
    const s = store.load(want);
    const from = s.meta?.producer?.importedFrom;
    const sourceId = from ? s.sources?.[from] : null;
    if (sourceId && (from === "claude" || from === "codex")) {
      const log = (from === "claude" ? claudeLogs(sourceId, env) : codexLogs(sourceId, env)).find((x) => x.id === sourceId);
      if (log) {
        const viaLog = fromLog(log, store, want);
        if (agrees(s.turns, viaLog.turns)) return viaLog;
      }
    }
    return fromStore(store, want);
  }
  if (want.length < 4) throw new GatewayError(`"${want}" is too short to find a session by; give at least 4 characters of its id`, { code: "INVALID_REQUEST" });
  const logs = [...claudeLogs(want, env), ...codexLogs(want, env)];
  const ids = new Set(logs.map((l) => l.id));
  if (ids.size > 1) throw new GatewayError(`"${want}" matches ${ids.size} sessions: ${[...ids].slice(0, 6).join(", ")}`, { code: "INVALID_REQUEST", hint: "Give more of the id." });
  if (logs.length) return fromLog(logs[0], store);
  // A tool session id that is no longer on this machine, but was imported or run by cli-baton.
  for (const { id } of store.list()) {
    try {
      const s = store.load(id);
      if ([...Object.values(s.sources ?? {}), ...Object.values(s.natives ?? {})].some((x) => String(x).toLowerCase().startsWith(want.toLowerCase()))) return fromStore(store, id);
    } catch { /* unreadable session: skip */ }
  }
  throw new GatewayError(`no session "${want}" here`, { code: "INVALID_REQUEST", hint: `${SELF} sessions list shows cli-baton's sessions; a Claude Code or Codex session id (or its first characters) works while its log is on this machine.` });
}

/** The stored turns are the log's first turns, by role and time. */
function agrees(stored, fromLogTurns) {
  if (stored.length > fromLogTurns.length) return false;
  return stored.every((t, i) => t.role === fromLogTurns[i].role && tsMs(t.ts) === tsMs(fromLogTurns[i].ts));
}

function fromLog(log, store, id = null) {
  const owner = id ?? importedAs(store, log.id);
  return { id: owner ?? log.id, label: `${PICKED_UP[log.tool]} log`, from: "log", file: log.file, turns: logTurns(log.tool, readFileSync(log.file, "utf8")) };
}
function fromStore(store, id) {
  return { id, label: "cli-baton's stored session", from: "store", turns: numberTurns(store.records(id)) };
}
function importedAs(store, sourceId) {
  for (const { id } of store.list()) {
    try { if (Object.values(store.load(id).sources ?? {}).includes(String(sourceId))) return id; } catch { /* skip */ }
  }
  return null;
}

/**
 * Picks turns: no selector lists the user's prompts; `n` is one turn in full; `from`/`to` a range;
 * `grep` the turns containing the text (case-insensitive, in the words or the tools).
 */
export function selectTurns(turns, { n, from, to, grep } = {}) {
  if (grep) {
    const q = String(grep).toLowerCase();
    return { mode: "range", turns: turns.filter((t) => t.text.toLowerCase().includes(q) || t.tools.some((x) => `${x.input}\n${x.output ?? ""}`.toLowerCase().includes(q))) };
  }
  const check = (k) => { if (!Number.isInteger(k) || k < 1 || k > turns.length) throw new GatewayError(`turn ${k} is out of range: this session has turns 1 to ${turns.length}`, { code: "INVALID_REQUEST" }); return k; };
  if (from != null) { const a = check(from), b = check(to ?? from); return { mode: "range", turns: turns.slice(Math.min(a, b) - 1, Math.max(a, b)) }; }
  if (n != null) return { mode: "full", turns: [turns[check(n) - 1]] };
  return { mode: "list", turns: turns.filter((t) => t.role === "user") };
}

/** Shortens a tool's output, saying how much was left out. */
export function shorten(out, max) {
  const s = String(out ?? "");
  if (s.length <= max) return { text: s, cut: 0 };
  const head = s.slice(0, Math.floor(max * 0.7)), tail = s.slice(s.length - Math.floor(max * 0.3));
  const cut = s.length - head.length - tail.length;
  return { text: `${head}\n[… ${cut} characters of output shortened …]\n${tail}`, cut };
}

const LIMIT = { full: 8000, range: 600 };

/** Plain-text rendering of a selection. */
export function renderHistory(h, sel) {
  const lines = [`Session ${h.id} (${h.label}, ${h.turns.length} turns)`];
  if (sel.mode === "list") {
    if (!sel.turns.length) lines.push("No prompts from the user in this session.");
    for (const t of sel.turns) lines.push(`#${t.n}  ${t.ts ? `${String(t.ts).slice(0, 16).replace("T", " ")}  ` : ""}${oneLine(t.text, 160)}`);
    lines.push(`One turn in full: ${SELF} hist ${h.id} <N>   a range: <from> <to>   search: --grep <text>`);
    return lines.join("\n");
  }
  if (!sel.turns.length) lines.push("No turns match.");
  for (const t of sel.turns) {
    lines.push("", `#${t.n} ${t.role}${t.by ? ` (${t.by})` : ""}${t.ts ? ` · ${t.ts}` : ""}`, t.text);
    for (const x of t.tools) {
      lines.push(`  → ${x.name}: ${oneLine(x.input, 300)}`);
      if (x.output != null && x.output !== "") lines.push(indent(shorten(x.output, LIMIT[sel.mode]).text));
    }
  }
  return lines.join("\n");
}

/** JSON rendering: the same turns, tool output shortened the same way and flagged. */
export function historyJson(h, sel) {
  return {
    session: h.id, source: h.from, turnCount: h.turns.length, mode: sel.mode,
    turns: sel.turns.map((t) => ({ n: t.n, role: t.role, ts: t.ts, by: t.by, text: t.text, tools: sel.mode === "list" ? undefined : t.tools.map((x) => { const o = shorten(x.output ?? "", LIMIT[sel.mode]); return { name: x.name, input: x.input, output: x.output == null ? null : o.text, shortened: o.cut > 0 }; }) }))
  };
}

const oneLine = (s, n) => { const x = String(s ?? "").replace(/\s+/g, " ").trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const indent = (s) => s.split("\n").map((l) => `    ${l}`).join("\n");

/** Parses `hist` arguments after the session: N, from to, --grep text, --json. */
export function parseHistArgs(args) {
  const out = { json: false };
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") out.json = true;
    else if (args[i] === "--grep") { out.grep = args[++i]; if (!out.grep) throw new GatewayError("--grep needs the text to look for", { code: "INVALID_REQUEST" }); }
    else rest.push(args[i]);
  }
  const nums = rest.map((x) => { if (!/^\d+$/.test(x)) throw new GatewayError(`"${x}" is not a turn number`, { code: "INVALID_REQUEST" }); return Number(x); });
  if (nums.length > 2) throw new GatewayError("give one turn number, or a range as two numbers", { code: "INVALID_REQUEST" });
  if (nums.length === 1) out.n = nums[0];
  if (nums.length === 2) { out.from = nums[0]; out.to = nums[1]; }
  return out;
}

/** Whether the user registered cli-baton's MCP server with this agent (so it has baton_history). */
export function hasBatonMcp(tool, env = process.env) {
  const home = homeOf(env);
  try {
    if (tool === "claude") {
      const f = join(env.CLAUDE_CONFIG_DIR || home, ".claude.json");
      return existsSync(f) && /"cli-baton"\s*:\s*\{/.test(readFileSync(f, "utf8"));
    }
    if (tool === "codex") {
      const f = join(env.CODEX_HOME || join(home, ".codex"), "config.toml");
      return existsSync(f) && /^\[mcp_servers\.(?:"cli-baton"|cli-baton)\]/m.test(readFileSync(f, "utf8"));
    }
  } catch { /* unreadable: say nothing about the tool */ }
  return false;
}

/** The handoff's last line: how to get an exact earlier turn, naming the session (about 30 tokens). */
export function historyLine(id, { mcp = false, compact = false } = {}) {
  if (compact) return `Exact turns: ${SELF} hist ${id} N${mcp ? " (MCP baton_history)" : ""}.`;
  return `Exact earlier turns: ${SELF} hist ${id} N (or --grep text${mcp ? "; MCP baton_history" : ""}).`;
}


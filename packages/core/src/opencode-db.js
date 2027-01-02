// OpenCode's sessions, read from its own database (D-183): the desktop app and the `opencode`
// command share it. The desktop app alone has no command to export a session with; its sessions live in
// <data>/opencode/opencode.db (SQLite: `session`, `message`, `part`). They are read only, with
// Node's built-in SQLite (Node 22.13+, no dependency), and turned into the shape of an
// `opencode export`, so one importer reads both.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { classifyText, parseResetTime } from "./errors.js";
import { homeOf } from "./home.js";
import { folderKey } from "./locate.js";
import { refusalLine } from "./opencode-log.js";
import { sqlite } from "./sqlite.js";
import { defaultSharedDir } from "./state.js";

/** Where OpenCode keeps its database: $XDG_DATA_HOME/opencode, else ~/.local/share/opencode. */
export const openCodeDbPath = (env = process.env, platform = process.platform) => join(env.XDG_DATA_HOME || join(homeOf(env, platform), ".local", "share"), "opencode", "opencode.db");

/** Opens the database read-only, or null (no database, or a Node without SQLite). */
function open(env) {
  const file = openCodeDbPath(env);
  if (!existsSync(file)) return null;
  try { return new (sqlite().DatabaseSync)(file, { readOnly: true }); } catch { return null; }
}

const json = (s) => { try { return JSON.parse(s); } catch { return null; } };

/**
 * A session's last message and when it last did something: (row) => { m, at }. Its own time alone won't do: that moves
 * when you ask, and not while it works on the answer, for hours maybe.
 */
function activity(db) {
  const last = db.prepare("SELECT * FROM message WHERE session_id = ? ORDER BY time_created DESC, id DESC LIMIT 1"), parts = db.prepare("SELECT MAX(time_updated) AS at FROM part WHERE message_id = ?");
  return (s) => { const m = last.get(s.id); return { m, at: Math.max(Number(s.time_updated) || 0, Number(m?.time_updated) || 0, m ? Number(parts.get(m.id).at) || 0 : 0) }; };
}

/** OpenCode's sessions for a folder, without those of its helper agents, newest first: [{ tool, id, mtime, title }]. */
export async function openCodeDbSessions(cwd, env = process.env) {
  const db = open(env);
  if (!db) return [];
  try {
    const did = activity(db), at = folderKey(cwd), here = new Map(); // each folder asked of the disk once
    const isHere = (dir) => { if (!here.has(dir)) here.set(dir, folderKey(dir) === at); return here.get(dir); };
    return db.prepare("SELECT * FROM session WHERE time_archived IS NULL").all()
      .filter((s) => s.directory && !s.parent_id && isHere(s.directory))
      .map((s) => ({ tool: "opencode", id: s.id, mtime: did(s).at, title: s.title ?? null }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch { return []; } finally { db.close(); }
}

/** The title of the sessions cli-baton starts itself. */
export const OWN_TITLE = "cli-baton";

/**
 * The models you used in OpenCode, last used first: [{ model: "provider/model", at }]. Only those that
 * answered, and not in a session cli-baton started: there it chose the model, not you (D-229).
 */
export async function openCodeModelsUsed(env = process.env) {
  const db = open(env);
  if (!db) return [];
  try {
    const rows = db.prepare("SELECT m.time_created AS at, m.data AS data FROM (SELECT * FROM message ORDER BY time_created DESC LIMIT 2000) m JOIN session s ON s.id = m.session_id WHERE COALESCE(s.title, '') <> ? ORDER BY m.time_created DESC").all(OWN_TITLE);
    const seen = new Map();
    for (const r of rows) {
      const d = json(r.data);
      if (d?.role !== "assistant" || !d.modelID || !d.providerID || d.error || !d.finish) continue;
      const model = `${d.providerID}/${d.modelID}`;
      if (!seen.has(model)) seen.set(model, { model, at: Number(r.at) || 0 });
    }
    return [...seen.values()];
  } catch { return []; } finally { db.close(); }
}

/** One session as an `opencode export` ({ info, messages }), or null. */
export async function exportFromDb(id, env = process.env) {
  const db = open(env);
  if (!db) return null;
  try { return exported(db, id); } catch { return null; } finally { db.close(); }
}

function exported(db, id) {
  const s = db.prepare("SELECT id, directory, title, time_created, time_updated FROM session WHERE id = ?").get(id);
  if (!s) return null;
  const messages = db.prepare("SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created, id").all(id);
  const parts = db.prepare("SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created, id").all(id);
  const byMessage = new Map();
  for (const p of parts) { const d = json(p.data); if (d) (byMessage.get(p.message_id) ?? byMessage.set(p.message_id, []).get(p.message_id)).push(d); }
  let model = null;
  const out = [];
  for (const m of messages) {
    const d = json(m.data) ?? {};
    if (d.role === "assistant" && d.modelID) model = { id: d.modelID, providerID: d.providerID ?? null };
    out.push({ info: { ...d, id: m.id, time: { created: Number(d.time?.created ?? m.time_created) || 0 } }, parts: byMessage.get(m.id) ?? [] });
  }
  return {
    info: { id: s.id, title: s.title ?? null, time: { created: Number(s.time_created) || 0, updated: Number(s.time_updated) || 0 }, location: { directory: s.directory }, ...(model ? { model } : {}) },
    messages: out
  };
}

const exportDir = (env) => join(defaultSharedDir(env), "work", "opencode");

/** The session written out as an export file (for the importer that reads files), or null. */
export async function exportFileFromDb(id, env = process.env, dir = exportDir(env)) {
  const data = await exportFromDb(id, env);
  return data && writeExport(data, id, dir);
}

const KEEP_MS = 30 * 86400000;
function writeExport(data, id, dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Nobody picks up a task that old, and a copy can hold a whole session.
  for (const f of readdirSync(dir)) if (f.endsWith(".json") && Date.now() - (sizeOf(join(dir, f))?.mtime ?? Date.now()) > KEEP_MS) rmSync(join(dir, f), { force: true });
  const file = join(dir, `${String(id).replace(/[^A-Za-z0-9_-]/g, "")}.json`);
  writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  return file;
}

/** The last thing the person asked in an exported session, or null. */
export function openCodeAsk(file) {
  const said = (m) => (m.parts ?? []).filter((p) => p.type === "text" && !p.synthetic).map((p) => p.text).join(" ").trim();
  try { const { messages } = json(readFileSync(file, "utf8")); return said(messages.findLast((m) => m.info?.role === "user" && said(m)) ?? {}) || null; } catch { return null; }
}

// --- at a limit (D-413)

const logDir = (env) => join(dirname(openCodeDbPath(env)), "log");
const logs = (env) => { try { return readdirSync(logDir(env)).filter((f) => f.endsWith(".log")).map((f) => join(logDir(env), f)); } catch { return []; } };
const sizeOf = (f) => { try { const s = statSync(f); return { size: s.size, mtime: s.mtimeMs }; } catch { return null; } };

/** Changes when OpenCode wrote anything, to its database or its log. */
export function openCodeStamp(env = process.env) {
  const db = openCodeDbPath(env);
  return [db, `${db}-wal`, ...logs(env)].map((f) => { const s = sizeOf(f); return s ? `${s.size}:${s.mtime}` : "-"; }).join("|");
}

const LOG_TAIL = 8 * 1024 * 1024;
const read = new Map(); // a log → { size, mtime, last: what was last refused, by session }
/** The last refused request of each session, from the logs written since `since`. Only what was added is read again. */
function refusals(env, since) {
  const out = new Map();
  for (const file of logs(env)) {
    const now = sizeOf(file);
    if (!now || now.mtime < since) continue;
    let known = read.get(file);
    if (!known || known.seen !== now.size || known.mtime !== now.mtime) {
      const grown = known && now.size >= known.size, from = grown ? known.size : Math.max(0, now.size - LOG_TAIL), buf = Buffer.alloc(now.size - from);
      let fd, n = 0;
      try { fd = openSync(file, "r"); n = readSync(fd, buf, 0, buf.length, from); } catch { continue; } finally { if (fd != null) closeSync(fd); }
      const whole = buf.subarray(0, buf.subarray(0, n).lastIndexOf(10) + 1), last = grown ? known.last : new Map();
      for (const line of whole.toString("utf8").split("\n")) { const r = refusalLine(line); if (r) last.set(r.sessionId, r); }
      read.set(file, known = { size: from + whole.length, seen: now.size, mtime: now.mtime, last });
    }
    for (const [id, r] of known.last) if (!(out.get(id)?.ts > r.ts)) out.set(id, r);
  }
  return out;
}

// OpenCode's own tries come at most 40 seconds apart: silent for longer, it was told when to come back. Only "too many
// requests" can be a matter of minutes.
const SILENT = { QUOTA_LIMIT: 60000, INSUFFICIENT_BALANCE: 60000, RATE_LIMITED: 300000 };
const limitIn = (text) => { const { code } = classifyText(text); return SILENT[code] ? code : null; };

/** When a refused request may be sent again, from a header, its body or its words; null when it doesn't say. */
function resetOf({ message, responseHeaders: h, responseBody } = {}, ts) {
  const body = json(responseBody ?? "null"), e = body?.error ?? body ?? {}, after = h?.["retry-after"], at = Number(e.resets_at);
  const said = [ts + Number(h?.["retry-after-ms"]), Number.isNaN(Number(after)) ? Date.parse(after) : ts + Number(after) * 1000, ts + Number(e.resets_in_seconds) * 1000, at > 1e12 ? at : at * 1000, parseResetTime(message ?? "", new Date(ts))];
  return said.find((t) => t > ts + 60000) ?? null; // seconds: no time to plan for, and over by now
}

/** A task is found this long after it was asked for: OpenCode may work on it all that time. */
const LONGEST_TASK_MS = 2 * 86400000;

/**
 * The sessions a person used since `since`, and which of them stopped at a limit: { sessions: [{ id, cwd, at }], walls,
 * soon }. `walls`: { tool, until, ts, cwd, sessionId, file, model, waits, byHand, reason }, `file` being an export.
 * `waits`: OpenCode was told when to come back, waits for that by itself and then goes on. `byHand`: the person pressed
 * Esc there. Neither: it gave up. `soon`: one may be at its limit, or only trying again: worth another look.
 * Not among them: a program's sessions (`opencode run`, where nobody can be asked), cli-baton's own, and a helper
 * agent's, whose limit is its session's.
 */
export function openCodeLook(env = process.env, { since = 0, now = Date.now(), most = 50 } = {}) {
  const out = { sessions: [], walls: [], soon: false }, db = open(env);
  if (!db) return out;
  try {
    const did = activity(db), helpers = db.prepare("SELECT id FROM session WHERE parent_id = ?");
    const answer = db.prepare("SELECT * FROM message WHERE session_id = ? AND json_extract(data, '$.role') = 'assistant' ORDER BY time_created DESC, id DESC LIMIT 1");
    // What an answer came to. Which files it changed is noted when it ends: no sign that it went on.
    const wrote = db.prepare("SELECT MAX(time_created) AS made, MAX(time_updated) AS at FROM part WHERE message_id = ? AND json_extract(data, '$.type') NOT IN ('patch', 'retry')");
    let refused = null;
    for (const s of db.prepare("SELECT * FROM session WHERE parent_id IS NULL AND time_archived IS NULL AND time_updated >= ? ORDER BY time_updated DESC LIMIT ?").all(since - LONGEST_TASK_MS, most)) {
      if (!s.directory || s.title === OWN_TITLE || (json(s.permission ?? "null") ?? []).some?.((r) => r.permission === "question" && r.action === "deny")) continue;
      const { m: newest, at } = did(s), cwd = resolve(s.directory);
      if (!newest || at < since) continue;
      out.sessions.push({ id: s.id, cwd, at });
      // What you ask while it waits is queued behind the answer that hasn't come.
      const m = answer.get(s.id), d = json(m?.data ?? "null"), end = Number(d?.time?.completed) || null;
      if (!d || (m.id !== newest.id && end) || (d.finish && !d.error)) continue;
      const wall = (said, w) => { const model = w.model ?? (d.providerID && d.modelID ? `${d.providerID}/${d.modelID}` : null); out.walls.push({ tool: "opencode", cwd, sessionId: s.id, window: null, waits: false, byHand: false, ...w, model, file: kept(db, s, at, env), reason: `OpenCode: ${said}${model ? ` (${model})` : ""}` }); };
      if (d.error && d.error.name !== "MessageAbortedError") {
        const e = d.error.data ?? {}, ts = end ?? Number(m.time_updated);
        if (limitIn(`${e.message ?? ""}${e.statusCode ? ` (${e.statusCode})` : ""}`)) wall(e.message, { ts, until: resetOf(e, ts) });
        continue;
      }
      // The answer hasn't come, or you pressed Esc on it: its log says whether it, or a helper of it, was refused, and
      // that one has written nothing since.
      const all = [s.id, ...helpers.all(s.id).map((h) => h.id)].map((id) => { const a = id === s.id ? m : answer.get(id); return { id, ...(a ? wrote.get(a.id) : {}) }; });
      const r = all.map((x) => ({ x, r: (refused ??= refusals(env, since)).get(x.id) })).filter(({ x, r }) => r && r.ts >= m.time_created && !(x.made > r.ts) && limitIn(r.text)).map(({ r }) => r).sort((a, b) => b.ts - a.ts)[0];
      if (!r) continue;
      const code = limitIn(r.text), silent = end ? end - r.ts : now - Math.max(r.ts, ...all.map((x) => x.at ?? 0));
      if (silent < SILENT[code] && (!end || code === "RATE_LIMITED")) { out.soon ||= !end; continue; }
      wall(r.text, { ts: r.ts, until: resetOf({ message: r.text }, r.ts), waits: !end, byHand: Boolean(end), model: r.model });
    }
  } catch { /* of another shape, or being written: looked at again when it changes */ } finally { db.close(); }
  return out;
}

/** The newest session as an export, for doctor: { at, version, data } or { error }; null when there is none. */
export function openCodeNewest(env = process.env) {
  const db = open(env);
  if (!db) return null;
  try {
    const s = db.prepare("SELECT * FROM session WHERE parent_id IS NULL ORDER BY time_updated DESC LIMIT 1").get();
    return s ? { at: Number(s.time_updated) || 0, version: s.version ?? null, data: exported(db, s.id) } : null;
  } catch (e) { return { at: 0, error: String(e.message ?? e).slice(0, 200) }; } finally { db.close(); }
}

/** Whether OpenCode, if it is open, goes on with this session by itself: it was refused, and has neither stopped nor gone on since. */
export const openCodeWaits = (env, id, now = Date.now()) => openCodeWalls(env, { now: now + SILENT.QUOTA_LIMIT }).some((w) => w.waits && w.sessionId === id);
/** What to know before another agent goes on with the task of such a session. */
export const OPENCODE_GOES_ON = "If OpenCode is still open, it goes on by itself when the limit resets: press Esc there first.";

/** The sessions stopped at a limit (see `openCodeLook`). */
export const openCodeWalls = (env, o) => openCodeLook(env, o).walls;

/** An export of the session, written again only when it did something after the last one. */
function kept(db, s, at, env) {
  const dir = exportDir(env), file = join(dir, `${String(s.id).replace(/[^A-Za-z0-9_-]/g, "")}.json`);
  return (sizeOf(file)?.mtime ?? 0) > at + 1000 ? file : writeExport(exported(db, s.id), s.id, dir);
}

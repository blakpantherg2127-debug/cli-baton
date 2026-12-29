// Hand over before the limit (D-319): the watcher's part. At the hand-over-at percent (95 by default) of a
// Claude Code or Codex session you use, with your `hand-over` setting on:
//   auto  the session's hook tells it, once per window, to finish its step, say what is done and left, and
//         end its turn. Once the session is quiet, the watcher starts the relay as for a real limit.
//   ask   the warning gets a "Hand over now" button (Telegram and the dashboard) that does the same.
// It never kills or pauses the session. If the session doesn't stop, or you type in it again, nothing
// happens. Only with takeover on and another agent known to have room; the relay doesn't start on the agent
// that is nearly full (it is cooled until its reset, as at a real limit).
import { closeSync, fstatSync, openSync, readdirSync, readSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { readRequest, writeRequest, requestName } from "./hand-over-check.js";
import { knownUsage } from "./relay.js";
import { claudeUserTurn, claudeQueuedMessage } from "./spec.js";
import { wallInLog } from "./watch.js";

export const handOverDir = (sharedDir) => join(sharedDir, "hand-over");
const FRESH_MS = 15 * 60000;          // a reading of another agent older than this doesn't show it has room
const SAME_RESET_MS = 5 * 60000;
const ASKED_MS = 30 * 60000;          // asked, and no tool call came to tell it: given up
const TOLD_MS = 30 * 60000;           // told, and it went on working: given up
const sameWindow = (a, b) => a.window === b.window && (a.resetsAt === b.resetsAt || (a.resetsAt != null && b.resetsAt != null && Math.abs(a.resetsAt - b.resetsAt) < SAME_RESET_MS));

/** Every hand-over record, newest first. */
export function listRequests(dir) {
  let names = [];
  try { names = readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return []; }
  return names.map((f) => { const m = /^(claude|codex)-(.+)\.json$/.exec(f); return m ? readRequest(dir, m[1], m[2]) ?? null : null; }).filter(Boolean)
    .map((r) => ({ ...r, id: handOverId(r) })).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/** A record's id: its file name without .json. */
export const handOverId = (rec) => requestName(rec.tool, rec.sessionId).replace(/\.json$/, "");

/** One record by its id (the file name without .json), or null. */
export function requestById(dir, id) {
  const m = /^(claude|codex)-([\w.-]+)$/.exec(String(id ?? ""));
  return m ? readRequest(dir, m[1], m[2]) : null;
}

/**
 * Whether to hand over, and how: { act: "auto"|"ask"|null, why }. `room`: the id of an agent known to have
 * room, or null. `hook`: whether this agent's hook is in place.
 */
export function handOverDecision({ mode, takeover, room, sessionId, hook = true, paused = false }) {
  if (!mode || mode === "off") return { act: null, why: "hand-over is off" };
  if (paused) return { act: null, why: "cli-baton is paused" };
  if (!takeover) return { act: null, why: "takeover is off, so nothing would finish the task" };
  if (!sessionId) return { act: null, why: "the session can't be told apart from others in that folder" };
  if (!hook) return { act: null, why: "the hook that tells the session isn't in place (cli-baton settings set hand-over adds it)" };
  if (!room) return { act: null, why: "no other agent is known to have room" };
  return { act: mode === "auto" ? "auto" : "ask", why: null };
}

/**
 * Records the hand-over for this window: asked at once (auto) or offered with a button (ask). Returns the
 * record, or null when this window of this session already had one.
 */
export function offerHandOver(dir, w, { mode, room = null, now = Date.now() }) {
  const old = readRequest(dir, w.tool, w.sessionId);
  if (old && sameWindow(old, w)) return null;
  return writeRequest(dir, { tool: w.tool, sessionId: w.sessionId, cwd: w.cwd ?? null, file: w.file ?? null, window: w.window, usedPercent: w.usedPercent, resetsAt: w.resetsAt ?? null, room, state: mode === "auto" ? "asked" : "offered", at: now, ...(mode === "auto" ? { askedAt: now } : {}) });
}

/** A press of "Hand over now": offered → asked. Returns { ok, rec } or { ok: false, why }. */
export function askHandOver(dir, id, { now = Date.now() } = {}) {
  const rec = requestById(dir, id);
  if (!rec) return { ok: false, why: "that hand-over can't be found any more" };
  if (rec.resetsAt && rec.resetsAt <= now) return { ok: false, why: "the limit has reset since, so the session carries on by itself" };
  if (rec.state !== "offered") return { ok: false, why: rec.state === "asked" || rec.state === "told" ? "it is already under way" : `it has ended (${rec.state})` };
  return { ok: true, rec: writeRequest(dir, { ...rec, state: "asked", askedAt: now }) };
}

/** Ends a record: "started", "cancelled" or "skipped", with why. */
export function settleHandOver(dir, rec, state, why = null, { now = Date.now() } = {}) {
  return writeRequest(dir, { ...rec, state, why, endedAt: now });
}

/** What the watcher does with each record on its round: the ones to wait on, and the ones to give up. */
export function dueRequests(list, { now = Date.now() } = {}) {
  const wait = [], drop = [];
  for (const r of list) {
    if (["offered", "asked", "told"].includes(r.state) && r.resetsAt && r.resetsAt <= now) drop.push({ rec: r, why: "the limit reset first, so the session carries on by itself" });
    else if (r.state === "asked" && now - (r.askedAt ?? r.at ?? now) > ASKED_MS) drop.push({ rec: r, why: "the session made no step in 30 minutes, so it was never told" });
    else if (r.state === "told") wait.push(r);
  }
  return { wait, drop };
}

/** Deletes records nothing needs any more: ended, and their window has reset (8 days when its reset is unknown). */
export function pruneRequests(dir, list, { now = Date.now() } = {}) {
  for (const r of list) {
    if (["offered", "asked", "told"].includes(r.state) || (r.resetsAt ? r.resetsAt > now : now - (r.at ?? 0) < 8 * 86400000)) continue;
    try { rmSync(join(dir, requestName(r.tool, r.sessionId)), { force: true }); } catch { /* next time */ }
  }
}

/**
 * What to do now with a session that was told: "go" (its turn is over, so a relay may start), "wait", or
 * { end: why }. Its turn is over only when its log says so. A quiet log alone doesn't: a long test run or
 * a long think writes nothing for minutes, and a relay started then would work beside it.
 */
export function toldNow(rec, { now = Date.now(), busyElsewhere = () => false } = {}) {
  const since = rec.toldAt ?? rec.askedAt ?? 0;
  if (userTypedSince(rec.file, rec.tool, since)) return { end: "you typed in the session again, so it carries on there" };
  // It went on and its real limit cut it off: the usual takeover has it. Used up but not cut off, that one starts nothing (D-227).
  const wall = rec.file ? wallInLog(rec.file, rec.tool, since) : null;
  if (wall && wall.stopped !== false) return { end: "it reached its limit first, so the usual takeover has it" };
  if (sessionQuiet(rec.file, { now }) && turnOver(rec.file, rec.tool) && !busyElsewhere()) return "go";
  return now - since > TOLD_MS ? { end: "the session didn't stop within 30 minutes, so nothing was started" } : "wait";
}

/**
 * Another agent known to have room: ready, and a reading under `limit` percent no older than 15 minutes
 * (read now when it can be read for free). Returns its id, or null. Never the agent that is nearly full.
 */
export async function roomElsewhere(gw, tool, { limit = 95, now = Date.now, fresh = true } = {}) {
  for (const [id, t] of Object.entries(gw.config?.targets ?? {})) {
    if (t.adapter === tool || gw.targetState?.(id)?.state !== "ready") continue;
    if (fresh) await gw.freshQuota?.(id, { maxAgeMs: FRESH_MS }).catch(() => null);
    const snap = gw.state?.quota?.(t.provider);
    if (!snap?.at || now() - snap.at > FRESH_MS) continue;
    const u = knownUsage(gw, id, now());
    if (u && u.usedPercent < limit) return id;
  }
  return null;
}

export const QUIET_MS = 60000;
/** Whether the session's log has been unwritten for a minute. A log that can't be read says nothing: not quiet. */
export function sessionQuiet(file, { now = Date.now(), quietMs = QUIET_MS } = {}) {
  try { return now - statSync(file).mtimeMs >= quietMs; } catch { return false; }
}

/** The records at the end of a log, newest first. */
function* tail(file) {
  let fd;
  try { fd = openSync(file, "r"); } catch { return; }
  let text = "";
  try {
    const size = fstatSync(fd).size, n = Math.min(size, 512 * 1024), buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, size - n);
    text = buf.toString("utf8");
  } catch { return; } finally { closeSync(fd); }
  for (const line of text.split("\n").reverse()) { let r; try { r = JSON.parse(line); } catch { continue; } if (r && typeof r === "object") yield r; }
}

/**
 * Whether the session's last turn is over, by its own log: Claude Code's last message ends its turn (not a
 * tool call, a tool result or an interruption), Codex's last turn event is task_complete.
 */
export function turnOver(file, tool) {
  if (!file) return false;
  for (const r of tail(file)) {
    if (tool === "codex") {
      const t = r.type === "event_msg" ? r.payload?.type : null;
      if (t === "task_complete") return true;
      if (t === "task_started" || t === "turn_aborted" || t === "user_message") return false;
    } else if (!r.isSidechain && !r.isMeta) {
      if (r.type === "assistant") return r.message?.stop_reason === "end_turn" && !r.isApiErrorMessage;
      if (r.type === "user" || claudeQueuedMessage(r)) return false;
    }
  }
  return false;
}

/** Whether you typed in the session since `since` (ms), from the end of its log. */
export function userTypedSince(file, tool, since) {
  if (!file) return false;
  for (const line of tail(file)) {
    const r = tool === "claude" ? claudeQueuedMessage(line) ?? line : line; // typed while it worked, too (D-303)
    const at = Date.parse(r.timestamp);
    if (!(at > since)) { if (Number.isFinite(at)) return false; continue; }
    if (tool === "codex" && r.type === "event_msg" && r.payload?.type === "user_message") return true;
    if (tool === "claude" && r.type === "user" && r.message?.role === "user") {
      const c = r.message.content, text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x?.type === "text").map((x) => x.text).join("\n") : "";
      if (text && claudeUserTurn(r, text)) return true;
    }
  }
  return false;
}

const NAMES = { claude: "Claude Code", codex: "Codex" };

/** What the watcher says when it hands over or offers to. */
export function handOverMessage(rec, { room = null } = {}) {
  const name = NAMES[rec.tool] ?? rec.tool, where = rec.cwd ? ` in ${String(rec.cwd).split(/[\\/]/).filter(Boolean).at(-1)}` : "";
  const to = room ? ` on ${room}` : " on your other agents";
  return rec.state === "offered"
    ? { title: `cli-baton: ${name} is nearly at its limit`, message: `${name} has used ${rec.usedPercent}% of its ${rec.window} limit${where}. Hand over now (on Telegram or the dashboard) and it is asked to finish its step and stop; then a relay carries on${to}. Your session is left as it is until then.` }
    : { title: `cli-baton: handing over from ${name}`, message: `${name} has used ${rec.usedPercent}% of its ${rec.window} limit${where}, so it is asked to finish its step, say what is done and left, and stop. Then a relay carries on${to}. Type in the session to keep working there instead.` };
}

// Sessions of the agents (`PICKED_UP`) that stopped at a usage limit and weren't finished: what the
// dashboard offers to finish with one click (`relay --pickup`). Read only, from the agents' own logs,
// the same way `watch` finds walls; nothing is written.
import { existsSync, readdirSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join } from "node:path";
import { claudeProjectsDir, codexSessionsDir } from "./locate.js";
import { claudeUserTurn, claudeQueuedLine, claudeQueuedMessage } from "./spec.js";
import { wallInLog } from "./watch.js";
import { isOwnPrompt } from "./handoff.js";
import { agyAsk, agySessions, agyWall } from "./agy-store.js";
import { openCodeAsk, openCodeLook, openCodeWalls } from "./opencode-db.js";
import { geminiFiles, geminiSession, geminiWalls } from "./gemini-sessions.js";
import { piFiles, piSession, piWalls } from "./pi-sessions.js";

/** A session that went on after its wall (the limit reset and the user carried on) isn't stopped. */
const STOPPED_WITHIN_MS = 10 * 60000;

function newest(files, since, max) {
  return files.map((file) => { try { const s = statSync(file); return { file, mtime: s.mtimeMs, size: s.size }; } catch { return null; } })
    .filter((x) => x && x.mtime >= since).sort((a, b) => b.mtime - a.mtime).slice(0, max);
}

// What a log says, read again only when the log changed (found measuring the open app: the same 30 logs were read
// at every refresh while nothing was written to them).
const said = new Map();
function logSays(file, tool, mtime, size, since) {
  const stamp = `${mtime}|${size}`, hit = said.get(file);
  if (hit?.stamp === stamp) return hit.v;
  const v = { wall: wallInLog(file, tool, since), meta: undefined, ask: undefined };
  if (said.size > 2000) said.clear();
  said.set(file, { stamp, v });
  return v;
}

function claudeLogs(env) {
  const root = claudeProjectsDir(env), out = [];
  try { for (const d of readdirSync(root)) { try { for (const f of readdirSync(join(root, d))) if (f.endsWith(".jsonl")) out.push(join(root, d, f)); } catch { /* not a folder */ } } } catch { /* no Claude Code */ }
  return out;
}

function codexLogs(env, now, days = 2) {
  const root = codexSessionsDir(env), out = [];
  if (!existsSync(root)) return out;
  for (let d = 0; d < days; d++) {
    const t = new Date(now - d * 86400000);
    const dir = join(root, String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, "0"), String(t.getDate()).padStart(2, "0"));
    try { for (const f of readdirSync(dir)) if (/^rollout-.*\.jsonl$/.test(f)) out.push(join(dir, f)); } catch { /* no sessions that day */ }
  }
  return out;
}

function codexMeta(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(64 * 1024), n = readSync(fd, buf, 0, buf.length, 0);
    const r = JSON.parse(buf.subarray(0, n).toString("utf8").split(/\r?\n/)[0]);
    return r.type === "session_meta" ? { cwd: r.payload?.cwd ?? null, id: r.payload?.id ?? null } : null;
  } catch { return null; } finally { if (fd != null) closeSync(fd); }
}

/** The last thing the user asked in a log's tail (up to 160 characters), so the session is recognizable. */
export function lastAsk(file, tool) {
  const whole = { agy: agyAsk, opencode: openCodeAsk, pi: (f) => piSession(f)?.ask, gemini: (f) => geminiSession(f)?.ask }[tool];
  if (whole) return clipAsk(whole(file)?.replace(/\s+/g, " ").trim() || null);
  let fd;
  try { fd = openSync(file, "r"); } catch { return null; }
  try {
    const size = statSync(file).size, len = Math.min(size, 512 * 1024), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    let ask = askIn(buf.toString("utf8"), tool);
    // A long session's tail may hold no request at all: then its first one, from the start.
    if (!ask && size > len) { const head = Buffer.alloc(len); readSync(fd, head, 0, len, 0); ask = askIn(head.toString("utf8"), tool); }
    return clipAsk(ask);
  } catch { return null; } finally { closeSync(fd); }
}
const clipAsk = (ask) => (ask ? (ask.length > 160 ? `${ask.slice(0, 159)}…` : ask) : null);

const STOP = /^(?:(?:ok(?:ay)?|no|pls|please|just|now)[\s,.!]+)*(?:stop|cancel|abort)(?:[\s,.!]+(?:it|this|that|now|everything|all|pls|please))*[\s.!]*$/i;
/** Whether the last thing the user typed in a session was to stop: nothing goes on with it by itself (D-255). */
export const toldToStop = (file, tool) => STOP.test(lastAsk(file, tool) ?? "");

function askIn(text, tool) {
  {
    let ask = null;
    for (const line of text.split("\n")) {
      if (!line.includes(tool === "claude" ? '"type":"user"' : '"user_message"') && !(tool === "claude" && claudeQueuedLine(line))) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (tool === "claude") r = claudeQueuedMessage(r) ?? r; // typed while it worked, a "stop" among them (D-303)
      let t = null;
      if (tool === "claude" && r.type === "user" && !r.isMeta && !r.isSidechain) {
        const c = r.message?.content;
        t = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join(" ") : null;
        t = claudeUserTurn(r, t)?.text; // a /goal is its own words, not nothing (D-255)
      } else if (tool === "codex" && r.payload?.type === "user_message") t = r.payload.message;
      t = String(t ?? "").replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (t && !t.startsWith("<")) ask = t;
    }
    return ask;
  }
}

/**
 * Sessions that stopped at a usage limit in the last `hours`: [{ tool, file, sessionId, cwd,
 * window, until, at, ask }], newest first. `handled(tool, sessionId)` leaves out sessions a relay
 * already picked up. Only sessions whose last activity is the wall count.
 */
export function stoppedSessions({ env = process.env, now = Date.now(), hours = 24, perTool = 12, handled = () => false } = {}) {
  const since = now - hours * 3600000, out = [];
  for (const [tool, files] of [["claude", claudeLogs(env)], ["codex", codexLogs(env, now)]]) {
    for (const { file, mtime, size } of newest(files, since, perTool)) {
      const v = logSays(file, tool, mtime, size, since), w = v.wall;
      if (!w?.ts || mtime - w.ts > STOPPED_WITHIN_MS) continue;
      // Codex writes its folder and thread id only in the log's first line.
      const meta = tool === "codex" ? (v.meta === undefined ? (v.meta = codexMeta(file)) : v.meta) : null;
      const cwd = w.cwd ?? meta?.cwd ?? null;
      if (!cwd || !existsSync(cwd)) continue;
      const sessionId = w.sessionId ?? meta?.id ?? file.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "");
      if (handled(tool, sessionId)) continue;
      if (v.ask === undefined) v.ask = lastAsk(file, tool);
      out.push({ tool, file, sessionId, cwd, window: w.window ?? null, until: w.until ?? null, at: w.ts, ask: v.ask });
    }
  }
  for (const s of agySessions(env, { since }).filter((x) => x.person).slice(0, perTool)) {
    const w = agyWall(s);
    if (!w || !s.cwd || !existsSync(s.cwd) || handled("agy", s.id)) continue;
    out.push({ tool: "agy", file: s.file, sessionId: s.id, cwd: s.cwd, window: null, until: w.until, at: w.ts, ask: lastAsk(s.file, "agy") });
  }
  for (const w of openCodeWalls(env, { since, now }).slice(0, perTool)) {
    if (!existsSync(w.cwd) || handled("opencode", w.sessionId)) continue;
    out.push({ tool: "opencode", file: w.file, sessionId: w.sessionId, cwd: w.cwd, window: null, until: w.until, at: w.ts, ask: lastAsk(w.file, "opencode"), ...(w.waits ? { note: "If OpenCode is still open, it goes on by itself when the limit resets: press Esc there first." } : {}) });
  }
  for (const w of [...piWalls(env, { since, now, most: perTool }), ...geminiWalls(env, { since, most: perTool })]) {
    if (!existsSync(w.cwd) || handled(w.tool, w.sessionId)) continue;
    out.push({ tool: w.tool, file: w.file, sessionId: w.sessionId, cwd: w.cwd, window: null, until: w.until, at: w.ts, ask: lastAsk(w.file, w.tool) });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** The folder in a Claude Code log's first lines, or null. */
function claudeCwd(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(64 * 1024), n = readSync(fd, buf, 0, buf.length, 0);
    for (const line of buf.subarray(0, n).toString("utf8").split(/\r?\n/)) { try { const r = JSON.parse(line); if (typeof r.cwd === "string") return r.cwd; } catch { /* cut off, or not JSON */ } }
    return null;
  } catch { return null; } finally { if (fd != null) closeSync(fd); }
}

// What Codex sends its own check of a command ("Agent checks itself"): a log of its own, never a person's words.
const CODEX_CHECK = /^The following is the Codex agent history/;
/** Whether cli-baton started the session in this log: one of the messages at its start is cli-baton's own prompt. */
function startedByUs(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(512 * 1024), n = readSync(fd, buf, 0, buf.length, 0); // Codex: 130 KB of instructions come first
    for (const line of buf.subarray(0, n).toString("utf8").split(/\r?\n/)) {
      let r; try { r = JSON.parse(line); } catch { continue; }
      const m = r.type === "user" ? r.message : r.payload?.type === "message" && r.payload.role === "user" ? r.payload : null;
      const text = typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((c) => c?.text ?? "").join("\n") : "";
      if (isOwnPrompt(text) || CODEX_CHECK.test(text)) return true;
    }
    return false;
  } catch { return false; } finally { if (fd != null) closeSync(fd); }
}

/**
 * The folders an agent wrote a session's log for in the last `within` ms: [{ tool, cwd }]. An agent
 * working there now; Keep it and Undo it wait for it (D-362). A session of cli-baton's own that wrote nothing after
 * its relay ended (`ended`) is finished, not working (D-370); one written to since was taken further by the person.
 */
export function agentsWorking({ env = process.env, now = Date.now(), within = 120000, ended = null } = {}) {
  const since = now - within, out = [];
  const finished = ({ file, mtime }) => Number.isFinite(ended) && mtime <= ended + 15000 && startedByUs(file);
  for (const l of newest(claudeLogs(env), since, 50)) { const cwd = claudeCwd(l.file); if (cwd && !finished(l)) out.push({ tool: "claude", cwd }); }
  for (const l of newest(codexLogs(env, now, 1), since, 50)) { const m = codexMeta(l.file); if (m?.cwd && !finished(l)) out.push({ tool: "codex", cwd: m.cwd }); }
  const add = (tool, s, at, ours) => { if (s?.cwd && !(ours && Number.isFinite(ended) && at <= ended + 15000)) out.push({ tool, cwd: s.cwd }); };
  for (const [tool, files, whose] of [["pi", piFiles(env), piSession], ["gemini", geminiFiles(env), geminiSession]]) for (const l of newest(files, since, 50)) { const s = whose(l.file); add(tool, s, l.mtime, s?.ours); }
  for (const s of agySessions(env, { since })) add("agy", s, s.at, !s.person);
  for (const s of openCodeLook(env, { since, now }).sessions) add("opencode", s, s.at, false);
  return out;
}


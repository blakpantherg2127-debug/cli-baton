// `cli-baton watch`: notice when Claude Code or Codex hits its usage limit, even when you use them
// directly, from the vendors' own structured log records:
//   Claude Code  assistant record { error: "rate_limit", quotaLimits: { status: "rejected", resetsAt } }
//   Codex        token_count event { rate_limits: { primary|secondary: { used_percent, resets_at } } }
//                task_complete event { error: { codex_error_info: "usage_limit_exceeded", message } }
// Codex's 100% says the next turn won't run; only the task_complete error says this one was cut off.
// Four of eight real cut-offs never logged 100%, and one session reached it and finished (D-227).
// On a wall it records the cooldown (so relay, continue and the gateway route around that agent
// until the reset), sends a desktop notification, and with `relay` set starts
// `cli-baton relay --pickup` in that folder.
//
// Cost: native file events, per file only the bytes appended since the last read, a substring
// test before any JSON.parse, and per-file state of a few numbers, evicted when idle.
//
// Native events are not enough on their own. On macOS, FSEvents starts its stream asynchronously,
// so a file created or written in the first moments after the watch starts can go unreported,
// and FSEvents may coalesce or drop events under load. A light sweep backs the events up: every
// few seconds it stats the files already being tailed and re-lists only the folders whose own
// modification time changed (that is where new logs appear). A missed event costs a delay of one
// sweep, never a missed wall.
import { watch as fsWatch, openSync, readSync, closeSync, fstatSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeProjectsDir, codexSessionsDir } from "./locate.js";
import { parseResetTime } from "./errors.js";
import { readRelay, relayActive } from "./relay.js";

const CLAUDE_HINT = '"rate_limit"';
const CODEX_HINT = '"rate_limits"';
const CODEX_STOP_HINT = '"usage_limit_exceeded"';
const META_HINT = '"session_meta"';
const MAX_READ = 4 * 1024 * 1024;   // a burst larger than this is skipped to its tail
const IDLE_MS = 30 * 60000;          // forget files idle this long
const SKEW_MS = 5000;
const SAME_WALL_MS = 2 * 60000;      // two records of one wall name its reset within this
const POLL_MS = 2000;                // the sweep that backs up native file events
const MAX_DIRS = 5000;               // a folder tree larger than this is not swept (events only)
const FULL_EVERY = 15;               // every 15th sweep lists every folder, whatever its mtime says

/** A Claude Code log line → { tool, until, cwd, sessionId, reason } when it records a usage wall. */
export function claudeWall(line) {
  if (!line.includes(CLAUDE_HINT)) return null;
  let r;
  try { r = JSON.parse(line); } catch { return null; }
  if (r.error !== "rate_limit" || r.quotaLimits?.status !== "rejected") return null;
  const resets = Number(r.quotaLimits.resetsAt);
  const text = Array.isArray(r.message?.content) ? r.message.content.map((c) => c?.text ?? "").join(" ").trim() : "";
  return { tool: "claude", until: Number.isFinite(resets) && resets > 0 ? resets * 1000 : null, ts: Date.parse(r.timestamp) || null, cwd: r.cwd ?? null, sessionId: r.sessionId ?? null, window: r.quotaLimits.rateLimitType ?? null, reason: text || "Claude usage limit reached" };
}

/** A Codex rollout line → a wall when a rate-limit window is used up; or { cwd } for session_meta. */
export function codexLine(line) {
  if (line.includes(META_HINT)) {
    try { const r = JSON.parse(line); if (r.type === "session_meta") return { meta: { cwd: r.payload?.cwd ?? null, sessionId: r.payload?.id ?? null } }; } catch { /* ignore */ }
    return null;
  }
  if (line.includes(CODEX_STOP_HINT)) {
    let r;
    try { r = JSON.parse(line); } catch { return null; }
    const e = r.type === "event_msg" && ["task_complete", "error"].includes(r.payload?.type) ? r.payload.error ?? r.payload : null;
    if (e?.codex_error_info !== "usage_limit_exceeded") return null;
    const ts = Date.parse(r.timestamp) || null;
    return { tool: "codex", until: parseResetTime(e.message, new Date(ts ?? Date.now())) ?? null, ts, window: null, reason: "Codex usage limit reached", stopped: true };
  }
  if (!line.includes(CODEX_HINT)) return null;
  let r;
  try { r = JSON.parse(line); } catch { return null; }
  const rl = r.payload?.rate_limits ?? r.payload?.info?.rate_limits;
  if (!rl) return null;
  const full = ["primary", "secondary"].map((k) => ({ k, w: rl[k] })).filter(({ w }) => w && Number(w.used_percent) >= 100);
  if (!full.length) return null;
  // Blocked until the latest of the exhausted windows resets.
  const until = Math.max(...full.map(({ w }) => Number(w.resets_at) * 1000).filter(Number.isFinite));
  const name = (w) => (w.window_minutes >= 1440 ? "weekly" : w.window_minutes ? `${Math.round(w.window_minutes / 60)}-hour` : "usage");
  return { tool: "codex", until: Number.isFinite(until) && until > 0 ? until : null, stopped: false, ts: Date.parse(r.timestamp) || null, window: full.map(({ w }) => name(w)).join(" + "), reason: `Codex ${full.map(({ w }) => name(w)).join(" and ")} limit reached` };
}

/**
 * Tails the agents' log folders and calls onWall(wall) once per wall.
 * Native file events do most of the work; a sweep every `pollMs` (default 2 s; 0 turns it off)
 * catches what the events miss. `events: false` turns native events off (tests, network drives).
 * @param {{env?: object, onWall: (w: object) => void, onError?: (e: Error) => void, now?: () => number, dirs?: {claude?: string, codex?: string}, pollMs?: number, events?: boolean}} o
 * @returns {{watching: number, close(): void, scan(file: string, tool: "claude"|"codex"): void, sweep(): void}}
 */
export function watchWalls(o) {
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now;
  const startedAt = now();
  const files = new Map();   // path → { offset, carry, cwd, sessionId, seen }
  const seen = new Set();    // tool|until|cwd: one notification per wall
  const last = new Map();    // tool|cwd → the wall in force there
  const watchers = [];

  const emit = (w, st, file) => {
    if (w.ts && w.ts < startedAt - SKEW_MS) return;     // history, not news
    const cwd = w.cwd ?? st.cwd ?? null;
    // Codex tells of one wall twice, 100% used and then the turn it cut off, with reset times that
    // differ by seconds. The second is news only because the work stopped (D-227).
    const place = `${w.tool}|${cwd ?? ""}`, prev = last.get(place);
    const same = prev && (w.until == null || prev.until == null ? (w.ts ?? now()) < (prev.until ?? (prev.ts ?? 0) + 3600000) : Math.abs(w.until - prev.until) < SAME_WALL_MS);
    if (same && (prev.stopped !== false || w.stopped === false)) return;
    const until = same ? prev.until ?? w.until : w.until;
    const key = `${place}|${until ?? ""}|${w.stopped === false ? "full" : "stopped"}`;
    if (seen.has(key)) return;
    seen.add(key);
    last.set(place, { ...w, until });
    o.onWall({ ...w, until, cwd, sessionId: w.sessionId ?? st.sessionId ?? null, file, ...(same ? { followUp: true } : {}) });
  };

  function scan(file, tool) {
    let st = files.get(file);
    let fd;
    try { fd = openSync(file, "r"); } catch { files.delete(file); return; }
    try {
      const size = fstatSync(fd).size;
      if (!st) {
        // First sight: read at most its last 64 KB (older lines are dropped by timestamp anyway).
        // A Codex rollout's first line names its folder, so that one line is read too.
        st = { offset: 0, carry: "", cwd: null, sessionId: null, seen: now(), tool };
        if (tool === "codex") {
          const head = readChunk(fd, 0, Math.min(size, 64 * 1024));
          const first = head.split("\n", 1)[0];
          const m = codexLine(first)?.meta;
          if (m) { st.cwd = m.cwd; st.sessionId = m.sessionId; }
        }
        st.offset = Math.max(0, size - 64 * 1024);
        if (st.offset > 0) st.carry = null;           // mid-line: drop the first partial line
        files.set(file, st);
      }
      if (size < st.offset) { st.offset = 0; st.carry = ""; } // truncated or replaced
      if (size === st.offset) return;
      let start = st.offset;
      if (size - start > MAX_READ) { start = size - MAX_READ; st.carry = null; }
      const text = readChunk(fd, start, size - start);
      st.offset = size;
      st.seen = now();
      let lines = text.split("\n");
      if (st.carry === null) lines = lines.slice(1); else lines[0] = st.carry + lines[0];
      st.carry = lines.pop() ?? "";
      if (st.carry.length > 1024 * 1024) st.carry = null; // a runaway line: resync at the next newline
      for (const line of lines) {
        if (tool === "claude") { const w = claudeWall(line); if (w) emit(w, st, file); }
        else {
          const r = codexLine(line);
          if (r?.meta) { st.cwd = r.meta.cwd; st.sessionId = r.meta.sessionId; } else if (r) emit(r, st, file);
        }
      }
    } catch (e) { o.onError?.(e); } finally { closeSync(fd); }
  }

  const roots = [["claude", o.dirs?.claude ?? claudeProjectsDir(env)], ["codex", o.dirs?.codex ?? codexSessionsDir(env)]];
  const live = roots.filter(([, root]) => existsSync(root));
  if (o.events !== false) {
    for (const [tool, root] of live) {
      try {
        const w = fsWatch(root, { recursive: true }, (_event, name) => {
          if (name && String(name).endsWith(".jsonl")) scan(join(root, String(name)), tool);
        });
        w.on("error", (e) => o.onError?.(e));
        watchers.push(w);
      } catch (e) { o.onError?.(e); }
    }
  }

  // The sweep. Folder mtimes change when an entry is added or removed, never when a file inside
  // is appended to, so: list a folder again only when its mtime moved; stat only tailed files.
  // Not every file system moves a folder's mtime on time (Windows CI showed one that didn't), so
  // every FULL_EVERY-th sweep lists every known folder anyway: a new log is found within ~30 s.
  const dirs = new Map();     // folder → { mtime, tool }
  let tooBig = false;
  function listDir(dir, tool, baseline) {
    if (dirs.size >= MAX_DIRS) { tooBig = true; return; }
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { dirs.delete(dir); return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!dirs.has(p)) { dirs.set(p, { mtime: mtimeOf(p), tool }); listDir(p, tool, baseline); }
      } else if (!baseline && e.name.endsWith(".jsonl") && !files.has(p)) {
        // A log that appeared since the last sweep: new to us, so read it from the start.
        const m = mtimeOf(p);
        if (m >= startedAt - SKEW_MS) scan(p, tool);
      }
    }
  }
  let ticks = 0;
  function sweep() {
    const full = ++ticks % FULL_EVERY === 0;
    for (const [f, st] of files) {
      let size;
      try { size = statSync(f).size; } catch { files.delete(f); continue; }
      if (size !== st.offset) scan(f, st.tool);
    }
    if (tooBig) return;
    for (const [dir, d] of dirs) {
      const m = mtimeOf(dir);
      if (m === null) { dirs.delete(dir); continue; }
      if (full || m !== d.mtime) { d.mtime = m; listDir(dir, d.tool, false); }
    }
  }
  const pollMs = o.pollMs ?? POLL_MS;
  let poll = null;
  if (pollMs > 0) {
    for (const [tool, root] of live) { dirs.set(root, { mtime: mtimeOf(root), tool }); listDir(root, tool, true); }
    poll = setInterval(() => { try { sweep(); } catch (e) { o.onError?.(e); } }, pollMs);
    poll.unref();
  }
  const evict = setInterval(() => { const cut = now() - IDLE_MS; for (const [f, st] of files) if (st.seen < cut) files.delete(f); if (seen.size > 1000) { seen.clear(); last.clear(); } }, IDLE_MS);
  evict.unref();

  return {
    watching: o.events === false ? live.length : watchers.length,
    scan,
    sweep,
    close() { clearInterval(evict); if (poll) clearInterval(poll); for (const w of watchers) w.close(); files.clear(); dirs.clear(); }
  };
}

function mtimeOf(p) {
  try { return statSync(p).mtimeMs; } catch { return null; }
}

function readChunk(fd, position, length) {
  if (length <= 0) return "";
  const buf = Buffer.allocUnsafe(length);
  const n = readSync(fd, buf, 0, length, position);
  return buf.toString("utf8", 0, n);
}

/**
 * The latest usage wall recorded in one agent log at or after `since` (ms), or null. Reads only the
 * log's last 256 KB: a wall is the last thing a session writes before it stops.
 */
export function wallInLog(file, tool, since = 0) {
  let fd;
  try { fd = openSync(file, "r"); } catch { return null; }
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - 256 * 1024);
    let lines = readChunk(fd, start, size - start).split("\n");
    if (start > 0) lines = lines.slice(1);
    let found = null, meta = null;
    for (const line of lines) {
      const r = tool === "claude" ? claudeWall(line) : codexLine(line);
      if (r?.meta) { meta = r.meta; continue; }
      if (r && (r.ts ?? 0) >= since - SKEW_MS) found = r.until == null && found?.until > (r.ts ?? 0) ? { ...r, until: found.until } : r;
    }
    return found ? { ...found, cwd: found.cwd ?? meta?.cwd ?? null } : null;
  } finally { closeSync(fd); }
}

const TOOL_NAMES = { claude: "Claude Code", codex: "Codex" };

/**
 * What `cli-baton watch` does with a wall: cool that agent's targets until the reset (so every
 * cli-baton command routes around it), notify, and optionally start a relay in that folder.
 * @returns {{cooled: string[], relay: "started"|"running"|"skipped"|null}}
 */
export function actOnWall(gw, wall, { notify = () => {}, startRelay = null, now = Date.now, fallbackMs = 3600000 } = {}) {
  const ids = Object.values(gw.config.targets).filter((t) => t.adapter === wall.tool).map((t) => t.id);
  const until = wall.until && wall.until > now() ? wall.until : now() + fallbackMs;
  for (const t of ids) gw.state.setCooldown([t], { until, cls: "quota", code: "QUOTA_LIMIT", reason: wall.reason, provider: gw.config.targets[t].provider });
  const name = TOOL_NAMES[wall.tool] ?? wall.tool;
  const when = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  let relay = null;
  // Used up but not cut off: the work may be finished, so nothing is started for it (D-227).
  if (startRelay && wall.cwd && wall.stopped !== false) {
    if (relayActive(readRelay({ stateDir: join(wall.cwd, ".clibaton") }))) relay = "running";
    else relay = startRelay(wall) ? "started" : "skipped";
  }
  const where = wall.cwd ? ` in ${wall.cwd}` : "";
  const message = relay === "started"
    ? `${name} hit its limit (resets ${when}). Starting a relay to finish the task on your other agents${where}.`
    : relay === "running" ? `${name} hit its limit (resets ${when}). The relay${where} carries on with your other agents.`
    : `${name} hit its limit (resets ${when}). Continue elsewhere: cli-baton continue, or cli-baton relay --pickup --verify "<tests>"${where}.`;
  if (!wall.followUp || relay) notify({ title: `cli-baton: ${name} hit its limit`, message });
  return { cooled: ids, relay, until, message };
}

/**
 * Why a relay the watcher started never got going, from what it wrote to its log, or null when it
 * did start (a relay that started tells the user how it ended itself). Nobody is at the terminal to
 * see the error, so the watcher passes it on (D-227).
 */
export function relayRefusal(log) {
  const text = String(log ?? "");
  if (/^Relay started on branch /m.test(text)) return null;
  const why = /^\[[A-Z_]+\] (.+)$/m.exec(text)?.[1];
  const hint = /^hint: (.+)$/m.exec(text)?.[1];
  return why ? { why: why.trim(), hint: hint?.trim() ?? null } : null;
}

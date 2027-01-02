// `cli-baton watch`: notice when an agent hits its usage limit, even when you use it directly,
// from what the agents themselves keep:
//   Claude Code  assistant record { error: "rate_limit", quotaLimits: { status: "rejected", resetsAt } }
//   Codex        token_count event { rate_limits: { primary|secondary: { used_percent, resets_at } } }
//                task_complete event { error: { codex_error_info: "usage_limit_exceeded", message } }
//   Antigravity  the last step of a session in its own files is the limit (agy-store.js, D-398)
//   OpenCode     its database and its log (opencode-db.js, D-413)
//   Gemini CLI   the last message in a session's file is the error its window showed (gemini-sessions.js, D-415)
//   Pi           the last answer in a session's file is an error with the company's words (pi-sessions.js, D-414)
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
import { basename, dirname, join, resolve, sep } from "node:path";
import { PICKED_UP, adapterOf, claudeProjectsDir, codexSessionsDir, piSessionsRoot, sessionLog } from "./locate.js";
import { parseResetTime } from "./errors.js";
import { readRelay, relayActive } from "./relay.js";
import { projectStateDir } from "./project-folder.js";
import { codexUsage } from "./limit-soon.js";
import { agyDirs, agySessions, agyStamp, agyWall } from "./agy-store.js";
import { openCodeDbPath, openCodeLook, openCodeStamp } from "./opencode-db.js";
import { geminiProjectsDir, geminiSession, geminiWall } from "./gemini-sessions.js";
import { piSession, piWall } from "./pi-sessions.js";

const CLAUDE_HINT = '"rate_limit"';
const CODEX_HINT = '"rate_limits"';
const CODEX_STOP_HINT = '"usage_limit_exceeded"';
const META_HINT = '"session_meta"';
const MAX_READ = 4 * 1024 * 1024;   // a burst larger than this is skipped to its tail
const IDLE_MS = 30 * 60000;          // forget files idle this long
const SKEW_MS = 5000;
const SAME_WALL_MS = 2 * 60000;      // two records of one wall name its reset within this
const POLL_MS = 2000;                // the sweep that backs up native file events
const BUSY_MS = 2 * 60000;           // a session that wrote its log this recently is still at work
const HOLD_MS = 30 * 60000;          // how long a relay waits for one (D-230)
const AGY_MS = 5000;                 // Antigravity saves at every step: its sessions are looked at this often at most
const MAX_DIRS = 5000;               // an agent's folder tree larger than this is not swept (events only)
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
 * Antigravity keeps its sessions in databases, which the sweep looks into when they changed.
 * @param {{env?: object, onWall: (w: object) => void, onAtWork?: (s: {tool: string, cwd: string}) => void, onError?: (e: Error) => void, now?: () => number, dirs?: {claude?: string, codex?: string}, pollMs?: number, agyMs?: number, maxDirs?: number, events?: boolean}} o
 * @returns {{watching: number, busy(wall: object): boolean, lastStopped(wall: object): object, close(): void, scan(file: string, tool: "claude"|"codex"): void, sweep(): void}}
 */
export function watchWalls(o) {
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now;
  const startedAt = now();
  const files = new Map();   // path → { offset, carry, cwd, sessionId, seen }
  const seen = new Set();    // tool|until|cwd: one notification per wall
  const last = new Map();    // tool|cwd → the wall in force there
  const watchers = [];

  // You are at work there (D-416): told when a session of yours went on. Claude Code and Codex say it themselves, with
  // onActivity and onUsage.
  const atWork = (st, at) => { if (!(at > (st.workAt ?? 0))) return; st.workAt = at; o.onAtWork?.({ tool: st.tool, cwd: st.cwd }); };
  const emit = (w, st, log) => {
    if (w.ts && w.ts < startedAt - SKEW_MS) return;     // history, not news
    // A helper agent's limit is its session's: what the user asked is in the session's own log (D-255).
    const file = w.tool === "claude" ? sessionLog(log) : log, helper = file !== log;
    const cwd = w.cwd ?? st.cwd ?? null;
    if (w.stopped !== false) { st.wall = { ...w, cwd, sessionId: w.sessionId ?? st.sessionId ?? null, file, ...(helper ? { helper } : {}) }; st.wallAt = now(); }
    // Codex tells of one wall twice, 100% used and then the turn it cut off, with reset times that
    // differ by seconds. The second is news only because the work stopped (D-227).
    // In OpenCode and Pi each company has a limit of its own.
    const place = `${w.tool}${anyCompany(w.tool) ? `:${company(w.model)}` : ""}|${cwd ?? ""}`, prev = last.get(place);
    const same = prev && (w.until == null || prev.until == null ? (w.ts ?? now()) < (prev.until ?? (prev.ts ?? 0) + 3600000) : Math.abs(w.until - prev.until) < SAME_WALL_MS);
    // A limit a script ran into first is told, and starts nothing: your own session's is still news then.
    if (same && (prev.stopped !== false || w.stopped === false) && (mayStart(prev) || !mayStart(w))) return;
    const until = same ? prev.until ?? w.until : w.until;
    const key = `${place}|${until ?? `at ${w.ts ?? ""}`}|${w.stopped === false ? "full" : mayStart(w) ? "stopped" : "told"}`;
    if (seen.has(key)) return;
    seen.add(key);
    last.set(place, { ...w, until });
    o.onWall({ ...w, until, cwd, sessionId: w.sessionId ?? st.sessionId ?? null, file, ...(helper ? { helper } : {}), ...(same && mayStart(prev) ? { followUp: true } : {}) });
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
        if (WHOLE[tool]) { const s = WHOLE[tool].session(file); if (!s) return; st.cwd = s.cwd; st.sessionId = s.id; } // null: its first line isn't whole yet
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
      // A Claude Code session's folder can change as it works: its newest line has it.
      if (tool === "claude") { const i = text.lastIndexOf('"cwd":"'), m = i >= 0 && /^"cwd":("(?:[^"\\]|\\.)*")/.exec(text.slice(i, i + 2000)); if (m) try { st.cwd = JSON.parse(m[1]); } catch { /* cut off */ } }
      if (WHOLE[tool]) {
        st.look = true; // its last message says it, for Pi a moment later (D-414)
        // Whose session it is can be known later than its first line, and a long one isn't read again and again for it.
        if (st.mine == null && now() - (st.askedAt ?? 0) >= (o.agyMs ?? AGY_MS)) { const s = WHOLE[tool].session(file); st.askedAt = now(); st.mine = s?.ours ? false : s?.typed || null; }
        if (st.mine && lines.length) atWork(st, now());
      }
      else for (const line of lines) {
        if (tool === "claude") { const w = claudeWall(line); if (w) emit(w, st, file); }
        else {
          const r = codexLine(line);
          if (r?.meta) { st.cwd = r.meta.cwd; st.sessionId = r.meta.sessionId; } else if (r) emit(r, st, file);
          // How full each window is, for the warning before the limit (D-269). History isn't news.
          else if (o.onUsage) { const u = codexUsage(line); if (u && !(u.at && u.at < startedAt - SKEW_MS)) o.onUsage({ ...u, cwd: st.cwd, sessionId: st.sessionId, file }); }
        }
      }
      // A Claude Code session at work: its usage is in cli-baton's own readings only (D-168, D-269).
      // Its id is its log's name (a helper agent's log belongs to its session's).
      if (tool === "claude" && lines.length && o.onActivity) { const main = sessionLog(file); o.onActivity({ tool, cwd: st.cwd, sessionId: st.sessionId ?? basename(main).replace(/\.jsonl$/, ""), file: main }); }
    } catch (e) { o.onError?.(e); } finally { closeSync(fd); }
  }

  const roots = [["claude", o.dirs?.claude ?? claudeProjectsDir(env)], ["codex", o.dirs?.codex ?? codexSessionsDir(env)], ...(o.dirs ? [] : [["pi", piSessionsRoot(env)], ["gemini", geminiProjectsDir(env)]])];
  const live = roots.filter(([, root]) => existsSync(root));
  // An agent that hasn't been used yet has no log folder: it is watched from its first session on (D-236).
  let missing = roots.filter((r) => !live.includes(r));
  function follow(tool, root) {
    if (o.events === false) return;
    try {
      const w = fsWatch(root, { recursive: true }, (_event, name) => {
        if (name && String(name).endsWith(".jsonl")) scan(join(root, String(name)), tool);
      });
      w.on("error", (e) => o.onError?.(e));
      watchers.push(w);
    } catch (e) { o.onError?.(e); }
  }
  for (const [tool, root] of live) follow(tool, root);

  // The sweep. Folder mtimes change when an entry is added or removed, never when a file inside
  // is appended to, so: list a folder again only when its mtime moved; stat only tailed files.
  // Not every file system moves a folder's mtime on time (Windows CI showed one that didn't), so
  // every FULL_EVERY-th sweep lists every known folder anyway: a new log is found within ~30 s.
  const dirs = new Map();     // folder → { mtime, tool }
  const many = new Map(), tooBig = new Set(), maxDirs = o.maxDirs ?? MAX_DIRS; // per agent: one's big tree leaves the others swept
  const geminiRoot = geminiProjectsDir(env), sessionsIn = (dir, name) => dir === geminiRoot || (dirname(dir) === geminiRoot && name === "chats");
  function listDir(dir, tool, baseline) {
    if ((many.get(tool) ?? 0) >= maxDirs) { tooBig.add(tool); return; }
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { dirs.delete(dir); return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!dirs.has(p) && (tool !== "gemini" || sessionsIn(dir, e.name))) { dirs.set(p, { mtime: mtimeOf(p), tool }); many.set(tool, (many.get(tool) ?? 0) + 1); listDir(p, tool, baseline); }
      } else if (!baseline && e.name.endsWith(".jsonl") && !files.has(p)) {
        // A log that appeared since the last sweep: new to us, so read it from the start.
        const m = mtimeOf(p);
        if (m >= startedAt - SKEW_MS) scan(p, tool);
      }
    }
  }
  // Antigravity (D-398): a few file sizes tell whether it saved anything; then the sessions that changed are looked
  // at. Only those a person works in: a project's worker that calls `agy` hits the limit too, and isn't a task.
  // Twice more after the last change: its list can be saved before the step that says the limit was hit, and a file in
  // the middle of being written may not open. Nothing changes after a limit, so a miss would stay one.
  let agySaw = null, agyAt = 0, agyAgain = 0;
  function lookAtAgy() {
    const stamp = agyStamp(env), changed = stamp !== agySaw;
    if ((!changed && !agyAgain) || now() - agyAt < (o.agyMs ?? AGY_MS)) return;
    agyAgain = changed ? 2 : agyAgain - 1;
    agySaw = stamp; agyAt = now();
    for (const s of agySessions(env, { since: Math.max(startedAt - SKEW_MS, now() - IDLE_MS) })) {
      if (!s.person) continue;
      const st = files.get(s.file) ?? { tool: "agy" }, w = agyWall(s);
      Object.assign(st, { cwd: s.cwd, sessionId: s.id, seen: w?.ts ?? s.at });
      files.set(s.file, st);
      atWork(st, s.at);
      if (w && w.ts !== st.wall?.ts) emit(w, st, s.file);
    }
  }
  // OpenCode (D-413): its database and its log. It writes nothing while it waits for a limit, so a session that may be
  // waiting is looked at again until that is clear.
  let ocSaw = null, ocAt = 0, ocAgain = false;
  function lookAtOpenCode() {
    const stamp = openCodeStamp(env);
    if ((stamp === ocSaw && !ocAgain) || now() - ocAt < (o.agyMs ?? AGY_MS)) return;
    const { sessions, walls, soon } = openCodeLook(env, { since: Math.max(startedAt - SKEW_MS, now() - IDLE_MS), now: now() });
    ocSaw = stamp; ocAt = now(); ocAgain = soon;
    for (const s of sessions) {
      const key = `opencode|${s.id}`, st = files.get(key) ?? { tool: "opencode" }, w = walls.find((x) => x.sessionId === s.id);
      Object.assign(st, { cwd: s.cwd, sessionId: s.id, seen: w?.ts ?? s.at });
      files.set(key, st);
      atWork(st, s.at);
      if (w && w.ts !== st.wall?.ts) emit(w, st, w.file);
    }
  }
  let ticks = 0;
  function sweep() {
    const full = ++ticks % FULL_EVERY === 0;
    try { lookAtAgy(); } catch (e) { o.onError?.(e); }
    try { lookAtOpenCode(); } catch (e) { o.onError?.(e); }
    for (const [tool, root] of missing.filter(([, r]) => existsSync(r))) {
      missing = missing.filter(([, r]) => r !== root);
      live.push([tool, root]);
      follow(tool, root);
      dirs.set(root, { mtime: mtimeOf(root), tool });
      listDir(root, tool, false);
    }
    for (const [f, st] of files) {
      if (st.tool === "agy" || st.tool === "opencode") continue;
      let size;
      try { size = statSync(f).size; } catch { files.delete(f); continue; }
      if (size !== st.offset) scan(f, st.tool);
      if (st.look) try { const { wall, soon } = WHOLE[st.tool].wall(f, { now: now() }); st.look = soon; if (wall && wall.ts !== st.wall?.ts) emit(wall, st, f); } catch (e) { st.look = false; o.onError?.(e); }
    }
    for (const [dir, d] of dirs) {
      if (tooBig.has(d.tool)) continue;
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

  // Two sessions in one folder (seen for real, D-230): a relay for the first to stop would work beside
  // the other. `busy` is one still writing its log, apart from the stopped session's own helpers';
  // `lastStopped` is the wall of the session that stopped last, which has the folder's newest work.
  // When a helper hit the limit first, its session and the other helpers are still at work (D-255).
  const here = (wall) => [...files].filter(([f, st]) => st.cwd && samePath(st.cwd, wall.cwd) && !(wall.file && !wall.helper && f.startsWith(wall.file.replace(/\.jsonl$/, "") + sep)));
  const stoppedNow = (st) => st.wallAt != null && st.seen - st.wallAt < SKEW_MS;

  return {
    busy: (wall) => { sweep(); return here(wall).some(([f, st]) => (wall.helper || f !== wall.file) && !stoppedNow(st) && now() - st.seen < BUSY_MS); },
    lastStopped: (wall) => here(wall).filter(([, st]) => stoppedNow(st) && mayStart(st.wall)).map(([, st]) => st).sort((a, b) => b.wallAt - a.wallAt)[0]?.wall ?? wall,
    get watching() { return (o.events === false ? live.length : watchers.length) + (agyDirs(env).some((d) => existsSync(d)) ? 1 : 0) + (existsSync(openCodeDbPath(env)) ? 1 : 0); },
    scan,
    sweep,
    close() { clearInterval(evict); if (poll) clearInterval(poll); for (const w of watchers) w.close(); files.clear(); dirs.clear(); }
  };
}

const samePath = (a, b) => { const n = (p) => { const r = resolve(String(p)); return process.platform === "win32" ? r.toLowerCase() : r; }; return Boolean(a && b) && n(a) === n(b); };

const holding = new Set(); // folders where a relay is waiting
/** How many relays are waiting for another session to stop. */
export const waitingToStart = () => holding.size;
/**
 * Starts the relay for a wall now, or once no other session is at work in that folder: "started",
 * "skipped" or "waiting". While it waits, `onEnd(why)` says how that ended: "started", "skipped",
 * "busy" (the other session never stopped) or "reset" (the limit reset first, so the agent goes on itself).
 */
export function startWhenQuiet(wall, { busy, lastStopped = (w) => w, start, onEnd = () => {}, now = Date.now, everyMs = 15000, holdMs = HOLD_MS }) {
  const place = `${resolve(String(wall.cwd))}`;
  if (holding.has(place)) return "waiting";
  if (!busy(wall)) return start(wall) ? "started" : "skipped";
  holding.add(place);
  const since = now();
  const timer = setInterval(() => {
    const end = (why) => { clearInterval(timer); holding.delete(place); onEnd(why); };
    if (wall.until && now() >= wall.until) return end("reset");
    if (busy(wall)) return now() - since >= holdMs ? end("busy") : undefined;
    end(start(lastStopped(wall)) ? "started" : "skipped");
  }, everyMs);
  timer.unref?.();
  return "waiting";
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

/** The agents whose whole session file is read for a limit, not line by line. */
const WHOLE = { pi: { session: piSession, wall: piWall }, gemini: { session: geminiSession, wall: geminiWall } };
/** The agents you use with any company's models: each has a limit of its own, and not all say when it resets. */
const anyCompany = (tool) => tool === "opencode" || tool === "pi";
const company = (model) => String(model ?? "").split("/")[0];
/** Whether a relay may start on it by itself: not on a script's request, one you stopped by hand, or while OpenCode waits. */
const mayStart = (wall) => wall.typed !== false && !wall.byHand && !wall.waits;
const isGemini = (model) => /^gemini/i.test(String(model ?? ""));

/**
 * What `cli-baton watch` does with a wall: cool that agent's targets until the reset (so every
 * cli-baton command routes around it), notify, and optionally start a relay in that folder.
 * `startRelay` returns true, false, or "waiting" when it starts later (startWhenQuiet). `refuse` says why no
 * relay can work there at all ({ why, hint }: a folder without git, D-295), or null.
 * @returns {{cooled: string[], relay: "started"|"waiting"|"running"|"skipped"|null}}
 */
export function actOnWall(gw, wall, { notify = () => {}, startRelay = null, refuse = () => null, note = null, now = Date.now, fallbackMs = 3600000 } = {}) {
  // Antigravity counts its Gemini models and the others (Claude, GPT) apart, and in OpenCode and Pi each company has its
  // own limit: only those that ran out rest.
  const shared = anyCompany(wall.tool) ? (m) => company(m) === company(wall.model) : (m) => isGemini(m) === isGemini(wall.model);
  const ids = Object.values(gw.config.targets).filter((t) => t.adapter === adapterOf(wall.tool) && (!wall.model || !t.model || shared(t.model))).map((t) => t.id);
  const until = wall.until && wall.until > now() ? wall.until : now() + fallbackMs;
  for (const t of ids) gw.state.setCooldown([t], { until, cls: "quota", code: "QUOTA_LIMIT", reason: wall.reason, provider: gw.config.targets[t].provider });
  const name = PICKED_UP[wall.tool] ?? wall.tool;
  // A weekly limit resets days from now: then with the day.
  const when = new Date(until).toLocaleString([], { ...(until - now() > 20 * 3600000 ? { weekday: "short" } : {}), hour: "numeric", minute: "2-digit" });
  // Not every company says when (OpenCode, Pi, Gemini CLI): then no time is named. And OpenCode may be waiting for it by itself: a relay
  // beside that would have two agents in one folder once it goes on (D-413). The fixed words stay in each message: a
  // problem report keeps only those (D-347).
  const any = anyCompany(wall.tool), on = any && wall.model ? ` on ${wall.model}` : "", resets = wall.until || !(any || wall.tool === "gemini") ? ` (resets ${when})` : "";
  let relay = null, no = null;
  // Used up but not cut off: the work may be finished, so nothing is started for it (D-227).
  if (startRelay && wall.cwd && wall.stopped !== false && mayStart(wall)) {
    if (relayActive(readRelay({ stateDir: projectStateDir(wall.cwd) }))) relay = "running";
    else if ((no = refuse(wall))) relay = "skipped";
    else { const r = startRelay(wall); relay = r === "waiting" ? r : r && r !== "skipped" ? "started" : "skipped"; }
  }
  const where = wall.cwd ? ` in ${wall.cwd}` : "";
  const message = wall.handover
    ? (relay === "started" ? `${name} stopped before its limit (resets ${when}). Starting a relay to finish the task on your other agents${where}.`
      : relay === "running" ? `${name} stopped before its limit (resets ${when}). The relay${where} carries on with your other agents.`
      : `${name} stopped before its limit (resets ${when}), but no relay was started${no ? `: ${no.why}` : ""}. To carry on now with another agent: cli-baton continue${where}.`)
    : wall.waits ? `${name} hit its limit${on}${resets}. It waits for the reset by itself and then goes on. To let another agent finish it now, press Esc in ${name}, then: cli-baton relay --pickup --from ${wall.tool}${where}.`
    : wall.byHand ? `${name} hit its limit${on}${resets}, and you stopped it there. To let another agent finish the task: cli-baton relay --pickup --from ${wall.tool}${where}.`
    : wall.typed === false ? `${name} hit its limit${on}${resets}. To let another agent finish the task: cli-baton relay --pickup --from ${wall.tool}${where}.`
    : relay === "started"
    ? `${name} hit its limit${on}${resets}. Starting a relay to finish the task on your other agents${where}.`
    : relay === "waiting" ? `${name} hit its limit${on}${resets}. Another session is still working${where}, so the relay starts when that one stops.`
    : relay === "running" ? `${name} hit its limit${on}${resets}. The relay${where} carries on with your other agents.`
    : no ? `${name} hit its limit${on}${resets}, and cli-baton can't finish the task by itself: ${no.why}.${no.hint ? ` ${no.hint}` : ""} To carry on now with another agent: cli-baton continue${where}.`
    : `${name} hit its limit${on}${resets}. Continue elsewhere: cli-baton continue, or cli-baton relay --pickup${where}.`;
  const said = note ? `${message} ${note}` : message;
  if (!wall.followUp || relay) notify({ title: `cli-baton: ${wall.handover ? `${name} handed over` : `${name} hit its limit`}`, message: said });
  return { cooled: ids, relay, until, message: said };
}

/**
 * Why a relay the watcher started never got going, from what it wrote to its log, or null when it
 * did start (a relay that started tells the user how it ended itself). Nobody is at the terminal to
 * see the error, so the watcher passes it on (D-227).
 */
export function relayRefusal(log) {
  const text = String(log ?? "");
  if (/^Relay started (?:on branch|in) /m.test(text)) return null;
  const why = /^\[[A-Z_]+\] (.+)$/m.exec(text)?.[1];
  const hint = /^hint: (.+)$/m.exec(text)?.[1];
  return why ? { why: why.trim(), hint: hint?.trim() ?? null } : null;
}

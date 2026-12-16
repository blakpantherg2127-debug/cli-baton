// `cli-baton watch`: notice when Claude Code or Codex hits its usage limit, even when you use them
// directly, from the vendors' own structured log records:
//   Claude Code  assistant record { error: "rate_limit", quotaLimits: { status: "rejected", resetsAt } }
//   Codex        token_count event { rate_limits: { primary|secondary: { used_percent, resets_at } } }
// On a wall it records the cooldown (so relay, continue and the gateway route around that agent
// until the reset), sends a desktop notification, and with `relay` set starts
// `cli-baton relay --pickup` in that folder with the exact log that hit the wall.
//
// Cost: native file events (no polling); per file only the bytes appended since the last read;
// a substring test before any JSON.parse; per-file state is a few numbers, evicted when idle.
import { watch as fsWatch, openSync, readSync, closeSync, fstatSync, statSync, lstatSync, existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { claudeProjectsDir, codexSessionsDir } from "./locate.js";
import { readRelay, relayActive } from "./relay.js";

const CLAUDE_HINT = '"rate_limit"';
const CODEX_HINT = '"rate_limits"';
const META_HINT = '"session_meta"';
const MAX_READ = 4 * 1024 * 1024;   // a burst larger than this is skipped to its tail
const IDLE_MS = 30 * 60000;          // forget files idle this long
const SKEW_MS = 5000;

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
  return { tool: "codex", until: Number.isFinite(until) && until > 0 ? until : null, ts: Date.parse(r.timestamp) || null, window: full.map(({ w }) => name(w)).join(" + "), reason: `Codex ${full.map(({ w }) => name(w)).join(" and ")} limit reached` };
}

/**
 * Tails the agents' log folders and calls onWall(wall) once per wall.
 * @param {{env?: object, onWall: (w: object) => void, onError?: (e: Error) => void, now?: () => number, dirs?: {claude?: string, codex?: string}}} o
 * @returns {{close(): void, scan(file: string, tool: "claude"|"codex"): void}}
 */
export function watchWalls(o) {
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now;
  const startedAt = now();
  const files = new Map();   // path → { offset, carry, cwd, sessionId, seen }
  const seen = new Set();    // tool|until|cwd: one notification per wall
  const watchers = [];

  const emit = (w, st, file) => {
    if (w.ts && w.ts < startedAt - SKEW_MS) return;     // history, not news
    const cwd = w.cwd ?? st.cwd ?? null;
    const key = `${w.tool}|${w.until ?? ""}|${cwd ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    o.onWall({ ...w, cwd, file: resolve(file), sessionId: w.sessionId ?? st.sessionId ?? null,
      fileIdentity: { dev: st.dev, ino: st.ino, size: st.offset } });
  };

  function scan(file, tool) {
    let st = files.get(file);
    let fd;
    try { fd = openSync(file, "r"); } catch { files.delete(file); return; }
    try {
      const { size, dev, ino } = fstatSync(fd);
      // A new rollout at an old path must never inherit a previous session's working directory.
      if (!st || size < st.offset || st.dev !== dev || st.ino !== ino) {
        // First sight: read at most its last 64 KB (older lines are dropped by timestamp anyway).
        // A Codex rollout's first line names its folder, so that one line is read too.
        st = { dev, ino, offset: 0, carry: "", cwd: null, sessionId: null, seen: now() };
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
  for (const [tool, root] of roots) {
    if (!existsSync(root)) continue;
    try {
      const w = fsWatch(root, { recursive: true }, (_event, name) => {
        if (name && String(name).endsWith(".jsonl")) scan(join(root, String(name)), tool);
      });
      w.on("error", (e) => o.onError?.(e));
      watchers.push(w);
    } catch (e) { o.onError?.(e); }
  }
  const sweep = setInterval(() => { const cut = now() - IDLE_MS; for (const [f, st] of files) if (st.seen < cut) files.delete(f); if (seen.size > 1000) seen.clear(); }, IDLE_MS);
  sweep.unref();

  return {
    watching: watchers.length,
    scan,
    close() { clearInterval(sweep); for (const w of watchers) w.close(); files.clear(); }
  };
}

function readChunk(fd, position, length) {
  if (length <= 0) return "";
  const buf = Buffer.allocUnsafe(length);
  const n = readSync(fd, buf, 0, length, position);
  return buf.toString("utf8", 0, n);
}

const TOOL_NAMES = { claude: "Claude Code", codex: "Codex" };

// The most recently modified log for the folder may belong to another task. Never fall
// back to discovery when a watched source disappears or its folder can't be established.
function pickupArgs({ tool, cwd, file, fileIdentity }) {
  if (!Object.hasOwn(TOOL_NAMES, tool) || typeof cwd !== "string" || !isAbsolute(cwd) ||
      typeof file !== "string" || !isAbsolute(file) || !file.endsWith(".jsonl")) return null;
  try {
    const log = lstatSync(file);
    if (!log.isFile() || !log.size || !statSync(cwd).isDirectory()) return null;
    // Appends are expected. A replaced or truncated log no longer identifies this wall.
    if (fileIdentity && (fileIdentity.dev !== log.dev || fileIdentity.ino !== log.ino || log.size < fileIdentity.size)) return null;
  } catch { return null; }
  return ["relay", "--pickup", "--from", tool, "--file", file];
}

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
  if (startRelay) {
    const args = pickupArgs(wall);
    if (!args) relay = "skipped";
    else if (relayActive(readRelay({ stateDir: join(wall.cwd, ".clibaton") }))) relay = "running";
    else relay = startRelay(wall, args) ? "started" : "skipped";
  }
  const where = wall.cwd ? ` in ${wall.cwd}` : "";
  const message = relay === "started"
    ? `${name} hit its limit (resets ${when}). A relay is finishing the task on your other agents${where}.`
    : relay === "running" ? `${name} hit its limit (resets ${when}). The relay${where} carries on with your other agents.`
    : relay === "skipped" ? `${name} hit its limit (resets ${when}). Auto-relay skipped. Check the session log and working folder before continuing.`
    : `${name} hit its limit (resets ${when}). Continue elsewhere: cli-baton continue, or cli-baton relay --pickup --verify "<tests>"${where}.`;
  notify({ title: `cli-baton: ${name} hit its limit`, message });
  return { cooled: ids, relay, until, message };
}

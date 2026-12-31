// A warning before the limit (D-269): the watcher says when a Claude Code or Codex session you are using
// is close to its usage limit, with the time left when the pace tells, and how to hand over cleanly. It
// never stops, pauses or changes your session: it only says so.
//
// Codex writes its usage in its own log (token_count: used_percent and resets_at per window), so every
// Codex session is covered. Claude Code writes no percentage in its logs (D-168), so for Claude the watcher
// goes by cli-baton's own last reading, when it is fresh, while a Claude Code session is writing its log.
import { predictWall } from "./quota.js";

const FRESH_MS = 15 * 60000;          // a reading of Claude's usage older than this is not used
const PACE_MS = 3 * 3600000;          // readings older than this don't count toward the pace

/** A Codex log line → { tool, at, windows: [{ name, usedPercent, resetsAt, windowMins }] }, or null. */
export function codexUsage(line) {
  if (!line.includes('"rate_limits"')) return null;
  let r; try { r = JSON.parse(line); } catch { return null; }
  const rl = r.payload?.rate_limits ?? r.payload?.info?.rate_limits;
  if (!rl) return null;
  const windows = [];
  for (const k of ["primary", "secondary"]) {
    const w = rl[k];
    if (!w || !Number.isFinite(Number(w.used_percent))) continue;
    const mins = Number(w.window_minutes) || null;
    windows.push({ name: mins >= 1440 ? "weekly" : mins ? `${Math.round(mins / 60)}-hour` : k, usedPercent: Number(w.used_percent), resetsAt: Number(w.resets_at) ? Number(w.resets_at) * 1000 : null, windowMins: mins });
  }
  return windows.length ? { tool: "codex", at: Date.parse(r.timestamp) || null, windows } : null;
}

const SAME_RESET_MS = 5 * 60000;      // two records of one window name resets that differ by seconds (D-227)
/** Whether two readings are of one window, before it reset. */
const sameWindow = (a, b) => a.name === b.name && (a.resetsAt === b.resetsAt || (a.resetsAt != null && b.resetsAt != null && Math.abs(a.resetsAt - b.resetsAt) < SAME_RESET_MS));

/**
 * Keeps each session's recent readings and calls `warn` once per window (until it resets) when one reaches
 * `threshold()` percent (the switch-at setting; 100 turns the warning off). `skip(reading)`: true for work
 * that isn't a session you use (cli-baton's own relay, which switches agents by itself).
 */
export function soonWatcher({ threshold = () => 85, warn, skip = () => false, now = Date.now }) {
  const readings = new Map(); // tool|cwd → [{ at, windows }]
  let warned = [];            // { place, name, resetsAt }
  return {
    /** One reading: { tool, cwd, sessionId, at, windows }. Returns the warning given, or null. */
    feed(u) {
      const t = threshold();
      if (!(t < 100) || !u?.windows?.length) return null;
      const at = u.at ?? now(), place = `${u.tool}|${u.cwd ?? ""}`;
      const list = (readings.get(place) ?? []).filter((r) => at - r.at <= PACE_MS);
      list.push({ at, windows: u.windows });
      readings.set(place, list.slice(-50));
      // The fullest window still filling that hasn't been warned about: a nearly used-up week must not
      // hide the 5-hour window that stops the session today.
      // A window that has reset by now is over, however old the reading is.
      const w = u.windows.filter((x) => x.usedPercent >= t && x.usedPercent < 100 && (!x.resetsAt || x.resetsAt > Math.max(at, now()))).sort((a, b) => b.usedPercent - a.usedPercent).find((x) => !warned.some((k) => k.place === place && sameWindow(k, x)));
      if (!w || skip(u)) return null;
      warned.push({ place, name: w.name, resetsAt: w.resetsAt ?? null });
      // The pace: the oldest reading of the same window in this reset period, and this one.
      const first = list.find((r) => r.windows.some((x) => sameWindow(x, w) && x.usedPercent < w.usedPercent));
      const snap = (r) => ({ at: r.at, allowed: null, windows: r.windows.filter((x) => x.name === w.name) });
      const wallAt = first ? predictWall(snap(first), snap({ at, windows: u.windows })) : null;
      const out = { tool: u.tool, cwd: u.cwd ?? null, sessionId: u.sessionId ?? null, file: u.file ?? null, window: w.name, usedPercent: Math.round(w.usedPercent), resetsAt: w.resetsAt, wallAt: wallAt && wallAt > at ? wallAt : null, at };
      warn(out);
      return out;
    },
    /** Forgets what it warned about once its window has reset, so the next one can be warned about. */
    sweep(at = now()) { warned = warned.filter((k) => !(k.resetsAt && k.resetsAt <= at)); }
  };
}

/** Claude's usage from cli-baton's own last reading, when it is fresh enough to warn by. */
export function claudeReading(snapshot, at = Date.now()) {
  if (!snapshot?.windows?.length || !(at - snapshot.at <= FRESH_MS) || snapshot.allowed === false) return null;
  const windows = snapshot.windows.filter((w) => w.usedPercent != null).map((w) => ({ name: w.name === "five_hour" ? "5-hour" : w.name === "seven_day" ? "weekly" : w.name, usedPercent: w.usedPercent, resetsAt: w.resetsAt ?? null }));
  return windows.length ? { tool: "claude", at: snapshot.at, windows } : null;
}

const NAMES = { claude: "Claude Code", codex: "Codex" };
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** What the warning says. */
export function soonMessage(w, { takeover = false, now = Date.now() } = {}) {
  const name = NAMES[w.tool] ?? w.tool, folder = w.cwd ? String(w.cwd).split(/[\\/]/).filter(Boolean).at(-1) : null;
  const mins = w.wallAt ? Math.max(1, Math.round((w.wallAt - now) / 60000)) : null;
  const left = mins ? `about ${mins < 90 ? `${mins} minute${mins === 1 ? "" : "s"}` : `${Math.round(mins / 60)} hours`} left at this pace` : null;
  const reset = w.resetsAt ? `it resets at ${clock(w.resetsAt)}` : null;
  const when = [left, reset].filter(Boolean).join("; ");
  const handover = takeover
    ? "If it stops there, cli-baton finishes the task on your other agents (takeover is on)."
    : `For a clean handover, let it finish its current step, then run: cli-baton continue${w.cwd ? ` (in ${w.cwd})` : ""}.`;
  return {
    title: `cli-baton: ${name} is close to its limit`,
    message: `${name} has used ${w.usedPercent}% of its ${w.window} limit${folder ? ` in ${folder}` : ""}${when ? ` (${when})` : ""}. ${handover} Your session is left as it is.`
  };
}

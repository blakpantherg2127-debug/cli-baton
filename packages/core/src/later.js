// Use leftover usage (D-320): tasks you save for later, done with usage that would otherwise go unused.
//
// `cli-baton later "<task>"` saves a task for this project; `later` lists them and `later remove <n>` takes one
// out; the dashboard shows and edits the same list. cli-baton never makes up a task. With `use-leftover` on
// (off by default), the watcher starts one, as a normal relay on a branch of its own, only when all of these
// hold for one agent:
//   - its 5-hour window resets within 60 minutes and is under 70% used, by a reading under 15 minutes old;
//   - its week isn't ahead of pace (percent used <= percent of the week gone). In the week's last 24 hours any
//     5-hour window will do, keeping 40% of it free;
//   - no Claude Code or Codex session of yours on this computer was at work for 30 minutes;
//   - cli-baton isn't paused, no other relay is running, the folder isn't in never-touch, it is inside your
//     leftover-hours, and no pay-per-use key is set for that agent.
// An unknown reading starts nothing. While it runs it uses only that agent, and starts no new turn at 90% of
// the window (60% in the week's last day), after the window resets, over the week's pace, or once you are back.
// The same is looked at while a turn runs, which then stops as `cli-baton pause` stops one: its work saved.
// It goes on another time. A task whose relay ended any other way (stuck, say) isn't started again by itself,
// or it would spend your usage over and over. It is never merged.
import { readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

const MIN = 60000, HOUR = 60 * MIN, WEEK = 7 * 24 * HOUR;
export const LEFTOVER = { freshMs: 15 * MIN, resetWithinMs: 60 * MIN, startBelow: 70, lastDayMs: 24 * HOUR, lastDayKeepFree: 40, stopAt: 90, quietMs: 30 * MIN };
export const LEFTOVER_AGENTS = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };
/** A pay-per-use key that would make the agent bill per call instead of the subscription. */
export const PAID_KEYS = { claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"], codex: ["CODEX_API_KEY", "OPENAI_API_KEY"], agy: ["GEMINI_API_KEY", "GOOGLE_API_KEY"] };

// ---- the list ----

export const laterFile = (sharedDir) => join(sharedDir, "later.json");
const same = (a, b) => (process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/** Every saved task, oldest first: [{ id, cwd, task, addedAt, relayId?, started?, runs? }]. */
export function readLater(sharedDir) {
  try { const j = JSON.parse(readFileSync(laterFile(sharedDir), "utf8")); return Array.isArray(j.tasks) ? j.tasks.filter((t) => t && typeof t.task === "string" && typeof t.cwd === "string") : []; } catch { return []; }
}

function writeLater(sharedDir, tasks) {
  mkdirSync(sharedDir, { recursive: true });
  const file = laterFile(sharedDir), tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ tasks }, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}

/** This project's tasks, numbered from 1 as `later` shows them. */
export const laterFor = (sharedDir, cwd) => readLater(sharedDir).filter((t) => same(t.cwd, cwd));

/** Saves a task for the project in `cwd`. Returns it, or throws with what is wrong. */
export function addLater(sharedDir, cwd, task, { now = Date.now() } = {}) {
  const text = String(task ?? "").trim();
  if (!text) throw new Error("say the task, like: cli-baton later \"add a dark mode\"");
  if (text.length > 4000) throw new Error("that task is longer than 4000 characters: put the details in a file in the project and name the file");
  const all = readLater(sharedDir), t = { id: randomBytes(4).toString("hex"), cwd: resolve(cwd), task: text, addedAt: now };
  writeLater(sharedDir, [...all, t]);
  return t;
}

/** Takes out this project's task number `n` (from 1), or the one with id `n`. Returns it, or null. */
export function removeLater(sharedDir, cwd, n) {
  const all = readLater(sharedDir), mine = cwd ? all.filter((t) => same(t.cwd, cwd)) : all;
  const t = /^\d+$/.test(String(n)) ? mine[Number(n) - 1] : all.find((x) => x.id === String(n));
  if (!t) return null;
  writeLater(sharedDir, all.filter((x) => x.id !== t.id));
  return t;
}

/** Changes one saved task by id (the watcher's bookkeeping, and an edit of its text). Returns it, or null. */
export function updateLater(sharedDir, id, change) {
  const all = readLater(sharedDir), i = all.findIndex((x) => x.id === id);
  if (i < 0) return null;
  all[i] = { ...all[i], ...change };
  writeLater(sharedDir, all);
  return all[i];
}

/** New words for a task: it starts afresh, on a relay of its own, also when an earlier one had ended. */
export const editLater = (sharedDir, id, task) => updateLater(sharedDir, id, { task, relayId: null, ended: null, last: null });

/**
 * Where a saved task is, by its relay's own state (the watcher may have restarted since it started it):
 * { state: "new" | "again" | "running" | "done" | "ended", why }. Only "new" and "again" may start.
 */
export function taskState(t, st, alive = () => false) {
  if (t.ended) return { state: "ended", why: t.ended };
  if (!t.relayId) return { state: "new", why: null };
  if (!st) return { state: "ended", why: "its relay didn't start; .clibaton/relay.log in that folder says why" };
  if (st.status === "done") return { state: "done", why: null };
  const live = ["running", "waiting"].includes(st.status);
  if (live && alive(st)) return { state: "running", why: null };
  if (!st.leftover) return { state: "ended", why: "you carried on with its relay yourself" };
  // Stopped by its own rules, by `cli-baton pause`, or cut off (a crash, a restart of the computer).
  if (live || (st.status === "paused" && (st.leftoverStop || st.pausedAll))) return { state: "again", why: null };
  return { state: "ended", why: st.status === "paused" ? "you stopped its relay" : `its relay ended ${st.status}` };
}

// ---- the readings ----

const isFive = (w) => w.windowMins === 300 || /^(?:five_hour|5-hour|5h)$/i.test(String(w.name ?? ""));
const isWeek = (w) => w.windowMins === 10080 || /^(?:seven_day|weekly|week|7d)$/i.test(String(w.name ?? ""));

/** The 5-hour and weekly windows of a reading: { five, week, at }, either null when it isn't there. */
export function windowsOf(snapshot) {
  const ws = (snapshot?.windows ?? []).filter((w) => w.usedPercent != null && Number.isFinite(Number(w.usedPercent)));
  return { five: ws.find(isFive) ?? null, week: ws.find(isWeek) ?? null, at: snapshot?.at ?? null };
}

/** How much of the week is gone, in percent, from when it resets. */
export const weekGone = (week, now) => (week?.resetsAt ? Math.max(0, Math.min(100, 100 - ((week.resetsAt - now) / WEEK) * 100)) : null);

/**
 * Whether the readings allow starting a task: { ok, why, lastDay }. `why` says which rule says no, in words
 * for `status`. Only the readings: the other rules are in leftoverVerdict.
 */
export function usageAllows(snapshot, { now = Date.now(), o = LEFTOVER } = {}) {
  const { five, week, at } = windowsOf(snapshot);
  if (!snapshot || at == null || now - at > o.freshMs) return { ok: false, why: "its usage is unknown (no reading from the last 15 minutes)" };
  if (!five || !five.resetsAt || five.resetsAt <= now) return { ok: false, why: "its 5-hour window is unknown" };
  if (!week || !week.resetsAt || week.resetsAt <= now) return { ok: false, why: "its week is unknown" };
  const gone = weekGone(week, now);
  if (week.usedPercent > gone) return { ok: false, why: `its week is ahead of pace (${Math.round(week.usedPercent)}% used, ${Math.round(gone)}% of the week gone)` };
  const lastDay = week.resetsAt - now <= o.lastDayMs;
  if (lastDay) {
    if (five.usedPercent >= 100 - o.lastDayKeepFree) return { ok: false, why: `its week ends within a day, but its 5-hour window is ${Math.round(five.usedPercent)}% used (40% of it is kept free)` };
    return { ok: true, why: null, lastDay };
  }
  if (five.resetsAt - now > o.resetWithinMs) return { ok: false, why: `its 5-hour window resets in ${Math.round((five.resetsAt - now) / MIN)} minutes, not within the hour` };
  if (five.usedPercent >= o.startBelow) return { ok: false, why: `its 5-hour window is ${Math.round(five.usedPercent)}% used (under 70% starts a task)` };
  return { ok: true, why: null, lastDay };
}

/**
 * Whether the watcher starts a saved task now: { start, why, agent }. Each rule is checked on its own and
 * the first that says no is `why`. `agents`: [{ agent, snapshot }] in your order; the first one the
 * readings allow is used.
 */
export function leftoverVerdict({ on, inHours = true, paused = false, relayRunning = false, lastUserActivity = null, tasks = [], neverTouch = () => null, paidKey = () => null, agents = [], now = Date.now(), o = LEFTOVER }) {
  if (!on) return { start: false, why: "use-leftover is off" };
  if (!tasks.length) return { start: false, why: "no task is saved (cli-baton later \"<task>\")" };
  if (paused) return { start: false, why: "cli-baton is paused" };
  if (!inHours) return { start: false, why: "it is outside your leftover-hours" };
  if (relayRunning) return { start: false, why: "another relay is running" };
  if (lastUserActivity == null || now - lastUserActivity < o.quietMs) return { start: false, why: lastUserActivity == null ? "the watcher hasn't yet seen 30 minutes without a Claude Code or Codex session at work" : "a Claude Code or Codex session of yours was at work in the last 30 minutes" };
  const task = tasks.find((t) => !neverTouch(t.cwd));
  if (!task) return { start: false, why: `every saved task is in a never-touch folder (${neverTouch(tasks[0].cwd)})` };
  const whys = [];
  for (const a of agents) {
    const key = paidKey(a.agent);
    if (key) { whys.push(`${LEFTOVER_AGENTS[a.agent] ?? a.agent}: ${key} is set, which could bill per call`); continue; }
    const u = usageAllows(a.snapshot, { now, o });
    if (u.ok) return { start: true, why: null, agent: a.agent, task, lastDay: u.lastDay, snapshot: a.snapshot };
    whys.push(`${LEFTOVER_AGENTS[a.agent] ?? a.agent}: ${u.why}`);
  }
  return { start: false, why: whys.length ? whys.join("; ") : "no agent whose usage can be read is set up" };
}

/**
 * Before each turn of a leftover task: why it stops now, or null to go on. `start` is the reading it started
 * with; `snapshot` is now's. An unknown reading stops it too.
 */
export function leftoverStop({ start, snapshot, lastUserActivity = null, startedAt, lastDay = false, now = Date.now(), o = LEFTOVER }) {
  if (lastUserActivity != null && lastUserActivity > startedAt) return "you are back at a Claude Code or Codex session";
  const s = windowsOf(start), c = windowsOf(snapshot);
  if (!snapshot || c.at == null || now - c.at > o.freshMs || !c.five) return "its usage is unknown";
  if ((s.five?.resetsAt && now >= s.five.resetsAt) || (s.five?.resetsAt && c.five.resetsAt && Math.abs(c.five.resetsAt - s.five.resetsAt) > 5 * MIN)) return "its 5-hour window has reset: the new one is yours";
  const stopAt = lastDay ? 100 - o.lastDayKeepFree : o.stopAt;
  if (c.five.usedPercent >= stopAt) return `its 5-hour window is ${Math.round(c.five.usedPercent)}% used`;
  if (c.week && c.week.resetsAt && c.week.usedPercent > weekGone(c.week, now)) return "its week is now ahead of pace";
  return null;
}

/**
 * Watches over one run of a leftover task, in the relay's own process. `gate(st)`, before each turn, returns
 * why to stop or null; the first one also asks what the watcher asked before starting it, since that can be
 * minutes ago (or, after a restart of the computer, never). Between them a timer looks every 30 seconds and
 * calls `stop()` in the middle of a turn: one turn can take an hour, and you may be back in its first minute.
 */
export function leftoverGuard({ agent, read, lastUser, watching = () => true, stop, now = Date.now, checkMs = 30000, readMs = 3 * MIN, o = LEFTOVER }) {
  let run = null, why = null, missed = 0, readAt = 0, busy = false;
  const judge = () => {
    // Only the watcher sees you come back. Twice in a row: it restarts itself after an upgrade.
    missed = watching() ? 0 : missed + 1;
    if (missed > 1) return "the watcher, which notices when you are back, isn't running";
    return leftoverStop({ start: run.start, snapshot: run.last, startedAt: run.startedAt, lastDay: run.lastDay, lastUserActivity: lastUser(), now: now(), o });
  };
  const timer = setInterval(async () => {
    if (!run || why || busy) return;
    busy = true;
    try {
      if (now() - readAt >= readMs) { readAt = now(); const s = await read().catch(() => null); if (s) run.last = s; }
      const w = why ?? judge();
      if (w && !why) { why = w; stop(); }
    } catch { /* the next look */ } finally { busy = false; }
  }, checkMs);
  timer.unref?.();
  return {
    get why() { return why; },
    close: () => clearInterval(timer),
    async gate(st) {
      if (why) return why;
      const snap = await read().catch(() => null);
      readAt = now();
      if (run) { run.last = snap; return (why = judge()); }
      // Each start (a new one, or going on another time) measures from its own first reading.
      const u = usageAllows(snap, { now: now(), o }), last = lastUser();
      run = st.leftover = { agent, startedAt: now(), start: snap, last: snap, lastDay: Boolean(u.lastDay) };
      if (last != null && now() - last < o.quietMs) return (why = "a Claude Code or Codex session of yours was at work in the last 30 minutes");
      return (why = u.why ?? judge());
    }
  };
}

/** A reading of `agent`'s usage now, for free: Claude Code by get_usage, the others by their account read. Or null. */
export async function leftoverReading(gw, agent) {
  if (agent === "claude") { const { readClaudeUsageFree } = await import("./claude-usage.js"); const r = await readClaudeUsageFree(gw).catch(() => null); return r?.ok ? r.snapshot : null; }
  const id = Object.keys(gw.config?.targets ?? {}).find((k) => gw.config.targets[k].adapter === agent);
  if (!id) return null;
  const snap = await gw.freshQuota?.(id, { maxAgeMs: 0 }).catch(() => null);
  if (!snap) return null;
  const { windowsFor } = await import("./usage-read.js");
  return { ...snap, windows: windowsFor(snap, gw.config.targets[id].model) };
}

/** "it used 23% of the 5-hour window (41% → 64%) and 3% of the week": the difference between two readings. */
export function usageUsed(start, end) {
  const s = windowsOf(start), e = windowsOf(end), parts = [];
  if (s.five && e.five && s.five.resetsAt === e.five.resetsAt) parts.push(`${Math.max(0, Math.round(e.five.usedPercent - s.five.usedPercent))}% of the 5-hour window (${Math.round(s.five.usedPercent)}% → ${Math.round(e.five.usedPercent)}%)`);
  if (s.week && e.week) parts.push(`${Math.max(0, Math.round(e.week.usedPercent - s.week.usedPercent))}% of the week`);
  return parts.length ? `it used ${parts.join(" and ")}` : "how much usage it used is unknown";
}

/** Whether `now` (a Date) is inside "HH:MM-HH:MM", or any time when none is set. */
export function inHours(hours, at = new Date()) {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(String(hours ?? ""));
  if (!m) return true;
  const t = at.getHours() * 60 + at.getMinutes(), a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4];
  return a < b ? t >= a && t < b : t >= a || t < b;
}

/** The watcher's last word on leftover usage, for `status` and `later`: { at, why, started? }. */
export const leftoverStatusFile = (sharedDir) => join(sharedDir, "leftover-status.json");
export function readLeftoverStatus(sharedDir) { try { return JSON.parse(readFileSync(leftoverStatusFile(sharedDir), "utf8")); } catch { return null; } }
export function writeLeftoverStatus(sharedDir, s) { try { mkdirSync(sharedDir, { recursive: true }); writeFileSync(leftoverStatusFile(sharedDir), JSON.stringify(s)); } catch { /* status only */ } }

/** When you were last at a Claude Code or Codex session (the watcher keeps it), or null. */
export const userActiveFile = (sharedDir) => join(sharedDir, "user-active.json");
export function readUserActive(sharedDir) { try { const n = Number(JSON.parse(readFileSync(userActiveFile(sharedDir), "utf8")).at); return Number.isFinite(n) ? n : null; } catch { return null; } }
export function markUserActive(sharedDir, at = Date.now()) { try { mkdirSync(sharedDir, { recursive: true }); writeFileSync(userActiveFile(sharedDir), JSON.stringify({ at })); } catch { /* best effort */ } }

/** The lines of `cli-baton later`. */
export function renderLater(mine, { others = 0, status = null, on = false, watching = true } = {}) {
  const out = mine.length ? ["Saved for leftover usage in this project:", ...mine.map((t, i) => `  ${i + 1}. ${t.task}${t.relayId ? `   (${t.ended ? `not started again: ${t.ended}. To try again, remove it and save it again` : `started: relay ${t.relayId}${t.last ? `, stopped because ${t.last}` : ""}`})` : ""}`)] : ["Nothing is saved for leftover usage in this project."];
||||||| merged common ancestors
  const out = mine.length ? ["Saved for leftover usage in this project:", ...mine.map((t, i) => `  ${i + 1}. ${t.task}${t.relayId ? `   (started: relay ${t.relayId}${t.last ? `, ${t.last}` : ""})` : ""}`)] : ["Nothing is saved for leftover usage in this project."];
  if (others) out.push(`(${others} more in other projects: cli-baton dashboard shows them)`);
  out.push("", !on ? "use-leftover is off, so nothing starts by itself: cli-baton settings set use-leftover on"
    : !watching ? "use-leftover is on, but the watcher isn't running, and it is what starts them: cli-baton watch --install"
    : `use-leftover is on.${status?.why ? ` Nothing started at ${new Date(status.at).toLocaleTimeString()}: ${status.why}.` : status?.started ? ` Last started at ${new Date(status.at).toLocaleTimeString()}: "${String(status.started.task).slice(0, 80)}".` : " The watcher checks every 5 minutes."}`);
  out.push("Add one: cli-baton later \"<task>\"    Take one out: cli-baton later remove <n>");
  return out.join("\n");
}


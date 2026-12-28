// Relay events for other tools (D-187): a small, append-only log of what relays do, read by
// `cli-baton events`, the MCP tool baton_events and webhooks. One JSON object per line in the
// shared state folder (events.jsonl), the last 1,000 kept. An event never holds code, a diff, a
// summary or a goal past 200 characters: only what happened, to which relay, on which agent.
//
// Kinds:
//   relay-started  { relay, project, goal, branch }
//   turn-finished  { relay, project, turn, agent, tests, tokens: { input, output }, apiUsd }
//   agent-switched { relay, project, from, to, reason }
//   needs-you      { relay, project, reason: limit | interrupted | stuck | done-not-merged | needs-review | changes-requested | unverified | unavailable, until?, branch?, into?, pr?, outsideCode? }
//   done           { relay, project, verified, turns, apiUsd, branch, pr? }
import { many, needsYouWords } from "./words.js";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const MAX_EVENTS = 1000;
export const EVENT_KINDS = ["relay-started", "turn-finished", "agent-switched", "needs-you", "done"];
const GOAL_CHARS = 200;

export const eventsFile = (dir) => (dir ? join(dir, "events.jsonl") : null);

/** An event id that sorts by time: the time in ms, then random hex. Used as the cursor. */
export function eventId(at) { return `${String(Math.max(0, Math.floor(at))).padStart(14, "0")}-${randomBytes(3).toString("hex")}`; }

/** A goal shortened to 200 characters, on one line. */
export function shortGoal(goal) {
  const s = String(goal ?? "").replace(/\s+/g, " ").trim();
  return s.length > GOAL_CHARS ? `${s.slice(0, GOAL_CHARS - 1).trimEnd()}…` : s;
}

/** Only the fields an event of its kind may hold, so nothing else (a summary, code) can slip in. */
const FIELDS = {
  "relay-started": ["goal", "branch"],
  "turn-finished": ["turn", "agent", "tests", "tokens", "apiUsd"],
  "agent-switched": ["from", "to", "reason"],
  "needs-you": ["reason", "until", "branch", "into", "pr", "outsideCode"],
  done: ["verified", "turns", "apiUsd", "branch", "pr"]
};

/** Builds an event: { id, at, type, relay, project, ...its kind's fields }. */
export function makeEvent(type, data = {}, at = Date.now()) {
  if (!FIELDS[type]) throw new Error(`unknown event kind ${type}`);
  const ev = { id: eventId(at), at, type, relay: data.relay != null ? String(data.relay) : null, project: data.project != null ? String(data.project).slice(0, 120) : null };
  for (const k of FIELDS[type]) if (data[k] !== undefined && data[k] !== null) ev[k] = data[k];
  if (ev.goal != null) ev.goal = shortGoal(ev.goal);
  if (ev.tests != null) ev.tests = String(ev.tests).slice(0, 120);
  if (ev.pr != null && !/^https:\/\/\S+$/.test(String(ev.pr))) delete ev.pr;
  if (ev.tokens) ev.tokens = { input: Number(ev.tokens.input) || 0, output: Number(ev.tokens.output) || 0 };
  if (ev.apiUsd != null && !Number.isFinite(ev.apiUsd)) delete ev.apiUsd;
  return ev;
}

/** Appends one event. Past 1,000 lines (checked by size first, so it stays cheap) the oldest go. */
export function appendEvent(dir, ev, { max = MAX_EVENTS } = {}) {
  const f = eventsFile(dir);
  if (!f) return ev;
  mkdirSync(dir, { recursive: true });
  appendFileSync(f, JSON.stringify(ev) + "\n");
  try {
    // An event is never under 64 bytes, so below max × 64 bytes it can't be over the cap and the
    // file isn't read back.
    if (statSync(f).size > max * 64) {
      const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
      if (lines.length > max) {
        const tmp = `${f}.${process.pid}.tmp`;
        writeFileSync(tmp, lines.slice(-max).join("\n") + "\n");
        renameSync(tmp, f);
      }
    }
  } catch { /* another process trimmed it at the same moment; the next append trims again */ }
  return ev;
}

/** Every event kept, oldest first. A damaged line is skipped. */
export function readEvents(dir) {
  const f = eventsFile(dir);
  if (!f || !existsSync(f)) return [];
  const out = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { const e = JSON.parse(line); if (e && typeof e.id === "string") out.push(e); } catch { /* skipped */ }
  }
  return out.length > MAX_EVENTS ? out.slice(-MAX_EVENTS) : out;
}

/**
 * The events after `cursor` (an event id; none for all), at most `limit`, and the cursor to pass
 * next time. A cursor older than what is kept still works: ids sort by time.
 */
export function eventsSince(dir, cursor = null, { limit = 100 } = {}) {
  const all = readEvents(dir);
  let from = 0;
  if (cursor) {
    const i = all.findIndex((e) => e.id === cursor);
    from = i >= 0 ? i + 1 : all.findIndex((e) => e.id > String(cursor));
    if (from < 0) from = all.length;
  }
  const events = all.slice(from, from + Math.max(1, Math.min(1000, Number(limit) || 100)));
  return { events, cursor: events.at(-1)?.id ?? cursor ?? all.at(-1)?.id ?? null, more: from + events.length < all.length };
}

/** One line for the terminal. */
export function renderEvent(e) {
  const when = new Date(e.at).toLocaleString();
  const where = `${e.project ?? "?"}${e.relay ? ` · relay ${e.relay}` : ""}`;
  const usd = Number.isFinite(e.apiUsd) ? ` · ≈$${e.apiUsd.toFixed(2)} at API prices` : "";
  switch (e.type) {
    case "relay-started": return `${when}  started      ${where}: ${e.goal ?? ""}`;
    case "turn-finished": return `${when}  turn ${e.turn}       ${where} · ${e.agent ?? "?"}${e.tests ? ` · tests: ${e.tests}` : ""}${e.tokens ? ` · ${e.tokens.input + e.tokens.output} tokens` : ""}${usd}`;
    case "agent-switched": return `${when}  switched     ${where}: ${e.from} → ${e.to} (${e.reason ?? "?"})`;
    case "needs-you": return `${when}  needs you    ${where}: ${needsYouWords(e.reason)}${e.until ? ` until ${new Date(e.until).toLocaleTimeString()}` : ""}${e.pr ? ` · ${e.pr}` : ""}`;
    case "done": return `${when}  done         ${where}: ${e.verified ? "verified" : "not verified"} · ${many(e.turns, "turn")}${usd}${e.pr ? ` · ${e.pr}` : ""}`;
    default: return `${when}  ${e.type}  ${where}`;
  }
}

/**
 * Follows the log like tail -f: every `everyMs`, if the file changed (size or time), prints the
 * events after `cursor` through `onEvents`. A trim of the log (past 1,000) repeats nothing: ids sort
 * by time. Runs until `signal` aborts. `since`/`stat` are for tests.
 */
export async function followEvents(dir, cursor, { onEvents, everyMs = 2000, signal, since = eventsSince, stat = statSync, sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); signal?.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); }) } = {}) {
  const look = () => { try { const s = stat(eventsFile(dir)); return `${s.size}|${s.mtimeMs}`; } catch { return ""; } };
  // The first look always reads: events appended after the caller's last read and before this
  // started would otherwise be taken as seen (found on CI: the CLI printed, then the log grew, then
  // following began). The cursor keeps anything from printing twice.
  let last = null;
  while (!signal?.aborted) {
    await sleep(everyMs);
    if (signal?.aborted) break;
    const now = look();
    if (now === last) continue;
    last = now;
    const next = since(dir, cursor, { limit: 1000 });
    if (next.events.length) onEvents(next.events);
    cursor = next.cursor;
  }
  return cursor;
}

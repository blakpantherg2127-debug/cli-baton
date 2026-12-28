// Hand over before the limit (D-319), the part the agent's hook runs. Claude Code and Codex run it after
// every tool call (PostToolUse), so it imports nothing of cli-baton's: one small file read, and nothing
// at all when no hand-over is asked for that session.
//
// The watcher asks by writing <shared>/hand-over/<tool>-<session>.json with state "asked". The first tool call
// after that gets a note for the agent (additionalContext, which both agents document for PostToolUse):
// finish the step, say what is done and what is left, and end the turn. The record then says "told", and
// the watcher waits for the session to go quiet. The hook never stops, pauses or blocks anything.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const requestName = (tool, sessionId) => `${tool}-${String(sessionId).replace(/[^\w.-]/g, "_")}.json`;

/** The hand-over record of one session, or null. */
export function readRequest(dir, tool, sessionId) {
  if (!dir || !tool || !sessionId) return null;
  try { const j = JSON.parse(readFileSync(join(dir, requestName(tool, sessionId)), "utf8")); return j && typeof j === "object" ? j : null; } catch { return null; }
}

/** Writes a record whole or not at all. */
export function writeRequest(dir, rec) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, requestName(rec.tool, rec.sessionId)), tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(rec));
  renameSync(tmp, file);
  return rec;
}

const NAMES = { claude: "Claude Code", codex: "Codex" };
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * The note for the agent. Written as plain facts and the user's own choice, as Claude Code's documentation
 * asks of hook context.
 */
export function handOverNote(rec) {
  const name = NAMES[rec.tool] ?? rec.tool;
  return [
    `cli-baton, which the user installed, reports: ${name} has used ${rec.usedPercent}% of its ${rec.window} usage limit${rec.resetsAt ? `, which resets at ${clock(rec.resetsAt)}` : ""}.`,
    "The user chose to hand work over before the limit: once this turn ends, cli-baton gives the task to another agent, which reads this session to carry on.",
    "The user's request for this moment: finish the step you are on, do not start a new one, then end your reply with a short note of what is done and what is left, and end the turn.",
    "If the user writes again in this session, this hand-over is off and the work goes on here as usual."
  ].join(" ");
}

/**
 * The hook's answer to one event: the note once, for a session the watcher asked about, or null. Inside a
 * Claude Code helper agent (agent_id set) nothing: the note is for the session itself.
 */
export function hookAnswer(input, { dir, tool, now = Date.now() } = {}) {
  if (!input?.session_id || input.agent_id || !dir || !tool) return null;
  const rec = readRequest(dir, tool, input.session_id);
  if (!rec || rec.state !== "asked" || (rec.resetsAt && rec.resetsAt <= now)) return null;
  writeRequest(dir, { ...rec, state: "told", toldAt: now });
  return { hookSpecificOutput: { hookEventName: input.hook_event_name || "PostToolUse", additionalContext: handOverNote(rec) } };
}

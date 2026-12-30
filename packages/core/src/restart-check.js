// Claude Code goes on by itself when its limit resets (autoContinueAtUsageLimit, on by default since
// 2.1.234). When a relay took the session over meanwhile, that is a second agent doing the same work in
// the same folder: seen for real on 2026-12-24, 63 minutes after a relay had finished it (D-230).
// The watcher's relays therefore come with a UserPromptSubmit hook that answers only that one prompt.
// It runs on every prompt you send, so this file imports nothing of cli-baton's: about 0.1 s.
import { questionWords } from "./question.js";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** What Claude Code sends itself at the reset, as its log shows it (2.1.357). */
const RESTART = /^\s*Your claude\.ai usage limit has reset\b/;
const TAIL = 1024 * 1024;

/** When the session last hit a limit (ms), from the end of its log, or null. */
function lastWall(file) {
  let fd;
  try { fd = openSync(file, "r"); } catch { return null; }
  try {
    const size = fstatSync(fd).size, n = Math.min(size, TAIL), buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, size - n);
    for (const l of buf.toString("utf8").split("\n").reverse()) {
      if (!l.includes('"rate_limit"')) continue;
      try { const r = JSON.parse(l); if (r.error === "rate_limit") return Date.parse(r.timestamp) || null; } catch { /* the cut first line */ }
    }
    return null;
  } catch { return null; } finally { closeSync(fd); }
}

/** The newest relay that took this session over, looking in `cwd` and the folders above it. */
function relayOf(cwd, sessionId) {
  const found = [];
  const seen = new Set();
  for (let d = cwd, up = null; d && d !== up; up = d, d = dirname(d)) {
    const dir = join(d, ".clibaton"), files = [join(dir, "relay.json")];
    try { files.push(...readdirSync(join(dir, "relays")).filter((f) => f.endsWith(".json")).map((f) => join(dir, "relays", f))); } catch { /* none */ }
    for (const f of files) {
      try { const st = JSON.parse(readFileSync(f, "utf8")); if (!seen.has(f) && st.pickedUp?.tool === "claude" && String(st.pickedUp.nativeId) === String(sessionId)) { seen.add(f); found.push({ ...st, stateFile: f }); } } catch { /* no relay there */ }
    }
    if (existsSync(join(d, ".git"))) break;
  }
  return found.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null;
}

const AGENTS = { claude: "Claude Code", codex: "Codex", agy: "Antigravity", "gemini-cli": "Gemini CLI", gemini: "Gemini CLI", opencode: "OpenCode", pi: "Pi" };
const agentName = (target) => { const t = String(target ?? ""); const k = Object.keys(AGENTS).find((a) => t === a || t.startsWith(`${a}-`)); return k ? AGENTS[k] : t; };
const firstSentence = (text, max = 220) => { const s = String(text ?? "").replace(/\s+/g, " ").trim(), m = /^.+?[.!?](?=\s|$)/.exec(s), f = m ? m[0] : s; return f.length > max ? `${f.slice(0, max - 1).trimEnd()}…` : f; };

/**
 * Coming back (D-270): what the other agent did and what is left, in a few lines, for the agent you return
 * to (and for `cli-baton back`). `busy`: its process is alive; a record can say "running" after a crash. Only what the relay recorded: its turns, its tests, its summary, its list.
 */
export function backNote(st, { busy = false } = {}) {
  if (!st) return "";
  const turns = st.turns ?? [], agents = [...new Set(turns.map((t) => agentName(t.target)).filter(Boolean))];
  const on = `on branch ${st.branch}`;
  const last = [...turns].reverse().find((t) => t.tests)?.tests;
  // With no test command only the stand-in ran: "passing" would be a claim nobody checked (D-296).
  const tests = st.verifyFrom === "none" ? "" : last ? (last.failed === 0 && last.passed ? ", tests passing" : last.passed != null ? `, ${last.failed} test${last.failed === 1 ? "" : "s"} failing` : "") : "";
  const ended = st.status === "done" ? (st.verification?.ok ? "It finished, and the check found everything you asked for." : "It finished.") : busy ? "It is still working on it." : st.question ? `It is ready, with a question: ${questionWords(st.question)}. If the goal changes what they check, \`cli-baton relay --resume --allow-test-changes\` accepts the changes; if not, \`cli-baton relay --resume --correct "keep what the existing tests expect"\` has the code changed instead.` : "It stopped before it was finished.";
  const lines = [`${st.pickedUp ? "While you were at your usage limit, " : "The last relay here: "}${agents.length ? agents.join(" and ") : "another agent"} worked on this task ${on}: ${turns.length} turn${turns.length === 1 ? "" : "s"}${tests}. ${ended}`];
  if (st.summary && !st.question) lines.push(`Its last word: ${firstSentence(st.summary)}`);
  const open = (st.stillOpen ?? []).slice(0, 3);
  if (open.length) lines.push(`Still open: ${open.map((x) => firstSentence(x, 120)).join("; ")}${(st.stillOpen ?? []).length > 3 ? "; …" : ""}`);
  lines.push(`Its commits are on ${st.branch}: \`git log --oneline -${Math.min(Math.max(turns.length, 1), 20)} ${st.branch}\` shows them.`);
  lines.push("Build on what it did instead of redoing it.");
  return lines.join("\n");
}

/** The note is given once per relay: a file beside the relay's own record says it was. */
const toldFile = (st) => (st.stateFile ? `${st.stateFile}.back` : null);
const told = (st) => { const f = toldFile(st); return Boolean(f && existsSync(f)); };
const markTold = (st) => { const f = toldFile(st); if (f) try { writeFileSync(f, String(Date.now())); } catch { /* read-only: the note may come again */ } };

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/**
 * The hook's answer to one UserPromptSubmit event: null lets the prompt through, which is every prompt
 * but Claude Code's own restart of a session a relay took over since its last limit. Your own first prompt
 * after such a relay ended also goes through, with a few lines of what it did (D-270).
 */
export function restartAnswer(input, { isAlive = alive } = {}) {
  if (!input?.session_id || !input.cwd) return null;
  const restart = RESTART.test(input.prompt ?? "");
  const st = relayOf(input.cwd, input.session_id), wall = st && lastWall(input.transcript_path);
  // A relay from an earlier limit says nothing about the work that stopped at this one.
  if (!wall || (st.startedAt ?? 0) < wall) return null;
  const on = `on branch ${st.branch}`;
  const busy = ["running", "waiting"].includes(st.status) && st.pid && isAlive(st.pid);
  // Coming back (D-270): your own first prompt after the relay ended goes through as it is, with a few
  // lines for Claude on what the other agent did and what is left. Once per relay.
  if (!restart) {
    if (busy || told(st)) return null;
    markTold(st);
    return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: backNote(st) } };
  }
  if (busy || st.status === "done") {
    const what = busy ? `A cli-baton relay is finishing this task ${on}, so Claude Code didn't start on it again.` : `A cli-baton relay finished this task while Claude Code was at its limit: it is ${on}, so Claude Code didn't start on it again.`;
    return { decision: "block", reason: `${what} To carry on here anyway, type what you want next.`, hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true } };
  }
  markTold(st);
  return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: `While you were at your limit, a cli-baton relay worked on this task ${on} and stopped before it was finished. Read \`git log\` and \`git status\` first, and build on what it did instead of redoing it.\n${backNote(st)}` } };
}

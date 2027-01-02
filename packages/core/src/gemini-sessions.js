// Gemini CLI's own sessions (D-415), as the real 0.74.0 writes them. Each project has a folder in ~/.gemini/tmp, with the
// project's path in .project_root; a session is a file in its chats. What the window showed is in that file, the limit too.
// A program's `gemini -p` leaves nothing about a limit, and isn't in logs.json, which holds what a person typed.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { dailyQuotaReset } from "./adapters/gemini-cli.js";
import { geminiMessages, geminiText } from "./agent-logs.js";
import { classifyText, parseResetTime } from "./errors.js";
import { isOwnPrompt } from "./handoff.js";
import { realPath } from "./locate.js";
import { LIMITS, kept, newestFiles } from "./session-files.js";

/** Its folder with one for each project. On Windows your home folder is USERPROFILE, whatever HOME says, as Gemini CLI has it. */
export const geminiProjectsDir = (env = process.env, platform = process.platform) => join(env.GEMINI_CLI_HOME || (platform === "win32" && env.USERPROFILE) || env.HOME || env.USERPROFILE || homedir(), ".gemini", "tmp");

const names = (dir) => { try { return readdirSync(dir); } catch { return []; } };
/** Every session file; with `of`, only those of the projects whose path it says yes to. */
export function geminiFiles(env = process.env, of = null) {
  const root = geminiProjectsDir(env), out = [];
  for (const p of names(root)) {
    if (of) try { if (!of(readFileSync(join(root, p, ".project_root"), "utf8").trim())) continue; } catch { continue; }
    for (const f of names(join(root, p, "chats"))) if (/^session-.*\.jsonl$/.test(f)) out.push(join(root, p, "chats", f));
  }
  return out;
}

const whole = new Map();
/** Whose session it is: { cwd, id, ours, typed, ask, last }, or null. `last`: its last message, apart from notes. */
export function geminiSession(file) { try { return kept(whole, file, whose); } catch { return null; } }
function whose(file) {
  const { head, messages } = geminiMessages(readFileSync(file, "utf8")), dir = dirname(dirname(file));
  if (!head || (head.kind ?? "main") !== "main") return null; // a helper agent's
  const asks = messages.filter((m) => m.type === "user").map(geminiText).filter(Boolean);
  let typed = ""; try { typed = readFileSync(join(dir, "logs.json"), "utf8"); } catch { /* nobody typed in this project */ }
  return { cwd: realPath(readFileSync(join(dir, ".project_root"), "utf8").trim()), id: head.sessionId, ours: asks.some(isOwnPrompt), typed: typed.includes(head.sessionId), ask: asks.at(-1) ?? null, last: messages.findLast((m) => m.type !== "info" && m.type !== "warning") ?? null };
}

/**
 * Whether the session in `file` stopped at a limit: { wall, soon }, as `piWall` has it. Gemini CLI tries again by itself
 * when Google says to wait seconds, and writes nothing then; what it wrote down, it gave up on.
 */
export function geminiWall(file) {
  const s = geminiSession(file), no = { wall: null, soon: false };
  if (!s || s.ours || s.last?.type !== "error") return no;
  const said = /^\[API Error: ([\s\S]*?)\](?:\n|$)/.exec(geminiText(s.last))?.[1].trim() ?? geminiText(s.last);
  if (!LIMITS.has(classifyText(said).code)) return no;
  const ts = Date.parse(s.last.timestamp), from = new Date(ts), until = parseResetTime(said, from) ?? dailyQuotaReset(said, from);
  return { wall: { tool: "gemini", cwd: s.cwd, sessionId: s.id, file, window: null, ts, until: until > ts + 60000 ? until : null, model: null, reason: `Gemini CLI: ${said}`, typed: true, byHand: false }, soon: false };
}

/** The sessions that stopped at a limit since `since`, newest first. */
export const geminiWalls = (env = process.env, { since = 0, most = 50 } = {}) => newestFiles(geminiFiles(env), { since, most }).map((x) => geminiWall(x.file).wall).filter(Boolean);

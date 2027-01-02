// Gemini CLI's own sessions (D-415), as the real 0.74.0 writes them. Each project has a folder in ~/.gemini/tmp, with the
// project's path in .project_root; a session is a file in its chats. What the window showed is in that file, the limit too.
// A program's `gemini -p` leaves nothing about a limit, and isn't in logs.json, which holds what a person typed.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { geminiMessages, geminiRefusal, geminiText } from "./agent-logs.js";
import { isOwnPrompt, opensHandoff } from "./handoff.js";
import { homeOf } from "./home.js";
import { realPath } from "./locate.js";
import { kept, limitIn, newestFiles, tailOf } from "./session-files.js";

/** Its folder with one for each project. */
export const geminiProjectsDir = (env = process.env) => join(env.GEMINI_CLI_HOME || homeOf(env), ".gemini", "tmp");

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
/**
 * Whose session it is: { cwd, id, ours, typed, ask, last }, or null. `ours`: cli-baton began it, and nobody typed in it.
 * `last`: its last message, apart from notes and from errors that aren't Google's.
 */
export function geminiSession(file) { try { return kept(whole, file, whose); } catch { return null; } }
function whose(file) {
  const { head, messages } = geminiMessages(readFileSync(file, "utf8")), dir = dirname(dirname(file));
  if (!head || (head.kind ?? "main") !== "main") return null; // a helper agent's
  const asks = messages.filter((m) => m.type === "user").map(geminiText).filter(Boolean);
  let log = ""; try { log = readFileSync(join(dir, "logs.json"), "utf8"); } catch { /* nobody typed in this project */ }
  const typed = log.includes(head.sessionId) || opensHandoff(asks[0]), said = (m) => (m.type === "error" ? geminiRefusal(m) : m.type !== "info" && m.type !== "warning");
  return { cwd: realPath(readFileSync(join(dir, ".project_root"), "utf8").trim()), id: head.sessionId, ours: !typed && isOwnPrompt(asks[0]), typed, ask: asks.at(-1) ?? null, last: messages.findLast(said) ?? null };
}

const ends = new Map();
/** Whether an error is near the end of the file: only then is a long session read whole for it. */
const erred = (file) => { try { return kept(ends, file, (f) => /"type":\s*"error"/.test(tailOf(f))); } catch { return false; } };

/**
 * Whether the session in `file` stopped at a limit: { wall, soon }, as `piWall` has it. Gemini CLI tries again by itself
 * when Google says to wait seconds, and writes nothing then; what it wrote down, it gave up on.
 */
export function geminiWall(file) {
  const no = { wall: null, soon: false }, s = erred(file) ? geminiSession(file) : null;
  const said = s && !s.ours ? geminiRefusal(s.last) : null, ts = Date.parse(s?.last?.timestamp), limit = said && limitIn(said, ts, { google: true });
  if (!limit) return no;
  return { wall: { tool: "gemini", cwd: s.cwd, sessionId: s.id, file, window: null, ts, until: limit.until, model: null, reason: `Gemini CLI: ${said}`, typed: true, byHand: false }, soon: false };
}

/** The sessions that stopped at a limit since `since`, newest first. */
export const geminiWalls = (env = process.env, { since = 0, most = 50 } = {}) => newestFiles(geminiFiles(env), { since, most }).map((x) => geminiWall(x.file).wall).filter(Boolean);

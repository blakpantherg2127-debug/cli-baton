// Finds the agent CLIs' own session logs for a folder, so `cli-baton continue` can pick up where
// an agent stopped (Antigravity: agy-store.js, OpenCode: opencode-db.js). Read-only, on explicit command only (D-41): nothing here runs
// unless the user asks to continue or import a session.
//   Claude Code: $CLAUDE_CONFIG_DIR or ~/.claude, then projects/<cwd with non-alphanumerics as "-">/<id>.jsonl
//   Codex:       $CODEX_HOME or ~/.codex, then sessions/YYYY/MM/DD/rollout-*.jsonl, cwd in the first record
//   Pi:          $PI_CODING_AGENT_SESSION_DIR, or $PI_CODING_AGENT_DIR or ~/.pi/agent, then sessions/--<cwd>--/*.jsonl
//                (D-181; without --from pi, only a session you typed in, D-414)
//   Gemini CLI:  ~/.gemini/tmp/<project>/chats/session-*.jsonl, the project's path in .project_root (D-415)
import { existsSync, readdirSync, statSync, openSync, readSync, closeSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { geminiFiles, geminiSession } from "./gemini-sessions.js";
import { piSession } from "./pi-sessions.js";
import { homeOf } from "./home.js";

export const claudeProjectsDir = (env = process.env) => join(env.CLAUDE_CONFIG_DIR || join(homeOf(env), ".claude"), "projects");
export const codexSessionsDir = (env = process.env) => join(env.CODEX_HOME || join(homeOf(env), ".codex"), "sessions");

export const piSessionsRoot = (env = process.env) => env.PI_CODING_AGENT_SESSION_DIR || join(env.PI_CODING_AGENT_DIR || join(homeOf(env), ".pi", "agent"), "sessions");

/** The agents whose own sessions cli-baton picks up, with their names. */
export const PICKED_UP = { claude: "Claude Code", codex: "Codex", agy: "Antigravity", gemini: "Gemini CLI", opencode: "OpenCode", pi: "Pi" };
/** The adapter that runs the agent a session is from. */
export const adapterOf = (tool) => (tool === "gemini" ? "gemini-cli" : tool);

/** Pi's folder name for a working directory: the path without its leading slash, separators and colons as "-", in "--". */
export const piSlug = (cwd) => `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;

/** Claude Code's folder name for a working directory. */
export const claudeSlug = (cwd) => resolve(cwd).replace(/[^a-zA-Z0-9]/g, "-");

// One folder can be spelled two ways: through a link, or on Windows with an 8.3 short name
// (C:\Users\RUNNER~1\… for C:\Users\runneradmin\…, found on CI, D-205). An agent records the spelling
// its own process had, and `continue` may run from the other, so both are tried.
const real = (p) => { try { return realpathSync.native(resolve(String(p))); } catch { return resolve(String(p)); } };
/** The filesystem's own name of a path, also when it, or the folder it is in, is gone. */
export function realPath(p) {
  const at = resolve(String(p));
  try { return realpathSync.native(at); } catch { return dirname(at) === at ? at : join(realPath(dirname(at)), basename(at)); }
}
/** One name for a folder, for comparing only: the same through a link, by a short name, or in another case. */
export const folderKey = (p, platform = process.platform) => { const r = realPath(p); return platform === "win32" || platform === "darwin" ? r.normalize("NFC").toLowerCase() : r; };
/** Whether `p` is the folder `dir` or in it, whatever name either goes by. */
export const insideFolder = (dir, p) => { const r = relative(folderKey(dir), folderKey(p)); return !/^\.\.(?:[\\/]|$)/.test(r) && !isAbsolute(r); };
/** The same for a file: its folder's own name, and the file's as it is (it may be a link itself). */
export const realFile = (p) => join(realPath(dirname(resolve(String(p)))), basename(String(p)));
// A Mac writes one folder more ways still (found on GitHub's Mac machines, D-385): a name's accents composed
// (é) or not (e and its accent), which the disk takes for the same name, and /var, /tmp and /etc, which are
// links into /private. Claude Code names its log folder after the spelling it had, and each spelling gives
// another folder name, so each is tried.
function macSpellings(p) {
  const out = new Set([p, p.normalize("NFC"), p.normalize("NFD")]);
  for (const x of [...out]) {
    const m = /^\/private(\/(?:var|tmp|etc)(?:\/.*)?)$/.exec(x);
    if (m) out.add(m[1]); else if (/^\/(?:var|tmp|etc)(?:\/|$)/.test(x)) out.add(`/private${x}`);
  }
  return [...out];
}
/** The spellings of a folder to look for: as given, and the filesystem's own (long names, links resolved); on a Mac, also the other ways the same folder is written. */
export function pathSpellings(cwd, platform = process.platform) {
  const base = [...new Set([resolve(String(cwd)), real(cwd)])];
  // A Mac's paths are POSIX paths: read as such also when this runs elsewhere (the tests, on Windows).
  return platform === "darwin" ? [...new Set([posix.resolve(String(cwd)), ...base].flatMap(macSpellings))] : base;
}
export const samePath = (a, b, platform = process.platform) => {
  const norm = (p) => String(p).replace(/[\\/]+$/, "");
  // Windows' and a Mac's disks don't tell case apart (a Mac's doesn't by default).
  const key = (p) => (platform === "win32" || platform === "darwin" ? norm(p).normalize("NFC").toLowerCase() : norm(p));
  return pathSpellings(a, platform).some((x) => pathSpellings(b, platform).some((y) => key(x) === key(y)));
};

function firstLine(file, max = 64 * 1024) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(max);
    const n = readSync(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString("utf8").split(/\r?\n/)[0];
  } finally { closeSync(fd); }
}

const listFiles = (dir, re) => (existsSync(dir) ? readdirSync(dir).filter((f) => re.test(f)).map((f) => join(dir, f)) : []);
const newestFirst = (files) => files.map((f) => ({ file: f, mtime: statSync(f).mtimeMs })).sort((a, b) => b.mtime - a.mtime);

/**
 * The log of the session a Claude Code helper agent belongs to, for that helper's own log
 * (<session>/subagents/…/agent-*.jsonl, which carries the session's id but none of the user's words);
 * any other log, or a helper's whose session has none, is returned as it is (D-255).
 */
export function sessionLog(file) {
  const m = /^(.+)[\\/]subagents[\\/].+\.jsonl$/.exec(String(file));
  return m && existsSync(`${m[1]}.jsonl`) ? `${m[1]}.jsonl` : file;
}

/** Claude Code sessions for a folder, newest first: [{ tool, file, mtime, id }] */
export function claudeSessions(cwd, env = process.env, platform = process.platform) {
  const files = [...new Set(pathSpellings(cwd, platform).flatMap((p) => listFiles(join(claudeProjectsDir(env), claudeSlug(p)), /\.jsonl$/)))];
  return newestFirst(files).map((x) => ({ tool: "claude", ...x, id: x.file.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "") }));
}

/** Codex sessions whose recorded cwd is this folder, newest first. Looks back `days` days. */
/** A Codex session started by Codex itself (a guardian review, a sub-agent), from its session_meta. */
export function codexSubSession(p) {
  return Boolean(p && (p.source?.subagent || p.parent_thread_id || /review|subagent|guardian/i.test(String(p.thread_source ?? ""))));
}

export function codexSessions(cwd, env = process.env, { days = 30, now = Date.now(), platform = process.platform } = {}) {
  const root = codexSessionsDir(env);
  if (!existsSync(root)) return [];
  const files = [];
  for (let d = 0; d < days; d++) {
    const t = new Date(now - d * 86400000);
    const dir = join(root, String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, "0"), String(t.getDate()).padStart(2, "0"));
    files.push(...listFiles(dir, /^rollout-.*\.jsonl$/));
  }
  const out = [];
  for (const x of newestFirst([...new Set(files)])) {
    try {
      const meta = JSON.parse(firstLine(x.file));
      const p = meta.payload ?? meta;
      // A sub-session Codex starts for itself (found for real, D-218: its automatic review of a command,
      // "The following is the Codex agent history whose request action you are assessing…", was picked up
      // as the user's latest session and its prompt became the relay's goal) is never what you mean.
      if (codexSubSession(p)) continue;
      if (p?.cwd && samePath(p.cwd, cwd, platform)) out.push({ tool: "codex", ...x, id: p.id ?? x.file.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "") });
    } catch { /* not a rollout we understand; skip */ }
  }
  return out;
}

/** Pi sessions for a folder, newest first. PI_CODING_AGENT_SESSION_DIR holds them flat; the default root has one folder per cwd. */
export function piSessions(cwd, env = process.env) {
  const flat = Boolean(env.PI_CODING_AGENT_SESSION_DIR);
  const dirs = flat ? [piSessionsRoot(env)] : [...new Set(pathSpellings(cwd).map((p) => join(piSessionsRoot(env), piSlug(p))))];
  const out = [];
  for (const x of newestFirst([...new Set(dirs.flatMap((d) => listFiles(d, /\.jsonl$/)))])) {
    try {
      const head = JSON.parse(firstLine(x.file));
      if (head?.type !== "session" || (flat && head.cwd && !samePath(head.cwd, cwd))) continue;
      out.push({ tool: "pi", ...x, id: head.id ?? x.file.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "") });
    } catch { /* not a Pi session we understand; skip */ }
  }
  return out;
}

/** Gemini CLI's sessions for a folder, newest first (D-415). */
export function geminiSessions(cwd, env = process.env) {
  const here = pathSpellings(cwd);
  return newestFirst(geminiFiles(env, (root) => here.some((p) => samePath(p, root)))).map((x) => ({ tool: "gemini", ...x, id: geminiSession(x.file)?.id })).filter((x) => x.id);
}

/** The newest one a person typed in: a program's `pi -p` or `gemini -p` is only what you mean when you name that agent (D-414). */
const typedIn = (list, whose) => [list.find((x) => { const s = whose(x.file); return s?.typed && !s.ours; })].filter(Boolean);

/**
 * The most recent session for this folder from the given tool, or from any of these when `from` is
 * omitted. Returns null when there is none.
 */
export function latestSession(cwd, { from, env = process.env, now } = {}) {
  const all = [
    ...(from == null || from === "claude" ? claudeSessions(cwd, env) : []),
    ...(from == null || from === "codex" ? codexSessions(cwd, env, { now }) : []),
    ...(from === "pi" ? piSessions(cwd, env) : from == null ? typedIn(piSessions(cwd, env), piSession) : []),
    ...(from === "gemini" ? geminiSessions(cwd, env) : from == null ? typedIn(geminiSessions(cwd, env), geminiSession) : [])
  ].sort((a, b) => b.mtime - a.mtime);
  return all[0] ?? null;
}

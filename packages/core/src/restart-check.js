// Claude Code goes on by itself when its limit resets (autoContinueAtUsageLimit, on by default since
// 2.1.234). When a relay took the session over meanwhile, that is a second agent doing the same work in
// the same folder: seen for real on 2026-12-24, 63 minutes after a relay had finished it (D-230).
// The watcher's relays therefore come with a UserPromptSubmit hook that answers only that one prompt.
// It runs on every prompt you send, so this file imports nothing of cli-baton's: about 0.1 s.
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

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

/** The same place as foldersDir in plain-folder.js, which a test holds it to: this file imports nothing. */
export function foldersAt(env = process.env, platform = process.platform, home = homedir()) {
  if (env.CLI_BATON_STATE_DIR) return join(env.CLI_BATON_STATE_DIR, "folders");
  if (platform === "win32") return join(env.USERPROFILE || home, ".cli-baton", "state", "folders");
  if (platform === "darwin") return join(home, "Library", "Application Support", "cli-baton", "folders");
  return join(env.XDG_STATE_HOME ?? join(home, ".local", "state"), "cli-baton", "folders");
}

/** Where a folder's relays are recorded: .clibaton, or cli-baton's own place for a folder without git (projectStateDir). */
function stateDirOf(folder) {
  const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  let at = folder; try { at = realpathSync.native(folder); } catch { /* gone */ }
  const folders = foldersAt();
  let names = []; try { names = readdirSync(folders); } catch { /* none */ }
  for (const n of names) {
    try { const m = JSON.parse(readFileSync(join(folders, n, "folder.json"), "utf8")); if (m.job && same(m.root, at) && (m.running || !existsSync(join(folder, ".git")))) return m.state ?? join(folders, n, "state"); } catch { /* not a folder of ours */ }
  }
  return join(folder, ".clibaton");
}

/** The newest relay that took this session over, looking in `cwd` and the folders above it. */
function relayOf(cwd, sessionId) {
  const found = [];
  for (let d = cwd, up = null; d && d !== up; up = d, d = dirname(d)) {
    const dir = stateDirOf(d), files = [join(dir, "relay.json")];
    try { files.push(...readdirSync(join(dir, "relays")).filter((f) => f.endsWith(".json")).map((f) => join(dir, "relays", f))); } catch { /* none */ }
    for (const f of files) {
      try { const st = JSON.parse(readFileSync(f, "utf8")); if (st.pickedUp?.tool === "claude" && String(st.pickedUp.nativeId) === String(sessionId)) found.push(st); } catch { /* no relay there */ }
    }
    if (existsSync(join(d, ".git"))) break;
  }
  return found.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/**
 * The hook's answer to one UserPromptSubmit event: null lets the prompt through, which is every prompt
 * but Claude Code's own restart of a session a relay took over since its last limit.
 */
export function restartAnswer(input, { isAlive = alive } = {}) {
  if (!RESTART.test(input?.prompt ?? "") || !input.session_id || !input.cwd) return null;
  const st = relayOf(input.cwd, input.session_id), wall = st && lastWall(input.transcript_path);
  // A relay from an earlier limit says nothing about the work that stopped at this one.
  if (!wall || (st.startedAt ?? 0) < wall) return null;
  const on = st.plain ? `in ${basename(st.plain)}` : `on branch ${st.branch}`;
  const busy = ["running", "waiting"].includes(st.status) && st.pid && isAlive(st.pid);
  if (busy || st.status === "done") {
    const what = busy ? `A cli-baton relay is finishing this task ${on}, so Claude Code didn't start on it again.` : `A cli-baton relay finished this task while Claude Code was at its limit: it is ${on}, so Claude Code didn't start on it again.`;
    return { decision: "block", reason: `${what} To carry on here anyway, type what you want next.`, hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true } };
  }
  return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: `While you were at your limit, a cli-baton relay worked on this task ${on} and stopped before it was finished. ${st.plain ? "`cli-baton changes` lists what it did: read that" : "Read `git log` and `git status`"} first, and build on what it did instead of redoing it.` } };
}

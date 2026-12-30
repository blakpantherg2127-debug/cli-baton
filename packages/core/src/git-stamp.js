// What changes when git's answer can change, read from the file system alone (no process, no file read but the
// first): the open app asks git the same questions at each refresh, and a busy computer started 45 git processes
// every 15 seconds while nothing changed. An answer is kept while its stamp stays the same.
import { statSync, readFileSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";

const dirs = new Map();
/** The git folder of a repository: <repo>/.git, or where a worktree's .git file points. Null when there is none. */
export function gitDirOf(repo) {
  if (dirs.has(repo)) return dirs.get(repo);
  let d = null;
  try {
    const dot = join(repo, ".git"), s = statSync(dot);
    if (s.isDirectory()) d = dot;
    else { const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, "utf8")); if (m) d = isAbsolute(m[1]) ? m[1] : resolve(repo, m[1]); }
  } catch { d = null; }
  dirs.set(repo, d);
  return d;
}
// A worktree's own folder holds HEAD; the refs are in the folder it shares (commondir).
const commons = new Map();
function commonDirOf(gd) {
  if (commons.has(gd)) return commons.get(gd);
  let c = gd;
  try { const t = readFileSync(join(gd, "commondir"), "utf8").trim(); c = isAbsolute(t) ? t : resolve(gd, t); } catch { /* not a worktree */ }
  commons.set(gd, c);
  return c;
}
const mtime = (f) => { try { const s = statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return "-"; } };

/** A stamp that changes when any of these branches moves (or packed refs change); null without a git folder. */
export function refsStamp(repo, branches) {
  const gd = gitDirOf(repo);
  if (!gd) return null;
  const c = commonDirOf(gd);
  return [mtime(join(c, "packed-refs")), ...branches.map((b) => mtime(join(c, "refs", "heads", ...String(b).split("/"))))].join("|");
}

/** A stamp that changes when the checked-out branch can have changed; null without a git folder. */
export function headStamp(repo) {
  const gd = gitDirOf(repo);
  return gd ? mtime(join(gd, "HEAD")) : null;
}

/** A stamp that changes when a repository's remotes can have changed; null without a git folder. */
export function configStamp(repo) {
  const gd = gitDirOf(repo);
  return gd ? mtime(join(commonDirOf(gd), "config")) : null;
}

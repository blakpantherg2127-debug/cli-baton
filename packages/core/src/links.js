// Removing a git worktree safely. On Windows, `git worktree remove --force` follows directory
// junctions and deletes what they point to (found for real: a setup that linked a shared
// node_modules into each checkout lost every package the first time a checkout was removed, so every
// later check of correct work failed). Links that leave the worktree are unlinked first, never
// followed, so their targets are untouched.
import { readdirSync, readlinkSync, unlinkSync, rmdirSync } from "node:fs";
import { join, resolve, dirname, sep } from "node:path";

const norm = (p) => {
  const r = resolve(String(p).replace(/^\\\\\?\\/, ""));
  return process.platform === "win32" ? r.toLowerCase() : r;
};

/**
 * Unlinks the junctions and symlinks inside `dir` that point outside it. Bounded: at most `maxDepth`
 * levels and `maxEntries` entries, never descending into a link or `.git`. Returns the paths removed.
 */
export function unlinkOutsideLinks(dir, { maxDepth = 4, maxEntries = 50000 } = {}) {
  const root = norm(dir);
  const removed = [];
  const queue = [[resolve(dir), 0]];
  let seen = 0;
  while (queue.length && seen < maxEntries) {
    const [d, depth] = queue.shift();
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (++seen > maxEntries) break;
      if (e.name === ".git") continue;
      const p = join(d, e.name);
      if (e.isSymbolicLink()) {
        let target = null;
        try { target = norm(resolve(dirname(p), readlinkSync(p))); } catch { /* unreadable: treat as outside */ }
        if (target === root || target?.startsWith(root + sep)) continue;
        try { unlinkSync(p); } catch { try { rmdirSync(p); } catch { continue; } }
        removed.push(p);
      } else if (e.isDirectory() && depth < maxDepth) queue.push([p, depth + 1]);
    }
  }
  return removed;
}

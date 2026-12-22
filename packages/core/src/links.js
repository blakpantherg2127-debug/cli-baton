// Removing a git worktree safely. On Windows, `git worktree remove --force` follows directory
// junctions and deletes what they point to (found for real: a setup that linked a shared
// node_modules into each checkout lost every package the first time a checkout was removed, so every
// later check of correct work failed). Links that leave the worktree are unlinked first, never
// followed, so their targets are untouched.
import { readdirSync, readlinkSync, unlinkSync, rmdirSync, existsSync } from "node:fs";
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

/**
 * Links in a checkout's node_modules whose target doesn't exist (D-194): what npm's workspace links
 * become when the checkout sits in a folder Windows redirects for a Store app (they point at a path
 * that app sees and the disk doesn't have), or when a workspace package was moved. Looks in
 * node_modules (and its @scope folders) at the top and in folders up to two levels down, never
 * following a link. Returns [{ link, target }] relative to `dir`, at most `max`.
 */
export function brokenLinks(dir, { max = 20 } = {}) {
  const out = [];
  const roots = [join(dir, "node_modules")];
  const sub = (d) => { try { return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.isSymbolicLink() && e.name !== "node_modules" && !e.name.startsWith(".")).map((e) => join(d, e.name)); } catch { return []; } };
  for (const a of sub(dir)) { roots.push(join(a, "node_modules")); for (const b of sub(a)) roots.push(join(b, "node_modules")); }
  const rel = (p) => p.slice(resolve(dir).length + 1).split(sep).join("/");
  const check = (p) => {
    let target;
    try { target = readlinkSync(p); } catch { return; }
    if (!existsSync(p)) out.push({ link: rel(p), target: resolve(dirname(p), target.replace(/^\\\\\?\\/, "")) });
  };
  for (const nm of roots) {
    let entries;
    try { entries = readdirSync(nm, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (out.length >= max) return out;
      const p = join(nm, e.name);
      if (e.isSymbolicLink()) check(p);
      else if (e.isDirectory() && e.name.startsWith("@")) {
        let inner = [];
        try { inner = readdirSync(p, { withFileTypes: true }); } catch { /* unreadable */ }
        for (const i of inner) if (i.isSymbolicLink() && out.length < max) check(join(p, i.name));
      }
    }
  }
  return out;
}

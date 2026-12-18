// Files an editor or a patch leaves next to the real ones: `lib.js.orig` and `lib.js.rej` from a
// patch that didn't apply cleanly, `lib.js.bak`, `lib.js~`, a Vim swap file (`.lib.js.swp`), an
// Emacs lock or autosave file (`.#lib.js`, `#lib.js#`). An agent that commits with `git add -A`
// puts them in the branch; the tests pass, and a `.rej` even means part of a change never landed.
// A done that adds one is refused (D-115), unless the project already tracked files of that kind.

import { runProcess } from "./process.js";

/** A leftover by name: what kind it is, or null. */
export function leftoverKind(path) {
  const name = String(path).split("/").at(-1);
  if (/\.rej$/.test(name)) return "a rejected patch hunk";
  if (/\.orig$/.test(name)) return "a patch's or merge's original";
  if (/^\.[^/]+\.sw[a-p]$/.test(name)) return "an editor swap file";
  if (/^\.#./.test(name) || /^#.+#$/.test(name)) return "an editor lock or autosave file";
  if (/\.(bak|tmp)$|~$/.test(name)) return "a backup copy";
  return null;
}

const ending = (name) => name.match(/(\.rej|\.orig|\.sw[a-p]|\.bak|\.tmp|~)$/)?.[1] ?? (/^#.+#$/.test(name) ? "#" : /^\.#/.test(name) ? ".#" : null);

/** The leftovers the work adds between two revisions: [{ path, kind }]. A kind the project already tracked at `from` isn't counted. */
export async function committedLeftovers(cwd, from, to = "HEAD", { signal } = {}) {
  const run = (args) => runProcess({ bin: "git", args, cwd, timeoutMs: 60000, signal }).catch(() => null);
  const added = await run(["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", from, to]);
  if (added?.code !== 0 || !added.stdout) return [];
  const found = String(added.stdout).split("\0").filter(Boolean).filter((f) => !/(^|\/)(node_modules|vendor)\//.test(f)).map((path) => ({ path, kind: leftoverKind(path) })).filter((l) => l.kind);
  if (!found.length) return [];
  const before = await run(["ls-tree", "-r", "--name-only", "-z", from]);
  const tracked = new Set(String(before?.stdout ?? "").split("\0").filter(Boolean).map((f) => (leftoverKind(f) ? ending(f.split("/").at(-1)) : null)).filter(Boolean));
  return found.filter((l) => !tracked.has(ending(l.path.split("/").at(-1))));
}

/** "lib.js.rej (a rejected patch hunk), lib.js.orig (…)", for the next agent. */
export function describeLeftovers(list, max = 5) {
  const shown = list.slice(0, max).map((l) => `${l.path} (${l.kind})`);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

// Build and tool output the work commits: dependencies, caches, coverage reports, compiled files.
// Checkpoints leave untracked output folders out (untrackedExclusions), but an agent that commits
// on its own (`git add -A && git commit`) in a project whose .gitignore misses them puts them in
// the branch: thousands of files nobody wants merged, and the tests pass either way. A done that
// adds such files is refused (D-103), unless the project already tracked files there.

import { runProcess } from "./process.js";

/** Folders that only ever hold output, whatever the language. dist/, build/ and out/ aren't here: many projects commit them. */
export const OUTPUT_DIRS = new Set(["node_modules", "bower_components", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".hypothesis", ".tox", ".nox", ".venv", "venv", ".eggs", ".nyc_output", "coverage", "htmlcov", ".next", ".nuxt", ".turbo", ".parcel-cache", ".svelte-kit", ".angular", ".gradle", "target", ".cache"]);
/** Output files by name or extension. */
export const OUTPUT_FILE = /(^|\/)(\.DS_Store|Thumbs\.db|\.coverage|coverage\.out|npm-debug\.log[^/]*|yarn-error\.log|lerna-debug\.log)$|\.(pyc|pyo|class|o|obj)$/;

const git = (cwd, args, signal) => runProcess({ bin: "git", args, cwd, timeoutMs: 60000, signal }).catch(() => null);

/**
 * Output the work adds between two revisions, grouped: [{ path, files }], where path is the
 * folder ("lib/__pycache__/") or the file. A folder or kind of file the project already tracked at
 * `from` isn't counted.
 */
export async function committedOutput(cwd, from, to = "HEAD", { signal } = {}) {
  const added = await git(cwd, ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", from, to], signal);
  if (added?.code !== 0 || !added.stdout) return [];
  const before = await git(cwd, ["ls-tree", "-r", "--name-only", "-z", from], signal);
  const old = String(before?.stdout ?? "").split("\0").filter(Boolean);
  const groups = new Map();
  for (const f of String(added.stdout).split("\0").filter(Boolean)) {
    const parts = f.split("/");
    const i = parts.slice(0, -1).findIndex((p) => OUTPUT_DIRS.has(p));
    let key = null;
    if (i >= 0) {
      const dir = parts.slice(0, i + 1).join("/") + "/";
      if (!old.some((o) => o.startsWith(dir))) key = dir;
    } else if (OUTPUT_FILE.test(f)) {
      const ext = f.match(/\.[^./]+$/)?.[0];
      const tracked = old.some((o) => o.split("/").at(-1) === parts.at(-1) || (ext && /^\.(pyc|pyo|class|o|obj)$/.test(ext) && o.endsWith(ext)));
      if (!tracked) key = f;
    }
    if (key) groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return [...groups].map(([path, files]) => ({ path, files }));
}

/** "lib/__pycache__/ (2 files), .DS_Store", for a prompt or the summary. */
export function describeOutput(list, max = 5) {
  const shown = list.slice(0, max).map((o) => (o.path.endsWith("/") ? `${o.path} (${o.files} file${o.files === 1 ? "" : "s"})` : o.path));
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

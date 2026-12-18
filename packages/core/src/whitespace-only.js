// Files the work changes only in whitespace: re-indented, trailing spaces stripped, blank lines
// added or removed. A formatter run on the whole project, or an editor with other settings,
// touches dozens of files and buries the real change in review. Fixing whitespace is sometimes
// the task, so they are named in the summary, not refused (D-118). Line endings that change are
// refused separately (line-endings.js).

import { runProcess } from "./process.js";

const numstat = async (cwd, args, signal) => {
  const r = await runProcess({ bin: "git", args: ["diff", "--numstat", "--no-renames", "-z", ...args], cwd, timeoutMs: 30000, signal }).catch(() => null);
  if (r?.code !== 0) return null;
  const files = new Map();
  for (const rec of String(r.stdout).split("\0")) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(rec);
    if (m) files.set(m[3], m[1] === "-" ? -1 : Number(m[1]) + Number(m[2]));
  }
  return files;
};

/** Paths whose changes between two revisions are only whitespace and blank lines. */
export async function whitespaceOnlyFiles(cwd, from, to = "HEAD", { signal } = {}) {
  const all = await numstat(cwd, [from, to], signal);
  const real = await numstat(cwd, ["-w", "--ignore-blank-lines", from, to], signal);
  if (!all || !real) return [];
  return [...all].filter(([f, n]) => n > 0 && !real.has(f)).map(([f]) => f).sort();
}

/** "README.md, LICENSE", for the summary. */
export function describeWhitespaceOnly(list, max = 8) {
  return list.slice(0, max).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

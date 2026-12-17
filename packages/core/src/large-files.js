// Very large files committed with the work: a heap snapshot, a downloaded archive, a dataset, a
// recording. The tests pass with them, but every clone of the repository carries them from then
// on, and hosts refuse a push past their limit (GitHub at 100 MB). Refused unless the project
// already tracked a file as large at the start (D-106). Files kept in Git LFS are small pointers
// in the tree, so they never count.

import { runProcess } from "./process.js";

/** Bytes above which a committed file counts as very large. */
export const LARGE = 5 * 1024 * 1024;

async function git(cwd, args, signal) {
  const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 30000, signal }).catch(() => null);
  return r?.code === 0 ? String(r.stdout) : null;
}

/** path → size in bytes of every file in a commit's tree. */
async function sizes(cwd, rev, signal) {
  const out = await git(cwd, ["ls-tree", "-r", "-l", "-z", rev], signal);
  const map = new Map();
  for (const entry of (out ?? "").split("\0")) {
    const m = /^\d+ blob [0-9a-f]+\s+(\d+)\t(.+)$/s.exec(entry);
    if (m) map.set(m[2], Number(m[1]));
  }
  return map;
}

/**
 * The very large files the work adds or grows past the limit between two revisions:
 * [{ path, bytes }], largest first. None when the project already tracked a file this large.
 */
export async function committedLargeFiles(cwd, from, to = "HEAD", { signal, limit = LARGE } = {}) {
  const [before, after] = await Promise.all([sizes(cwd, from, signal), sizes(cwd, to, signal)]);
  if ([...before.values()].some((b) => b > limit)) return [];
  const out = [];
  for (const [path, bytes] of after) if (bytes > limit && (before.get(path) ?? 0) <= limit) out.push({ path, bytes });
  return out.sort((a, b) => b.bytes - a.bytes);
}

/** "data/dump.bin (12.3 MB)", for the problem sent to the next agent. */
export function describeLargeFiles(list, max = 5) {
  const mb = (b) => `${(b / 1024 / 1024).toFixed(1)} MB`;
  const shown = list.slice(0, max).map((f) => `${f.path} (${mb(f.bytes)})`);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

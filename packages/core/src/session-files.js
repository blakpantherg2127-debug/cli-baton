// What the readers of Pi's and Gemini CLI's own session files share (D-414, D-415).
import { statSync } from "node:fs";

/** What `classifyText` calls a company's refusal when it is a limit. */
export const LIMITS = new Set(["QUOTA_LIMIT", "INSUFFICIENT_BALANCE", "RATE_LIMITED"]);

/** What `read` says about a file, read again only when the file changed. */
export function kept(cache, file, read) {
  const s = statSync(file), stamp = `${s.mtimeMs}|${s.size}`, hit = cache.get(file);
  if (hit?.stamp === stamp) return hit.v;
  const v = read(file);
  if (cache.size > 2000) cache.clear();
  cache.set(file, { stamp, v });
  return v;
}

/** The files written to since `since`, newest first: [{ file, mtime }]. */
export function newestFiles(files, { since = 0, most = 50 } = {}) {
  return files.map((file) => { try { return { file, mtime: statSync(file).mtimeMs }; } catch { return { mtime: -1 }; } }).filter((x) => x.mtime >= since).sort((a, b) => b.mtime - a.mtime).slice(0, most);
}

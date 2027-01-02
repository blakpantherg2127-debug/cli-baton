// What the readers of Pi's and Gemini CLI's own session files share (D-414, D-415).
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { dailyQuotaReset } from "./adapters/gemini-cli.js";
import { classifyText, parseResetTime } from "./errors.js";

const LIMITS = new Set(["QUOTA_LIMIT", "INSUFFICIENT_BALANCE", "RATE_LIMITED"]);
/**
 * Whether a company's refusal at `ts` is a limit: { until }, null when it named no reset; or null. A wait of seconds is
 * none: it is over before anyone could take over. Google names seconds also when the day's quota is used up.
 */
export function limitIn(said, ts, { google = false } = {}) {
  if (!LIMITS.has(classifyText(said).code)) return null;
  const from = new Date(ts), until = (google ? dailyQuotaReset(said, from) : null) ?? parseResetTime(said, from);
  return until > ts && until <= ts + 60000 ? null : { until: until > ts ? until : null };
}

/** What `read` says about a file, read again only when the file changed. */
export function kept(cache, file, read) {
  const s = statSync(file), stamp = `${s.mtimeMs}|${s.size}`, hit = cache.get(file);
  if (hit?.stamp === stamp) return hit.v;
  const v = read(file);
  if (cache.size > 2000) cache.clear();
  cache.set(file, { stamp, v });
  return v;
}

/** The end of a file: a long session isn't read whole each time something is added. */
export function tailOf(file, bytes = 256 * 1024) {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd), buf = Buffer.alloc(Math.min(size, bytes));
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, size - buf.length)).toString("utf8");
  } finally { closeSync(fd); }
}

/** The files written to since `since`, newest first: [{ file, mtime }]. */
export function newestFiles(files, { since = 0, most = 50 } = {}) {
  return files.map((file) => { try { return { file, mtime: statSync(file).mtimeMs }; } catch { return { mtime: -1 }; } }).filter((x) => x.mtime >= since).sort((a, b) => b.mtime - a.mtime).slice(0, most);
}

// What one Codex turn used. Codex reports the running total of the whole session (`codex exec
// resume` and the app-server alike), so on a resumed session the total from before the turn, read
// from the session's own log, comes off. Without that every resumed turn counted all earlier ones
// again (found for real, D-237).
import { closeSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { codexSessionsDir } from "../locate.js";

const TAIL = 4 * 1024 * 1024;
const FIELDS = ["input_tokens", "cached_input_tokens", "output_tokens"];
const list = (d) => { try { return readdirSync(d); } catch { return []; } };

/** The log of a Codex session (sessions/YYYY/MM/DD/rollout-…-<id>.jsonl), or null. */
function logOf(id, env) {
  const root = codexSessionsDir(env), newest = (d) => list(d).sort().reverse();
  for (const y of newest(root)) for (const m of newest(join(root, y))) for (const d of newest(join(root, y, m))) {
    const f = list(join(root, y, m, d)).find((n) => n.startsWith("rollout-") && n.endsWith(`${id}.jsonl`));
    if (f) return join(root, y, m, d, f);
  }
  return null;
}

/** The tokens a session has used so far, by its log (only its end is read), or null when that isn't known. */
export function codexSessionTotal(id, env = process.env) {
  const file = id ? logOf(String(id), env) : null;
  if (!file) return null;
  let fd;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size, buf = Buffer.alloc(Math.min(size, TAIL));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    for (const line of buf.toString("utf8").split("\n").reverse()) {
      if (!line.includes('"total_token_usage"')) continue;
      try { const t = JSON.parse(line).payload?.info?.total_token_usage; if (t) return t; } catch { /* a line cut by the tail */ }
    }
  } catch { /* unreadable: not known */ } finally { if (fd !== undefined) closeSync(fd); }
  return null;
}

/**
 * This turn's share of a reported total. When the report is smaller than the total before it, it
 * was for the turn alone (another Codex version), so it stays as it is.
 */
export function codexTurnUsage(reported, before) {
  if (!reported || !before || FIELDS.some((k) => Number(reported[k] ?? 0) < Number(before[k] ?? 0))) return reported;
  return { ...reported, ...Object.fromEntries(FIELDS.map((k) => [k, Number(reported[k] ?? 0) - Number(before[k] ?? 0)])) };
}

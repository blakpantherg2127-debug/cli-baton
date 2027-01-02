// Antigravity's own files, made as the real 1.6.7 writes them (taken from real ones, values changed): one SQLite file
// per conversation with a row per step, a summary of all of them, and the terminal's history of what was typed.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const varint = (n) => { const out = []; let x = BigInt(n); do { let b = Number(x & 127n); x >>= 7n; if (x) b |= 128; out.push(b); } while (x); return Buffer.from(out); };
/** The steps' wire format: pb([field, number | text | bytes], …). */
export const pb = (...fields) => Buffer.concat(fields.map(([n, v]) => {
  if (typeof v === "number") return Buffer.concat([varint(n << 3), varint(v)]);
  const b = Buffer.isBuffer(v) ? v : Buffer.from(String(v));
  return Buffer.concat([varint((n << 3) | 2), varint(b.length), b]);
}));

/** A folder as its lists name it: the app writes `file:///c%3A/…` on Windows, the terminal version `file:///C:/…`. */
const uri = (dir, app) => { const u = pathToFileURL(dir).href; return app ? u.replace(/^file:\/\/\/([A-Za-z]):/, (_, d) => `file:///${d.toLowerCase()}%3A`) : u; };
const at = (ms) => pb([1, Math.floor(ms / 1000)], [2, (ms % 1000) * 1e6]);
const LIMIT = (ms, until, model) => {
  const left = Math.max(0, Math.round((until - ms) / 1000)), says = `Individual quota reached. Please upgrade your subscription to increase your limits. Resets in ${Math.floor(left / 3600)}h${Math.floor((left % 3600) / 60)}m${left % 60}s.`;
  return pb([1, says], [2, `RESOURCE_EXHAUSTED (code 429): ${says}`], [10, JSON.stringify({ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "QUOTA_EXHAUSTED", domain: "cloudcode-pa.googleapis.com", metadata: { model, quotaResetDelay: `${left}s`, quotaResetTimeStamp: new Date(until).toISOString().replace(/\.\d+Z$/, "Z") } })]);
};
const STEP = {
  asked: (s) => [14, [19, pb([2, s.asked], [3, pb([1, s.asked])])]],
  said: (s) => [15, [20, pb([1, s.said], [3, "thinking, which is not passed on"], [8, s.said])]],
  tool: (s) => [15, [20, pb([7, pb([1, "call_1"], [2, s.tool], [3, JSON.stringify(s.with ?? {})])], [12, 2])]],
  did: () => [132, [140, pb([2, pb([1, "Command exited with code 0."])])]],
  limit: (s) => [17, [24, pb([3, LIMIT(s.ms, s.limit, s.model ?? "gemini-helium-high")])]],
  error: (s) => [17, [24, pb([3, pb([1, s.error])])]],
  kind: (s) => [s.kind, [99, "in a way nobody knows yet"]]
};

/**
 * Adds a conversation to Antigravity's store under `home`, or steps to one. `app`: made in its app, else in the
 * terminal. `typed`: what a person typed there (its history names the conversation); a program's call has none.
 * steps: { at, asked | said | tool, with | did | limit: <reset, ms> | error | kind: <number> }. `listed: false`: the list of all of them
 * doesn't say it yet; `savedAt`: when that list was last saved (the app saves it up to a minute after the last step).
 */
export function addConversation(home, { id, cwd, app = false, typed = null, title = "", steps, keepOpen = false, listed = true, savedAt = steps.at(-1)?.at }) {
  const dir = join(home, ".gemini", app ? "antigravity" : "antigravity-cli");
  mkdirSync(join(dir, "conversations"), { recursive: true });
  const file = join(dir, "conversations", `${id}.db`);
  const c = new DatabaseSync(file);
  c.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, status INTEGER NOT NULL DEFAULT 0, error_details BLOB, step_payload BLOB)");
  let idx = c.prepare("SELECT COUNT(*) AS n FROM steps").get().n;
  for (const s of steps) {
    const [type, field] = STEP[Object.keys(STEP).find((k) => s[k] !== undefined)]({ ...s, ms: s.at });
    c.prepare("INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, 3, ?)").run(idx++, type, pb([1, type], [4, 3], [5, pb([1, at(s.at)], [3, 2])], field));
  }
  if (!listed) { c.close(); return { file, close() {} }; }
  const sum = new DatabaseSync(join(dir, "conversation_summaries.db"));
  sum.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER, last_modified_time datetime, workspace_uris TEXT, nesting_depth INTEGER, app_data_dir TEXT, raw_summary BLOB)");
  const first = steps.find((s) => s.asked)?.asked ?? "";
  sum.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL) ON CONFLICT (conversation_id) DO UPDATE SET step_count = excluded.step_count, last_modified_time = excluded.last_modified_time")
    .run(id, title, first.slice(0, 100), idx, new Date(savedAt).toISOString().replace("T", " ").replace("Z", "1187+00:00"), JSON.stringify(cwd ? [uri(cwd, app)] : []), app ? "antigravity" : "antigravity-cli");
  for (const t of typed ?? []) for (const more of [{}, { conversationId: id }]) appendFileSync(join(dir, "history.jsonl"), JSON.stringify({ display: t, timestamp: savedAt, workspace: cwd, ...more }) + "\n");
  if (keepOpen) return { file, close: () => { c.close(); sum.close(); } };
  c.close(); sum.close();
  return { file, close() {}, left: [`${file}-wal`, `${file}-shm`].filter(existsSync) };
}

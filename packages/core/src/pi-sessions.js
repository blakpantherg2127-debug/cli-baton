// Pi's own sessions at a limit (D-414). Pi writes each message to the session's file as it comes. A refused request is an
// answer with stopReason "error" and the company's words. Some of them Pi tries again, three times, 2, 4 and 8 seconds
// apart, and then takes the failed answer out with a context_edit at once. It never waits for a limit (found with the
// real Pi 1.11.0). So a refusal that nothing follows means: it gave up.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { piError } from "./adapters/pi.js";
import { classifyText, parseResetTime } from "./errors.js";
import { isOwnPrompt } from "./handoff.js";
import { piSessionsRoot } from "./locate.js";

/** The name of the sessions cli-baton starts itself. */
export const PI_OWN_NAME = "cli-baton";
const LIMITS = new Set(["QUOTA_LIMIT", "INSUFFICIENT_BALANCE", "RATE_LIMITED"]);
const TAIL = 256 * 1024;
const AGAIN_MS = 1500;    // when it tries again, that is written within milliseconds
const ESC_MS = 5 * 60000; // silent for longer than it waits between tries: you pressed Esc there
const TYPED_MS = 1500;    // a program's first request comes at once (a second at most, measured), a person's later

const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
const time = (r) => Date.parse(r?.timestamp) || Number(r?.message?.timestamp) || 0;
const wordsOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join(" ") : "").trim();

/** Every session file of Pi: in one folder per project, or all in the folder you chose for them. */
export function piFiles(env = process.env) {
  const root = piSessionsRoot(env), out = [], list = (d, deep) => { let es; try { es = readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { if (e.isDirectory()) { if (deep) list(join(d, e.name), false); } else if (e.name.endsWith(".jsonl")) out.push(join(d, e.name)); } };
  list(root, true);
  return out;
}

/** What `read` says about a file, read again only when the file changed. */
function kept(cache, file, read) {
  const s = statSync(file), stamp = `${s.mtimeMs}|${s.size}`, hit = cache.get(file);
  if (hit?.stamp === stamp) return hit.v;
  const v = read(file);
  if (cache.size > 2000) cache.clear();
  cache.set(file, { stamp, v });
  return v;
}
const ends = new Map(), whole = new Map();

/** The last message in the file, and the id of an answer taken out after it. */
function lastMessage(file) {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd), buf = Buffer.alloc(Math.min(size, TAIL)), n = readSync(fd, buf, 0, buf.length, size - buf.length);
    let out = null;
    for (const line of buf.subarray(0, n).toString("utf8").split("\n").reverse()) {
      const r = line.includes('"type"') ? json(line) : null;
      if (r?.type === "context_edit" && r.replacement == null) out = r.targetId;
      if (r?.type === "message") return { r, out };
    }
    return {};
  } finally { closeSync(fd); }
}

/**
 * Whose session it is: { cwd, id, ours, typed, ask }. Pi doesn't say who began one: `typed` is true when there is more
 * than one request in it, or the first came later than a program's would.
 */
export function piSession(file) {
  try { return kept(whole, file, whose); } catch { return null; }
}

function whose(file) {
  let head = null, name = null, first = null, asks = 0, ask = null, own = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (head && !/"role":\s*"user"|"session_info"/.test(line)) continue;
    const r = json(line);
    if (!head) { if (r?.type !== "session") return null; head = r; continue; }
    if (r?.type === "session_info") name = r.name ?? name;
    const said = r?.type === "message" && r.message?.role === "user" ? wordsOf(r.message.content) : "";
    if (said) { asks++; first ??= time(r); own ||= isOwnPrompt(said); ask = said; }
  }
  return head && { cwd: head.cwd ?? null, id: String(head.id ?? ""), ours: own || name === PI_OWN_NAME, typed: asks > 1 || (first ?? 0) - time(head) >= TYPED_MS, ask };
}

/**
 * Whether the session in `file` stopped at a limit: { wall, soon }. `wall`: { tool, cwd, sessionId, file, ts, until,
 * model, reason, typed, byHand } or null; `byHand`: you pressed Esc while Pi waited to try again. `soon`: it is too
 * early to tell. Never one of a session cli-baton started itself.
 */
export function piWall(file, { now = Date.now() } = {}) {
  const no = { wall: null, soon: false }, { r, out } = kept(ends, file, lastMessage), m = r?.message;
  if (m?.role !== "assistant" || m.stopReason !== "error" || !LIMITS.has(classifyText(m.errorMessage).code)) return no;
  const ts = time(r), again = out != null && out === r.id;
  if (now - ts < (again ? ESC_MS : AGAIN_MS)) return { wall: null, soon: true };
  const s = piSession(file);
  if (!s?.cwd || s.ours) return no;
  const until = parseResetTime(m.errorMessage, new Date(ts)), model = m.provider && m.model ? `${m.provider}/${m.model}` : m.model ?? null;
  // Seconds: no time to plan for, and over by now.
  return { wall: { tool: "pi", cwd: s.cwd, sessionId: s.id, file, window: null, ts, until: until > ts + 60000 ? until : null, model, reason: `Pi: ${piError(m.errorMessage)}${model ? ` (${model})` : ""}`, typed: s.typed, byHand: again }, soon: false };
}

/** The sessions that stopped at a limit since `since`, newest first. Of a program's calls only the last in each folder. */
export function piWalls(env = process.env, { since = 0, now = Date.now(), most = 50 } = {}) {
  const at = piFiles(env).map((file) => { try { return { file, mtime: statSync(file).mtimeMs }; } catch { return { mtime: 0 }; } }).filter((x) => x.mtime >= since).sort((a, b) => b.mtime - a.mtime).slice(0, most), calls = new Set();
  return at.map(({ file }) => { try { return piWall(file, { now }).wall; } catch { return null; } }).filter((w) => w && (w.typed || (!calls.has(w.cwd) && calls.add(w.cwd))));
}

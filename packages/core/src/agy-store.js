// Antigravity's sessions, read from its own files (D-398). Its app keeps them in ~/.gemini/antigravity, its terminal
// version in ~/.gemini/antigravity-cli, both the same way: one SQLite file per conversation with a row per step (a
// prompt, an answer, a tool call, an error), and a summary of all of them with each one's folder. Read only, with
// Node's own SQLite. `agy acp` can't do this: it doesn't know the app's conversations, and starting it takes seconds.
//
// A step's payload is a protobuf message, of which only the few fields below are read; they were found in 570 real
// conversations, up to Antigravity 1.6.7. A file in another shape gives nothing, and `agy acp` is asked as before.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseResetTime } from "./errors.js";
import { PRODUCER, SPEC_ID } from "./spec.js";

const ASKED = 14, SAID = 15, ERROR = 17;
/** Kinds of steps seen in real conversations; another one is counted, so a change in the format is said (D-163). */
const KNOWN = new Set([5, 8, 9, ASKED, SAID, ERROR, 21, 23, 33, 98, 101, 132]);
const EDITS = /^(?:edit_file|write_file|write_to_file|create_file|delete_file|(?:multi_)?replace_file_content)$/;

/** The app's folder, then the terminal version's. */
export const agyDirs = (env = process.env) => ["antigravity", "antigravity-cli"].map((d) => join(env.USERPROFILE || env.HOME || homedir(), ".gemini", d));

/** When and how big a file and its journal are: another answer means it was written to. */
const stamp = (file) => ["", "-wal"].map((s) => { try { const x = statSync(file + s); return `${x.mtimeMs}|${x.size}`; } catch { return "-"; } }).join(" ");
/** A few numbers that change whenever Antigravity saves something: what the watcher looks at every two seconds. */
export const agyStamp = (env) => agyDirs(env).map((d) => stamp(join(d, "conversation_summaries.db"))).join(" ");

const kept = new Map(); // what was read from a file, until it changes
function once(what, file, read) {
  const key = `${what}|${file}`, now = stamp(file), hit = kept.get(key);
  if (hit?.now === now) return hit.value;
  const value = read(file);
  if (kept.size > 1000) kept.clear();
  kept.set(key, { now, value });
  return value;
}

let lib = null;
function sqlite() {
  if (lib) return lib;
  // node:sqlite says it is experimental when it is first used; that note is for its developers, not users.
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => (/SQLite/i.test(String(w?.message ?? w)) ? undefined : emit.call(process, w, ...rest));
  try { return (lib = process.getBuiltinModule("node:sqlite")); } finally { process.emitWarning = emit; }
}

/**
 * Reads one of its files and leaves nothing behind: in place while Antigravity has it open, else from a copy, since
 * SQLite makes two files next to a closed one only to read it.
 */
function read(file, use) {
  const open = existsSync(`${file}-wal`) && existsSync(`${file}-shm`), dir = open ? null : mkdtempSync(join(tmpdir(), "cli-baton-agy-"));
  let db = null;
  try {
    const at = open ? file : join(dir, "copy.db");
    if (!open) for (const s of ["", "-wal"]) if (existsSync(file + s)) copyFileSync(file + s, at + s);
    db = new (sqlite().DatabaseSync)(at, { readOnly: open });
    return use(db);
  } finally { db?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); }
}

function varint(b, i) {
  let n = 0, by = 1;
  for (let k = 0; k < 10; k++, by *= 128) { const x = b[i++]; if (x === undefined) return null; n += (x & 127) * by; if (x < 128) return [n, i]; }
  return null;
}
/** The fields of a protobuf message: [[number, value]], a number or bytes; cut off where it isn't one. */
function fields(b) {
  const out = [];
  for (let i = 0; i < b.length;) {
    const tag = varint(b, i); if (!tag) break;
    const n = Math.floor(tag[0] / 8), kind = tag[0] % 8; i = tag[1];
    if (kind === 0) { const v = varint(b, i); if (!v) break; out.push([n, v[0]]); i = v[1]; }
    else if (kind === 2) { const l = varint(b, i); if (!l || l[1] + l[0] > b.length) break; out.push([n, b.subarray(l[1], l[1] + l[0])]); i = l[1] + l[0]; }
    else if (kind === 1 || kind === 5) i += kind === 1 ? 8 : 4;
    else break;
  }
  return out;
}
/** Every value at a path of field numbers. */
const all = (b, ...path) => path.reduce((from, n) => from.flatMap((x) => (Buffer.isBuffer(x) ? fields(x).filter(([k]) => k === n).map(([, v]) => v) : [])), [b]);
const text = (b, ...path) => { const v = all(b, ...path)[0]; return Buffer.isBuffer(v) ? v.toString("utf8").trim() : ""; };
const asked = (b) => text(b, 19, 2) || text(b, 19, 3, 1);
const timeOf = (b) => { const s = all(b, 5, 1, 1)[0], ns = all(b, 5, 1, 2)[0]; return typeof s === "number" ? s * 1000 + Math.floor((typeof ns === "number" ? ns : 0) / 1e6) : null; };

const steps = (file) => read(file, (db) => db.prepare("SELECT step_type AS type, step_payload AS data FROM steps ORDER BY idx").all()).map((s) => ({ type: s.type, data: Buffer.from(s.data ?? []) }));

/** The conversations somebody typed in, in the terminal: id → its folder. A program that calls `agy` isn't in there. */
function typedIn(dir) {
  const out = new Map();
  let lines = [];
  try { lines = readFileSync(join(dir, "history.jsonl"), "utf8").split("\n"); } catch { /* nobody typed in it yet */ }
  for (const l of lines) { try { const r = JSON.parse(l); if (r.conversationId) out.set(String(r.conversationId), r.workspace ? String(r.workspace) : null); } catch { /* cut off, or empty */ } }
  return out;
}

/** Its first folder. The app writes `file:///c%3A/…`, the terminal version `file:///C:/…`. */
const folderOf = (uris) => { try { return fileURLToPath(JSON.parse(uris)[0]).replace(/^[a-z]:/, (d) => d.toUpperCase()); } catch { return null; } };
/** What `cli-baton continue` opens an agent with: a person is in that session, though they typed nothing yet. */
const OPENED = /^Read \.clibaton\/handoff\.md first/;

/**
 * Antigravity's sessions, newest first: [{ id, file, cwd, at, title, preview, person }]. `person`: somebody typed in it,
 * in the app or in the terminal; false for a program's call of `agy` (a project's worker makes one every half hour, D-218).
 * A list that can't be read counts as empty; `onError` is told why.
 */
export function agySessions(env = process.env, { since = 0, onError = null } = {}) {
  const out = [];
  for (const [i, dir] of agyDirs(env).entries()) {
    const list = join(dir, "conversation_summaries.db");
    if (!existsSync(list)) continue;
    let rows;
    try { rows = once("list", list, () => read(list, (db) => db.prepare("SELECT conversation_id AS id, title, preview, workspace_uris AS folders, last_modified_time AS at FROM conversation_summaries WHERE COALESCE(nesting_depth, 0) = 0 AND step_count > 0").all())); } catch (e) { onError?.(e); continue; }
    const typed = i === 0 ? null : typedIn(dir);
    for (const r of rows) {
      const at = Date.parse(r.at) || 0, file = join(dir, "conversations", `${r.id}.db`);
      // Each of the two lists names the other's conversations too; its own are the ones in its folder.
      if (at < since || !existsSync(file)) continue;
      out.push({ id: String(r.id), file, cwd: typed?.get(String(r.id)) ?? folderOf(r.folders), at, title: r.title || null, preview: r.preview || null, person: !typed || typed.has(String(r.id)) || OPENED.test(r.preview ?? "") });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * The limit a session stopped at, when that is its last step: { tool, until, ts, cwd, sessionId, file, model, window,
 * reason }, or null. `model` is the one that ran out: Antigravity counts its Gemini models and the others apart.
 */
export function agyWall(s) {
  let last;
  try { last = once("last", s.file, () => read(s.file, (db) => db.prepare("SELECT step_type AS type, step_payload AS data FROM steps ORDER BY idx DESC LIMIT 1").get() ?? null)); } catch { return null; }
  if (last?.type !== ERROR) return null;
  const b = Buffer.from(last.data ?? []), said = b.toString("utf8");
  if (!/Individual quota reached|"QUOTA_EXHAUSTED"/.test(said)) return null;
  const ts = timeOf(b) ?? s.at ?? null, exact = Date.parse(/"quotaResetTimeStamp":\s*"([^"]+)"/.exec(said)?.[1] ?? "");
  const until = Number.isFinite(exact) ? exact : parseResetTime(/Resets in [\dhms.]+/.exec(said)?.[0], new Date(ts ?? Date.now()));
  return { tool: "agy", until: until ?? null, ts, cwd: s.cwd ?? null, sessionId: s.id, file: s.file, model: /"model":\s*"([^"]+)"/.exec(said)?.[1] ?? null, window: null, reason: "Antigravity usage limit reached" };
}

/** The last thing somebody asked in a conversation, or null. */
export function agyAsk(file) {
  try { return once("ask", file, () => asked(steps(file).findLast((s) => s.type === ASKED && asked(s.data))?.data ?? Buffer.alloc(0)) || null); } catch { return null; }
}

/** A conversation as cli-baton records: what was asked and answered, the files it edited, its commands and its plan. [] when it can't be read. */
export function agyRecords(file, { cwd = null } = {}) {
  const id = basename(file).replace(/\.db$/, ""), out = [], unknown = new Map();
  let rows = [], end = 0;
  try { rows = steps(file); } catch { /* not a file it can read */ }
  for (const { type, data } of rows) {
    const ms = timeOf(data);
    end = Math.max(end, ms ?? 0);
    if (!KNOWN.has(type)) unknown.set(`step ${type}`, (unknown.get(`step ${type}`) ?? 0) + 1);
    if (ms == null || (type !== ASKED && type !== SAID)) continue;
    const ts = new Date(ms).toISOString();
    if (type === ASKED) { const t = asked(data); if (t) out.push({ type: "turn", ts, role: "user", text: t }); continue; }
    const t = text(data, 20, 1) || text(data, 20, 8);
    if (t) out.push({ type: "turn", ts, role: "assistant", text: t, actor: { tool: "agy" } });
    for (const call of all(data, 20, 7)) {
      const name = text(call, 2);
      let w; try { w = JSON.parse(text(call, 3)); } catch { continue; }
      if (name === "run_command" && w?.CommandLine) out.push({ type: "command", ts, command: String(w.CommandLine).slice(0, 2000) });
      const path = EDITS.test(name) ? w?.Path ?? w?.TargetFile ?? w?.AbsolutePath : null;
      if (path) out.push({ type: "file", ts, path: String(path) });
      if (name === "update_steps" && Array.isArray(w?.steps)) out.push({ type: "workspace", ts, todos: w.steps.map((x) => ({ text: String(x?.title ?? ""), status: String(x?.status ?? "pending") })) });
    }
  }
  if (out.length) {
    out.unshift({ type: "session", spec: SPEC_ID, id: `agy-${id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8) || "session"}`, created: out[0].ts, producer: { ...PRODUCER, importedFrom: "agy" }, ...(cwd ? { cwd } : {}) });
    // Its last step, the limit included: when it stopped.
    out.push({ type: "native", ts: new Date(end).toISOString(), actor: { tool: "agy" }, id, kind: "session" });
  }
  Object.defineProperty(out, "unknownRecords", { value: { count: [...unknown.values()].reduce((a, b) => a + b, 0), types: [...unknown.keys()] }, enumerable: false });
  return out;
}

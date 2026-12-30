#!/usr/bin/env node
// What a hand-over spends, measured on your own sessions where they are, read only (D-351). It prints
// numbers and fixed labels only: no word, name or path from a session ever comes out, so the table can be
// shared. Run from a checkout of cli-baton:
//
//   node scripts/measure-hand-over.mjs                     relays cli-baton ran, and your 5 newest Claude Code
//                                                           and Codex sessions
//   node scripts/measure-hand-over.mjs --relays --claude 10 --codex 0
//   node scripts/measure-hand-over.mjs --shape             what OpenCode, Pi, Gemini CLI and Antigravity keep on
//                                                           disk: kinds of files, key names, types and sizes
//
// Per session: turns, tokens by part of the hand-over (the structured part, the workspace, the code map, older
// turns condensed, the raw turns, the diff, the total), how much of the raw turns the structured part already
// says, and for a relay the tokens the real hand-over sent and how much of its diff is in files the next agent
// opened, edited or named.
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, rmSync, openSync, readSync, closeSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname, extname, basename, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const core = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "core");
// Windows needs a file URL to import a path.
const load = (...p) => import(pathToFileURL(join(core, ...p)).href);
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const num = (f, d) => { const i = args.indexOf(f); const n = i >= 0 ? Number(args[i + 1]) : NaN; return Number.isFinite(n) ? n : d; };
const env = process.env;
const home = env.HOME || env.USERPROFILE || homedir();
const out = (line) => process.stdout.write(line + "\n");
// A failure says what kind of thing failed, never its message: that could quote a session.
process.on("uncaughtException", (e) => { process.stderr.write(`stopped: ${e?.code ?? e?.name ?? "error"}\n`); process.exit(1); });


// ---------------------------------------------------------------------------------------------- hand-overs

async function hand() {
  const { createGateway } = await load("src", "index.js");
  const spec = await load("src", "spec.js");
  const { estimateTokens } = await load("src", "tokens.js");
  const { claudeProjectsDir, codexSessionsDir } = await load("src", "locate.js");
  const { defaultSharedDir } = await load("src", "state.js");
  const all = !has("--relays") && !has("--claude") && !has("--codex");
  const scratch = mkdtempSync(join(tmpdir(), "measure-hand-over-"));
  const gw = await createGateway({ detect: false, stateDir: scratch, sharedStateDir: false, env: { PATH: env.PATH ?? "" }, config: { targets: { next: { adapter: "codex", provider: "measure" } } } });
  const caps = { contextWindow: 400000, maxOutput: 32000, tokenFamily: "generic" };
  let n = 0;
  out("parts in tokens; raw-said: share of the raw turns the structured part already says; diff-opened: share of the diff in files the next agent opened, edited or named");

  async function measure(kind, i, records, { sent = null, after = null, cwd = null } = {}) {
    const id = `m-${++n}`;
    gw.sessionStore.append(id, ...records.filter((r) => r.type !== "session"));
    const session = gw.sessionStore.load(id);
    if (!session?.turns?.length) { out(`${kind} ${i}  no turns`); return; }
    const c = await gw.compileFor({ target: { id: "next", adapter: "codex" }, caps, req: { user: "Finish the task.", history: [] }, system: null, memory: null, session, native: {}, opts: { mode: "agent", cwd: [cwd, session.meta?.cwd].find((d) => d && existsSync(d)) ?? scratch } });
    const by = { structured: 0, workspace: 0, "code-map": 0, earlier: 0, "passed-on": 0, notes: 0, "raw-turns": 0, diff: 0 };
    for (const s of c.trace.sources) {
      const part = s.id === "handoff" ? "structured" : s.id === "workspace-diff" ? "diff" : s.id === "handoff-earlier" ? "earlier" : /^turn-\d+$/.test(s.id) ? "raw-turns" : /^note-/.test(s.id) ? "notes" : s.id;
      if (part in by) by[part] += s.tokens ?? 0;
    }
    const diff = session.workspace?.diff ?? "";
    const said = alreadySaid(session.turns.map((t) => String(t.text ?? "")), c.system.replace(diff, ""), estimateTokens);
    let line = `${kind} ${i}  turns ${session.turns.length}`;
    for (const [k, v] of Object.entries(by)) line += `  ${k} ${v}`;
    line += `  total ${c.tokens}`;
    if (sent != null) line += `  sent ${sent}`;
    line += `  raw-said ${said}%`;
    const files = diffFiles(diff);
    line += `  diff-files ${files.length}`;
    if (after) {
      const seen = nextAgentNamed(after);
      const total = files.reduce((a, f) => a + estimateTokens(f.text), 0);
      const opened = files.filter((f) => seen(f.path)).reduce((a, f) => a + estimateTokens(f.text), 0);
      line += `  diff-opened ${total ? Math.round((100 * opened) / total) : 0}%  next-agent ${after.length ? "yes" : "no"}`;
    }
    out(line);
  }

  // Relays cli-baton ran: the session as handed over, the real hand-over's size, and the next agent's turn.
  if (all || has("--relays")) {
    const dir = defaultSharedDir(env);
    let reg = { relays: {} };
    try { reg = JSON.parse(readFileSync(join(dir, "relays.json"), "utf8")); } catch { /* none yet */ }
    const seen = new Set();
    let i = 0;
    for (const r of Object.values(reg.relays ?? {})) {
      const state = join(String(r.cwd ?? ""), ".clibaton");
      for (const f of relayStates(state)) {
        let st;
        try { st = JSON.parse(readFileSync(f, "utf8")); } catch { continue; }
        const file = join(state, "sessions", `${st.sessionId}.jsonl`);
        if (!st.sessionId || seen.has(file) || !existsSync(file)) continue;
        seen.add(file);
        const records = readJsonl(file);
        const cut = records.findIndex((x) => x.type === "handoff");
        i++;
        if (cut < 0) { out(`relay ${i}  no hand-over`); continue; }
        await measure("relay", i, records.slice(0, cut), { sent: records[cut].tokens ?? null, after: records.slice(cut + 1), cwd: r.cwd });
      }
    }
    if (!i) out("relay  none found");
  }
  // The agents' own logs: what a hand-over from them would send now.
  const newest = (files, k) => files.map((f) => ({ f, t: safeMtime(f) })).sort((a, b) => b.t - a.t).slice(0, k).map((x) => x.f);
  const claudeN = num("--claude", all ? 5 : 0), codexN = num("--codex", all ? 5 : 0);
  if (claudeN > 0) {
    const files = newest(walk(claudeProjectsDir(env), (p) => p.endsWith(".jsonl") && !p.includes(`${sep}subagents${sep}`), 3), claudeN);
    let i = 0;
    for (const f of files) { i++; try { await measure("claude", i, spec.fromClaudeCode(readFileSync(f, "utf8")), { cwd: null }); } catch { out(`claude ${i}  unreadable`); } }
    if (!i) out("claude  none found");
  }
  if (codexN > 0) {
    const files = newest(walk(codexSessionsDir(env), (p) => /rollout-.*\.jsonl$/.test(p), 4), codexN);
    let i = 0;
    for (const f of files) { i++; try { await measure("codex", i, spec.fromCodexRollout(readFileSync(f, "utf8")), { cwd: null }); } catch { out(`codex ${i}  unreadable`); } }
    if (!i) out("codex  none found");
  }
  await gw.close();
  rmSync(scratch, { recursive: true, force: true });
}

function relayStates(state) {
  const files = [];
  if (existsSync(join(state, "relay.json"))) files.push(join(state, "relay.json"));
  try { for (const f of readdirSync(join(state, "relays"))) if (f.endsWith(".json")) files.push(join(state, "relays", f)); } catch { /* none */ }
  return files;
}

/** Share (0-100) of the raw turns' tokens in sentences whose words the structured part already has. */
function alreadySaid(turns, structured, estimate) {
  const words = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}_]{4,}/gu) ?? []);
  const known = new Set(words(structured));
  let all = 0, said = 0;
  for (const t of turns) for (const sentence of t.split(/(?<=[.!?])\s+|\n+/)) {
    const w = [...new Set(words(sentence))];
    const k = estimate(sentence);
    all += k;
    if (w.length >= 3 && w.filter((x) => known.has(x)).length / w.length >= 0.6) said += k;
  }
  return all ? Math.round((100 * said) / all) : 0;
}

/** The diff split by file: [{ path, text }]. */
function diffFiles(diff) {
  const files = [];
  for (const part of String(diff).split(/^(?=diff --git )/m)) {
    const m = part.match(/^diff --git a\/(.+?) b\/(.+)$/m);
    if (m) files.push({ path: m[2], text: part });
  }
  return files;
}

/** Whether the next agent opened, edited or named a file: its commands, its file changes, its words. */
function nextAgentNamed(after) {
  const text = [];
  for (const r of after) {
    if (r.type === "turn" && r.role === "assistant") text.push(String(r.text ?? ""));
    for (const c of r.commands ?? []) text.push(String(c.command ?? c ?? ""));
    for (const f of r.fileChanges ?? []) text.push(String(f.path ?? f ?? ""));
  }
  const all = text.join("\n");
  return (path) => all.includes(path);
}

// ---------------------------------------------------------------------------------------------- shapes

// Names an agent gives its own folders and files; any other name is shown as <dir> or <file>.
const OWN_NAMES = new Set(["storage", "session", "sessions", "message", "messages", "part", "parts", "project", "projects", "snapshot", "snapshots",
  "log", "logs", "tmp", "chats", "chat", "checkpoints", "history", "settings", "config", "auth", "brain", "conversations", "conversation", "agent",
  "bin", "cache", "state", "todo", "todos", "tasks", "task", "memory", "extensions", "commands", "tool-output", "opencode", "antigravity", "skills",
  "oauth_creds", "installation_id", "google_accounts", "trustedfolders", "user_id", "models", "mcp", "plans", "knowledge", "implicit", "annotations"]);
const SAFE_KEY = /^[A-Za-z_$][A-Za-z0-9_$]{0,39}$/;
const LOOKS_LIKE_ID = /\d{5,}|[0-9a-f]{8,}|^[0-9a-f-]{20,}$/i;

async function shapes() {
  const xdg = env.XDG_DATA_HOME || join(home, ".local", "share");
  const gem = env.GEMINI_CLI_HOME || home;
  const roots = [
    ["opencode", join(xdg, "opencode"), []],
    ["pi", env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), []],
    ["gemini", join(gem, ".gemini"), ["antigravity"]],
    ["antigravity", join(home, ".gemini", "antigravity"), []],
  ];
  const only = args[args.indexOf("--shape") + 1];
  for (const [name, root, skip] of roots) {
    if (only && !only.startsWith("--") && only !== name) continue;
    if (!existsSync(root)) { out(`${name}: not found`); continue; }
    const files = walk(root, () => true, 8, skip.map((s) => join(root, s)), 4000);
    const keyCounts = new Map();
    const shapesBy = new Map(); // pattern -> merged shape
    const kinds = new Map(); // ext -> {n, bytes, max}
    const patterns = new Map();
    for (const f of files) {
      const ext = (extname(f).match(/^\.[A-Za-z0-9]{1,8}$/)?.[0] ?? "").toLowerCase() || "(none)";
      const size = safeSize(f);
      const k = kinds.get(ext) ?? { n: 0, bytes: 0, max: 0 };
      k.n++; k.bytes += size; k.max = Math.max(k.max, size); kinds.set(ext, k);
      const pattern = maskPath(f.slice(root.length + 1));
      const p = patterns.get(pattern) ?? { n: 0, bytes: 0 };
      p.n++; p.bytes += size; patterns.set(pattern, p);
      const values = readValues(f, ext);
      if (!values) continue;
      for (const v of values) countKeys(v, keyCounts);
      shapesBy.set(pattern, [...(shapesBy.get(pattern) ?? []), ...values]);
    }
    out(`${name}: ${files.length} files, ${kb([...kinds.values()].reduce((a, k) => a + k.bytes, 0))}`);
    for (const [ext, k] of [...kinds].sort((a, b) => b[1].n - a[1].n)) out(`  kind ${ext}: ${k.n} files, ${kb(k.bytes)} in all, largest ${kb(k.max)}`);
    for (const [p, v] of [...patterns].sort((a, b) => b[1].n - a[1].n).slice(0, 40)) out(`  path ${p}: ${v.n} files, ${kb(v.bytes)}`);
    for (const [p, values] of shapesBy) {
      const merged = values.reduce((m, v) => merge(m, shapeOf(v, keyCounts)), null);
      out(`  shape of ${p} (${values.length} records): ${render(merged)}`);
    }
    // The same table of one kind of database, in many databases, is one line (found for real: 4,162 lines).
    const joined = new Map();
    for (const db of files.filter((f) => /\.(db|sqlite|sqlite3)$/i.test(f))) {
      const label = maskPath(db.slice(root.length + 1));
      const found = await tables(db);
      if (!found) { const j = joined.get(`${label}|unreadable`) ?? { label, unreadable: true, dbs: 0 }; j.dbs++; joined.set(`${label}|unreadable`, j); continue; }
      for (const t of found) {
        const key = `${label}|${t.name}|${t.cols.join(",")}`;
        const j = joined.get(key) ?? { label, name: t.name, cols: t.cols, dbs: 0, min: Infinity, max: 0, all: 0 };
        j.dbs++; j.min = Math.min(j.min, t.rows); j.max = Math.max(j.max, t.rows); j.all += t.rows; joined.set(key, j);
      }
    }
    for (const j of joined.values()) {
      const where = j.dbs === 1 ? "" : `in ${j.dbs} databases, `;
      if (j.unreadable) { out(`  table ${j.label}: ${where}unreadable`); continue; }
      const rows = j.dbs === 1 ? `${j.all} rows` : `${j.min === j.max ? j.min : `${j.min}-${j.max}`} rows (${j.all} in all)`;
      out(`  table ${j.label} ${j.name}: ${where}${rows}, columns ${j.cols.join(", ")}`);
    }
  }
}

function maskPath(rel) {
  const parts = rel.split(/[\\/]/);
  return parts.map((s, i) => {
    const last = i === parts.length - 1;
    const ext = last ? (extname(s).match(/^\.[A-Za-z0-9]{1,8}$/)?.[0] ?? "") : "";
    const stem = (ext ? s.slice(0, -ext.length) : s).toLowerCase();
    return (OWN_NAMES.has(stem) ? stem : last ? "<file>" : "<dir>") + ext.toLowerCase();
  }).join("/");
}

/** The JSON values in a file (a JSON file: one; JSON lines: up to 500 records), or null. */
function readValues(f, ext) {
  if (![".json", ".jsonl", ".ndjson"].includes(ext)) return null;
  const text = head(f, 5 * 1024 * 1024);
  if (ext === ".json") { try { return [JSON.parse(text)]; } catch { return null; } }
  const vals = [];
  for (const l of text.split(/\r?\n/).slice(0, 500)) { if (!l.trim()) continue; try { vals.push(JSON.parse(l)); } catch { /* a cut-off last line */ } }
  return vals;
}

function countKeys(v, counts) {
  if (Array.isArray(v)) { for (const x of v.slice(0, 200)) countKeys(x, counts); return; }
  if (!v || typeof v !== "object") return;
  for (const [k, x] of Object.entries(v)) { counts.set(k, (counts.get(k) ?? 0) + 1); countKeys(x, counts); }
}

/**
 * A key is shown when it reads like a field name (letters, digits, _; no long numbers or hex) and either is
 * used in more than one place or starts in lower case, as field names do; else <key>. An object whose keys
 * are mostly used once is a map from names to things (folders, projects, people): all its keys are <key>.
 */
const FIELD = /^[a-z][a-z0-9_]{0,23}$|^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*){1,4}$/;
function keyName(k, counts, map) {
  if (map || !SAFE_KEY.test(k) || LOOKS_LIKE_ID.test(k)) return "<key>";
  return (counts.get(k) ?? 0) >= 2 || FIELD.test(k) ? k : "<key>";
}
const kindOf = (x) => (x === null ? "null" : Array.isArray(x) ? "array" : typeof x);
const isMap = (v, keys, counts) => keys.length > 40 || (keys.length >= 5 && new Set(keys.map((k) => kindOf(v[k]))).size === 1 && keys.filter((k) => (counts.get(k) ?? 0) < 2).length / keys.length >= 0.8);

function shapeOf(v, counts) {
  if (v === null) return { t: "null" };
  if (Array.isArray(v)) return { t: "array", n: [v.length, v.length], of: v.slice(0, 200).reduce((m, x) => merge(m, shapeOf(x, counts)), null) };
  if (typeof v === "object") {
    const keys = Object.keys(v), fields = {}, map = isMap(v, keys, counts);
    for (const k of keys) { const name = keyName(k, counts, map); fields[name] = merge(fields[name] ?? null, shapeOf(v[k], counts)); }
    return { t: "object", fields };
  }
  if (typeof v === "string") return { t: "string", n: [v.length, v.length] };
  return { t: typeof v };
}

function merge(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.t !== b.t) return { t: "mixed", of: [...new Set([...(a.of && a.t === "mixed" ? a.of : [a.t]), ...(b.of && b.t === "mixed" ? b.of : [b.t])])] };
  const r = { ...a };
  if (a.n) r.n = [Math.min(a.n[0], b.n[0]), Math.max(a.n[1], b.n[1])];
  if (a.t === "array") r.of = merge(a.of, b.of);
  if (a.t === "object") { r.fields = { ...a.fields }; for (const [k, v] of Object.entries(b.fields)) r.fields[k] = merge(r.fields[k] ?? null, v); }
  return r;
}

function render(s, depth = 0) {
  if (!s) return "empty";
  if (depth > 6) return "...";
  if (s.t === "string") return `string(${s.n[0]}-${s.n[1]})`;
  if (s.t === "array") return `[${render(s.of, depth + 1)}] (${s.n[0]}-${s.n[1]} items)`;
  if (s.t === "object") return `{${Object.entries(s.fields).map(([k, v]) => `${k}: ${render(v, depth + 1)}`).join(", ")}}`;
  if (s.t === "mixed") return s.of.join("|");
  return s.t;
}

/** A database's tables: their columns and types as the agent defined them, and how many rows; null when unreadable. */
async function tables(file) {
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => (/SQLite/i.test(String(w?.message ?? w)) ? undefined : emit.call(process, w, ...rest));
  let db;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(file, { readOnly: true });
    const found = [];
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()) {
      if (!SAFE_KEY.test(name)) continue;
      const cols = db.prepare(`PRAGMA table_info("${name}")`).all().filter((c) => SAFE_KEY.test(c.name)).map((c) => `${c.name} ${String(c.type || "any").toLowerCase().replace(/[^a-z0-9 ]/g, "")}`);
      found.push({ name, cols, rows: db.prepare(`SELECT count(*) AS n FROM "${name}"`).get().n });
    }
    return found;
  } catch { return null; } finally { try { db?.close(); } catch { /* closed */ } process.emitWarning = emit; }
}

// ---------------------------------------------------------------------------------------------- files

function walk(root, keep, depth, skip = [], max = 20000) {
  const found = [];
  const go = (d, left) => {
    if (left < 0 || found.length >= max || skip.includes(d)) return;
    let names;
    try { names = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const p = join(d, e.name);
      if (e.isDirectory()) go(p, left - 1);
      else if (e.isFile() && keep(p)) found.push(p);
      if (found.length >= max) return;
    }
  };
  go(root, depth);
  return found;
}

function readJsonl(file) {
  const recs = [];
  for (const l of readFileSync(file, "utf8").split(/\r?\n/)) { if (!l.trim()) continue; try { recs.push(JSON.parse(l)); } catch { /* skipped */ } }
  return recs;
}

function head(file, max) {
  const fd = openSync(file, "r");
  try { const buf = Buffer.alloc(Math.min(max, safeSize(file))); const n = readSync(fd, buf, 0, buf.length, 0); return buf.subarray(0, n).toString("utf8"); } finally { closeSync(fd); }
}

function safeSize(f) { try { return statSync(f).size; } catch { return 0; } }
function safeMtime(f) { try { return statSync(f).mtimeMs; } catch { return 0; } }
function kb(n) { return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`; }

if (has("--shape")) await shapes();
else await hand();

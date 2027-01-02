// Does cli-baton still understand the agents' logs? (D-163) The agents change their
// formats without notice. `cli-baton doctor` reads the newest local log of each, read-only, and says
// whether every record kind in it is one cli-baton knows, naming the unknown ones and the CLI version
// that wrote it, so a format change shows up on the day it happens rather than as a worse handoff.
import { many } from "./words.js";
import { readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeProjectsDir, codexSessionsDir } from "./locate.js";
import { fromClaudeCode, fromCodexRollout, unknownNote } from "./spec.js";
import { agyRecords, agySessions } from "./agy-store.js";
import { fromGeminiSession, fromOpenCodeExport, fromPiSession } from "./agent-logs.js";
import { geminiFiles } from "./gemini-sessions.js";
import { piFiles } from "./pi-sessions.js";
import { newestFiles } from "./session-files.js";
import { openCodeNewest } from "./opencode-db.js";

const MAX_BYTES = 64 * 1024 * 1024;

/** The newest file under `dir` whose name passes `match`, walking at most `depth` folders down. */
function newestFile(dir, match, depth) {
  let best = null;
  const walk = (d, left) => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory() && left > 0) walk(p, left - 1);
      else if (e.isFile() && match(e.name)) { try { const m = statSync(p).mtimeMs; if (!best || m > best.mtime) best = { file: p, mtime: m }; } catch { /* gone */ } }
    }
  };
  walk(dir, depth);
  return best;
}

/** The last `"version":"…"` Claude Code wrote into its records (the CLI version that wrote the log). */
function claudeVersion(text) {
  const all = [...String(text).matchAll(/"version":"([^"]{1,40})"/g)];
  return all.length ? all.at(-1)[1] : null;
}

/**
 * Reads the newest Claude Code and Codex logs and Antigravity session (never writing to them) and reports, for
 * each, the CLI version, the number of turns read, and the record kinds cli-baton doesn't know.
 * @returns {Array<{tool: string, name: string, found: boolean, file?: string, mtime?: number, version?: string|null, turns?: number, unknown?: {count: number, types: string[]}, note?: string|null, error?: string}>}
 */
export function logHealth(env = process.env) {
  const out = [];
  const tools = [
    { tool: "claude", name: "Claude Code", find: () => newestFile(claudeProjectsDir(env), (n) => n.endsWith(".jsonl"), 1), read: (t) => { const r = fromClaudeCode(t); return { r, version: claudeVersion(t) }; } },
    { tool: "codex", name: "Codex", find: () => newestFile(codexSessionsDir(env), (n) => /^rollout-.*\.jsonl$/.test(n), 3), read: (t) => { const r = fromCodexRollout(t); return { r, version: r.cliVersion ?? null }; } }
  ];
  for (const t of tools) {
    const f = t.find();
    if (!f) { out.push({ tool: t.tool, name: t.name, found: false }); continue; }
    try {
      const size = statSync(f.file).size;
      // Only read: the log is the agent's, and it may be open in the agent right now.
      const text = readFileSync(f.file, { encoding: "utf8", flag: "r" }).slice(-MAX_BYTES);
      const { r, version } = t.read(size > MAX_BYTES ? text.slice(text.indexOf("\n") + 1) : text);
      const unknown = r.unknownRecords ?? { count: 0, types: [] };
      out.push({ tool: t.tool, name: t.name, found: true, file: f.file, mtime: f.mtime, version, turns: r.filter((x) => x.type === "turn").length, unknown, note: unknownNote(unknown), ...(r.damagedLines?.length ? { damaged: r.damagedLines.length } : {}) });
    } catch (e) {
      out.push({ tool: t.tool, name: t.name, found: true, file: f.file, mtime: f.mtime, error: String(e.message ?? e).slice(0, 200) });
    }
  }
  return [...out, agyHealth(env), openCodeHealth(env), fileHealth("gemini", "Gemini CLI", geminiFiles(env), fromGeminiSession), fileHealth("pi", "Pi", piFiles(env), fromPiSession)];
}

/** Antigravity's (D-398): files of another shape mean its limits aren't noticed either, so that is said. */
function agyHealth(env) {
  const is = { tool: "agy", name: "Antigravity", version: null };
  let why = null;
  const [s] = agySessions(env, { onError: (e) => { why = String(e.message ?? e).slice(0, 200); } });
  if (why || !s) return why ? { ...is, found: true, mtime: Date.now(), error: why } : { ...is, found: false };
  const r = agyRecords(s.file), turns = r.filter((x) => x.type === "turn").length, at = { ...is, found: true, file: s.file, mtime: s.at };
  return turns ? { ...at, turns, unknown: r.unknownRecords, note: unknownNote(r.unknownRecords) } : { ...at, error: "nothing in its newest session could be read" };
}

/** OpenCode's database (D-413), for the same reason. */
function openCodeHealth(env) {
  const s = openCodeNewest(env), is = { tool: "opencode", name: "OpenCode", version: s?.version ?? null };
  if (!s) return { ...is, found: false };
  const at = { ...is, found: true, mtime: s.at || Date.now() };
  return s.error ? { ...at, error: s.error } : readable(at, () => fromOpenCodeExport(JSON.stringify(s.data)));
}

/** The newest session file of Gemini CLI or Pi (D-414, D-415). */
function fileHealth(tool, name, files, convert) {
  const is = { tool, name, version: null }, [f] = newestFiles(files, { most: 1 });
  return f ? readable({ ...is, found: true, ...f }, () => convert(readFileSync(f.file, "utf8"))) : { ...is, found: false };
}

function readable(at, read) {
  let r;
  try { r = read(); } catch (e) { return { ...at, error: String(e.message ?? e).slice(0, 200) }; }
  const turns = r.filter((x) => x.type === "turn").length, unknown = r.unknownRecords ?? { count: 0, kinds: {} };
  return turns ? { ...at, turns, unknown, note: unknownNote(unknown) } : { ...at, error: "nothing in its newest session could be read" };
}

/** doctor's lines for the log check: ✓ all known, ! unknown kinds (a warning), · no log. */
export function logHealthLines(results) {
  return results.map((h) => {
    if (!h.found) return `· ${h.name} log: none found on this machine`;
    const who = `${h.name} log${h.version ? ` (version ${h.version})` : ""}, ${new Date(h.mtime).toLocaleString()}`;
    if (h.error) return `! ${who}: cli-baton couldn't read it: ${h.error}`;
    if (!h.unknown.count) return `✓ ${who}: cli-baton knows every kind of record in it (${h.turns} turn${h.turns === 1 ? "" : "s"} read)${h.damaged ? `; ${many(h.damaged, "damaged line")} read past` : ""}`;
    return `! ${who}: ${h.note}. Its format may have changed; handoffs still use the ${h.turns} turn${h.turns === 1 ? "" : "s"} it could read.`;
  });
}

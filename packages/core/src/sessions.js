// Portable sessions: the gateway owns a vendor-neutral transcript per session, stored in the open
// session format cli-baton/session/1 (docs/spec/session-v1.md): append-only NDJSON with a header
// line (.clibaton/sessions/<id>.jsonl). A torn last line (crash mid-write) is ignored on load.
// 0.1 files (no header, numeric ts) are read and upgraded on the fly. Everything is redacted
// before it is written.
import { mkdirSync, appendFileSync, readFileSync, existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { GatewayError } from "./errors.js";
import { redactDeep } from "./redact.js";
import { estimateTokens } from "./tokens.js";
import { SPEC_ID, upgradeRecord } from "./spec.js";

export const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
export const NOTE_KINDS = ["goal", "decision", "done", "open", "next", "file", "fact"];

export function checkSessionId(id) {
  if (typeof id !== "string" || !SESSION_ID_RE.test(id) || id === "." || id === "..") {
    throw new GatewayError(`invalid sessionId "${id}": use 1–128 letters, digits, dot, dash or underscore`, { code: "INVALID_REQUEST" });
  }
  return id;
}

export class Session {
  constructor(id) {
    this.id = id;
    this.meta = null;       // the header (type "session")
    this.turns = [];        // { role, text, actor?: { tool, target, model }, ts, tokens }
    this.natives = {};      // target -> native session id of a run cli-baton made (resumable)
    this.sources = {};      // tool -> id of a session imported from that tool's own log (provenance only)
    this.workspace = null;  // latest workspace state (merged)
    this.extra = [];        // records this version does not interpret (preserved)
    this.notes = [];        // { kind, text, pinned, ts }
    this.handoffs = [];     // { from, to, source, sections, ts }
    this.checkpoints = [];  // { target, reason, handoff, ts }
    this.lastTarget = null;
  }
  apply(raw) {
    const r = upgradeRecord(raw);
    switch (r.type) {
      case "session": this.meta = { ...(this.meta ?? {}), ...r }; break;
      case "turn": this.turns.push(r); if (r.role === "assistant" && r.actor) this.lastTarget = r.actor.target ?? r.actor.tool; break;
      // Only sessions cli-baton ran itself (recorded with their target) can be resumed natively. An
      // id imported from a tool's log is the user's own session: resuming it would continue that
      // session's state instead of starting from the handoff (found for real: a pickup resumed the
      // user's walled Claude Code session, with its old /goal loop, because the target was named "claude").
      case "native": if (r.actor?.target) this.natives[r.actor.target] = r.id; else if (r.actor?.tool) this.sources[r.actor.tool] = r.id; break;
      case "note": this.notes.push(r); break;
      case "handoff": this.handoffs.push(r); break;
      case "checkpoint": this.checkpoints.push(r); break;
      case "workspace": this.workspace = { ...(this.workspace ?? {}), ...r }; break;
      default: this.extra.push(r); break;
    }
  }
  get goal() { return this.notes.findLast?.((n) => n.kind === "goal")?.text ?? this.meta?.goal ?? this.turns.find((t) => t.role === "user")?.text ?? null; }
  get latestCheckpoint() { return this.checkpoints[this.checkpoints.length - 1] ?? null; }
  toJSON() { return { id: this.id, meta: this.meta, turns: this.turns, natives: this.natives, sources: this.sources, notes: this.notes, handoffs: this.handoffs, checkpoints: this.checkpoints, workspace: this.workspace, lastTarget: this.lastTarget }; }
}

/**
 * The state folder keeps itself out of git, as relays and `continue` already made it do (D-215): an
 * import alone (`continue --show`) created .clibaton/ with no .gitignore, so it showed in the user's
 * `git status` (found for real).
 */
function makeStateDir(dir) {
  mkdirSync(dir, { recursive: true });
  // Only a folder named .clibaton: a state folder set elsewhere (a project's root, say) is left alone.
  if (basename(dirname(dir)) !== ".clibaton") return;
  const ignore = join(dirname(dir), ".gitignore");
  try { if (!existsSync(ignore)) writeFileSync(ignore, "# cli-baton state: sessions, handoffs, memory. Not for version control.\n*\n"); } catch { /* best effort */ }
}

export class SessionStore {
  /** @param {{dir: string|null, redact: (s:string)=>string, now?: ()=>number}} opts  dir=null keeps sessions in memory. */
  constructor({ dir, redact, now = Date.now }) {
    this.dir = dir ? join(dir, "sessions") : null;
    this.redact = redact;
    this.now = now;
    this.mem = new Map(); // id -> records[] (memory mode) or cached Session
  }

  path(id) { return join(this.dir, `${checkSessionId(id)}.jsonl`); }

  load(id) {
    checkSessionId(id);
    const s = new Session(id);
    for (const r of this.records(id)) s.apply(r);
    return s;
  }

  exists(id) { checkSessionId(id); return this.dir ? existsSync(this.path(id)) : this.mem.has(id); }

  records(id) {
    if (!this.dir) return this.mem.get(id) ?? [];
    const p = this.path(id);
    if (!existsSync(p)) return [];
    let text;
    try { text = readFileSync(p, "utf8"); } catch (e) { throw new GatewayError(`cannot read session ${id}: ${e.code ?? e.message}`, { code: "SESSION_CORRUPT" }); }
    const out = [];
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch {
        if (i >= lines.length - 2) continue; // torn final write after a crash: ignore
        throw new GatewayError(`session ${id} has a corrupt record on line ${i + 1}`, { code: "SESSION_CORRUPT" });
      }
    }
    return out;
  }

  /** The header written as the first line of a new session (cli-baton/session/1). */
  header(id, fields = {}) {
    const h = { type: "session", spec: SPEC_ID, id, created: new Date(this.now()).toISOString(), producer: { name: "cli-baton", version: "0.2.0" } };
    for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) h[k] = v;
    return redactDeep(h, this.redact);
  }

  /** Appends v1 records. A new session gets its header first. */
  append(id, ...records) { return this.appendWith(id, {}, records); }

  /** Like append; `headerFields` (mode, cwd, title) apply only when the session is new. */
  appendWith(id, headerFields, records) {
    checkSessionId(id);
    const ts = new Date(this.now()).toISOString();
    const clean = records.map((r) => redactDeep({ ts, ...r }, this.redact));
    for (const r of clean) if (r.type === "turn" && r.tokens == null) r.tokens = estimateTokens(r.text);
    const lines = this.exists(id) ? clean : [this.header(id, headerFields), ...clean];
    if (!this.dir) { const list = this.mem.get(id) ?? []; list.push(...lines); this.mem.set(id, list); return clean; }
    makeStateDir(this.dir);
    appendFileSync(this.path(id), lines.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return clean;
  }

  /** Writes a whole imported session (already v1, validated) under its id. */
  importRecords(id, records) {
    checkSessionId(id);
    if (this.exists(id)) throw new GatewayError(`session ${id} already exists; import under another id or delete it first`, { code: "INVALID_REQUEST" });
    const clean = records.map((r) => redactDeep(r.type === "session" ? { ...r, id } : r, this.redact));
    if (!this.dir) { this.mem.set(id, clean); return clean.length; }
    makeStateDir(this.dir);
    appendFileSync(this.path(id), clean.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return clean.length;
  }

  list() {
    if (!this.dir) return [...this.mem.keys()].map((id) => ({ id, turns: this.mem.get(id).filter((r) => r.type === "turn").length }));
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith(".jsonl")).map((f) => {
      const id = f.slice(0, -6);
      let st = null;
      try { st = statSync(join(this.dir, f)); } catch { /* raced */ }
      return { id, bytes: st?.size ?? 0, updatedAt: st?.mtimeMs ?? 0 };
    }).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  delete(id) {
    if (!this.dir) return this.mem.delete(checkSessionId(id));
    const p = this.path(id);
    if (!existsSync(p)) return false;
    rmSync(p, { force: true });
    return true;
  }
}

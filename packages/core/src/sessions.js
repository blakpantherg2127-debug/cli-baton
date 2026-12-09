// Portable sessions: the gateway owns a vendor-neutral transcript per session, stored as
// append-only JSONL (.clibaton/sessions/<id>.jsonl). A torn last line (crash mid-write) is
// ignored on load. Everything is redacted before it is written.
import { mkdirSync, appendFileSync, readFileSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { GatewayError } from "./errors.js";
import { redactDeep } from "./redact.js";
import { estimateTokens } from "./tokens.js";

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
    this.meta = null;
    this.turns = [];        // { role, text, target?, ts, tokensEst }
    this.natives = {};      // targetId -> native session id (latest)
    this.notes = [];        // { kind, text, pinned, ts }
    this.handoffs = [];     // { from, to, source, sections, ts }
    this.checkpoints = [];  // { target, reason, handoff, ts }
    this.lastTarget = null;
  }
  apply(r) {
    switch (r.type) {
      case "meta": this.meta = { ...(this.meta ?? {}), ...r }; break;
      case "turn": this.turns.push(r); if (r.role === "assistant" && r.target) this.lastTarget = r.target; break;
      case "native": this.natives[r.target] = r.nativeId; break;
      case "note": this.notes.push(r); break;
      case "handoff": this.handoffs.push(r); break;
      case "checkpoint": this.checkpoints.push(r); break;
      default: break;
    }
  }
  get goal() { return this.notes.findLast?.((n) => n.kind === "goal")?.text ?? this.meta?.goal ?? this.turns.find((t) => t.role === "user")?.text ?? null; }
  get latestCheckpoint() { return this.checkpoints[this.checkpoints.length - 1] ?? null; }
  toJSON() { return { id: this.id, meta: this.meta, turns: this.turns, natives: this.natives, notes: this.notes, handoffs: this.handoffs, checkpoints: this.checkpoints, lastTarget: this.lastTarget }; }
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

  append(id, ...records) {
    const clean = records.map((r) => redactDeep({ ts: this.now(), ...r }, this.redact));
    for (const r of clean) if (r.type === "turn" && r.tokensEst == null) r.tokensEst = estimateTokens(r.text);
    if (!this.dir) { const list = this.mem.get(id) ?? []; list.push(...clean); this.mem.set(id, list); return clean; }
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.path(id), clean.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return clean;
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

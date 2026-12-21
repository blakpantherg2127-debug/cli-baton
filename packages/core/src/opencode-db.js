// OpenCode Desktop's sessions, read from its own database (D-183). The desktop app has no
// `opencode` command, so `opencode session export` (D-181) isn't there to ask: its sessions live in
// <data>/opencode/opencode.db (SQLite: `session`, `message`, `part`). They are read only, with
// Node's built-in SQLite (Node 22.13+, no dependency), and turned into the shape of an
// `opencode session export`, so one importer reads both.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Where OpenCode keeps its database: $XDG_DATA_HOME/opencode, else ~/.local/share/opencode. */
export function openCodeDbPath(env = process.env) {
  const base = env.XDG_DATA_HOME || join(env.HOME || env.USERPROFILE || homedir(), ".local", "share");
  return join(base, "opencode", "opencode.db");
}

const samePath = (a, b) => {
  const n = (p) => resolve(String(p).replace(/\//g, process.platform === "win32" ? "\\" : "/")).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

/** Opens the database read-only, or null (no database, or a Node without SQLite). */
async function open(env) {
  const file = openCodeDbPath(env);
  if (!existsSync(file)) return null;
  // node:sqlite says it is experimental on every use; that note is for its developers, not users.
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => (/SQLite/i.test(String(w?.message ?? w)) ? undefined : emit.call(process, w, ...rest));
  try {
    const { DatabaseSync } = await import("node:sqlite");
    return new DatabaseSync(file, { readOnly: true });
  } catch { return null; } finally { process.emitWarning = emit; }
}

const json = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** OpenCode Desktop sessions for a folder, newest first: [{ tool, id, mtime, title }]. */
export async function openCodeDbSessions(cwd, env = process.env) {
  const db = await open(env);
  if (!db) return [];
  try {
    return db.prepare("SELECT id, directory, title, time_updated FROM session WHERE time_archived IS NULL ORDER BY time_updated DESC").all()
      .filter((s) => s.directory && samePath(s.directory, cwd))
      .map((s) => ({ tool: "opencode", id: s.id, mtime: Number(s.time_updated) || 0, title: s.title ?? null }));
  } catch { return []; } finally { db.close(); }
}

/** One session as an `opencode session export` ({ info, messages }), or null. */
export async function exportFromDb(id, env = process.env) {
  const db = await open(env);
  if (!db) return null;
  try {
    const s = db.prepare("SELECT id, directory, title, time_created, time_updated FROM session WHERE id = ?").get(id);
    if (!s) return null;
    const messages = db.prepare("SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created, id").all(id);
    const parts = db.prepare("SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created, id").all(id);
    const byMessage = new Map();
    for (const p of parts) { const d = json(p.data); if (d) (byMessage.get(p.message_id) ?? byMessage.set(p.message_id, []).get(p.message_id)).push(d); }
    let model = null;
    const out = [];
    for (const m of messages) {
      const d = json(m.data) ?? {};
      const time = { created: Number(d.time?.created ?? m.time_created) || 0 };
      const ps = byMessage.get(m.id) ?? [];
      if (d.role === "user") {
        const text = ps.filter((p) => p.type === "text" && !p.synthetic).map((p) => p.text ?? "").join("\n").trim();
        if (text) out.push({ id: m.id, type: "user", text, time });
      } else if (d.role === "assistant") {
        if (d.modelID) model = { id: d.modelID, providerID: d.providerID ?? null };
        const content = [];
        for (const p of ps) {
          if (p.type === "text" && p.text) content.push({ type: "text", text: p.text });
          else if (p.type === "tool") content.push({ type: "tool", name: p.tool, state: { status: p.state?.status ?? null, input: p.state?.input ?? {} } });
        }
        out.push({ id: m.id, type: "assistant", ...(model ? { model } : {}), content, time });
      }
    }
    return {
      info: { id: s.id, title: s.title ?? null, time: { created: Number(s.time_created) || 0, updated: Number(s.time_updated) || 0 }, location: { directory: s.directory }, ...(model ? { model } : {}) },
      messages: out
    };
  } catch { return null; } finally { db.close(); }
}

/** The session written out as an export file (for the importer that reads files), or null. */
export async function exportFileFromDb(id, env = process.env, dir = join(tmpdir(), "cli-baton-opencode")) {
  const data = await exportFromDb(id, env);
  if (!data) return null;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${String(id).replace(/[^A-Za-z0-9_-]/g, "")}.json`);
  writeFileSync(file, JSON.stringify(data));
  return file;
}

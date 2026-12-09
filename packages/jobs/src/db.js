// SQLite through Node's built-in node:sqlite. Lives in the jobs package, not in cli-baton core,
// because node:sqlite prints an experimental warning that a library must not inject into hosts.
import "./quiet.js";
import { createRequire } from "node:module";
import { dataPath } from "./paths.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
const open = new Map();

export function openDb(name) {
  const path = dataPath(name);
  if (open.has(path)) return open.get(path);
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10000; PRAGMA synchronous=NORMAL;");
  open.set(path, db);
  return db;
}

export function closeAllDbs() {
  for (const db of open.values()) { try { db.close(); } catch { /* already closed */ } }
  open.clear();
}

export function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* ignore */ } throw e; }
}

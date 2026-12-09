// SQLite (node:sqlite) for the learning layer: kept out of cli-baton core on purpose.
import "./quiet.js";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT, ts INTEGER, alias TEXT, slice TEXT, target TEXT, outcome TEXT, error_class TEXT, est_usd REAL, explored INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ledger_req ON ledger(request_id);
CREATE INDEX IF NOT EXISTS ledger_ast ON ledger(alias, slice, target);
CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT, ts INTEGER, rating REAL, scale TEXT, score REAL, tags TEXT, note TEXT, alias TEXT, slice TEXT, target TEXT, source TEXT);
CREATE TABLE IF NOT EXISTS bench_scores (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, ts INTEGER, alias TEXT, slice TEXT, target TEXT, kind TEXT, score REAL, n INTEGER);
CREATE TABLE IF NOT EXISTS policy (alias TEXT, slice TEXT, order_json TEXT, details_json TEXT, computed_at INTEGER, PRIMARY KEY (alias, slice));
CREATE TABLE IF NOT EXISTS policy_history (id INTEGER PRIMARY KEY AUTOINCREMENT, alias TEXT, slice TEXT, old_order TEXT, new_order TEXT, details_json TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

export function openLearnDb(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout=10000;");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode=WAL;");
  db.exec(SCHEMA);
  return db;
}

export const getMeta = (db, key) => db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
export const setMeta = (db, key, value) => db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));

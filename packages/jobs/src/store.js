// Job state in data/jobs.db. Every item transition is one committed write (checkpoint).
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve, isAbsolute } from "node:path";
import { randomBytes } from "node:crypto";
import YAML from "yaml";
import { openDb, tx } from "./db.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, name TEXT, spec_json TEXT NOT NULL, spec_path TEXT,
  status TEXT NOT NULL,            -- created | running | paused | done | failed
  created INTEGER, updated INTEGER, started INTEGER, finished INTEGER,
  supervisor_pid INTEGER, worker_pid INTEGER, heartbeat INTEGER,
  consecutive_failures INTEGER DEFAULT 0, summary_json TEXT, pause_reason TEXT
);
CREATE TABLE IF NOT EXISTS items (
  job_id TEXT NOT NULL, idx INTEGER NOT NULL, key TEXT, input_json TEXT,
  status TEXT NOT NULL,            -- queued | running | done | skipped | retry-later | failed
  reason TEXT, retry_at INTEGER, attempts INTEGER DEFAULT 0, result_json TEXT,
  request_ids TEXT, lease_pid INTEGER, updated INTEGER,
  PRIMARY KEY (job_id, idx)
);
CREATE INDEX IF NOT EXISTS items_status ON items(job_id, status, retry_at);
CREATE TABLE IF NOT EXISTS side_effects (
  job_id TEXT NOT NULL, name TEXT NOT NULL, seq INTEGER NOT NULL,
  status TEXT NOT NULL,            -- running | done | failed
  done_count INTEGER, started INTEGER, finished INTEGER, attempts INTEGER DEFAULT 0, output TEXT,
  PRIMARY KEY (job_id, name, seq)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT, ts INTEGER, kind TEXT, message TEXT
);
CREATE TABLE IF NOT EXISTS notified (
  job_id TEXT, kind TEXT, key TEXT, ts INTEGER, PRIMARY KEY (job_id, kind, key)
);
`;

export function openJobs() {
  const db = openDb("jobs.db");
  db.exec(SCHEMA);
  return db;
}

export function readSpec(path) {
  const text = readFileSync(path, "utf8");
  const spec = /\.json$/i.test(path) ? JSON.parse(text) : YAML.parse(text);
  return { spec, baseDir: dirname(resolve(path)) };
}

export function loadItems(spec, baseDir) {
  if (Array.isArray(spec.items)) return spec.items;
  if (typeof spec.items === "string") {
    const p = isAbsolute(spec.items) ? spec.items : resolve(baseDir, spec.items);
    if (!existsSync(p)) throw new Error(`items file not found: ${p}`);
    const text = readFileSync(p, "utf8");
    if (/\.json$/i.test(p)) return JSON.parse(text);
    return text.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
  }
  throw new Error("spec.items must be a list or a .jsonl/.json path");
}

export function validateSpec(spec) {
  const problems = [];
  if (!spec?.name) problems.push("name is required");
  if (!Array.isArray(spec?.steps) || !spec.steps.length) problems.push("steps must be a non-empty list");
  for (const [i, s] of (spec?.steps ?? []).entries()) {
    const type = s.type ?? (s.run ? "command" : "call");
    if (type === "call" && !(s.alias ?? spec.alias)) problems.push(`step ${i + 1}: call step needs alias (or job.alias)`);
    if (type === "call" && !s.messages && !s.prompt) problems.push(`step ${i + 1}: call step needs messages or prompt`);
    if (type === "command" && !s.run) problems.push(`step ${i + 1}: command step needs run`);
  }
  for (const se of spec?.side_effects ?? []) {
    if (!se.name || !se.run || !(se.every > 0)) problems.push(`side effect ${se.name ?? "?"}: needs name, run and every > 0`);
  }
  if (spec?.window && !(/^\d{1,2}:\d{2}$/.test(spec.window.start) && /^\d{1,2}:\d{2}$/.test(spec.window.end))) problems.push("window needs start and end as HH:MM");
  return problems;
}

export function createJob(db, { spec, baseDir, specPath = null }) {
  const problems = validateSpec(spec);
  if (problems.length) throw new Error(`invalid job spec:\n  ${problems.join("\n  ")}`);
  const items = loadItems(spec, baseDir);
  if (!items.length) throw new Error("job has no items");
  const id = `${String(spec.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40)}-${randomBytes(3).toString("hex")}`;
  const now = Date.now();
  const keyField = spec.key ?? "id";
  const stored = { ...spec, items: undefined, baseDir };
  tx(db, () => {
    db.prepare("INSERT INTO jobs (id, name, spec_json, spec_path, status, created, updated) VALUES (?,?,?,?,?,?,?)")
      .run(id, spec.name, JSON.stringify(stored), specPath, "created", now, now);
    const ins = db.prepare("INSERT INTO items (job_id, idx, key, input_json, status, updated) VALUES (?,?,?,?, 'queued', ?)");
    items.forEach((item, idx) => ins.run(id, idx, String(item?.[keyField] ?? idx + 1), JSON.stringify(item), now));
  });
  event(db, id, "created", `${items.length} items`);
  return { id, count: items.length };
}

export function getJob(db, id) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) ?? db.prepare("SELECT * FROM jobs WHERE id LIKE ? ORDER BY created DESC").get(`${id}%`);
  if (!job) return null;
  return { ...job, spec: JSON.parse(job.spec_json) };
}

export function setJob(db, id, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated = ? WHERE id = ?`).run(...keys.map((k) => fields[k]), Date.now(), id);
}

export function event(db, jobId, kind, message) {
  db.prepare("INSERT INTO events (job_id, ts, kind, message) VALUES (?,?,?,?)").run(jobId, Date.now(), kind, String(message).slice(0, 2000));
}

export function counts(db, jobId) {
  const out = { queued: 0, running: 0, done: 0, skipped: 0, "retry-later": 0, failed: 0, total: 0 };
  for (const r of db.prepare("SELECT status, COUNT(*) AS n FROM items WHERE job_id = ? GROUP BY status").all(jobId)) {
    out[r.status] = r.n;
    out.total += r.n;
  }
  return out;
}

export function summary(db, jobId) {
  const job = getJob(db, jobId);
  const c = counts(db, jobId);
  const reasons = db.prepare("SELECT status, reason, COUNT(*) AS n FROM items WHERE job_id = ? AND status IN ('skipped','failed','retry-later') GROUP BY status, reason ORDER BY n DESC").all(jobId);
  const nextRetry = db.prepare("SELECT MIN(retry_at) AS t FROM items WHERE job_id = ? AND status = 'retry-later'").get(jobId).t;
  const effects = db.prepare("SELECT name, status, COUNT(*) AS n FROM side_effects WHERE job_id = ? GROUP BY name, status").all(jobId);
  return {
    id: job.id, name: job.name, status: job.status, pauseReason: job.pause_reason,
    counts: c, reasons, nextRetryAt: nextRetry, sideEffects: effects,
    started: job.started, finished: job.finished,
    durationMs: job.started ? (job.finished ?? Date.now()) - job.started : null
  };
}

export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

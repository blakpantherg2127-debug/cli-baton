// The scheduler owns job transitions. Workers own relay.json and only update their
// own row while holding its random claim. A killed scheduler never invalidates a live worker.
import { DatabaseSync } from "node:sqlite";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { homedir } from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { defaultSharedDir } from "./state.js";
import { findConfigFile } from "./config.js";
import { readRelay } from "./relay.js";
import { desktopNotify } from "./wall.js";

const worker = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
export const taskHome = () => resolve(process.env.CLIBATON_TASK_HOME || join(defaultSharedDir(), "tasks"));
export const digest = data => createHash("sha256").update(data).digest("hex");
export const active = ["queued", "running", "waiting"];
export const alive = pid => {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};
export function gitAt(cwd, ...args) {
  return execFileSync("git", args, { cwd, windowsHide: true, encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
}

export class TaskStore {
  constructor(home = taskHome()) {
    this.home = resolve(home);
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(this.home, "tasks.sqlite"));
    this.db.exec(`PRAGMA busy_timeout=10000; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(id TEXT, at INTEGER, message TEXT);
      CREATE INDEX IF NOT EXISTS by_job ON events(id);
      CREATE TABLE IF NOT EXISTS supervisor(slot INTEGER PRIMARY KEY, pid INTEGER);`);
  }
  close() { this.db.close(); }
  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); this.db.exec("COMMIT"); return result; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  add(options, cwd = process.cwd()) {
    const source = realpathSync(gitAt(cwd, "rev-parse", "--show-toplevel"));
    const base = gitAt(source, "rev-parse", "--verify", "HEAD");
    const id = randomUUID().slice(0, 12);
    const stateDir = join(this.home, id);
    const root = resolve(process.env.CLIBATON_WORKTREES || join(homedir(), ".codex", "worktrees"));
    const workspace = join(root, `baton-${id}`, basename(source));
    const branch = `baton/task-${id}`;
    const config = options.config ? resolve(cwd, options.config) : findConfigFile(source);
    const { goal, pickup, verify, from, on, review, reviewBy, prepare } = options;
    const maxHours = options.maxHours ?? 24, maxTurns = options.maxTurns ?? 30;
    const maxUsd = options.maxUsd ?? 0, reviewRounds = options.reviewRounds ?? 3;
    if (!goal?.trim() && !pickup) throw new Error("A goal or --pickup is required.");
    if (!verify?.trim()) throw new Error("Provide --verify with the project regression command.");
    if (!(Number.isFinite(maxHours) && maxHours > 0 && maxHours <= 24 * 365 && Number.isFinite(maxUsd) && maxUsd >= 0 &&
          [maxTurns, reviewRounds].every(n => Number.isSafeInteger(n) && n > 0))) throw new Error("Invalid task limits.");
    const at = Date.now();
    const job = { id, source, base, workspace, branch, stateDir, config, configHash: config && digest(readFileSync(config)),
      goal, pickup, from, file: options.file && resolve(cwd, options.file), verify, on, review, reviewBy, prepare, corrections: [],
      maxHours, maxTurns, maxUsd, reviewRounds, reservedUsd: 0, crashes: 0, created: at, deadline: at + Math.ceil(maxHours * 3600000), status: "queued" };
    mkdirSync(stateDir, { mode: 0o700 });
    if (options.accept) {
      const body = readFileSync(resolve(cwd, options.accept));
      job.accept = join(stateDir, "accept.mjs");
      job.acceptHash = digest(body);
      writeFileSync(job.accept, body, { flag: "wx", mode: 0o600, flush: true });
    }
    return this.transaction(() => {
      this.db.prepare("INSERT INTO jobs VALUES(?,?)").run(id, JSON.stringify(job));
      this.log(id, `Queued on ${base.slice(0, 10)}`);
      return job;
    });
  }
  get(id) {
    const row = this.db.prepare("SELECT data FROM jobs WHERE id=?").get(id);
    if (!row) throw new Error("Unknown task id.");
    return JSON.parse(row.data);
  }
  list() { return this.db.prepare("SELECT data FROM jobs ORDER BY rowid").all().map(row => JSON.parse(row.data)); }
  events(id) { return this.db.prepare("SELECT at, message FROM events WHERE id=? ORDER BY rowid DESC LIMIT 100").all(id).reverse(); }
  log(id, message) { this.db.prepare("INSERT INTO events VALUES(?,?,?)").run(id, Date.now(), message.slice(0, 2000)); }
  save(job, message) {
    job.updated = Date.now();
    this.db.prepare("UPDATE jobs SET data=? WHERE id=?").run(JSON.stringify(job), job.id);
    if (message) this.log(job.id, message);
    return job;
  }
  change(id, claim, fn) {
    return this.transaction(() => {
      const j = this.get(id);
      if (claim && j.claim !== claim) throw new Error("Task ownership changed.");
      return this.save(j, fn(j));
    });
  }
  control(id, action, opts = {}) {
    return this.change(id, null, j => {
      if (j.status === "cancelled" || j.status === "done") throw new Error("Task is closed. Start a new task.");
      if (action === "resume") {
        if (j.status === "running") throw new Error("Worker is still running.");
        for (const key of ["maxTurns", "maxHours", "maxUsd"]) {
          const v = opts[key];
          if (v == null) continue;
          if (!Number.isFinite(v) || v < j[key] || (key === "maxTurns" && !Number.isSafeInteger(v))) throw new Error("Invalid extension.");
          j[key] = v;
        }
        j.deadline = j.created + Math.ceil(j.maxHours * 3600000);
        j.status = "queued";
        j.manual = true;
        j.crashes = 0;
        delete j.summary;
      } else {
        if (!["pause", "cancel", "redirect"].includes(action)) throw new Error("Unknown control.");
        if (action === "redirect") {
          if (!opts.prompt?.trim()) throw new Error("Provide the correction.");
          j.corrections.push(opts.prompt);
        }
        const next = { pause: "paused", cancel: "cancelled", redirect: "queued" }[action];
        if (j.status === "running") j.request = next;
        else j.status = next;
      }
      return `User requested ${action}`;
    });
  }
  takeSupervisor() {
    return this.transaction(() => {
      const owner = this.db.prepare("SELECT pid FROM supervisor WHERE slot=1").get();
      if (alive(owner?.pid)) return false;
      this.db.prepare("INSERT OR REPLACE INTO supervisor VALUES(1,?)").run(process.pid);
      return true;
    });
  }
  owner() { return this.db.prepare("SELECT pid FROM supervisor WHERE slot=1").get()?.pid; }
  release() { this.db.prepare("DELETE FROM supervisor WHERE pid=?").run(process.pid); }
  claimNext(limit, now = Date.now()) {
    return this.transaction(() => {
      const jobs = this.list();
      for (const j of jobs.filter(j => j.status === "running" && !alive(j.pid))) {
        // Never let two writers overlap, including a process orphaned by a hard kill.
        if (j.children?.some(alive)) continue;
        j.status = j.request ?? (++j.crashes > 3 ? "crashed" : "queued");
        delete j.request;
        delete j.pid;
        delete j.claim;
        j.recovered = true;
        this.save(j, `Worker exited before reporting. Preserved workspace. Next state ${j.status}.`);
        if (j.status === "crashed") alertTask(j);
      }
      if (jobs.filter(j => j.status === "running").length >= limit) return;
      const j = jobs.find(j => j.status === "queued" || (j.status === "waiting" && j.wake <= now));
      if (!j) return;
      j.claim = randomUUID();
      j.pid = process.pid; // the supervisor owns the launch until the child takes the claim
      j.status = "running";
      j.children = [];
      return this.save(j, j.recovered ? "Recovering interrupted task" : "Starting worker");
    });
  }
}
function alertTask(job) {
  desktopNotify({ title: `cli-baton · ${job.status}`, message: `${job.id} · ${job.branch} · tasks show ${job.id}` });
}
// A second, minimal process watches the scheduler. It has no job claim and
// cannot run an agent until it has won the same database election as a new login.
export async function guard(store, parallel, persistent) {
  const owner = store.owner();
  if (!owner) return;
  while (store.owner() === owner && alive(owner)) await delay(1500);
  if (store.owner() === owner) await supervise(store, { parallel, persistent });
}
export function launchSupervisor(home = taskHome()) {
  const child = spawn(process.execPath, [worker, "tasks", "run"], { detached: true, windowsHide: true, cwd: home, env: { ...process.env, CLIBATON_TASK_HOME: home }, stdio: "ignore" });
  child.unref();
}
export async function supervise(store, { parallel = 2, persistent = false, signal } = {}) {
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 16) throw new Error("Invalid parallelism.");
  if (!store.takeSupervisor()) return;
  try {
    const guard = spawn(process.execPath, [worker, "_guard", "--parallel", String(parallel), ...(persistent ? ["--persistent"] : [])],
      { detached: true, windowsHide: true, cwd: store.home, env: { ...process.env, CLIBATON_TASK_HOME: store.home }, stdio: "ignore" });
    guard.unref();
    while (!signal?.aborted) {
      const j = store.claimNext(parallel);
      if (j) {
        const child = spawn(process.execPath, [worker, "_task", j.id, j.claim], {
          cwd: store.home, windowsHide: true, stdio: "ignore", env: { ...process.env, CLIBATON_TASK_HOME: store.home }
        });
        const release = () => {
          try { store.change(j.id, j.claim, row => { if (row.status === "running") row.pid = null; }); } catch { /* already released */ }
        };
        child.once("error", release);
        child.once("exit", release);
        if (child.pid) store.change(j.id, j.claim, row => { row.pid = child.pid; });
        child.unref();
        continue;
      }
      if (!persistent && store.transaction(() => {
        if (store.list().some(j => active.includes(j.status))) return false;
        store.release();
        return true;
      })) break;
      await delay(1000);
    }
  } catch (e) {
    // Keep a stale election row for the guard to reclaim when this process dies.
    throw e;
  }
  store.release();
}

export async function work(store, id, claim) {
  const job = store.change(id, claim, j => { j.pid = process.pid; });
  const ac = new AbortController();
  const patch = (props, note) => store.change(id, claim, j => { Object.assign(j, props); return note; });
  const poll = () => {
    const row = store.get(id);
    if (row.request || row.claim !== claim || Date.now() >= row.deadline) ac.abort();
  };
  const timer = setInterval(poll, 300);
  const stop = () => ac.abort();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  let result;
  try {
    const { runTask } = await import("./task-runner.js");
    result = await runTask(job, { patch, signal: ac.signal });
  } catch (e) {
    result = { status: "blocked", summary: String(e.message).slice(0, 500) };
  } finally {
    clearInterval(timer);
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
  const saved = store.change(id, claim, j => {
    const expired = Date.now() >= j.deadline;
    Object.assign(j, result, { status: j.request ?? (expired ? "limit" : result.status), recovered: false, manual: false });
    if (expired) j.summary = "Time limit reached. Extend --max-hours to resume.";
    if (j.request) delete j.summary;
    delete j.request;
    delete j.pid;
    delete j.claim;
    return `${j.status} ${j.summary ?? ""}`;
  });
  if (!active.includes(saved.status) && saved.status !== "cancelled") alertTask(saved);
}

export function describe(store, j) {
  return { ...j, claim: undefined, relay: readRelay(j), history: store.events(j.id) };
}

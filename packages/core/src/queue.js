// A small scheduler for prompts that should run when quota allows: each job waits until a target
// of its model is ready and the provider is below a usage threshold, then runs. It never evades a
// limit: a refused or cooling provider is waited out until its official reset.
// Jobs live in <stateDir>/queue.json (atomic writes).
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { GatewayError } from "./errors.js";
import { blockingWindow } from "./quota.js";
import { windowsFor } from "./usage-read.js";

export class Queue {
  constructor(dir) {
    if (!dir) throw new GatewayError("the queue needs a state directory", { code: "CONFIG_INVALID" });
    this.file = join(dir, "queue.json");
    mkdirSync(dir, { recursive: true });
  }
  read() { if (!existsSync(this.file)) return []; try { return JSON.parse(readFileSync(this.file, "utf8")).jobs ?? []; } catch { return []; } }
  write(jobs) { const tmp = `${this.file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ jobs }, null, 1)); renameSync(tmp, this.file); }

  add({ model, prompt, sessionId, belowPercent = 90, schema, notBefore = null }) {
    if (typeof model !== "string" || typeof prompt !== "string" || !prompt.trim()) throw new GatewayError("a queued job needs a model and a prompt", { code: "INVALID_REQUEST" });
    const job = { id: randomUUID().slice(0, 8), model, prompt, sessionId: sessionId ?? null, belowPercent, schema: schema ?? null, notBefore, status: "queued", created: Date.now(), attempts: 0 };
    this.write([...this.read(), job]);
    return job;
  }
  update(id, patch) { const jobs = this.read().map((j) => (j.id === id ? { ...j, ...patch } : j)); this.write(jobs); return jobs.find((j) => j.id === id); }
  remove(id) { const before = this.read(); this.write(before.filter((j) => j.id !== id)); return before.length !== this.read().length; }
}

/**
 * Decides whether a job can run now. Returns { ready: true, target } or { ready: false, until, reason }.
 * A target is usable when it is ready (no cooldown, not over budget) and its provider's fullest
 * window is below the job's threshold.
 */
export function readiness(gw, job, now = Date.now()) {
  if (job.notBefore && job.notBefore > now) return { ready: false, until: job.notBefore, reason: "scheduled for later" };
  let targets;
  try { targets = gw.resolveModel(job.model).targets; } catch (e) { return { ready: false, until: null, reason: e.message, fatal: true }; }
  const waits = [];
  for (const id of targets) {
    const st = gw.targetState(id);
    if (st.state !== "ready") { waits.push({ until: st.until ?? null, reason: `${id} ${st.state}` }); continue; }
    const t = gw.config.targets[id];
    const snap = gw.state.quota(t.provider);
    const w = snap ? blockingWindow({ ...snap, windows: windowsFor(snap, t.model) }, now) : null; // agy: this model's own group (D-318)
    if (w && (w.usedPercent ?? 0) >= job.belowPercent) { waits.push({ until: w.resetsAt ?? null, reason: `${t.provider} ${w.name} at ${w.usedPercent}% (threshold ${job.belowPercent}%)` }); continue; }
    return { ready: true, target: id };
  }
  const timed = waits.filter((w) => w.until).sort((a, b) => a.until - b.until);
  return { ready: false, until: timed[0]?.until ?? null, reason: waits.map((w) => w.reason).join("; ") || "no target" };
}

/**
 * Runs queued jobs whose model is ready; returns what happened. With `wait`, sleeps until the
 * earliest reset (capped by maxSleepMs) and keeps going until the queue is empty or `deadline`.
 */
export async function runQueue(gw, queue, { wait = false, maxSleepMs = 10 * 60000, deadline = Infinity, refresh = true, log = () => {}, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const ran = [];
  for (;;) {
    if (refresh) await gw.quota({ refresh: true }).catch(() => {});
    const jobs = queue.read().filter((j) => j.status === "queued");
    if (!jobs.length) break;
    let next = Infinity, progressed = false;
    for (const job of jobs) {
      const r = readiness(gw, job, now());
      if (r.fatal) { queue.update(job.id, { status: "failed", error: r.reason }); log(`✗ ${job.id}: ${r.reason}`); continue; }
      if (!r.ready) { if (r.until) next = Math.min(next, r.until); log(`· ${job.id} waiting: ${r.reason}${r.until ? ` (until ${new Date(r.until).toLocaleString()})` : ""}`); continue; }
      queue.update(job.id, { status: "running", attempts: job.attempts + 1, startedAt: now() });
      try {
        const res = await gw.run(job.model, job.prompt, { sessionId: job.sessionId ?? undefined, schema: job.schema ?? undefined });
        queue.update(job.id, { status: "done", finishedAt: now(), target: res.target, text: res.text, data: res.data ?? null });
        ran.push({ id: job.id, status: "done", target: res.target });
        log(`✓ ${job.id} done on ${res.target}`);
      } catch (e) {
        // A wall or cooldown just puts the job back; anything else fails it.
        const back = e.code === "ALL_TARGETS_COOLING" || e.cls === "quota" || e.cls === "transient";
        queue.update(job.id, back ? { status: "queued", lastError: e.code } : { status: "failed", error: `${e.code}: ${e.message}`.slice(0, 500) });
        ran.push({ id: job.id, status: back ? "requeued" : "failed", code: e.code });
        log(`${back ? "↺" : "✗"} ${job.id}: ${e.code}`);
        if (back && e.retryAt) next = Math.min(next, e.retryAt);
      }
      progressed = true;
    }
    if (!wait) break;
    if (!queue.read().some((j) => j.status === "queued")) break;
    if (!progressed) {
      const ms = Math.min(maxSleepMs, Math.max(5000, (Number.isFinite(next) ? next : now() + maxSleepMs) - now()));
      if (now() + ms > deadline) break;
      log(`sleeping ${Math.round(ms / 1000)} s until the next reset or check`);
      await sleep(ms);
    }
  }
  return ran;
}

// Job worker: claims items one at a time (per lane), runs the steps, checkpoints every
// transition in SQLite, schedules around quota walls and runs side effects idempotently.
import { spawn } from "node:child_process";
import { loadConfig } from "./config.js";
import { GatewayClient } from "./client.js";
import { redact } from "./env.js";
import { tx } from "./db.js";
import { openJobs, getJob, setJob, event, counts, summary, pidAlive } from "./store.js";
import { decide, errorFromGateway } from "./playbooks.js";
import { Notifier } from "./notify.js";
import { render, renderDeep } from "./template.js";

export function inWindow(window, now = new Date()) {
  if (!window) return true;
  const toMin = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  const cur = now.getHours() * 60 + now.getMinutes();
  const a = toMin(window.start), b = toMin(window.end);
  return a <= b ? cur >= a && cur < b : cur >= a || cur < b;
}

export function nextWindowStart(window, now = new Date()) {
  const [h, m] = window.start.split(":").map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function runShell(command, { cwd, timeoutMs = 600000, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, cwd, windowsHide: true, env: env ?? process.env });
    let out = "", err = "";
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve({ code: -1, stdout: out, stderr: `${err}\ntimed out after ${timeoutMs} ms` }); }, timeoutMs);
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, stdout: out, stderr: e.message }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout: out, stderr: err }); });
  });
}

class StepError extends Error {
  constructor(message, { cls = "step", step, retryAt = null, gatewayDown = false } = {}) {
    super(message);
    this.cls = cls;
    this.step = step;
    this.retryAt = retryAt;
    this.gatewayDown = gatewayDown;
  }
}

export class Worker {
  constructor(jobId, { client = new GatewayClient(), notifier, config = loadConfig(), log = () => {}, maxSleepMs = 30000, statusTtlMs = 1500 } = {}) {
    this.db = openJobs();
    this.jobId = jobId;
    this.client = client;
    this.config = config;
    this.log = log;
    this.maxSleepMs = maxSleepMs;
    this.statusTtlMs = statusTtlMs;
    this.notifier = notifier ?? new Notifier({ channelNames: config.gateway.notify.channels });
    this.effectLock = Promise.resolve();
    this.statusCache = null;
    this.inWall = false;
    this.finished = false;
  }

  job() { return getJob(this.db, this.jobId); }

  async sleepUntil(ts) {
    while (Date.now() < ts) {
      const job = this.job();
      if (!job || job.status !== "running") return;
      await new Promise((r) => setTimeout(r, Math.min(this.maxSleepMs, Math.max(10, ts - Date.now()))));
    }
  }

  async notifyOnce(kind, key, title, message) {
    const r = this.db.prepare("INSERT OR IGNORE INTO notified (job_id, kind, key, ts) VALUES (?,?,?,?)").run(this.jobId, kind, String(key), Date.now());
    if (r.changes) {
      event(this.db, this.jobId, `notify:${kind}`, `${title}: ${message}`);
      await this.notifier.notify(kind, title, message);
    }
  }

  // ---------- startup ----------
  async start() {
    let job = this.job();
    if (!job) throw new Error(`job ${this.jobId} not found`);
    this.jobId = job.id;
    // Another worker (e.g. orphaned when its supervisor was killed) still running: wait for it.
    while (job.worker_pid && job.worker_pid !== process.pid && pidAlive(job.worker_pid)) {
      this.log(`waiting for previous worker pid ${job.worker_pid} to exit`);
      await new Promise((r) => setTimeout(r, 1000));
      job = this.job();
      if (job.status !== "running") return job.status;
    }
    setJob(this.db, this.jobId, { worker_pid: process.pid, heartbeat: Date.now(), ...(job.started ? {} : { started: Date.now() }) });
    const reclaimed = this.db.prepare("UPDATE items SET status = 'queued', lease_pid = NULL, attempts = MAX(0, attempts - 1), updated = ? WHERE job_id = ? AND status = 'running'").run(Date.now(), this.jobId).changes;
    if (reclaimed) event(this.db, this.jobId, "reclaim", `${reclaimed} interrupted item(s) re-queued`);
    await this.recoverSideEffects();
    return "running";
  }

  async recoverSideEffects() {
    const spec = this.job().spec;
    for (const row of this.db.prepare("SELECT * FROM side_effects WHERE job_id = ? AND status = 'running'").all(this.jobId)) {
      const se = (spec.side_effects ?? []).find((s) => s.name === row.name);
      if (!se) continue;
      if (!se.verify) {
        // Without a verify command we cannot tell; never risk a double run.
        this.db.prepare("UPDATE side_effects SET status = 'done', finished = ?, output = ? WHERE job_id = ? AND name = ? AND seq = ?")
          .run(Date.now(), "assumed done after restart (no verify command)", this.jobId, row.name, row.seq);
        continue;
      }
      const v = await runShell(render(se.verify, { seq: row.seq, done: row.done_count, job: { id: this.jobId } }), { cwd: spec.baseDir });
      if (v.code === 0) {
        this.db.prepare("UPDATE side_effects SET status = 'done', finished = ?, output = ? WHERE job_id = ? AND name = ? AND seq = ?")
          .run(Date.now(), "verified after restart; not re-run", this.jobId, row.name, row.seq);
        event(this.db, this.jobId, "side-effect", `${row.name} #${row.seq} verified after restart (not re-run)`);
      } else {
        this.db.prepare("UPDATE side_effects SET status = 'pending' WHERE job_id = ? AND name = ? AND seq = ?").run(this.jobId, row.name, row.seq);
      }
    }
  }

  // ---------- side effects ----------
  runDueSideEffects(final = false) {
    const next = this.effectLock.then(() => this._runDueSideEffects(final));
    this.effectLock = next.catch(() => {});
    return next;
  }

  async _runDueSideEffects(final) {
    const spec = this.job().spec;
    const done = counts(this.db, this.jobId).done;
    for (const se of spec.side_effects ?? []) {
      let target = Math.floor(done / se.every);
      if (final && se.on_finish !== false && done % se.every !== 0 && done > 0) target += 1;
      for (let seq = 1; seq <= target; seq += 1) {
        const row = this.db.prepare("SELECT * FROM side_effects WHERE job_id = ? AND name = ? AND seq = ?").get(this.jobId, se.name, seq);
        if (row?.status === "done") continue;
        if (row?.status === "failed") continue; // gave up; visible in status
        const ok = await this.runEffect(se, seq, Math.min(done, seq * se.every), row);
        if (!ok) return false;
      }
    }
    return true;
  }

  async runEffect(se, seq, doneCount, row) {
    const spec = this.job().spec;
    const ctx = { seq, done: doneCount, job: { id: this.jobId, name: spec.name } };
    if (!row) {
      this.db.prepare("INSERT INTO side_effects (job_id, name, seq, status, done_count, started, attempts) VALUES (?,?,?,?,?,?,0)").run(this.jobId, se.name, seq, "running", doneCount, Date.now());
    } else {
      this.db.prepare("UPDATE side_effects SET status = 'running', started = ? WHERE job_id = ? AND name = ? AND seq = ?").run(Date.now(), this.jobId, se.name, seq);
    }
    const r = await runShell(render(se.run, ctx), { cwd: spec.baseDir, timeoutMs: se.timeout_ms ?? 600000 });
    let ok = r.code === 0;
    let output = `${r.stdout}\n${r.stderr}`.trim().slice(-1000);
    if (ok && se.verify) {
      const v = await runShell(render(se.verify, ctx), { cwd: spec.baseDir });
      ok = v.code === 0;
      if (!ok) output = `verify failed: ${`${v.stdout}\n${v.stderr}`.trim().slice(-500)}`;
    }
    const attempts = (row?.attempts ?? 0) + 1;
    const status = ok ? "done" : attempts >= (se.max_attempts ?? 3) ? "failed" : "pending";
    this.db.prepare("UPDATE side_effects SET status = ?, finished = ?, attempts = ?, output = ? WHERE job_id = ? AND name = ? AND seq = ?")
      .run(status, Date.now(), attempts, redact(output), this.jobId, se.name, seq);
    event(this.db, this.jobId, "side-effect", `${se.name} #${seq} ${status}`);
    if (status === "failed") await this.notifyOnce("consecutive-failures", `effect-${se.name}-${seq}`, `${spec.name}: side effect ${se.name} failed`, `#${seq} failed ${attempts} times: ${output.slice(0, 200)}`);
    return ok;
  }

  // ---------- scheduling ----------
  aliasesUsed() {
    const spec = this.job().spec;
    return [...new Set(spec.steps.filter((s) => (s.type ?? (s.run ? "command" : "call")) === "call").map((s) => s.alias ?? spec.alias))];
  }

  async gatewayStatus() {
    if (this.statusCache && Date.now() - this.statusCache.at < this.statusTtlMs) return this.statusCache.value;
    const value = await this.client.status();
    this.statusCache = { at: Date.now(), value };
    return value;
  }

  // Returns ms to wait (0 = go).
  async gate() {
    const spec = this.job().spec;
    if (spec.window && !inWindow(spec.window)) return nextWindowStart(spec.window) - Date.now();
    const aliases = this.aliasesUsed();
    if (!aliases.length) return 0;
    let st;
    try { st = await this.gatewayStatus(); } catch (e) {
      this.log(`gateway unreachable: ${e.message}`);
      return 5000;
    }
    const blocked = aliases.map((a) => st.aliases.find((x) => x.alias === a)).filter((a) => a && !a.available);
    if (!blocked.length) { this.inWall = false; return 0; }
    const wakeAt = Math.min(...blocked.map((a) => a.nextReadyAt ?? Date.now() + 60000));
    if (!this.inWall) {
      this.inWall = true;
      event(this.db, this.jobId, "wall", `all targets of ${blocked.map((a) => a.alias).join(", ")} cooling/over budget until ${new Date(wakeAt).toISOString()}`);
      await this.notifyOnce("routes-exhausted", `${blocked.map((a) => a.alias).join(",")}@${Math.round(wakeAt / 60000)}`, `${spec.name}: waiting for quota`, `All routes for ${blocked.map((a) => a.alias).join(", ")} are cooling or over budget. Resuming at ${new Date(wakeAt).toLocaleString()}.`);
    }
    return Math.max(1000, wakeAt - Date.now());
  }

  claim() {
    return tx(this.db, () => {
      const row = this.db.prepare("SELECT * FROM items WHERE job_id = ? AND (status = 'queued' OR (status = 'retry-later' AND retry_at <= ?)) ORDER BY CASE status WHEN 'queued' THEN 0 ELSE 1 END, idx LIMIT 1").get(this.jobId, Date.now());
      if (!row) return null;
      this.db.prepare("UPDATE items SET status = 'running', attempts = attempts + 1, lease_pid = ?, updated = ? WHERE job_id = ? AND idx = ?").run(process.pid, Date.now(), this.jobId, row.idx);
      return { ...row, attempts: row.attempts + 1, input: JSON.parse(row.input_json) };
    });
  }

  setItem(idx, fields) {
    const keys = Object.keys(fields);
    this.db.prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(", ")}, lease_pid = NULL, updated = ? WHERE job_id = ? AND idx = ?`).run(...keys.map((k) => fields[k]), Date.now(), this.jobId, idx);
  }

  // ---------- item processing ----------
  async runSteps(item) {
    const spec = this.job().spec;
    const ctx = { item: item.input, vars: {}, job: { id: this.jobId, name: spec.name }, attempt: item.attempts };
    const requestIds = [];
    for (const [i, step] of spec.steps.entries()) {
      const name = step.name ?? `step${i + 1}`;
      const type = step.type ?? (step.run ? "command" : "call");
      if (type === "command") {
        const r = await runShell(render(step.run, ctx), { cwd: spec.baseDir, timeoutMs: step.timeout_ms ?? 300000 });
        if (r.code !== 0) throw new StepError(`${name} exited ${r.code}: ${`${r.stderr}\n${r.stdout}`.trim().slice(0, 500)}`, { step: name });
        const out = r.stdout.trim();
        let val = out;
        try { val = JSON.parse(out); } catch { /* plain text */ }
        ctx.vars[step.save_as ?? name] = val;
      } else {
        const messages = step.messages ? renderDeep(step.messages, ctx) : [{ role: "user", content: render(step.prompt, ctx) }];
        const body = {
          model: step.alias ?? spec.alias,
          messages,
          ...(step.response_format ? { response_format: renderDeep(step.response_format, ctx) } : {}),
          ...(step.x_validate ? { x_validate: renderDeep(step.x_validate, ctx) } : {}),
          ...(step.x_slice ? { x_slice: render(step.x_slice, ctx) } : {}),
          ...(step.temperature !== undefined ? { temperature: step.temperature } : {}),
          ...(step.x_store ? { x_store: true } : {}),
          ...(step.max_tokens ? { max_tokens: step.max_tokens } : {})
        };
        try {
          const r = await this.client.chat(body);
          requestIds.push(r.id);
          const content = r.choices[0].message.content;
          let val = content;
          try { val = JSON.parse(content); } catch { /* text */ }
          ctx.vars[step.save_as ?? name] = val;
          ctx.vars[`${step.save_as ?? name}_target`] = r.x_gateway?.target;
        } catch (e) {
          const g = errorFromGateway(e);
          throw new StepError(g.message, { cls: g.cls, step: name, retryAt: g.retryAt, gatewayDown: g.cls === "gateway" });
        }
      }
    }
    return { vars: ctx.vars, requestIds };
  }

  async processItem(item) {
    const spec = this.job().spec;
    try {
      const { vars, requestIds } = await this.runSteps(item);
      this.setItem(item.idx, { status: "done", reason: null, retry_at: null, result_json: JSON.stringify(vars), request_ids: JSON.stringify(requestIds) });
      this.db.prepare("UPDATE jobs SET consecutive_failures = 0 WHERE id = ?").run(this.jobId);
      this.db.prepare("DELETE FROM notified WHERE job_id = ? AND kind = 'consecutive-failures' AND key = 'streak'").run(this.jobId);
      await this.runDueSideEffects(false);
    } catch (e) {
      if (!(e instanceof StepError)) throw e; // a bug: crash the worker, the supervisor restarts it
      if (e.gatewayDown) {
        this.setItem(item.idx, { status: "queued", attempts: item.attempts - 1 });
        this.statusCache = null;
        await new Promise((r) => setTimeout(r, 3000));
        return;
      }
      const rules = [...(spec.playbooks ?? []), ...this.config.playbooks];
      const d = decide(rules, { cls: e.cls, message: e.message, step: e.step, retryAt: e.retryAt }, { attempts: item.attempts });
      if (d.action === "pause") {
        this.setItem(item.idx, { status: "queued", attempts: item.attempts - 1, reason: d.reason });
        setJob(this.db, this.jobId, { status: "paused", pause_reason: d.reason });
        event(this.db, this.jobId, "paused", d.reason);
        await this.notifyOnce("auth", `pause-${Date.now()}`, `${spec.name}: paused`, `${d.reason}\nFix it, then run: gateway job resume ${this.jobId}`);
        return;
      }
      if (d.action === "retry-later") this.setItem(item.idx, { status: "retry-later", reason: d.reason, retry_at: d.at });
      else if (d.action === "skip") this.setItem(item.idx, { status: "skipped", reason: d.reason, retry_at: null });
      else this.setItem(item.idx, { status: "failed", reason: d.reason, retry_at: null });
      if (e.cls === "exhausted") { this.statusCache = null; return; }
      this.db.prepare("UPDATE jobs SET consecutive_failures = consecutive_failures + 1 WHERE id = ?").run(this.jobId);
      const n = this.job().consecutive_failures;
      const limit = spec.notify?.consecutive_failures ?? this.config.gateway.notify.consecutive_failures;
      if (n >= limit) await this.notifyOnce("consecutive-failures", "streak", `${spec.name}: ${n} failures in a row`, `Last: ${d.reason}`);
    }
  }

  // ---------- main loop ----------
  async lane(id) {
    for (;;) {
      const job = this.job();
      if (!job || job.status !== "running" || this.finished) return;
      setJob(this.db, this.jobId, { heartbeat: Date.now() });
      const wait = await this.gate();
      if (wait > 0) { await this.sleepUntil(Date.now() + wait); continue; }
      const item = this.claim();
      if (item) { await this.processItem(item); continue; }
      const c = counts(this.db, this.jobId);
      if (c.running > 0) { await new Promise((r) => setTimeout(r, 200)); continue; }
      if (c["retry-later"] > 0) {
        const t = this.db.prepare("SELECT MIN(retry_at) AS t FROM items WHERE job_id = ? AND status = 'retry-later'").get(this.jobId).t;
        await this.sleepUntil(t);
        continue;
      }
      if (c.queued > 0) continue;
      if (id === 0) await this.finish();
      return;
    }
  }

  async finish() {
    if (this.finished) return;
    const effectsOk = await this.runDueSideEffects(true);
    if (!effectsOk) {
      const pending = this.db.prepare("SELECT COUNT(*) AS n FROM side_effects WHERE job_id = ? AND status = 'pending'").get(this.jobId).n;
      if (pending) return; // retried on the next loop
    }
    this.finished = true;
    const s = summary(this.db, this.jobId);
    setJob(this.db, this.jobId, { status: "done", finished: Date.now(), summary_json: JSON.stringify(s) });
    const s2 = summary(this.db, this.jobId);
    setJob(this.db, this.jobId, { summary_json: JSON.stringify(s2) });
    event(this.db, this.jobId, "finished", JSON.stringify(s2.counts));
    const c = s2.counts;
    const reasons = s2.reasons.slice(0, 5).map((r) => `${r.n}x ${r.status}: ${r.reason}`).join("\n");
    await this.notifyOnce("finished", "final", `${s2.name} finished`, `${c.done}/${c.total} done, ${c.skipped} skipped, ${c.failed} failed in ${Math.round((s2.durationMs ?? 0) / 60000)} min.${reasons ? `\n${reasons}` : ""}`);
  }

  async run() {
    const state = await this.start();
    if (state !== "running") return state;
    const job = this.job();
    if (job.status !== "running") return job.status;
    const n = Math.max(1, Number(job.spec.concurrency ?? 1));
    await Promise.all(Array.from({ length: n }, (_, i) => this.lane(i)));
    // Lane 0 finishes; if it exited early because the job left "running", other lanes stop too.
    const final = this.job();
    if (final.status === "running" && !this.finished) {
      const c = counts(this.db, this.jobId);
      if (c.queued + c.running + c["retry-later"] === 0) await this.finish();
    }
    setJob(this.db, this.jobId, { worker_pid: null });
    return this.job().status;
  }
}

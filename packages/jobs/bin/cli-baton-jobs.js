#!/usr/bin/env node
// cli-baton-jobs command line: long batch jobs over a running `cli-baton serve`, with
// checkpoints, a supervisor that restarts crashed workers, quota-aware scheduling and playbooks.
import "../src/quiet.js";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as store from "../src/store.js";
import { launchSupervisor, runSupervisor } from "../src/supervisor.js";
import { dataPath } from "../src/paths.js";

const HELP = `cli-baton-jobs <command>
  create <spec.yaml>                     create a job from a spec (items + steps)
  start|resume <job-id>                  run it under a detached supervisor
  pause <job-id>                         pause after the current item
  status [<job-id>]                      progress, reasons, next retry
  retry-skipped <job-id> --reason <text> [--include-failed]
  export <job-id> [--out file.jsonl]
Server: CLI_BATON_URL (default http://127.0.0.1:4100), CLI_BATON_TOKEN.
State:  CLI_BATON_JOBS_DIR (default ./.clibaton/jobs).`;

const out = (x) => process.stdout.write(`${typeof x === "string" ? x : JSON.stringify(x, null, 2)}\n`);
const fail = (m, c = 1) => { process.stderr.write(`${m}\n`); process.exit(c); };
const when = (ms) => (ms ? new Date(ms).toLocaleString() : "-");
const pidAlive = store.pidAlive;

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { const k = a.slice(2); o[k] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true; } else o._.push(a);
  }
  return o;
}

async function main() {
  const [sub = "help", ...rest] = process.argv.slice(2);
  const o = parse(rest);
  if (sub === "help" || sub === "--help") return out(HELP);
  const db = store.openJobs();
  const id = o._[0];
  const need = () => {
    if (!id) fail(`usage: cli-baton-jobs ${sub} <job-id>`);
    const j = store.getJob(db, id);
    if (!j) fail(`no job ${id}`);
    return j;
  };
  switch (sub) {
    case "create": {
      if (!id) fail("usage: cli-baton-jobs create <spec.yaml>");
      const { spec, baseDir } = store.readSpec(resolve(id));
      const r = store.createJob(db, { spec, baseDir, specPath: resolve(id) });
      return out(`created job ${r.id} with ${r.count} items. Start it with: cli-baton-jobs start ${r.id}`);
    }
    case "start":
    case "resume": {
      const j = need();
      if (j.status === "done") return out(`job ${j.id} is already done`);
      store.setJob(db, j.id, { status: "running", pause_reason: null });
      store.event(db, j.id, sub, "by CLI");
      if (pidAlive(j.supervisor_pid)) return out(`job ${j.id} running (supervisor pid ${j.supervisor_pid})`);
      return out(`job ${j.id} running (supervisor pid ${launchSupervisor(j.id)}). Follow with: cli-baton-jobs status ${j.id}`);
    }
    case "pause": {
      const j = need();
      store.setJob(db, j.id, { status: "paused", pause_reason: "paused by CLI" });
      store.event(db, j.id, "paused", "by CLI");
      return out(`job ${j.id} paused (the current item finishes first)`);
    }
    case "status":
    case "list": {
      if (!id) {
        for (const j of db.prepare("SELECT id FROM jobs ORDER BY created DESC LIMIT 20").all()) {
          const s = store.summary(db, j.id);
          out(`${s.id.padEnd(32)} ${s.status.padEnd(8)} ${s.counts.done}/${s.counts.total} done, ${s.counts.skipped} skipped, ${s.counts.failed} failed, ${s.counts["retry-later"]} retry-later`);
        }
        return;
      }
      const j = need();
      const s = store.summary(db, j.id);
      out(`${s.name} (${s.id}): ${s.status}${s.pauseReason ? ` (${s.pauseReason})` : ""}`);
      out(`  ${Object.entries(s.counts).map(([k, v]) => `${k} ${v}`).join(", ")}`);
      if (s.nextRetryAt) out(`  next retry at ${when(s.nextRetryAt)}`);
      for (const r of s.reasons) out(`  ${r.n}x ${r.status}: ${r.reason}`);
      for (const e of s.sideEffects) out(`  side effect ${e.name}: ${e.n} ${e.status}`);
      out(`  supervisor ${pidAlive(j.supervisor_pid) ? `pid ${j.supervisor_pid}` : "not running"}, worker ${pidAlive(j.worker_pid) ? `pid ${j.worker_pid}` : "not running"}`);
      return;
    }
    case "retry-skipped": {
      const j = need();
      if (!o.reason) fail("usage: cli-baton-jobs retry-skipped <job-id> --reason <text> [--include-failed]");
      const statuses = o["include-failed"] ? "('skipped','failed')" : "('skipped')";
      const n = db.prepare(`UPDATE items SET status = 'queued', attempts = 0, reason = NULL, retry_at = NULL, updated = ? WHERE job_id = ? AND status IN ${statuses} AND reason LIKE ?`).run(Date.now(), j.id, `%${o.reason}%`).changes;
      if (n && j.status === "done") store.setJob(db, j.id, { status: "paused", finished: null, pause_reason: `re-queued ${n} item(s); run resume` });
      store.event(db, j.id, "retry-skipped", `${n} item(s) matching "${o.reason}"`);
      return out(`re-queued ${n} item(s).${n ? ` Run: cli-baton-jobs resume ${j.id}` : ""}`);
    }
    case "export": {
      const j = need();
      const path = o.out ? resolve(o.out) : dataPath("exports", `${j.id}.jsonl`);
      const rows = db.prepare("SELECT idx, key, status, reason, retry_at, attempts, input_json, result_json, request_ids FROM items WHERE job_id = ? ORDER BY idx").all(j.id);
      writeFileSync(path, rows.map((r) => JSON.stringify({ idx: r.idx, key: r.key, status: r.status, reason: r.reason, retry_at: r.retry_at, attempts: r.attempts, input: JSON.parse(r.input_json), result: r.result_json ? JSON.parse(r.result_json) : null, request_ids: r.request_ids ? JSON.parse(r.request_ids) : [] })).join("\n") + "\n");
      return out(`exported ${rows.length} items to ${path}`);
    }
    case "work": {
      const { Worker } = await import("../src/worker.js");
      const w = new Worker(need().id, { log: (m) => out(`[worker ${process.pid}] ${m}`) });
      out(`[worker ${process.pid}] exit: job ${await w.run()}`);
      return;
    }
    case "supervise": {
      out(`[supervisor ${process.pid}] exit: ${await runSupervisor(need().id, { log: (m) => out(`[supervisor ${process.pid}] ${m}`) })}`);
      return;
    }
    default:
      fail(`unknown command ${sub}\n\n${HELP}`);
  }
}

main().catch((e) => fail(e?.stack ?? String(e)));

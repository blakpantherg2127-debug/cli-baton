// Supervisor: keeps one worker alive for a job until it is done, paused or failed.
// Restarts the worker whenever it exits (crash, kill, bug) with a capped backoff. State
// lives in SQLite, so a killed supervisor (or a reboot) resumes from the last checkpoint
// when started again (`gateway job start|resume`, or `gateway start` for running jobs).
import { spawn } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dataPath } from "./paths.js";
import { openJobs, getJob, setJob, event, pidAlive } from "./store.js";

export const BIN = join(ROOT, "bin", "cli-baton-jobs.js");

export function nodeArgs(...args) {
  return ["--no-warnings", BIN, ...args];
}

export async function runSupervisor(jobId, { log = () => {}, minBackoffMs = 1000, maxBackoffMs = 60000 } = {}) {
  const db = openJobs();
  let job = getJob(db, jobId);
  if (!job) throw new Error(`job ${jobId} not found`);
  jobId = job.id;
  if (job.supervisor_pid && job.supervisor_pid !== process.pid && pidAlive(job.supervisor_pid)) {
    log(`job ${jobId} already supervised by pid ${job.supervisor_pid}`);
    return "already-supervised";
  }
  setJob(db, jobId, { supervisor_pid: process.pid });
  event(db, jobId, "supervisor", `started pid ${process.pid}`);
  let backoff = minBackoffMs;
  let restarts = 0;
  for (;;) {
    job = getJob(db, jobId);
    if (job.status !== "running") break;
    const started = Date.now();
    const logFile = dataPath("logs", `job-${jobId}.log`);
    const fd = openSync(logFile, "a");
    const code = await new Promise((resolve) => {
      const child = spawn(process.execPath, nodeArgs("work", jobId), { stdio: ["ignore", fd, fd], windowsHide: true, env: process.env });
      child.on("error", () => resolve(-1));
      child.on("exit", (c) => resolve(c ?? -1));
    });
    closeSync(fd);
    job = getJob(db, jobId);
    if (job.status !== "running") break;
    restarts += 1;
    if (Date.now() - started > 60000) backoff = minBackoffMs;
    event(db, jobId, "worker-exit", `code ${code}; restart #${restarts} in ${backoff} ms`);
    log(`worker exited with ${code}; restarting in ${backoff} ms`);
    await new Promise((r) => setTimeout(r, backoff));
    backoff = Math.min(maxBackoffMs, backoff * 2);
  }
  setJob(db, jobId, { supervisor_pid: null });
  event(db, jobId, "supervisor", `exit (job ${job.status})`);
  return job.status;
}

// Starts a detached supervisor for the job (survives the CLI exiting).
export function launchSupervisor(jobId) {
  const fd = openSync(dataPath("logs", `supervisor-${jobId}.log`), "a");
  const child = spawn(process.execPath, nodeArgs("supervise", jobId), { detached: true, stdio: ["ignore", fd, fd], windowsHide: true, env: process.env });
  child.unref();
  closeSync(fd);
  return child.pid;
}

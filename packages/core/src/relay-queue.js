// `cli-baton relay --queue tasks.json --workers 2`: several tasks, each a relay in a worktree of its
// own, a few at a time.
//
// A task whose agents are all at their usage limit doesn't hold a worker while it waits: it gives
// its slot to the next task and is resumed after the reset. Progress is kept in
// .clibaton/queue.json, so running the same command again (or `--supervise`, or `--resume-all`
// after a reboot) carries on: finished tasks are skipped, the rest resume where they stopped.
//
// When the queue ends, every finished branch is checked against your branch and against each other
// with `git merge-tree`, without touching any checkout, so you know which merges will conflict.
import { many } from "./words.js";
import { sleepUntil } from "./sleep-until.js";
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { FINAL_STATUSES } from "./relay-status.js";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { GatewayError } from "./errors.js";
import { relay as runOneRelay, readRelay, mergeCheck } from "./relay.js";
import { ignoreStateDir } from "./interactive.js";
import { readStateFile, readStateFileKept } from "./supervise.js";

const FINAL = FINAL_STATUSES;

export function queuePath(gw) { return join(gw.stateDir, "queue.json"); }
export function readQueue(gw, { kept = false } = {}) {
  try { return kept ? readStateFileKept(queuePath(gw)) : readStateFile(queuePath(gw)); } catch { return null; }
}
function writeQueue(gw, q) {
  ignoreStateDir(gw);
  const f = queuePath(gw), tmp = `${f}.${process.pid}.tmp`;
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(tmp, JSON.stringify(q, null, 2));
  renameSync(tmp, f);
}

/**
 * Reads a task list: plain text with one task per line, or a JSON array of { goal, verify?, id?, setup? }
 * (or { tasks: [...] }).
 * A task without an id gets one from its goal, so the same file always maps to the same relays.
 */
export function loadTasks(text, { verify } = {}) {
  // A plain text file with one task per line works too (D-216, found for real: a list of goals, the way a
  // person writes one, crashed cli-baton). Blank lines and # comments are skipped.
  const raw = String(text ?? "").replace(/^\uFEFF/, "");
  let list;
  if (/^\s*[[{]/.test(raw)) {
    try { list = JSON.parse(raw); } catch (e) { throw new GatewayError(`the task file isn't valid JSON: ${e.message}`, { code: "INVALID_REQUEST", hint: 'Fix the JSON, for example [{"goal": "Add a drain() method", "verify": "npm test"}], or write one task per line as plain text.' }); }
  } else list = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!Array.isArray(list)) list = list?.tasks;
  if (!Array.isArray(list) || !list.length) throw new GatewayError("the task file holds no tasks", { code: "INVALID_REQUEST", hint: 'Write one task per line, or a JSON array such as [{"goal": "Add a drain() method", "verify": "npm test"}].' });
  const seen = new Set();
  return list.map((t, i) => {
    const goal = typeof t === "string" ? t : t.goal;
    if (!goal) throw new GatewayError(`task ${i + 1} has no goal`, { code: "INVALID_REQUEST" });
    const v = (typeof t === "object" && t.verify) || verify; // none: the relay finds it, as without a queue (D-296)
    const id = (typeof t === "object" && t.id) || `q${i + 1}-${createHash("sha256").update(goal).digest("hex").slice(0, 6)}`;
    if (seen.has(id)) throw new GatewayError(`two tasks have the id ${id}`, { code: "INVALID_REQUEST" });
    seen.add(id);
    return { id, goal, ...(v ? { verify: v } : {}), ...(t.setup ? { setup: t.setup } : {}), ...(t.check ? { check: [].concat(t.check) } : {}), ...(t.hiddenCheck ? { hiddenCheck: [].concat(t.hiddenCheck) } : {}), ...(t.protect ? { protect: [].concat(t.protect) } : {}), ...(t.on ? { on: [].concat(t.on) } : {}) };
  });
}

/**
 * @param {import("./gateway.js").Gateway} gw
 * @param {{ cwd: string, tasks: Array<{id:string, goal:string, verify:string}>, workers?: number, info?: (s:string)=>void,
 *   sleep?: (ms:number, signal?:AbortSignal)=>Promise<void>, now?: ()=>number, signal?: AbortSignal, relay?: Function }} o
 *   Other options (on, maxTurns, maxHours, maxCost, review, setup …) go to every relay.
 */
export async function runQueue(gw, o) {
  const info = o.info ?? ((s) => process.stderr.write(`${s}\n`));
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms, signal) => sleepUntil(now() + ms, signal, { now, stepMs: o.wakeCheckMs })); // D-344
  const relayFn = o.relay ?? runOneRelay;
  const workers = Math.max(1, Math.floor(o.workers ?? 2));
  const prev = readQueue(gw);
  const q = { version: 1, pid: process.pid, status: "running", startedAt: prev?.startedAt ?? now(), workers, tasks: o.tasks.map((t) => ({ status: "queued", ...t, ...(prev?.tasks?.find((p) => p.id === t.id) ?? {}), goal: t.goal, verify: t.verify })) };
  writeQueue(gw, q);
  const done = (t) => FINAL.has(t.status);
  const active = new Map();
  const say = (t, s) => info(s.split("\n").map((l) => `[${t.id}] ${l}`).join("\n"));
  info(`Queue: ${many(q.tasks.length, "task")}, ${workers} at a time. ${q.tasks.filter(done).length} already finished.`);

  const start = (t) => {
    const resume = Boolean(readRelay(gw, t.id));
    t.status = "running";
    writeQueue(gw, q);
    const p = relayFn(gw, {
      ...o.common, pausedAll: o.pausedAll, cwd: o.cwd, goal: t.goal, verify: t.verify, id: t.id, resume, worktree: true, queue: true, yieldOnWait: true,
      ...(t.setup ? { setup: t.setup } : {}), ...(t.on ? { on: t.on } : {}), ...(t.check ? { check: t.check } : {}), ...(t.hiddenCheck ? { hiddenCheck: t.hiddenCheck } : {}), ...(t.protect ? { protect: t.protect } : {}),
      out: { write() {} }, info: (s) => say(t, s), signal: o.signal, now, sleep
    }).then((r) => ({ t, r }), (e) => ({ t, e }));
    active.set(t.id, p);
  };

  while (true) {
    if (o.signal?.aborted && !active.size) { q.status = "paused"; if (o.pausedAll?.()) q.pausedAll = true; writeQueue(gw, q); info("Queue paused. Run the same command again to carry on."); return summary(q); }
    const ready = o.signal?.aborted ? [] : q.tasks.filter((t) => !done(t) && !active.has(t.id) && !(t.notBefore > now()));
    while (active.size < workers && ready.length) start(ready.shift());
    if (!active.size) {
      const waiting = q.tasks.filter((t) => !done(t) && t.notBefore);
      if (!waiting.length) break;
      const at = Math.min(...waiting.map((t) => t.notBefore));
      info(`Every waiting task needs an agent that is at its limit. Next try at ${new Date(at).toLocaleString()}.`);
      q.waitingUntil = at; writeQueue(gw, q);
      await sleep(Math.max(0, at - now()), o.signal);
      delete q.waitingUntil;
      continue;
    }
    const { t, r, e } = await Promise.race(active.values());
    active.delete(t.id);
    if (e) { t.status = "unavailable"; t.summary = e.message; say(t, `■ ${e.message}`); }
    else if (r.status === "waiting") { t.status = "waiting"; t.notBefore = r.until; }
    else if (r.status === "paused") { t.status = "paused"; }
    else { t.status = r.status; delete t.notBefore; const st = readRelay(gw, t.id); t.summary = st?.summary; t.branch = st?.branch; t.turns = st?.turns?.length; if (st?.merge) t.merge = st.merge; }
    writeQueue(gw, q);
  }

  // Which finished branches would conflict with each other if you merged them all.
  const finished = q.tasks.filter((t) => t.status === "done" && t.branch);
  q.conflicts = [];
  for (let i = 0; i < finished.length; i++) for (let j = i + 1; j < finished.length; j++) {
    const m = await mergeCheck(o.cwd, finished[j].branch, finished[i].branch, o.signal).catch(() => null);
    if (m && !m.clean) q.conflicts.push({ a: finished[i].id, b: finished[j].id, files: m.conflicts });
  }
  q.status = "done"; q.endedAt = now();
  writeQueue(gw, q);
  const s = summary(q);
  info(`\nQueue finished: ${s.done}/${s.total} done${s.failed ? `, ${s.failed} not done` : ""}.`);
  for (const t of q.tasks) info(`  ${t.status === "done" ? "✓" : "■"} ${t.id}: ${t.status}${t.branch ? ` on ${t.branch}` : ""}${t.merge && !t.merge.clean ? ` (conflicts with ${t.merge.into}: ${t.merge.conflicts.join(", ")})` : ""}`);
  for (const c of q.conflicts) info(`  ! ${c.a} and ${c.b} both change ${c.files.join(", ")}: merging both will conflict.`);
  return s;
}

function summary(q) {
  return { status: q.status, total: q.tasks.length, done: q.tasks.filter((t) => t.status === "done").length, failed: q.tasks.filter((t) => FINAL.has(t.status) && t.status !== "done").length, tasks: q.tasks.map((t) => ({ id: t.id, status: t.status, branch: t.branch ?? null })), conflicts: q.conflicts ?? [] };
}

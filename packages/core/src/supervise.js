// Keeping a relay alive while nobody watches.
//
// `relay --supervise` runs the relay in a child process and restarts it with `--resume` when that
// process ends without the relay having finished (a crash, an out-of-memory kill, a killed
// terminal tab). The relay's own state says whether it finished: anything but "running" means it
// stopped on purpose (done, stuck, a limit, Ctrl-C), and the supervisor stops with it.
//
// Every relay started on this machine is also listed in a small registry in cli-baton's shared
// state folder, so after a reboot `relay --resume-all` (which `watch` runs when it starts at login)
// finds the relays that were cut off and resumes each one, supervised.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, openSync, closeSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { FINAL_STATUSES, exitCodeFor } from "./relay-status.js";

export const SUPERVISE_DEFAULTS = { maxRestarts: 5, backoffMs: 5000, maxBackoffMs: 300000 };
// Statuses a relay stops in on purpose: anything but "running" (and paused, after Ctrl-C).
const FINAL = new Set([...FINAL_STATUSES, "paused"]);

/**
 * Runs `start(args)` (one relay process) until the relay stops on purpose.
 * @param {{ args: string[], resumeArgs: string[], readState: () => any, writeState?: (st:any) => void,
 *   start?: (args: string[]) => Promise<{code: number|null, signal: string|null}>, info?: (s:string)=>void,
 *   sleep?: (ms:number)=>Promise<void>, maxRestarts?: number, backoffMs?: number, maxBackoffMs?: number,
 *   notify?: (n:{title:string,message:string})=>void }} o
 * @returns {Promise<{ status: string, restarts: number, code: number }>}
 */
export async function supervise(o) {
  const cfg = { ...SUPERVISE_DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([k, v]) => k in SUPERVISE_DEFAULTS && v != null)) };
  const info = o.info ?? ((s) => process.stderr.write(`${s}\n`));
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const notify = o.notify ?? (() => {});
  const paused = o.paused ?? (() => false);
  let args = o.args, restarts = 0, inARow = 0;
  for (;;) {
    const before = o.readState();
    const turnsBefore = before?.turns?.length ?? 0;
    const exit = await o.start(args);
    const st = o.readState();
    if (!st) return { status: "not-started", restarts, code: exit.code ?? 1 }; // it refused to start (bad arguments …): nothing to resume
    if (FINAL.has(st.status)) return { status: st.status, restarts, code: exit.code ?? exitCodeFor(st.status) };
    // cli-baton was paused meanwhile (D-256): `cli-baton resume` starts it again.
    if (paused()) { if (o.writeState) o.writeState({ ...st, status: "paused", pausedAll: true, pid: null }); return { status: "paused", restarts, code: exitCodeFor("paused") }; }
    // Still "running" but its process is gone: it crashed. Progress since the last start resets the count.
    restarts++;
    inARow = (st.turns?.length ?? 0) > turnsBefore ? 1 : inARow + 1;
    const how = exit.signal ? `was killed (${exit.signal})` : `exited with code ${exit.code}`;
    if (inARow > cfg.maxRestarts) {
      const summary = `The relay's process ended unexpectedly ${inARow} times in a row without finishing a turn (last: it ${how}), so cli-baton stopped restarting it. Work so far is committed on ${st.branch}; \`cli-baton relay --resume\` carries on.`;
      if (o.writeState) o.writeState({ ...st, status: "stuck", summary, endedAt: Date.now(), pid: null });
      notify({ title: "cli-baton relay stopped", message: summary });
      info(`\n■ ${summary}`);
      return { status: "stuck", restarts, code: 1 };
    }
    const wait = Math.min(cfg.maxBackoffMs, cfg.backoffMs * 2 ** (inARow - 1));
    info(`\n↻ The relay's process ${how} before the relay finished. Restarting it with --resume in ${Math.round(wait / 1000)} s (restart ${restarts}).`);
    await sleep(wait);
    // A takeover works in your checkout and has no id: its branch names it, or a second open relay there would
    // leave the resume asking which one (D-297).
    args = o.resumeArgs?.[0] === "--resume" && !o.resumeArgs.includes("--id") && st.branch && !st.worktree ? [...o.resumeArgs, "--id", st.id ?? st.branch] : o.resumeArgs;
  }
}

/** Starts one relay process with the same Node and cli-baton script, sharing this terminal. */
export function startRelayProcess(script, cwd) {
  return (args) => new Promise((res) => {
    const child = spawn(process.execPath, [script, "relay", ...args], { cwd, stdio: "inherit", windowsHide: true });
    // Ctrl-C reaches the child too (same process group); the supervisor only waits for it to pause.
    const ignore = () => {};
    process.on("SIGINT", ignore);
    child.on("error", () => { process.off("SIGINT", ignore); res({ code: 1, signal: null }); });
    child.on("exit", (code, signal) => { process.off("SIGINT", ignore); res({ code, signal }); });
  });
}

/**
 * The arguments that resume a relay started with `args`: the goal, --verify and --pickup are in its
 * saved state, everything else (agents, limits, review) is passed again.
 */
export function resumeArgsFor(args) {
  const valued = new Set(["--verify", "--from", "--file"]);
  const drop = new Set(["--pickup", "--resume", "--supervise", "--check", "--hidden-check", "--protect", "--setup", "--clean-verify", "--allow-test-changes", "--no-project-checks", "--no-baseline", "--no-update-branch", "--verify-timeout"]);
  const dropValued = new Set(["--check", "--hidden-check", "--protect", "--setup", "--verify-timeout"]); // in the saved state
  const keepValued = new Set(["--id", "--queue", "--workers", "--on", "--max-turns", "--max-hours", "--max-cost", "--max-tokens", "--review-by", "--review-rounds", "--config", "--max-crashes", "--max-restarts", "--leftover"]);
  const out = ["--resume"];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valued.has(a) || dropValued.has(a)) { i++; continue; }
    if (drop.has(a)) continue;
    if (keepValued.has(a)) { out.push(a, args[i + 1]); i++; continue; }
    if (a.startsWith("--")) out.push(a); // boolean flags such as --review
    // positional words are the goal: in the saved state
  }
  return out;
}

// ── registry of relays on this machine ─────────────────────────────────────────────

const registryFile = (dir) => join(dir, "relays.json");

export function readRegistry(dir) {
  try { return JSON.parse(readFileSync(registryFile(dir), "utf8")); } catch { return { relays: {} }; }
}

/**
 * Lists a relay so it can be found after a reboot: the in-place relay of a folder, a relay in a
 * worktree ({ id }) or a queue ({ queue: task file }).
 */
export function registerRelay(dir, cwd, extra = {}) {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const reg = readRegistry(dir);
  const key = `${resolve(cwd)}${extra.id ? `#${extra.id}` : extra.queue ? "#queue" : ""}`;
  reg.relays[key] = { cwd: resolve(cwd), at: Date.now(), ...extra };
  const tmp = `${registryFile(dir)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(reg, null, 2));
  renameSync(tmp, registryFile(dir));
}

/**
 * Relays that were cut off: their state still says "running" but no process runs them. Each comes
 * with the `relay` arguments that resume it. Entries that no longer hold a relay are dropped.
 * @param {(cwd:string, entry:{id?:string, queue?:string}) => any} readStateAt
 */
/** A relay cut off longer ago than this isn't resumed by --resume-all or listed (D-216): `--resume --id` still works. */
export const STALE_CUT_OFF_MS = 3 * 86400000;

/** `paused`: also those that `cli-baton pause` stopped (D-256), however long ago; one paused with Ctrl-C stays put. */
export function interruptedRelays(dir, readStateAt, alive = pidAlive, { now = Date.now(), staleAfterMs = STALE_CUT_OFF_MS, paused = false } = {}) {
  const reg = readRegistry(dir);
  const out = [];
  let changed = false;
  for (const [key, r] of Object.entries(reg.relays)) {
    const st = existsSync(r.cwd) ? readStateAt(r.cwd, r) : null;
    // A finished relay stays registered: the registry is how the dashboard and `report` find its
    // project, and done work waits there to be merged (D-216, found for real: once a relay was done,
    // `status` dropped it, and its project vanished from the report). Only an entry whose folder or
    // state is gone is dropped.
    if (!st) { delete reg.relays[key]; changed = true; continue; }
    // A relay that finished a month ago has had its time on the dashboard: dropped, so the registry stays small.
    if ((FINAL.has(st.status) || !st.status) && Number(st.endedAt) && now - Number(st.endedAt) > 30 * 86400000) { delete reg.relays[key]; changed = true; continue; }
    const byPause = paused && st.status === "paused" && st.pausedAll && !st.dismissedAt;
    if ((FINAL.has(st.status) && !byPause) || !st.status) continue;
    // A queue task waiting for a reset is part of its queue, which resumes it.
    // One the user dismissed, or cut off days ago (found for real: a test relay from three days before in
    // a temp folder would have been resumed, spending real agent turns), stays where it is.
    const last = Math.max(Number(st.turns?.at?.(-1)?.at) || 0, Number(st.startedAt) || 0, Number(r.at) || 0);
    if (!byPause && (st.dismissedAt || (last && now - last > staleAfterMs))) continue;
    if (byPause || ["running", "waiting"].includes(st.status) && !(st.pid && alive(st.pid, st.writtenAt)) && (r.queue || st.status === "running")) {
      out.push({ cwd: r.cwd, branch: r.queue ? "queue" : st.branch, goal: r.queue ? null : (st.goal ?? st.pickedUp?.task ?? null), args: r.queue ? ["--queue", r.queue] : [...(r.id ?? st.branch ? ["--resume", "--id", r.id ?? st.branch] : ["--resume"]), ...(st.leftover?.agent ? ["--leftover", st.leftover.agent] : [])] }); // on leftover usage it asks its rules first (D-320)
    }
  }
  if (changed) { try { writeFileSync(registryFile(dir), JSON.stringify(reg, null, 2)); } catch { /* best effort */ } }
  return out;
}

/**
 * Whether a process is running. With `writtenAt` (when it last wrote its state): whether it is still the
 * same one. A number is reused once its process ends, so a live process that started after that is
 * another program (found for real, D-225 and D-231: after a restart of the computer a killed relay
 * couldn't be resumed, and `status` called it running, while an unrelated program had its number).
 * When the start time can't be read the answer is yes: refusing is safer than two relays at once. Unless
 * the process has ended meanwhile: looking takes up to a second on Windows, and a short-lived program that
 * had the number then blocked `relay --resume` as "already running" (D-280).
 */
export function pidAlive(pid, writtenAt = null, startOf = startedAt) {
  if (!pidInUse(pid)) return false;
  if (!writtenAt) return true;
  const started = startOf(pid);
  return started == null ? pidInUse(pid) : started <= writtenAt + 2000;
}
function pidInUse(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } }

// Reading it takes up to a second on Windows, and the dashboard asks every few seconds.
const starts = new Map();
function startedAt(pid) {
  const known = starts.get(pid);
  if (known && Date.now() - known.at < 60000) return known.started;
  const started = processStartedAt(pid);
  starts.set(pid, { started, at: Date.now() });
  return started;
}

/** Reads a state file, remembering when it was written (not enumerable, so it is never saved back). */
export function readStateFile(file) {
  const st = JSON.parse(readFileSync(file, "utf8"));
  if (st && typeof st === "object") Object.defineProperty(st, "writtenAt", { value: statSync(file).mtimeMs, enumerable: false, configurable: true });
  return st;
}

// A state file read again only when it changed (its time, size or file id): the open app reads every relay of
// every project at each refresh, and on a busy computer that was 30 files every 15 seconds while nothing changed.
const kept = new Map();
/** readStateFile, kept while the file stays the same; each caller gets its own copy. */
export function readStateFileKept(file) {
  const s = statSync(file), stamp = `${s.mtimeMs}|${s.size}|${s.ino}`, hit = kept.get(file);
  let st = hit?.stamp === stamp ? hit.st : null;
  if (!st) { st = readStateFile(file); if (kept.size > 4000) kept.clear(); kept.set(file, { stamp, st }); }
  if (!st || typeof st !== "object") return st;
  const copy = structuredClone(st);
  Object.defineProperty(copy, "writtenAt", { value: st.writtenAt, enumerable: false, configurable: true });
  return copy;
}

/** When a live process started (ms since 1970), or null when that can't be read. */
export function processStartedAt(pid) {
  try {
    if (process.platform === "win32") {
      // CIM, not Get-Process: it also answers for system services, which often get a freed number after a reboot.
      const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}').CreationDate.ToUniversalTime().ToString('o')`], { encoding: "utf8", windowsHide: true, timeout: 15000 });
      return Date.parse(String(r.stdout).trim()) || null;
    }
    if (process.platform === "linux") {
      // The clock may have been corrected since (a laptop or WSL waking up), which moves this time: a
      // process that looks like a relay is never judged by it.
      if (/cli-baton|relay/.test(readFileSync(`/proc/${pid}/cmdline`, "utf8"))) return null;
      const st = readFileSync(`/proc/${pid}/stat`, "utf8"), ticks = Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[19]);
      const boot = Number(/^btime (\d+)/m.exec(readFileSync("/proc/stat", "utf8"))?.[1]);
      return boot && Number.isFinite(ticks) ? boot * 1000 + ticks * 10 : null;
    }
    const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 10000, env: { ...process.env, LC_ALL: "C" } });
    return Date.parse(String(r.stdout).trim()) || null;
  } catch { return null; }
}

/** Whether the process that wrote `file` is still running. */
function writerAlive(pid, file) {
  try { return pidAlive(pid, statSync(file).mtimeMs); } catch { return false; }
}

/**
 * An exclusive lock held while a relay runs in a folder, so two relays never commit over each other.
 * A lock whose process is gone is taken over.
 */
export function takeRelayLock(stateDir, pid = process.pid, name = "relay.lock") {
  if (!stateDir) return { ok: true, release() {} };
  mkdirSync(stateDir, { recursive: true });
  const file = join(stateDir, name);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeFileSync(fd, String(pid));
      closeSync(fd);
      return { ok: true, release: () => { try { if (readFileSync(file, "utf8").trim() === String(pid)) rmSync(file, { force: true }); } catch { /* gone */ } } };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let other = 0;
      try { other = Number(readFileSync(file, "utf8").trim()); } catch { /* removed meanwhile */ }
      if (other && other !== pid && writerAlive(other, file)) return { ok: false, pid: other };
      rmSync(file, { force: true }); // stale: its process is gone
    }
  }
  return { ok: false, pid: 0 };
}

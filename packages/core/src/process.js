// Child processes for CLI adapters: whole-tree kill on timeout/abort on every OS, output caps,
// and executable discovery (PATH + PATHEXT, npm .cmd shims resolved to their Node entry point).
import { gitMemoGet, gitMemoKey, gitMemoPut } from "./git-memo.js";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, openSync, readSync, closeSync, writeFileSync, rmSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { GatewayError } from "./errors.js";

const isWin = process.platform === "win32";
const live = new Set(); // children whose tree must die if this process exits

let exitHookInstalled = false;
function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // Synchronous last resort: the host process is exiting with CLI trees still running.
  process.once("exit", () => { for (const child of live) killTreeSync(child); });
}

export function liveProcessCount() { return live.size; }

// The agents a relay runs are written down while they run (D-311). A relay killed outright (SIGKILL, a
// closed terminal, out of memory) runs no exit hook, and its agents, each in a process group of its own,
// go on editing the worktree. The next relay in that place reads the list and stops them first.
const ledgers = new Set();
const ledgerRow = new Map(); // child -> the program's name and its start, to tell it from a process that got its number later
function writeLedgers() {
  if (!ledgers.size || isWin) return;
  const rows = [...live].filter((c) => c.pid).map((c) => ({ pid: c.pid, ...ledgerRow.get(c) }));
  for (const f of ledgers) { try { writeFileSync(f, JSON.stringify(rows)); } catch { /* best effort: a full disk must not stop a turn */ } }
}
function track(child, r) { live.add(child); ledgerRow.set(child, { cmd: shortName(r.command === process.execPath && r.args[0] ? r.args[0] : r.command), at: Date.now() }); writeLedgers(); }
function untrack(child) { live.delete(child); ledgerRow.delete(child); writeLedgers(); }

/** Write down every child this process runs in `file` while it runs; `stopRecording` ends it. */
export function recordChildrenIn(file) { if (file && !isWin) { ledgers.add(file); writeLedgers(); } return () => { ledgers.delete(file); try { rmSync(file, { force: true }); } catch { /* gone */ } }; }

/**
 * Stop what a dead process wrote down in `file` and is still running: TERM its group, then KILL.
 * A number now used by another process is left alone, also when it is the same program: after a restart
 * of the computer it can be the user's own Claude Code. Returns the pids it stopped.
 */
export async function stopLeftoverChildren(file, { graceMs = 2000 } = {}) {
  if (isWin || !file || !existsSync(file)) return [];
  let rows = [];
  try { rows = JSON.parse(readFileSync(file, "utf8")); } catch { rows = []; }
  const ours = (Array.isArray(rows) ? rows : []).filter((r) => Number.isInteger(r?.pid) && r.pid > 1 && r.pid !== process.pid && groupAlive(r.pid) && runs(r.pid, r.cmd) && startedAround(r.pid, r.at));
  for (const r of ours) signalGroup(r.pid, "SIGTERM");
  const start = Date.now();
  while (ours.some((r) => groupAlive(r.pid)) && Date.now() - start < graceMs) await new Promise((ok) => setTimeout(ok, 25));
  for (const r of ours) if (groupAlive(r.pid)) signalGroup(r.pid, "SIGKILL");
  try { rmSync(file, { force: true }); } catch { /* gone */ }
  return ours.map((r) => r.pid);
}

/** Whether process `pid` still runs the program named `cmd` (its command line names it). */
function runs(pid, cmd) {
  if (!cmd) return false;
  let line = "";
  try { line = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " "); } catch {
    const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 });
    line = r.status === 0 ? r.stdout : "";
  }
  return line.includes(cmd);
}

/** Whether process `pid` started when the list says (within 30 seconds). When that can't be read: no. */
function startedAround(pid, at) {
  let t = NaN;
  try { // Linux: clock ticks (100 a second) since the computer started, after the name, which can hold spaces
    const ticks = Number(readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[19]);
    t = (Number(/^btime (\d+)/m.exec(readFileSync("/proc/stat", "utf8"))[1]) + ticks / 100) * 1000;
  } catch {
    const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5000, env: { ...process.env, LC_ALL: "C" } });
    if (r.status === 0) t = Date.parse(r.stdout.trim());
  }
  return Number.isFinite(at) && Math.abs(t - at) < 30000;
}

/**
 * Start a long-lived process (JSON-RPC servers such as `codex app-server` or `agy acp`).
 * It is tracked like every other child: its whole tree dies on stop(), on gateway close and if
 * this process exits.
 * @returns {{ child: import("node:child_process").ChildProcess, stop: () => Promise<void>, exited: Promise<number|null> }}
 */
export function startProcess({ bin, args = [], cwd, env }) {
  const r = resolveCommand(bin, args);
  let child;
  try {
    child = spawn(r.command, r.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, cwd, env: envIn(cwd, env), detached: !isWin });
  } catch (e) {
    throw new GatewayError(`${shortName(bin)} could not start: ${e.message}`, { code: "CLI_NOT_FOUND" });
  }
  installExitHook();
  track(child, r);
  const exited = new Promise((res) => child.once("close", (code) => { untrack(child); res(code); }));
  child.once("error", () => untrack(child));
  let stopping = null;
  const stop = () => (stopping ??= (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : killTree(child)).then(() => exited).then(() => {}));
  return { child, stop, exited };
}

// A ".js"/".mjs"/".cjs" entry point runs through this Node; native executables run directly.
// Windows .cmd/.bat wrappers are resolved to their Node entry point when they are npm shims,
// and refused otherwise (running them needs a shell, which would re-parse arguments).
export function resolveCommand(bin, args = []) {
  if (/\.(c|m)?js$/i.test(bin)) return { command: process.execPath, args: [bin, ...args] };
  if (isWin && /\.(cmd|bat)$/i.test(bin)) {
    const entry = npmShimTarget(bin);
    if (entry) return /\.exe$/i.test(entry) ? { command: entry, args } : { command: process.execPath, args: [entry, ...args] };
    throw new GatewayError(`${shortName(bin)} is a .cmd/.bat wrapper that is not an npm shim; point the *_BIN variable at the real executable or .js entry point`, { code: "CLI_NOT_FOUND" });
  }
  return { command: bin, args };
}

// npm's cmd-shim: `"%dp0%\node_modules\@openai\codex\bin\codex.js" %*` (older: `"%~dp0\..."`).
// A package whose bin is a native program gets a shim around an .exe: Claude Code's npm package
// now has `"bin": "bin/claude.exe"`, so cli-baton refused the very `claude` that ran fine (found
// for real on a fresh Windows machine, D-166). A one-line wrapper that only runs an absolute .exe
// (`"C:\Users\me\.local\bin\claude.exe" %*`) is followed the same way.
export function npmShimTarget(cmdPath) {
  let text;
  try { text = readFileSync(cmdPath, "utf8"); } catch { return null; }
  // Every quoted %dp0% target, without the node.exe npm's shim checks for first
  // (`IF EXIST "%dp0%\node.exe"`): a .js entry first, then a native .exe.
  const targets = [...text.matchAll(/"%~?dp0%?\\?([^"%]+?\.(?:(?:c|m)?js|exe))"/gi)].map((m) => m[1]).filter((t) => !/(?:^|[\\/])node\.exe$/i.test(t));
  if (targets.length) {
    const ordered = [...targets.filter((t) => !/\.exe$/i.test(t)), ...targets.filter((t) => /\.exe$/i.test(t))];
    for (const t of ordered) { const p = resolve(dirname(cmdPath), t); if (existsSync(p)) return p; }
    return null;
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^@?(?:echo off|setlocal|endlocal)$/i.test(l));
  const abs = lines.length === 1 && /^@?"([A-Za-z]:\\[^"%]+?\.exe)"\s+%\*$/i.exec(lines[0]);
  return abs && existsSync(abs[1]) ? abs[1] : null;
}

// PATH search honoring PATHEXT on Windows. Returns an absolute path or null.
export function findExecutable(name, env = process.env) {
  if (!name) return null;
  if (isAbsolute(name) || /[\\/]/.test(name)) return existsSync(name) ? resolve(name) : null;
  const pathVar = env.PATH ?? env.Path ?? env.path ?? "";
  const exts = isWin ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase()) : [""];
  // Prefer real executables over wrappers on Windows.
  if (isWin) exts.sort((a, b) => rank(a) - rank(b));
  for (const dir of pathVar.split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = join(dir, isWin && name.toLowerCase().endsWith(ext) ? name : name + ext);
      try { if (statSync(p).isFile()) return p; } catch { /* keep looking */ }
    }
  }
  return null;
}
const rank = (ext) => ({ ".exe": 0, ".com": 1, ".cmd": 2, ".bat": 3 })[ext] ?? 4;

/**
 * Windows: a program that is a "#!" script on PATH (no .exe/.cmd of that name), which cmd.exe can't
 * run but Git's sh can (D-215, found for real: a user's `make` was ~/bin/make, "#!/bin/sh" calling
 * mingw32-make, so cli-baton reported `make lint` as not installed). Returns the sh to run the
 * command with, or null.
 */
export function shellForScript(name, env = process.env) {
  if (!isWin || !name || /[\\/]/.test(name) || findExecutable(name, env)) return null;
  const pathVar = env.PATH ?? env.Path ?? env.path ?? "";
  const script = pathVar.split(delimiter).filter(Boolean).map((d) => join(d, name)).find((p) => {
    try { if (!statSync(p).isFile()) return false; const fd = openSync(p, "r"); try { const b = Buffer.alloc(2); readSync(fd, b, 0, 2, 0); return b.toString() === "#!"; } finally { closeSync(fd); } } catch { return false; }
  });
  if (!script) return null;
  const git = findExecutable("git", env);
  const near = git ? [join(dirname(git), "..", "usr", "bin", "sh.exe"), join(dirname(git), "..", "bin", "sh.exe"), join(dirname(git), "sh.exe")] : [];
  return findExecutable("sh", env) ?? near.find((p) => existsSync(p)) ?? null;
}

// Resolve a CLI: explicit env override, extra well-known locations, then PATH.
/** `fallback`: called for another place to look when it is nowhere else. */
export function findCli(name, { env = process.env, envVar, candidates = [], fallback } = {}) {
  // An override counts only when it names something that exists (D-216, found for real: an OPENCODE_BIN
  // naming no file showed as installed in doctor). A bare name is looked up on PATH.
  if (envVar && env[envVar]) { const v = env[envVar]; return /[\\/]/.test(v) ? (existsSync(v) ? v : null) : findExecutable(v, env); }
  for (const c of candidates.filter(Boolean)) if (existsSync(c)) return c;
  return findExecutable(name, env) ?? fallback?.() ?? null;
}

/**
 * Run a process to completion. Kills the whole tree on timeout, abort or output overflow, and
 * settles only after the tree is gone.
 * @returns {Promise<{code:number|null, signal:string|null, stdout:string, stderr:string}>}
 */
/**
 * The environment for a program started in `cwd`. A shell exports PWD, and it still names the folder
 * the shell is in: OpenCode works in PWD when it is set, so it would read and edit that folder instead (D-228).
 */
export function envIn(cwd, env = process.env) {
  const e = env ?? process.env;
  return cwd && e.PWD != null ? { ...e, PWD: resolve(cwd) } : e;
}

export function runProcess(o) {
  const key = o.signal?.aborted ? null : gitMemoKey(o); // what two commits hold never changes (D-308)
  if (!key) return runNow(o);
  const have = gitMemoGet(key);
  if (have) return Promise.resolve(have);
  return runNow(o).then((r) => { gitMemoPut(key, gitMemoKey(o), r); return r; });
}

function runNow({ bin, args = [], stdin = "", timeoutMs, cwd, env, signal, maxOutputBytes = 8 * 1024 * 1024, onStdout, onStderr, graceMs = 1500, verbatim = false }) {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) { reject(abortReason(signal)); return; }
    let r, child;
    try {
      r = resolveCommand(bin, args);
      // verbatim (Windows): arguments go to the program exactly as given, unquoted by Node. Used to
      // hand cmd.exe a whole command line the user wrote.
      child = spawn(r.command, r.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, cwd, env: envIn(cwd, env), detached: !isWin, windowsVerbatimArguments: verbatim });
    } catch (e) {
      reject(e instanceof GatewayError ? e : new GatewayError(`${shortName(bin)} could not start: ${e.message}`, { code: "CLI_NOT_FOUND" }));
      return;
    }
    installExitHook();
    track(child, r);
    let stdout = "", stderr = "", settled = false, stopReason = null, bytes = 0;
    let killing = Promise.resolve();
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      untrack(child);
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error); else resolvePromise(result);
    };
    const stop = (reason) => {
      if (settled || stopReason) return;
      stopReason = reason;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      killing = killTree(child, { graceMs });
    };
    const onAbort = () => stop(abortReason(signal));
    const timer = timeoutMs ? setTimeout(() => stop(new GatewayError(`${shortName(bin)} timed out after ${timeoutMs} ms`, { code: "TIMEOUT" })), timeoutMs) : null;
    signal?.addEventListener("abort", onAbort, { once: true });
    for (const [stream, name] of [[child.stdout, "stdout"], [child.stderr, "stderr"]]) {
      stream.setEncoding("utf8");
      stream.on("data", (c) => {
        if (stopReason) return;
        bytes += Buffer.byteLength(c);
        if (bytes > maxOutputBytes) { stop(new GatewayError(`${shortName(bin)} printed more than ${maxOutputBytes} bytes`, { code: "OUTPUT_TOO_LARGE" })); return; }
        if (name === "stdout") stdout += c; else stderr += c;
        // Either reader may end the program: by returning why, or later with `stop(why)` when it falls silent.
        const why = (name === "stdout" ? onStdout : onStderr)?.(c, stop);
        if (why instanceof Error) stop(why);
      });
    }
    child.stdin.on("error", () => {});
    child.on("error", (e) => {
      const missing = e.code === "ENOENT";
      finish(new GatewayError(`${shortName(bin)} could not start (${e.code ?? e.message})${missing ? "; is it installed?" : ""}`, { code: missing ? "CLI_NOT_FOUND" : "BACKEND_UNAVAILABLE", ...(missing && bin === "git" ? { hint: "cli-baton saves every step with git, also in a folder that has none. Install it from https://git-scm.com, open a new terminal and try again." } : {}) }));
    });
    child.on("close", async (code, sig) => {
      // POSIX: the direct child may exit while its group lives on; make sure the group is gone.
      if (!stopReason && !isWin) killGroupQuietly(child.pid);
      await killing;
      finish(stopReason, { code, signal: sig, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

function abortReason(signal) {
  const r = signal.reason;
  if (r instanceof GatewayError) return r;
  return new GatewayError("cancelled by the caller", { code: "CANCELLED", cause: r });
}

// Kill a child and all its descendants. Resolves once the kill has been delivered/confirmed.
export function killTree(child, { graceMs = 1500 } = {}) {
  if (!child?.pid) return Promise.resolve();
  if (isWin) {
    return new Promise((done) => {
      let finished = false;
      const end = (code) => {
        if (finished) return;
        finished = true;
        clearTimeout(t);
        if (code !== 0) { try { child.kill("SIGKILL"); } catch { /* already gone */ } }
        done();
      };
      let killer;
      const t = setTimeout(() => { try { killer?.kill(); } catch { /* ignore */ } end(-1); }, 5000);
      try {
        killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        killer.on("error", () => end(-1));
        killer.on("close", end);
      } catch { end(-1); }
    });
  }
  // POSIX: the child leads its own process group (spawned detached). TERM the group, then KILL.
  return new Promise((done) => {
    signalGroup(child.pid, "SIGTERM");
    const start = Date.now();
    const poll = setInterval(() => {
      if (!groupAlive(child.pid)) { clearInterval(poll); done(); return; }
      if (Date.now() - start >= graceMs) { signalGroup(child.pid, "SIGKILL"); clearInterval(poll); setTimeout(done, 50); }
    }, 25);
  });
}

function killTreeSync(child) {
  if (!child?.pid) return;
  if (isWin) { try { spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 }); } catch { /* ignore */ } return; }
  signalGroup(child.pid, "SIGKILL");
}

function killGroupQuietly(pid) { if (groupAlive(pid)) signalGroup(pid, "SIGKILL"); }
function signalGroup(pid, sig) { try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } } }
function groupAlive(pid) { try { process.kill(-pid, 0); return true; } catch (e) { return e.code === "EPERM"; } }

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function shortName(bin) { return String(bin).split(/[\\/]/).pop(); }

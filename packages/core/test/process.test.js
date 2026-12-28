import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { runProcess, envIn, pidAlive, liveProcessCount, findExecutable, resolveCommand, npmShimTarget } from "../src/process.js";
import { GatewayError } from "../src/errors.js";

const fake = (n) => new URL(`./fakes/${n}`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const waitFor = async (fn, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return fn(); };

test("stdin in, stdout/stderr/code out", async () => {
  const r = await runProcess({ bin: fake("noisy.mjs"), args: ["echo", "3"], stdin: "hello" });
  assert.deepEqual([r.code, r.stdout, r.stderr], [3, "echo:hello", "warn"]);
});

test("a program started in a folder is told that folder: a shell's stale PWD doesn't come along (D-228)", async () => {
  // OpenCode works in PWD when it is set. Launched for a project from a shell elsewhere, it read the shell's folder.
  const dir = mkdtempSync(join(tmpdir(), "clig-pwd-"));
  const say = ["-e", "process.stdout.write(String(process.env.PWD))"];
  assert.equal((await runProcess({ bin: process.execPath, args: say, cwd: dir, env: { ...process.env, PWD: tmpdir() } })).stdout, dir);
  const env = { ...process.env }; delete env.PWD;
  assert.equal(envIn(dir, env), env, "no PWD: nothing to correct");
  assert.equal(envIn(undefined, { PWD: "/x" }).PWD, "/x");
});

for (const how of ["timeout", "abort"]) {
  test(`${how} kills the whole process tree (grandchild ignores SIGTERM)`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "clig-"));
    const pidFile = join(dir, "pids.json");
    const ac = new AbortController();
    const p = runProcess({ bin: fake("tree.mjs"), args: [pidFile], timeoutMs: how === "timeout" ? 1500 : undefined, signal: ac.signal, graceMs: 300 });
    assert.ok(await waitFor(() => existsSync(pidFile)), "tree started");
    const { parent, child } = JSON.parse(readFileSync(pidFile, "utf8"));
    assert.ok(pidAlive(parent) && pidAlive(child));
    if (how === "abort") ac.abort();
    const err = await p.then(() => null, (e) => e);
    assert.ok(err instanceof GatewayError);
    assert.equal(err.code, how === "timeout" ? "TIMEOUT" : "CANCELLED");
    assert.ok(await waitFor(() => !pidAlive(parent) && !pidAlive(child), 6000), "no orphans");
    assert.equal(liveProcessCount(), 0);
  });
}

test("output cap stops a flooding process", async () => {
  const err = await runProcess({ bin: fake("noisy.mjs"), args: ["flood"], maxOutputBytes: 64 * 1024 }).then(() => null, (e) => e);
  assert.equal(err?.code, "OUTPUT_TOO_LARGE");
});

test("missing executable is CLI_NOT_FOUND", async () => {
  const err = await runProcess({ bin: join(tmpdir(), "definitely-not-here-xyz") }).then(() => null, (e) => e);
  assert.equal(err?.code, "CLI_NOT_FOUND");
});

test("already-aborted signal rejects without spawning", async () => {
  const ac = new AbortController(); ac.abort();
  const err = await runProcess({ bin: fake("noisy.mjs"), signal: ac.signal }).then(() => null, (e) => e);
  assert.equal(err?.code, "CANCELLED");
});

test("PATH search and npm .cmd shim resolution", () => {
  const dir = mkdtempSync(join(tmpdir(), "clig-path-"));
  const isWin = process.platform === "win32";
  const exe = join(dir, isWin ? "mycli.exe" : "mycli");
  writeFileSync(exe, "", { mode: 0o755 });
  assert.equal(findExecutable("mycli", { PATH: dir, PATHEXT: ".EXE;.CMD" }), exe);
  assert.equal(findExecutable("nope", { PATH: dir }), null);
  mkdirSync(join(dir, "node_modules", "pkg", "bin"), { recursive: true });
  const entry = join(dir, "node_modules", "pkg", "bin", "cli.js");
  writeFileSync(entry, "");
  const shim = join(dir, "pkg.cmd");
  writeFileSync(shim, '@SETLOCAL\r\n@SET dp0=%~dp0\r\n"%_prog%"  "%dp0%\\node_modules\\pkg\\bin\\cli.js" %*\r\n');
  if (isWin) {
    assert.equal(npmShimTarget(shim), entry);
    assert.deepEqual(resolveCommand(shim, ["a"]).args, [entry, "a"]);
    writeFileSync(join(dir, "other.cmd"), "@echo hi");
    assert.throws(() => resolveCommand(join(dir, "other.cmd")), (e) => e.code === "CLI_NOT_FOUND");
  }
  assert.equal(resolveCommand("x.mjs", ["a"]).command, process.execPath);
});

test("a .cmd wrapper around a native .exe runs that .exe: npm's shim for Claude Code's bin/claude.exe, and a one-line absolute wrapper (D-166)", { skip: process.platform !== "win32" && ".cmd wrappers are Windows only" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "clig-exe-"));
  mkdirSync(join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin"), { recursive: true });
  const exe = join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
  writeFileSync(exe, "");
  // npm's cmd-shim for a package whose bin is an .exe, as written on a fresh Windows machine.
  const shim = join(dir, "claude.cmd");
  writeFileSync(shim, '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
  assert.equal(npmShimTarget(shim), exe);
  assert.deepEqual(resolveCommand(shim, ["--version"]), { command: exe, args: ["--version"] });
  // A one-line wrapper that runs an absolute .exe (a native install's claude.cmd).
  const wrapper = join(dir, "wrapper.cmd");
  writeFileSync(wrapper, `@ECHO off\r\n"${exe}" %*\r\n`);
  assert.deepEqual(resolveCommand(wrapper, ["-p"]), { command: exe, args: ["-p"] });
  // npm's full cmd-shim, which first looks for a node.exe beside it (seen for real: matching that
  // node.exe instead of the entry made cli-baton lose Codex on a fresh Windows machine).
  mkdirSync(join(dir, "node_modules", "@openai", "codex", "bin"), { recursive: true });
  const codexEntry = join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
  writeFileSync(codexEntry, "");
  const full = (target) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`;
  writeFileSync(join(dir, "codex.cmd"), full("node_modules\\@openai\\codex\\bin\\codex.js"));
  assert.deepEqual(resolveCommand(join(dir, "codex.cmd"), ["--version"]), { command: process.execPath, args: [codexEntry, "--version"] });
  writeFileSync(join(dir, "claude2.cmd"), full("node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"));
  assert.deepEqual(resolveCommand(join(dir, "claude2.cmd"), ["-p"]), { command: exe, args: ["-p"] });
  // Anything more than that still needs a shell, and is still refused.
  writeFileSync(join(dir, "busy.cmd"), `@ECHO off\r\nset X=1\r\n"${exe}" %*\r\n`);
  assert.throws(() => resolveCommand(join(dir, "busy.cmd")), (e) => e.code === "CLI_NOT_FOUND");
});

test("stopLeftoverChildren stops what a dead relay wrote down, and leaves a number another program now uses alone (D-311)", { skip: process.platform === "win32" && "POSIX process groups" }, async () => {
  const { recordChildrenIn, stopLeftoverChildren, runProcess: run } = await import("../src/process.js");
  const dir = mkdtempSync(join(tmpdir(), "ledger-")), file = join(dir, "relay.agents.json");
  const stop = recordChildrenIn(file);
  const pending = run({ bin: process.execPath, args: ["-e", "setTimeout(() => {}, 30000)"], timeoutMs: 60000 }).catch(() => {});
  for (let i = 0; i < 100 && !(existsSync(file) && JSON.parse(readFileSync(file, "utf8")).length); i++) await new Promise((r) => setTimeout(r, 20));
  const rows = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(rows.length, 1, "the running child is written down");
  const saved = readFileSync(file, "utf8");
  stop(); // as if this process were gone: only the file is left
  writeFileSync(file, saved);
  // A row whose program name doesn't match is someone else's process now: left alone.
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });
  writeFileSync(file, JSON.stringify([...rows, { ...rows[0], pid: other.pid, cmd: "not-the-agent" }]));
  const stopped = await stopLeftoverChildren(file, { graceMs: 1000 });
  assert.deepEqual(stopped, [rows[0].pid]);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  assert.ok(alive(other.pid), "another program with a written-down number is not touched");
  assert.ok(!existsSync(file), "the list is gone once read");
  // The same program with the same number, but started at another time (a list from before the computer
  // restarted): the user's own Claude Code, say. Left alone too, and so is a row without a time.
  writeFileSync(file, JSON.stringify([{ ...rows[0], pid: other.pid, at: Date.now() - 3600000 }]));
  assert.deepEqual(await stopLeftoverChildren(file, { graceMs: 1000 }), []);
  writeFileSync(file, JSON.stringify([{ pid: other.pid, cmd: rows[0].cmd }]));
  assert.deepEqual(await stopLeftoverChildren(file, { graceMs: 1000 }), []);
  assert.ok(alive(other.pid), "a process started at another time is not touched");
  other.kill("SIGKILL");
  await pending;
});

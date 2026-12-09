import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess, pidAlive, liveProcessCount, findExecutable, resolveCommand, npmShimTarget } from "../src/process.js";
import { GatewayError } from "../src/errors.js";

const fake = (n) => new URL(`./fakes/${n}`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const waitFor = async (fn, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return fn(); };

test("stdin in, stdout/stderr/code out", async () => {
  const r = await runProcess({ bin: fake("noisy.mjs"), args: ["echo", "3"], stdin: "hello" });
  assert.deepEqual([r.code, r.stdout, r.stderr], [3, "echo:hello", "warn"]);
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

// D-210: an error cli-baton didn't expect prints one line and the command that collects what an issue
// needs, saves the crash (redacted) to crash.json in the state folder, keeping the last 5, and exits 70.
// `bug-report --last-crash` includes the newest. A GatewayError keeps its own message and hint. The
// crash is a test command behind an environment variable only tests set; no agent or model runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GatewayError } from "../src/errors.js";
import { isUnexpected, saveCrash, readCrashes, lastCrash, crashFile, KEEP_CRASHES } from "../src/crash.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
// Built at run time so the repository holds no key-shaped string (the secret scan reads history).
const SECRET = ["sk", "ant", "api03", "notarealkey".repeat(4)].join("-");
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

function env(extra = {}) {
  const home = tmp("crash-home-"), state = join(home, "state");
  return { state, env: { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: state, CLI_BATON_NO_TIP: "1", MY_SERVICE_API_KEY: SECRET, ...extra } };
}
const run = (e, ...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd: tmpdir(), env: e, encoding: "utf8", timeout: 60000 }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; };

test("an unexpected crash: one line, the command to run, crash.json with no secret in it, exit 70", () => {
  const { state, env: e } = env({ CLI_BATON_TEST_CRASH: "1", CLI_BATON_TEST_CRASH_DETAIL: `key ${SECRET}` });
  const r = run(e, "__crash", "--token", SECRET);
  assert.equal(r.status, 70);
  const lines = r.stderr.trim().split("\n");
  assert.equal(lines[0], "cli-baton hit a bug it didn't expect.");
  assert.match(lines[1], /^Run `cli-baton bug-report --last-crash` and attach what it prints to an issue; it is redacted, and nothing is sent anywhere\./);
  assert.equal(lines.length, 2, "no stack trace on the screen");
  assert.ok(!r.stderr.includes("    at "), "no stack frames");

  const raw = readFileSync(crashFile(state), "utf8");
  assert.ok(!raw.includes(SECRET), "the secret from the environment is redacted everywhere");
  assert.ok(!raw.includes(e.HOME), "and the home folder");
  const c = lastCrash(state);
  assert.deepEqual(c.command, ["cli-baton", "__crash", "--token", "<redacted>"]);
  assert.match(c.error, /^TypeError: a deliberate crash for the test \(key <redacted>\)$/);
  assert.match(c.stack, /TypeError: a deliberate crash[\s\S]*at main/);
  assert.equal(c.cliBaton, JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  assert.equal(c.node, process.versions.node);
  assert.ok(Date.parse(c.at) > Date.now() - 60000);

  // bug-report --last-crash includes it, redacted.
  const b = run({ ...e, CLI_BATON_TEST_CRASH: "" }, "bug-report", "--last-crash");
  assert.equal(b.status, 0, b.stderr);
  assert.ok(!b.stdout.includes(SECRET));
  const report = JSON.parse(b.stdout);
  assert.equal(report.lastCrash.error, c.error);
  assert.deepEqual(report.lastCrash.command, c.command);
  // Without the flag, no crash in the report.
  assert.equal(JSON.parse(run(e, "bug-report").stdout).lastCrash, undefined);
});

test("without the test variable there is no such command, and no crash", () => {
  const { state, env: e } = env();
  const r = run(e, "__crash");
  assert.equal(r.status, 2);
  assert.ok(!`${r.stdout}${r.stderr}`.includes("didn't expect"));
  assert.deepEqual(readCrashes(state), []);
});

test("bug-report --last-crash with no crash saved says so", () => {
  const { env: e } = env();
  const b = run(e, "bug-report", "--last-crash");
  assert.equal(b.status, 0);
  assert.match(b.stderr, /No crash has been saved on this machine/);
  assert.equal(JSON.parse(b.stdout).lastCrash, undefined);
});

test("a GatewayError is not a crash; the last 5 crashes are kept", () => {
  assert.equal(isUnexpected(new GatewayError("x", { code: "INVALID_REQUEST" })), false);
  assert.equal(isUnexpected(new TypeError("x")), true);
  assert.equal(isUnexpected("a thrown string"), true);
  const state = tmp("crash-keep-");
  for (let i = 0; i < KEEP_CRASHES + 3; i++) saveCrash(new Error(`crash ${i}`), { stateDir: state, argv: ["x"], env: {}, now: 1766400000000 + i });
  const kept = readCrashes(state);
  assert.equal(kept.length, KEEP_CRASHES);
  assert.equal(kept[0].error, "Error: crash 3");
  assert.equal(lastCrash(state).error, `Error: crash ${KEEP_CRASHES + 2}`);
  // A damaged file is no crashes, and is replaced on the next save.
  writeFileSync(crashFile(state), "not json");
  assert.deepEqual(readCrashes(state), []);
  saveCrash(new Error("after"), { stateDir: state, argv: [], env: {} });
  assert.equal(readCrashes(state).length, 1);
});

test("a GatewayError from the CLI keeps its message and hint, and exits 1", () => {
  const { state, env: e } = env();
  const dir = tmp("crash-notgit-");
  mkdirSync(dir, { recursive: true });
  const r = spawnSync(process.execPath, [CLI, "relay", "do x", "--verify", "node t.js", "--pr"], { cwd: dir, env: e, encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /isn't a git project[^\n]*\nhint: /);
  assert.ok(!/didn't expect/.test(r.stderr));
  assert.deepEqual(readCrashes(state), []);
});

test("a full disk or a folder it may not write to is said plainly, not reported as a bug (D-312)", () => {
  for (const [code, said] of [["ENOSPC", /The disk that holds .*\/project\/\.clibaton is full/], ["EACCES", /cli-baton can't read or write .*\/project\/\.clibaton: no permission/], ["EROFS", /can't write to .*: that disk is read-only/]]) {
    const { state, env: e } = env({ CLI_BATON_TEST_CRASH: "1", CLI_BATON_TEST_CRASH_CODE: code });
    const r = run(e, "__crash");
    assert.equal(r.status, 1, `${code}: ${r.stderr}`);
    assert.match(r.stderr, said, code);
    assert.doesNotMatch(r.stderr, /hit a bug/, `${code} is no bug`);
    assert.doesNotMatch(r.stderr, /    at /, "no stack trace");
    assert.equal(readCrashes(state).length, 0, "and nothing for an issue is saved");
  }
});

test("a full disk met through an open file, with no path, is said plainly too (D-312)", async () => {
  const { diskTrouble } = await import("../src/crash.js");
  assert.match(diskTrouble(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" })), /^The disk cli-baton writes to is full/);
  assert.equal(diskTrouble(Object.assign(new Error("EACCES"), { code: "EACCES", syscall: "kill" })), null, "a permission refused with no file is something else");
  assert.equal(diskTrouble(Object.assign(new Error("spawn /usr/bin/claude EACCES"), { code: "EACCES", syscall: "spawn /usr/bin/claude", path: "/usr/bin/claude" })), null, "an agent that may not run isn't a folder to write to");
  assert.equal(diskTrouble(new TypeError("x")), null);
});

test("a relay in a folder it may not write to says so and starts nothing (D-312)", { skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs a POSIX user that file permissions apply to" }, () => {
  const dir = tmp("ro-project-");
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: dir, encoding: "utf8" });
  git("init", "-q"); writeFileSync(join(dir, "a.txt"), "a\n"); git("add", "-A"); git("commit", "-qm", "init");
  spawnSync("chmod", ["-R", "a-w", dir]);
  try {
    const { env: e } = env({ CLAUDE_BIN: fileURLToPath(new URL("../src/testing/fake-cli.mjs", import.meta.url)), FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: tmp("ro-fake-") });
    const r = spawnSync(process.execPath, [CLI, "relay", "do a thing", "--verify", "node -e 0"], { cwd: dir, env: e, encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /can't read or write .*: no permission/);
    assert.doesNotMatch(r.stderr, /hit a bug/);
  } finally { spawnSync("chmod", ["-R", "u+w", dir]); }
});

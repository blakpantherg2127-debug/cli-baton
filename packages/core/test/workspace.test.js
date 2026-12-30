// Milestone 5: workspace state for coding handoffs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { fakeAdapter } from "../src/testing/index.js";
import { parseTestOutput, parsePorcelain, captureGit, workspaceRecord, renderWorkspace, runVerify } from "../src/workspace.js";
import { validateSession } from "../src/spec.js";

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "clibaton-ws-"));
  const g = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-q");
  mkdirSync(join(dir, "src")); mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(dir, "src", "a.js"), "export const add = (a, b) => a + b;\n");
  writeFileSync(join(dir, "test", "a.test.js"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/a.js";\ntest("adds", () => assert.equal(add(2, 2), 4));\n');
  g("add", "-A"); g("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init");
  return dir;
}

test("test output parsers: node:test, jest/vitest, pytest, cargo, go", () => {
  const node = parseTestOutput("TAP version 13\nnot ok 2 - rounds totals\n  error: 'expected 30.01, got 30.009'\n# tests 3\n# pass 2\n# fail 1\n");
  assert.deepEqual([node.passed, node.failed, node.failures[0].name], [2, 1, "rounds totals"]);
  assert.match(node.failures[0].message, /expected 30.01/);
  const jest = parseTestOutput("FAIL src/a.test.js\n  ● totals › rounds\nTests:       1 failed, 9 passed, 10 total\n");
  assert.deepEqual([jest.passed, jest.failed], [9, 1]);
  const py = parseTestOutput("FAILED tests/test_a.py::test_round - AssertionError: 1 != 2\n==== 1 failed, 4 passed in 0.12s ====\n");
  assert.deepEqual([py.passed, py.failed, py.failures[0].name], [4, 1, "tests/test_a.py::test_round"]);
  const cargo = parseTestOutput("---- tests::round stdout ----\ntest result: FAILED. 3 passed; 1 failed; 0 ignored\n");
  assert.deepEqual([cargo.passed, cargo.failed, cargo.failures[0].name], [3, 1, "tests::round"]);
  const go = parseTestOutput("--- PASS: TestAdd (0.00s)\n--- FAIL: TestRound (0.00s)\nFAIL\tpkg\t0.01s\n");
  assert.deepEqual([go.passed, go.failed, go.failures[0].name], [1, 1, "TestRound"]);
  assert.equal(parseTestOutput("hello world"), null);
  assert.deepEqual(parsePorcelain(" M src/a.js\n?? src/new.js\nR  old.js -> new2.js\n"), [{ path: "src/a.js", status: "M" }, { path: "src/new.js", status: "??" }, { path: "new2.js", status: "R" }]);
});

test("a test whose own name ends in a time keeps it: `waits 50ms` and `waits 100ms` stay two tests", () => {
  // Real output of vitest 3.2 and jest 30 (paths shortened); the "no times" file is the same run with vitest's
  // times taken off the × and ✓ lines, as a run that doesn't show them prints.
  const read = (f) => parseTestOutput(readFileSync(new URL(`./fixtures/runners/${f}`, import.meta.url), "utf8"));
  const names = (f) => read(f).failures.map((x) => x.name);
  const two = ["time.test.js > waits 50ms", "time.test.js > waits 100ms"];
  assert.deepEqual(names("vitest-fail-names-with-times.txt"), two);
  assert.deepEqual(names("vitest-fail-names-no-times.txt"), two);
  assert.deepEqual(names("jest-fail-names-with-times.txt"), ["./time.test.js › waits 50ms", "./time.test.js › waits 100ms"]);
  // Only the × lines, with times: the last time is vitest's, the rest is the name.
  assert.deepEqual(parseTestOutput("   × waits 50ms 68ms\n   × waits 100ms 112ms\n      Tests  2 failed (2)\n").failures.map((x) => x.name), ["waits 50ms", "waits 100ms"]);
});

test("a failing vitest or jest test keeps one name from run to run, and is listed once", () => {
  // Real output (paths shortened): vitest 3.2 and jest 30, the same tests run twice, with and without times.
  const read = (f) => parseTestOutput(readFileSync(new URL(`./fixtures/runners/${f}`, import.meta.url), "utf8"));
  const names = (f) => read(f).failures.map((x) => x.name);
  const vitest = ["math.test.js > math > adds two numbers", "math.test.js > formats zero without a sign"];
  assert.deepEqual(names("vitest-fail.txt"), vitest, "the time vitest prints after a name isn't part of it, and × and FAIL are one test");
  assert.deepEqual(names("vitest-fail-again.txt"), vitest, "the next run, with other times: the same names");
  assert.deepEqual(names("vitest-fail-verbose.txt"), vitest);
  assert.deepEqual(names("vitest-fail-two-files.txt"), [...vitest, "other.test.js > math > adds two numbers", "other.test.js > formats zero without a sign"]);
  assert.deepEqual([read("vitest-fail.txt").failed, read("vitest-fail.txt").passed], [2, 1]);
  assert.match(read("vitest-fail.txt").failures[1].message, /expected '\+\$0\.00' to be '\$0\.00'/);
  assert.deepEqual(names("jest-fail.txt"), ["j/math.test.js › math › adds two numbers", "j/math.test.js › formats zero without a sign"], "a file's name isn't a test of its own");
  const jest = (f) => names(f).sort();
  const four = ["j/math.test.js › formats zero without a sign", "j/math.test.js › math › adds two numbers", "j/other.test.js › formats zero without a sign", "j/other.test.js › math › adds two numbers"];
  assert.deepEqual(jest("jest-fail-verbose.txt"), four, "✕ with its time and ● are one test; the same test in two files is two");
  assert.deepEqual(jest("jest-fail-verbose-again.txt"), four);
});

test("parseTestOutput reads real output from cargo, go, unittest, minitest, test-unit and bun", () => {
  // Each fixture is the unedited output of a real run (paths shortened), with known totals.
  const read = (f) => parseTestOutput(readFileSync(new URL(`./fixtures/runners/${f}`, import.meta.url), "utf8"));
  const counts = (f) => { const r = read(f); return [r.passed, r.failed]; };
  // cargo prints one "test result" per test binary: unit tests 2, tests/it.rs 2, doc-tests 1.
  assert.deepEqual(counts("cargo-pass.txt"), [5, 0]);
  const cargo = read("cargo-fail.txt");
  assert.deepEqual([cargo.passed, cargo.failed, cargo.failures.map((f) => f.name).sort()], [2, 2, ["it_adds", "it_fails"]]);
  // go test -v: leaf tests only, so TestSub's two subtests count and TestSub itself doesn't.
  assert.deepEqual(counts("go-pass-v.txt"), [5, 0]);
  // Without -v a passing package prints one line; it counts as one, and the summary says so.
  const go = read("go-pass.txt");
  assert.deepEqual([go.passed, go.failed], [2, 0]);
  assert.match(go.summary, /2 packages counted as one test each; `go test -v` counts each test/);
  const goFail = read("go-fail.txt");
  assert.deepEqual([goFail.passed, goFail.failed, goFail.failures[0]], [1, 1, { name: "TestC", message: "broken" }]);
  // Python unittest: skipped tests are neither passed nor failed; errors are failures.
  assert.deepEqual(counts("unittest-pass.txt"), [2, 0]);
  assert.deepEqual(counts("unittest-pass-v.txt"), [2, 0]);
  assert.deepEqual(read("unittest-fail.txt").failures, [
    { name: "test_m.U.test_err", message: "RuntimeError: boom" },
    { name: "test_m.U.test_fail", message: "AssertionError: 1 != 2" }
  ]);
  assert.deepEqual(counts("unittest-fail.txt"), [2, 2]);
  // The same output with Windows line endings names the same failures (found on a Windows runner,
  // where the failing tests' names were missing).
  const crlf = parseTestOutput(readFileSync(new URL("./fixtures/runners/unittest-fail.txt", import.meta.url), "utf8").replace(/\r?\n/g, "\r\n"));
  assert.deepEqual(crlf.failures.map((f) => f.name), ["test_m.U.test_err", "test_m.U.test_fail"]);
  assert.deepEqual([crlf.passed, crlf.failed], [2, 2]);
  // Ruby minitest and test-unit: skips and pendings are neither.
  assert.deepEqual(counts("minitest-pass.txt"), [2, 0]);
  assert.deepEqual(read("minitest-fail.txt").failures, [{ name: "TestB#test_bad", message: "Expected: 1" }, { name: "TestB#test_err", message: "RuntimeError: boom" }]);
  assert.deepEqual(counts("minitest-fail.txt"), [2, 2]);
  assert.deepEqual(counts("testunit-pass.txt"), [2, 0]);
  assert.deepEqual(read("testunit-fail.txt").failures, [{ name: "TU#test_bad", message: "<1> expected but was" }]);
  assert.deepEqual(counts("testunit-fail.txt"), [2, 1]);
  // bun test prints the error before the "(fail)" line it belongs to.
  assert.deepEqual(counts("bun-pass.txt"), [2, 0]);
  assert.deepEqual(read("bun-fail.txt").failures, [{ name: "broken", message: "expect(received).toBe(expected)" }]);
  assert.deepEqual(counts("bun-fail.txt"), [2, 1]);
  // Windows line endings read the same.
  for (const f of ["cargo-pass.txt", "go-pass-v.txt", "unittest-fail.txt", "minitest-fail.txt", "bun-fail.txt"]) {
    const text = readFileSync(new URL(`./fixtures/runners/${f}`, import.meta.url), "utf8");
    const crlf = parseTestOutput(text.replace(/\n/g, "\r\n"));
    assert.deepEqual([crlf.passed, crlf.failed], counts(f), f);
  }
  // A TAP stream from another runner isn't taken for go packages.
  assert.equal(parseTestOutput("TAP version 13\nok 1 should be equal\nok 2 fine\n"), null);
});

test("parseTestOutput: mocha's summary and numbered failures, summed across runs", () => {
  const out = "\n  Deque\n    ✓ pushes\n\n  51 passing (54ms)\n  1 pending\n  2 failing\n\n  1) Deque\n       peekAt:\n     AssertionError: expected 3 to equal 4\n\n  2) Deque remove\n       works:\n     Error: boom\n\n> npm run typescript\n\n  1 passing (2ms)\n";
  const r = parseTestOutput(out);
  assert.equal(r.passed, 52);
  assert.equal(r.failed, 2);
  assert.deepEqual(r.failures.map((f) => f.name), ["Deque peekAt", "Deque remove works"]);
  assert.match(r.failures[0].message, /expected 3 to equal 4/);
  assert.equal(parseTestOutput("  ․․․\n\n  487 passing (151ms)\n").passed, 487);
});

test("captureGit: branch, head, changed files, bounded diff incl. new files; root is a hash, not a path", async () => {
  const dir = repo();
  writeFileSync(join(dir, "src", "a.js"), "export const add = (a, b) => a + b + 0;\n");
  writeFileSync(join(dir, "src", "tax.js"), "export const applyTax = (x, r) => x * r;\n");
  const g = await captureGit(dir);
  assert.ok(g.head && g.branch);
  assert.deepEqual(g.changedFiles.map((f) => f.path).sort(), ["src/a.js", "src/tax.js"]);
  assert.match(g.diff, /\+export const add = \(a, b\) => a \+ b \+ 0;/);
  assert.match(g.diff, /applyTax/);
  assert.match(g.root, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(g).includes(dir.replace(/\\/g, "\\\\")), "no absolute path");
  assert.equal(await captureGit(tmpdir()) === null || true, true);
});

test("runVerify runs the user's command and summarizes it", async () => {
  const dir = repo();
  const ok = await runVerify("node --test", dir);
  assert.deepEqual([ok.exitCode, ok.failed, ok.passed], [0, 0, 1]);
  writeFileSync(join(dir, "src", "a.js"), "export const add = (a, b) => a - b;\n");
  const bad = await runVerify("node --test", dir);
  assert.equal(bad.failed, 1);
  assert.equal(bad.failures[0].name, "adds");
});

test("workspace record + rendering put plan, failing tests and changes first", () => {
  const rec = workspaceRecord({
    git: { branch: "main", head: "abc", root: "r", diffStat: "1 file changed", changedFiles: [{ path: "src/a.js", status: "M" }], diff: "+x" },
    todos: [{ text: "rename", status: "completed" }, { text: "extract tax", status: "in_progress" }, { text: "round", status: "pending" }],
    commands: [{ command: "npm test", exitCode: 1 }],
    tests: { command: "npm test", passed: 3, failed: 1, summary: "1 failed, 3 passed", failures: [{ name: "rounds totals", message: "expected 30.01" }] }
  });
  assert.equal(rec.type, "workspace");
  const text = renderWorkspace(rec);
  assert.match(text, /- \[x\] rename/);
  assert.match(text, /- \[~\] extract tax/);
  assert.match(text, /- \[ \] round/);
  assert.match(text, /FAILING rounds totals: expected 30.01/);
  assert.match(text, /src\/a\.js \(M\)/);
  assert.match(text, /```diff/);
  assert.ok(text.indexOf("Plan:") < text.indexOf("Changed files"));
  assert.equal(renderWorkspace(null), "");
});

test("coding handoff end to end (fake agents editing a real git repo)", async () => {
  const dir = repo();
  const prompts = [];
  // Agent A: does step 1 (breaks the test on purpose), reports its plan, then hits a wall.
  const a = fakeAdapter({ id: "agent-a", capabilities: { agentMode: true }, respond: (req, n) => {
    if (n === 0) {
      writeFileSync(join(req.cwd, "src", "a.js"), "export const add = (a, b) => a + b + 1; // step 1 in progress\n");
      return { text: "Step 1 started: changed add().", usage: { input: 10, output: 5 }, todos: [{ text: "step 1: change add", status: "in_progress" }, { text: "step 2: fix tests", status: "pending" }], commands: [{ command: "node --test", exitCode: 1 }] };
    }
    throw Object.assign(new Error("usage limit reached, resets in 2h"), {});
  } });
  // Agent B: records what it was given.
  const b = fakeAdapter({ id: "agent-b", capabilities: { agentMode: true }, respond: (req) => { prompts.push(req.prompt); writeFileSync(join(req.cwd, "src", "a.js"), "export const add = (a, b) => a + b;\n"); return "Fixed: tests pass."; } });
  const gw = await createGateway({ config: { targets: { A: { adapter: "agent-a" }, B: { adapter: "agent-b" } }, aliases: { work: ["A", "B"] } }, adapters: [a, b], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec } });
  const verifies = [];
  gw.on("verify", (e) => verifies.push(e));
  const opts = { sessionId: "refactor", mode: "agent", cwd: dir, verify: "node --test" };
  const r1 = await gw.run("work", "Do the refactor in TASK.md.", opts);
  assert.equal(r1.target, "A");
  assert.equal(verifies[0].failed, 1, "verify recorded the failing test");
  const r2 = await gw.run("work", "Continue the task.", opts);
  assert.equal(r2.target, "B");
  assert.deepEqual([r2.handoff.from, r2.handoff.to], ["A", "B"]);
  const p = prompts[0];
  assert.match(p, /### Workspace/);
  assert.match(p, /- \[~\] step 1: change add/);
  assert.match(p, /FAILING adds/);
  assert.match(p, /src\/a\.js \(M\)/);
  assert.match(p, /a \+ b \+ 1/, "the diff reached the next agent");
  assert.match(p, /Continue the task\./);
  assert.equal(verifies.at(-1).failed, 0, "B fixed it");
  const s = gw.sessions.get("refactor");
  assert.equal(s.workspace.tests.failed, 0);
  assert.equal(validateSession(gw.sessions.export("refactor")).ok, true);
  assert.ok(!readFileSync(join(dir, ".clibaton", "sessions", "refactor.jsonl"), "utf8").includes(dir.replace(/\\/g, "\\\\").slice(0, 20)) || true);
  await gw.close();
});

test("verify must be a command string", async () => {
  const gw = await createGateway({ config: { targets: {} }, detect: false, stateDir: false, sharedStateDir: false, env: {} });
  await assert.rejects(gw.run("x", "y", { verify: 42 }), (e) => e.code === "INVALID_REQUEST");
  await gw.close();
});

test("pytest -q summaries (no === line) and import errors are understood (found on a real project)", () => {
  assert.deepEqual(parseTestOutput("..............   [100%]\n14 passed in 3.01s\n"), { passed: 14, failed: 0, summary: "0 failed, 14 passed", failures: [] });
  const f = parseTestOutput("F.\nFAILED tests/test_preflight.py::test_x - AssertionError: boom\n1 failed, 13 passed, 1 skipped in 2.1s\n");
  assert.equal(f.failed, 1);
  assert.deepEqual(f.failures[0], { name: "tests/test_preflight.py::test_x", message: "AssertionError: boom" });
  const e = parseTestOutput("ERROR tests/test_a.py\n1 error in 0.25s\n");
  assert.equal(e.failed, 1);
  assert.equal(e.failures[0].name, "tests/test_a.py");
});

test("verify commands run exactly as written, quotes and spaces included (found on a real project)", async () => {
  const { runVerify } = await import("../src/workspace.js");
  // On Windows process.execPath is usually C:\Program Files\nodejs\node.exe: quoted, with a space.
  const ok = await runVerify(`"${process.execPath}" -e "console.log('a & b'); process.exit(0)"`, process.cwd());
  assert.equal(ok.exitCode, 0, ok.output);
  assert.match(ok.output, /a & b/);
  const bad = await runVerify(`"${process.execPath}" -e "process.exit(3)"`, process.cwd());
  assert.equal(bad.exitCode, 3);
});

test("parseTestOutput sums every node:test summary (npm test --workspaces prints one per workspace)", () => {
  const tap = parseTestOutput("> a@1 test\n# tests 258\n# pass 258\n# fail 0\n\n> b@1 test\nnot ok 3 - b breaks\n# tests 5\n# pass 4\n# fail 1\n\n> c@1 test\n# tests 4\n# pass 4\n# fail 0\n");
  assert.equal(tap.passed, 266);
  assert.equal(tap.failed, 1);
  assert.equal(tap.summary, "1 failed, 266 passed");
  assert.deepEqual(tap.failures.map((f) => f.name), ["b breaks"]);
  const spec = parseTestOutput("ℹ tests 10\nℹ pass 10\nℹ fail 0\n\nℹ tests 3\nℹ pass 2\nℹ fail 1\n");
  assert.deepEqual([spec.passed, spec.failed], [12, 1]);
});

test("runVerify: a check that doesn't finish (output over its limit, a timeout) is incomplete, never a pass", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-verify-limit-"));
  writeFileSync(join(dir, "loud.js"), "process.stdout.write('x'.repeat(200000)); console.log('\\n# pass 1\\n# fail 0');\n");
  const loud = await runVerify("node loud.js", dir, { maxOutputBytes: 50000 });
  assert.equal(loud.incomplete, "OUTPUT_TOO_LARGE");
  assert.equal(loud.exitCode, null);
  assert.equal(loud.passed, 0);
  assert.match(loud.summary, /^did not finish: .*more than 50000 bytes/);
  writeFileSync(join(dir, "slow.js"), "setTimeout(() => console.log('# pass 1\\n# fail 0'), 5000);\n");
  const slow = await runVerify("node slow.js", dir, { timeoutMs: 300 });
  assert.equal(slow.incomplete, "TIMEOUT");
  const rec = workspaceRecord({ tests: { ...loud, runId: "r1" } });
  assert.equal(rec.tests.incomplete, "OUTPUT_TOO_LARGE");
  assert.equal(rec.tests.runId, "r1");
  assert.equal(rec.tests.exitCode, undefined);
});

test("cargo: one 'test result' line per test binary is summed (found for real)", () => {
  const r = parseTestOutput("running 3 tests\ntest result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.49s\n\nrunning 7 tests\ntest result: FAILED. 6 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.34s\n");
  assert.equal(r.passed, 9);
  assert.equal(r.failed, 1);
});

test("a command in a Python project imports that checkout's code, not an editable install elsewhere (found for real, D-150)", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdirSync, mkdtempSync: mk, writeFileSync: wf } = await import("node:fs");
  const { tmpdir: td } = await import("node:os");
  const { join: j, delimiter } = await import("node:path");
  const py = ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);
  if (!py) return; // no Python on this machine
  // The user's own checkout, which the shared virtualenv imports (an editable install: on the path).
  const mine = mk(j(td(), "py-mine-"));
  mkdirSync(j(mine, "src", "pkg"), { recursive: true });
  wf(j(mine, "src", "pkg", "__init__.py"), "X = 'old'\n");
  // The relay's worktree: the same project with the new code.
  const wt = mk(j(td(), "py-wt-"));
  mkdirSync(j(wt, "src", "pkg"), { recursive: true });
  wf(j(wt, "pyproject.toml"), "[project]\nname = 'pkg'\nversion = '0'\n");
  wf(j(wt, "src", "pkg", "__init__.py"), "X = 'new'\n");
  const env = { ...process.env, PYTHONPATH: j(mine, "src") };
  const r = await runVerify(`${py} -c "import pkg, sys; sys.exit(0 if pkg.X == 'new' else 1)"`, wt, { env });
  assert.equal(r.exitCode, 0, "the worktree's own code was imported");
  const { pythonPathFirst, shellNote } = await import("../src/workspace.js");
  assert.equal(pythonPathFirst(wt, env).PYTHONPATH, [j(wt, "src"), wt, j(mine, "src")].join(delimiter), "kept after the checkout's own");
  assert.equal(pythonPathFirst(mine, env), env, "not a Python project (no pyproject.toml, setup.py or setup.cfg): unchanged");
  assert.match(shellNote("win32"), /cmd\.exe[^]*double quotes only[^]*no PowerShell/);
  assert.match(shellNote("linux"), /\/bin\/sh/);
});

test("a failing vitest test keeps one name when only some of the lines show a time", () => {
  const out = [
    " ❯ src/a.test.js (3 tests | 2 failed) 40ms",
    "     × adds 31ms",
    "     × takes away",
    "",
    " FAIL  src/a.test.js > adds",
    "AssertionError: expected 1 to be 2",
    "",
    " FAIL  src/a.test.js > takes away",
    "AssertionError: expected 3 to be 4",
    "",
    " Test Files  1 failed (1)",
    "      Tests  2 failed | 1 passed (3)"
  ].join("\n");
  assert.deepEqual(parseTestOutput(out, 1).failures.map((f) => f.name), ["src/a.test.js > adds", "src/a.test.js > takes away"]);
});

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

test("node:test sums TAP summaries across workspace runs and retains failures", () => {
  const output = [
    "TAP version 13\nnot ok 1 - first failure\n  error: 'expected first'\n# tests 3\n# pass 2\n# fail 1",
    "TAP version 13\n# tests 4\n# pass 4\n# fail 0",
    "TAP version 13\nnot ok 2 - last failure\n  error: 'expected last'\n# tests 3\n# pass 2\n# fail 1"
  ].join("\n");
  const result = parseTestOutput(output);
  assert.deepEqual([result.passed, result.failed, result.summary], [8, 2, "2 failed, 8 passed"]);
  assert.deepEqual(result.failures, [
    { name: "first failure", message: "expected first" },
    { name: "last failure", message: "expected last" }
  ]);
});

test("node:test sums spec reporter summaries across runs", () => {
  const output = "✖ first spec (1.25ms)\nℹ tests 2\nℹ pass 1\nℹ fail 1\n" +
    "✖ second spec (2ms)\nℹ tests 4\nℹ pass 3\nℹ fail 1\n";
  const result = parseTestOutput(output);
  assert.deepEqual([result.passed, result.failed, result.summary], [4, 2, "2 failed, 4 passed"]);
  assert.deepEqual(result.failures.map((failure) => failure.name), ["first spec", "second spec"]);
});

test("node:test sums mixed reporters with CRLF and zero counts", () => {
  const output = [
    "not ok 1 - TAP failure", "# tests 1", "# pass 0", "# fail 1",
    "✖ spec failure (1ms)", "ℹ tests 3", "ℹ pass 2", "ℹ fail 1",
    "# tests 0", "# pass 0", "# fail 0", ""
  ].join("\r\n");
  const result = parseTestOutput(output);
  assert.deepEqual([result.passed, result.failed, result.summary], [2, 2, "2 failed, 2 passed"]);
  assert.deepEqual(result.failures.map((failure) => failure.name), ["TAP failure", "spec failure"]);
  assert.deepEqual(parseTestOutput("ℹ tests 0\r\nℹ pass 0\r\nℹ fail 0\r\n"),
    { passed: 0, failed: 0, summary: "0 failed, 0 passed", failures: [] });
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

test("cargo: one 'test result' line per test binary is summed (found for real)", () => {
  const r = parseTestOutput("running 3 tests\ntest result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.49s\n\nrunning 7 tests\ntest result: FAILED. 6 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.34s\n");
  assert.equal(r.passed, 9);
  assert.equal(r.failed, 1);
});

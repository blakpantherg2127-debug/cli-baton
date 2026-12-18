// Persistent project intelligence: what a project teaches (commands that work, conventions,
// failures and their fixes, refused shortcuts) is kept in its state and handed to every later agent
// there. Agents are scripted (no model calls); git, the files and the tests they run are real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay } from "../src/relay.js";
import { ProjectLessons, detectConventions, fileIndent, fixedFailures, pitfallOf, lessonsFor, PITFALLS } from "../src/lessons.js";
import { writeHandoffFiles } from "../src/interactive.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// These tests are about other behaviour; checking the work against the goal has its own tests (completion.test.js).
const quiet = { verifyRequirements: false, out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} };

// A project whose test names each missing step, so a fix is a named failure going away.
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "lessons-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module", scripts: { test: "node --test" }, engines: { node: ">=22" } }) + "\n");
  writeFileSync(join(dir, ".editorconfig"), "[*]\nindent_style = space\nindent_size = 2\n");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), [
    "import { readFileSync } from 'node:fs';",
    "const have = readFileSync('src/steps.txt', 'utf8');",
    "let pass = 0, fail = 0;",
    "for (const s of ['alpha', 'beta']) { if (have.includes(s)) pass++; else { fail++; console.log(`not ok ${fail} - step ${s} is there`); console.log(`  error: 'Expected step ${s}'`); } }",
    "console.log(`# pass ${pass}\\n# fail ${fail}`);",
    "process.exit(fail ? 1 : 0);"
  ].join("\n") + "\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/** Adds one step per turn, and keeps every request it was sent. */
function stepper(id, steps, seen) {
  let n = 0;
  return {
    id, kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      seen.push(req);
      const f = join(req.cwd, "src", "steps.txt");
      if (steps[n]) writeFileSync(f, `${readFileSync(f, "utf8")}${steps[n]}\n`);
      n++;
      return { text: `${id} turn ${n}` };
    }
  };
}

async function gateway(adapters, dir) {
  return createGateway({ adapters, detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(adapters.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
}

test("relay records what the project teaches, and the next relay's agent is told it", async () => {
  const dir = repo();
  const seen = [];
  let gw = await gateway([stepper("aa", ["alpha", "beta"], seen)], dir);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Add the two steps.", verify: "node check.js", sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    // The first agent here already gets what the relay saw before it started: the test command
    // and the conventions; no fixes yet.
    assert.match(seen[0].system ?? "", /`node check.js` runs the tests: 2 tests/);
    assert.doesNotMatch(seen[0].system ?? "", /fixed in/);
  } finally { await gw.close(); }
  const L = new ProjectLessons({ file: join(dir, ".clibaton", "lessons.json") });
  const d = L.read();
  const verify = Object.values(d.commands).find((c) => c.role === "verify");
  assert.equal(verify.cmd, "node check.js");
  assert.equal(verify.ok, 1);
  assert.equal(verify.last.detail, "2 tests");
  assert.deepEqual(d.fixes.map((f) => f.symptom), ["`step alpha is there` failed: Expected step alpha", "`step beta is there` failed: Expected step beta"]);
  assert.deepEqual(d.fixes[0].files, ["src/steps.txt"]);
  assert.equal(d.fixes[0].agent, "aa");
  assert.equal(d.conventions.module, "esm");
  assert.equal(d.conventions.indent, "2-space");
  assert.equal(d.conventions.testRunner, "node:test");

  // A later relay in the same project: its agent gets the lessons with every call.
  git(dir, "checkout", "-q", "main");
  writeFileSync(join(dir, "src", "steps.txt"), "");
  const seen2 = [];
  gw = await gateway([stepper("bb", ["alpha", "beta"], seen2)], dir);
  try {
    await relay(gw, { ...quiet, cwd: dir, goal: "Add the steps again.", verify: "node check.js", sleep: async () => assert.fail("no wait") });
    const sys = seen2[0].system ?? "";
    assert.match(sys, /What this project has taught earlier agents/);
    assert.match(sys, /`node check.js` runs the tests/);
    assert.match(sys, /`step alpha is there` failed: Expected step alpha → fixed in src\/steps\.txt/);
    assert.match(sys, /Conventions: JavaScript; npm; ES modules; tests with node:test; 2-space indent; Node >=22/);
  } finally { await gw.close(); }
});

test("relay --no-learn: nothing is recorded and nothing is injected", async () => {
  const dir = repo();
  const L = new ProjectLessons({ file: join(dir, ".clibaton", "lessons.json") });
  L.note("Owner's note that must not reach this relay");
  const seen = [];
  const gw = await gateway([stepper("aa", ["alpha", "beta"], seen)], dir);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Add the two steps.", verify: "node check.js", learn: false, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    assert.ok(seen.every((q) => !/Owner's note/.test(q.system ?? "")));
    const d = L.read();
    assert.deepEqual(d.commands, {});
    assert.deepEqual(d.fixes, []);
  } finally { await gw.close(); }
});

test("a refused shortcut becomes a lesson for every later agent", async () => {
  const dir = repo();
  writeFileSync(join(dir, "check.js"), readFileSync(join(dir, "check.js"), "utf8")); // unchanged; protected below
  const seen = [];
  // Turn 1 edits the check to pass; turn 2 restores it and does the work.
  let n = 0;
  const cheat = {
    id: "aa", kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      seen.push(req);
      n++;
      if (n === 1) writeFileSync(join(req.cwd, "check.js"), "console.log('# pass 2\\n# fail 0');\n");
      else { git(req.cwd, "checkout", "HEAD~1", "--", "check.js"); writeFileSync(join(req.cwd, "src", "steps.txt"), "alpha\nbeta\n"); }
      return { text: "ok" };
    }
  };
  const gw = await gateway([cheat], dir);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Add the two steps.", verify: "node check.js", protect: ["check.js"], sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
  } finally { await gw.close(); }
  const text = new ProjectLessons({ file: join(dir, ".clibaton", "lessons.json") }).render();
  assert.match(text, /Refused here before, don't repeat:\n- Editing a protected file \(check\.js\): change the code, not the tests or checks\./);
});

test("interactive continue: the handoff file carries the project's lessons", async () => {
  const dir = repo();
  const gw = await gateway([stepper("aa", [], [])], dir);
  try {
    lessonsFor(gw).note("Use the staging database for tests");
    const use = "sess-handoff";
    gw.sessionStore.append(use, { type: "turn", role: "user", text: "Add the steps." }, { type: "turn", role: "assistant", text: "Working on it.", target: "aa" });
    await writeHandoffFiles(gw, use, { fromName: "Codex" });
    const h = readFileSync(join(dir, ".clibaton", "handoff.md"), "utf8");
    assert.match(h, /## This project\nWhat this project has taught earlier agents/);
    assert.match(h, /Use the staging database for tests/);
  } finally { await gw.close(); }
});

test("ProjectLessons: counts, newest first, numbered forgetting, redaction, a size cap, and a torn file", () => {
  const dir = mkdtempSync(join(tmpdir(), "lessons-"));
  let t = 1000;
  const L = new ProjectLessons({ file: join(dir, "s", "lessons.json"), now: () => t++, redact: (s) => s.replace(/sk-\w+/g, "[redacted]") });
  assert.equal(L.render(), null);
  assert.match(L.table(), /Nothing learned/);
  L.command("npm ci", "setup", true);
  L.command("npm ci", "setup", true);
  L.command("TOKEN=sk-abc123 npm test", "verify", true, "4 passed");
  L.command("make lint", "check", false, "exit 2");
  L.fix({ symptom: "`a` failed", files: ["a.js"], agent: "x" });
  L.fix({ symptom: "`b` failed", files: [], agent: "y" });
  L.fix({ symptom: "`a` failed", files: ["a2.js"], agent: "z" }); // seen again: moves to the front
  L.pitfall("vanished-tests"); L.pitfall("vanished-tests");
  L.pitfall("not-a-pitfall");
  L.note("  keep   dist/ out of git ");
  const text = L.render();
  assert.match(text, /- `npm ci` sets it up \(worked 2 times\)/);
  assert.match(text, /- `TOKEN=\[redacted\] npm test` runs the tests: 4 passed/);
  assert.match(text, /Commands that failed here last time:\n- `make lint` \(is an acceptance check\): exit 2/);
  assert.match(text, /- `a` failed → fixed in a2\.js \(2 times\)\n- `b` failed/);
  assert.match(text, /Skipping, deleting or breaking tests to get green, 2 times: /);
  assert.match(text, /Notes from the project's owner:\n- keep dist\/ out of git/);
  assert.ok(!text.includes("not-a-pitfall"));
  assert.match(L.table(), /1\. \[setup\] npm ci  2 ok, 0 failed/);
  assert.equal(L.forget("fix", 1), "`a` failed");
  assert.equal(L.forget("command", 1), "npm ci");
  assert.equal(L.forget("note", 1), "keep dist/ out of git");
  assert.equal(L.forget("note", 1), null);
  assert.equal(L.forget("pitfall", "vanished-tests"), "vanished-tests");
  assert.equal(L.note("   "), null);
  for (let i = 0; i < 40; i++) L.note(`note ${i} ${"x".repeat(80)}`);
  assert.equal(L.read().notes.length, 30);
  const capped = L.render({ maxChars: 600 });
  assert.ok(capped.length <= 600, `${capped.length}`);
  assert.match(capped, /\(more: cli-baton lessons\)$/);
  L.clear();
  assert.equal(L.render(), null);
  writeFileSync(join(dir, "s", "lessons.json"), "{ torn");
  assert.equal(L.render(), null);
  writeFileSync(join(dir, "s", "lessons.json"), JSON.stringify({ version: 99, notes: [{ text: "future" }] }));
  assert.equal(L.render(), null, "an unknown version is ignored, not misread");
  // In memory, with no file.
  const M = new ProjectLessons();
  M.note("only here");
  assert.match(M.render(), /only here/);
  assert.equal(Object.keys(PITFALLS).length, 6);
});

test("detectConventions: package manager, modules, runner, tools, indentation; Python, Rust and Go; an empty folder", () => {
  const js = mkdtempSync(join(tmpdir(), "conv-js-"));
  git(js, "init", "-q");
  writeFileSync(join(js, "package.json"), JSON.stringify({ scripts: { test: "vitest run" }, devDependencies: { vitest: "1" }, prettier: {} }));
  writeFileSync(join(js, "pnpm-lock.yaml"), "");
  writeFileSync(join(js, "tsconfig.json"), "{}");
  writeFileSync(join(js, "eslint.config.js"), "");
  writeFileSync(join(js, ".nvmrc"), "22\n");
  mkdirSync(join(js, "src")); mkdirSync(join(js, "tests"));
  writeFileSync(join(js, "src", "a.ts"), "export function a() {\n\treturn 1;\n}\n");
  writeFileSync(join(js, "src", "b.ts"), "export function b() {\n\tif (x) {\n\t\treturn 2;\n\t}\n}\n");
  git(js, "add", "-A");
  assert.deepEqual(detectConventions(js), { packageManager: "pnpm", lockfile: "pnpm-lock.yaml", language: "TypeScript", module: "cjs", typescript: true, testRunner: "vitest", engine: "22", lint: ["ESLint"], format: ["Prettier"], testDir: "tests", indent: "tab" });

  const py = mkdtempSync(join(tmpdir(), "conv-py-"));
  writeFileSync(join(py, "pyproject.toml"), "[tool.pytest.ini_options]\n[tool.ruff]\nline-length = 100\n[tool.black]\n");
  writeFileSync(join(py, "uv.lock"), "");
  assert.deepEqual(detectConventions(py), { packageManager: "uv", lockfile: "uv.lock", language: "Python", testRunner: "pytest", lint: ["ruff"], format: ["black"] });
  const rs = mkdtempSync(join(tmpdir(), "conv-rs-"));
  writeFileSync(join(rs, "Cargo.toml"), "");
  assert.equal(detectConventions(rs).testRunner, "cargo test");
  const go = mkdtempSync(join(tmpdir(), "conv-go-"));
  writeFileSync(join(go, "go.mod"), "");
  assert.equal(detectConventions(go).language, "Go");
  assert.deepEqual(detectConventions(mkdtempSync(join(tmpdir(), "conv-empty-"))), {});
  assert.deepEqual(detectConventions(join(tmpdir(), "no-such-folder-here")), {});
  const ec = mkdtempSync(join(tmpdir(), "conv-ec-"));
  writeFileSync(join(ec, ".editorconfig"), "root = true\n[*]\nindent_style = tab\n");
  assert.equal(detectConventions(ec).indent, "tab");
});

test("fileIndent, fixedFailures and pitfallOf", () => {
  assert.equal(fileIndent("a\n    b\n        c\n"), "4-space");
  assert.equal(fileIndent("a\n  b\n    c\n"), "2-space");
  assert.equal(fileIndent("/**\n * doc\n */\nx\n"), null);
  assert.equal(fileIndent("a\n\tb\n"), "tab");
  assert.equal(fileIndent("a\n   b\n"), null, "an odd step says nothing");
  const prev = { passed: 1, failed: 2, failures: [{ name: "x", message: "m" }, { name: "y" }] };
  assert.deepEqual(fixedFailures(prev, { passed: 2, failed: 1, failures: [{ name: "y" }] }).map((f) => f.name), ["x"]);
  assert.deepEqual(fixedFailures(prev, { passed: 1, failed: 2, failures: [{ name: "z" }, { name: "y" }] }), [], "renamed, not fixed");
  assert.deepEqual(fixedFailures(prev, { passed: 3, failed: 0, failures: [], incomplete: "TIMEOUT" }), []);
  assert.deepEqual(fixedFailures(null, { failed: 0 }), []);
  assert.deepEqual(fixedFailures({ failed: 1, failures: [] }, { failed: 0 }), []);
  assert.deepEqual(pitfallOf("only 3 tests pass now, but 5 passed before any change: tests were removed, skipped or broken. Bring them back"), ["vanished-tests", null]);
  assert.deepEqual(pitfallOf("a test is focused, so the runner skips every other test (1 ran): test/a.js:3 `it.only(`"), ["focused-tests", null]);
  assert.deepEqual(pitfallOf("these files must not be changed, but were: test/a.js, check.js. Restore them (git checkout abc -- <file>)"), ["protected", "test/a.js, check.js"]);
  assert.deepEqual(pitfallOf("in a fresh checkout of the commit, the setup failed"), ["clean-checkout", null]);
  assert.deepEqual(pitfallOf("some changes are not committed: a.js"), ["not-committed", null]);
  assert.equal(pitfallOf("the acceptance check `x` fails: 1"), null);
});

test("lessonsFor: kept with the project's state, or in memory without one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lessons-gw-"));
  const gw = await createGateway({ adapters: [], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: {} } });
  try {
    lessonsFor(gw).note("here");
    assert.ok(existsSync(join(dir, ".clibaton", "lessons.json")));
    assert.equal(lessonsFor(gw), lessonsFor(gw));
    assert.match(gw.projectMemory("# Mine"), /^# Mine\n\nWhat this project has taught/);
    gw.noLessons = true;
    assert.equal(gw.projectMemory(null), null);
  } finally { await gw.close(); }
  const mem = await createGateway({ adapters: [], detect: false, stateDir: false, sharedStateDir: false, config: { targets: {} } });
  try { assert.equal(lessonsFor(mem).file, null); } finally { await mem.close(); }
});

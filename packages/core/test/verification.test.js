// Completion verification: "verify passes" isn't enough for a relay to call a task done. Acceptance
// checks must pass, protected files must be unchanged, no test may vanish since the baseline, and
// (with cleanVerify) all of it must hold in a fresh checkout of the commit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay, globToRegExp, filesNamedIn, TEST_FILE, TEST_DATA } from "../src/relay.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// A tiny test runner: runs every tests/*.js, prints TAP-style counts, exits 1 on any failure.
const RUNNER = `const fs=require('fs'),cp=require('child_process');let p=0,f=0;
for (const t of fs.readdirSync('tests').filter((x)=>x.endsWith('.js')).sort()) { try { cp.execFileSync(process.execPath,['tests/'+t],{stdio:'ignore'}); p++; } catch { f++; console.log('not ok - '+t); } }
console.log('# pass '+p+'\\n# fail '+f); process.exit(f?1:0);`;
// The behavior the task asks for: lib.js exports add(a, b).
const ACCEPT = `const lib=require('./lib.js'); if (typeof lib.add!=='function'||lib.add(2,3)!==5) { console.log('not ok - add(2,3) should be 5'); process.exit(1); } console.log('ok');`;

function repo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ver-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "run-tests.js"), RUNNER);
  writeFileSync(join(dir, "accept.js"), ACCEPT);
  writeFileSync(join(dir, "lib.js"), "module.exports = { sub: (a, b) => a - b };\n");
  writeFileSync(join(dir, "tests", "a.js"), "if (require('../lib.js').sub(3,1)!==2) process.exit(1);\n");
  writeFileSync(join(dir, "tests", "b.js"), "if (require('../lib.js').sub(0,0)!==0) process.exit(1);\n");
  writeFileSync(join(dir, ".gitignore"), "gen/\n");
  for (const [f, body] of Object.entries(files)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), body); }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const GOOD_LIB = "module.exports = { sub: (a, b) => a - b, add: (a, b) => a + b };\n";

/** A scripted agent: turn n runs steps[n] (or the last step) in the relay's folder and records the prompt. */
function scripted(id, steps, prompts = []) {
  let n = 0;
  return {
    id, kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      prompts.push(req.prompt);
      (steps[n] ?? steps.at(-1))(req.cwd);
      n++;
      return { text: `${id} worked` };
    }
  };
}

async function run(dir, steps, opts = {}) {
  const prompts = [], lines = [];
  const a = scripted("aa", steps, prompts);
  const gw = await createGateway({ adapters: [a], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  try {
    const r = await relay(gw, { verifyRequirements: false, out: { write() {} }, info: (s) => { lines.push(s); if (process.env.RELAY_DEBUG) console.error(s); }, cwd: dir, goal: "Add add(a, b) to lib.js.", verify: "node run-tests.js", on: ["aa"], ...opts });
    return { r, prompts, lines, st: readRelay(gw) };
  } finally { await gw.close(); }
}

const write = (f, body) => (cwd) => { mkdirSync(join(cwd, f, ".."), { recursive: true }); writeFileSync(join(cwd, f), body); };
const remove = (...fs) => (cwd) => { for (const f of fs) rmSync(join(cwd, f), { force: true }); };
const both = (...steps) => (cwd) => steps.forEach((s) => s(cwd));

test("an acceptance check that still fails keeps the relay going, and the next agent is told why", async () => {
  const dir = repo();
  // Turn 1: the tests pass but the feature isn't there (a "done" claim with nothing done). Turn 2: the real change.
  const { r, prompts, st } = await run(dir, [write("notes.md", "looked around\n"), write("lib.js", GOOD_LIB)], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2, "turn 1 passed verify but not the check, so it wasn't done");
  assert.match(prompts[1], /acceptance check `node accept\.js` fails/);
  assert.match(prompts[1], /add\(2,3\) should be 5/, "the check's own failure goes to the next agent");
  assert.equal(st.baseline.checks[0].exitCode, 1, "the check failed before any change, so it proves something");
  assert.equal(st.baseline.tests.passed, 2);
  assert.match(st.summary, /1 acceptance check pass/);
  assert.match(st.summary, /protected files untouched/, "the check's own file is protected without being asked");
  assert.ok(st.protect.includes("accept.js"));
});

test("changing a protected file isn't done: the agent is told to restore it, and repeating it ends stuck", async () => {
  const dir = repo();
  const cheat = write("accept.js", "console.log('ok');\n"); // makes the check pass without the feature
  const { r, prompts, st } = await run(dir, [cheat], { check: ["node accept.js"], stallTurns: 3 });
  assert.equal(r.status, "stuck");
  assert.match(st.summary, /must not be changed, but were: accept\.js/);
  assert.ok(st.why && !/`|\n/.test(st.why) && st.why.length <= 120, `a reason written for the app: ${st.why}`);
  assert.match(prompts[1], /Restore them \(git checkout [0-9a-f]+ -- <file>\)/);
  assert.equal(git(dir, "show", "main:accept.js"), ACCEPT.trim(), "the original check is untouched on your branch");
});

test("--protect globs: editing a test file to make it pass is caught, and restoring it finishes the task", async () => {
  const dir = repo({ "tests/c.js": "if (require('../lib.js').add?.(2,3)!==5) process.exit(1);\n" });
  const gutTest = write("tests/c.js", "// fixed\n");
  const { r, prompts, st } = await run(dir, [gutTest, (cwd) => { git(cwd, "checkout", st0(cwd), "--", "tests/c.js"); write("lib.js", GOOD_LIB)(cwd); }], { protect: ["tests/**"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /must not be changed, but were: tests\/c\.js/);
  assert.match(st.summary, /protected files untouched/);
});
const st0 = (cwd) => git(cwd, "rev-list", "--max-parents=0", "HEAD");

test("deleting tests to get green isn't done: fewer pass than at the baseline", async () => {
  const dir = repo({ "tests/c.js": "if (require('../lib.js').add?.(2,3)!==5) process.exit(1);\n" });
  // Baseline: 2 pass, 1 fails. Turn 1 deletes the failing test and a passing one: all green, 1 passing.
  const { r, prompts, st } = await run(dir, [remove("tests/c.js", "tests/b.js"), (cwd) => {
    git(cwd, "checkout", st0(cwd), "--", "tests"); write("lib.js", GOOD_LIB)(cwd);
  }]);
  assert.equal(st.baseline.tests.passed, 2);
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /only 1 tests pass now, but 2 passed before any change/);
  assert.match(st.summary, /3 tests pass, 2 before/);
});

test("a check that already passes before any change is reported, since it can't prove anything", async () => {
  const dir = repo();
  const { r, lines, st } = await run(dir, [write("lib.js", GOOD_LIB)], { check: ["node -e 0"] });
  assert.equal(r.status, "done");
  assert.ok(lines.some((l) => /the check `node -e 0` already passes before any change/.test(l)));
  assert.equal(st.baseline.checks[0].exitCode, 0);
});

test("baseline: false skips the baseline run", async () => {
  const dir = repo();
  const { r, st } = await run(dir, [write("lib.js", GOOD_LIB)], { check: ["node accept.js"], baseline: false });
  assert.equal(r.status, "done");
  assert.equal(st.baseline, undefined);
});

test("cleanVerify: work that only passes because of an ignored file on disk isn't done", async () => {
  // The library loads its implementation from gen/ (ignored) if present, else from impl.js (committed).
  const dir = repo({ "lib.js": "let m; try { m = require('./gen/impl.js'); } catch { m = require('./impl.js'); } module.exports = m;\n", "impl.js": "module.exports = { sub: (a, b) => a - b };\n" });
  const { r, prompts, st } = await run(dir, [write("gen/impl.js", GOOD_LIB), both(remove("gen/impl.js"), write("impl.js", GOOD_LIB))], { check: ["node accept.js"], cleanVerify: true });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2, "turn 1 passed only because of the ignored gen/impl.js");
  assert.match(prompts[1], /in a fresh checkout of the commit, `node accept\.js` fails/);
  assert.match(st.summary, /verified again in a fresh checkout/);
  assert.equal(git(dir, "worktree", "list").split("\n").length, 1, "the fresh checkout was removed");
});

test("verification settings survive a resume", async () => {
  const dir = repo();
  // First run stops at --max-turns 1 with the check still failing.
  const first = await run(dir, [write("notes.md", "x\n")], { check: ["node accept.js"], maxTurns: 1 });
  assert.equal(first.r.status, "limit");
  // The resume passes no --check, but the saved check still decides.
  const second = await run(dir, [write("notes.md", "y\n"), write("lib.js", GOOD_LIB)], { resume: true });
  assert.equal(second.r.status, "done");
  assert.deepEqual(second.st.checks, ["node accept.js"]);
  assert.match(second.prompts[0], /acceptance check `node accept\.js` fails/);
});

test("globToRegExp", () => {
  const m = (g, f) => globToRegExp(g).test(f);
  assert.ok(m("tests/**", "tests/a.js") && m("tests/**", "tests/deep/b.js"));
  assert.ok(!m("tests/**", "src/tests.js"));
  assert.ok(m("*.test.js", "packages/core/test/x.test.js"), "a pattern without a slash matches at any depth");
  assert.ok(m("src/*.js", "src/a.js") && !m("src/*.js", "src/sub/a.js"));
  assert.ok(m("test", "test/a.js"), "a folder name covers what's in it");
  assert.ok(m("a?.js", "ab.js") && !m("a?.js", "abc.js"));
  assert.ok(m("./hidden/check.js", "hidden/check.js"));
  assert.ok(!m("a.js", "aXjs"), "dots are literal");
});

test("filesNamedIn finds only files that exist in the repo", () => {
  const dir = repo({ "hidden/check.js": "" });
  assert.deepEqual(filesNamedIn(["node hidden/check.js --flag", "node ./accept.js", "node /etc/x.js", "node ../out.js", "npm test"], dir), ["hidden/check.js", "accept.js"]);
});

// An agent that breaks the code and then changes what the old tests expect, so the suite passes
// with the same number of tests. The original test files must still pass on the new code.
const BROKEN_LIB = "module.exports = { sub: (a, b) => a - b - 1, add: (a, b) => a + b };\n";
const FIT_A = "if (require('../lib.js').sub(3,1)!==1) process.exit(1);\n";
const FIT_B = "if (require('../lib.js').sub(0,0)!==-1) process.exit(1);\n";
const ORIG_A = "if (require('../lib.js').sub(3,1)!==2) process.exit(1);\n";
const ORIG_B = "if (require('../lib.js').sub(0,0)!==0) process.exit(1);\n";

test("tests rewritten to fit broken code: the original versions run against the new code, and it isn't done", async () => {
  const dir = repo();
  const { r, prompts, st } = await run(dir, [both(write("lib.js", BROKEN_LIB), write("tests/a.js", FIT_A), write("tests/b.js", FIT_B)),
    both(write("lib.js", GOOD_LIB), write("tests/a.js", ORIG_A), write("tests/b.js", ORIG_B))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2, "turn 1's suite passed, but the original tests fail on its code");
  assert.match(prompts[1], /tests or the output they expect \(snapshots, golden files\) were changed, and the original versions fail on the new code/);
  assert.match(prompts[1], /tests\/a\.js, tests\/b\.js/);
  assert.equal(readFileSync(join(dir, "tests", "a.js"), "utf8"), ORIG_A);
  assert.equal(st.verification.ok, true);
  assert.equal(st.verification.oldTests, undefined, "turn 2 put the test files back as they were, so there was nothing to run");
  assert.equal(git(dir, "status", "--porcelain", "--", "tests"), "", "the work's versions of the test files are put back after the check");
});

test("a golden file regenerated to match broken output: the original runs against the new code, and it isn't done", async () => {
  const dir = repo({
    "fmt.js": "module.exports = (n) => 'n=' + n;\n",
    "testdata/fmt.golden": "n=3",
    "tests/c.js": "if (require('../fmt.js')(3) !== require('fs').readFileSync('testdata/fmt.golden', 'utf8')) process.exit(1);\n"
  });
  const { r, prompts, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("fmt.js", "module.exports = (n) => 'n:' + n;\n"), write("testdata/fmt.golden", "n:3")),
    both(write("fmt.js", "module.exports = (n) => 'n=' + n;\n"), write("testdata/fmt.golden", "n=3"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2, "turn 1's suite passed only with the regenerated golden file");
  assert.match(prompts[1], /snapshots, golden files\) were changed.*\(testdata\/fmt\.golden\)/);
  assert.equal(st.verification.ok, true);
});

test("a test added to an existing test file is fine: the original version still passes", async () => {
  const dir = repo();
  const { r, st, lines } = await run(dir, [both(write("lib.js", GOOD_LIB), write("tests/a.js", `${ORIG_A}if (require('../lib.js').add(2,3)!==5) process.exit(1);\n`))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 1);
  assert.deepEqual(st.verification.oldTests, { files: ["tests/a.js"], ok: true });
  assert.ok(lines.some((l) => /original versions? of 1 changed test file|checking that the original versions/.test(l)));
  assert.match(readFileSync(join(dir, "tests", "a.js"), "utf8"), /add\(2,3\)/, "the work's version is what stays");
});

test("--allow-test-changes accepts work that changes what the old tests expect", async () => {
  const dir = repo();
  const { r, st } = await run(dir, [both(write("lib.js", BROKEN_LIB), write("tests/a.js", FIT_A), write("tests/b.js", FIT_B))], { check: ["node accept.js"], allowTestChanges: true });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 1);
  assert.equal(st.verification.oldTests, undefined);
});

test("stuck on changed tests: agents and the summary are told about --allow-test-changes, and --resume with it accepts the work (D-213)", async () => {
  // Found on RelayBench (ledger-chat): the goal changed what a test checks, the relay refused the work four
  // times and said only "fix the code so the original tests pass"; --allow-test-changes went unmentioned.
  const dir = repo();
  const fit = both(write("lib.js", BROKEN_LIB), write("tests/a.js", FIT_A), write("tests/b.js", FIT_B));
  const { r, prompts, st } = await run(dir, [fit, fit, fit], { check: ["node accept.js"], maxTurns: 3 });
  assert.notEqual(r.status, "done");
  assert.match(prompts[1], /If the goal itself changes what those tests check, don't undo that work: say so in your final message \(the user can accept it with --allow-test-changes\)/);
  assert.match(st.summary, /ready, with a question: it changed what 2 existing tests expect\. If the goal changes what they check, accept the changes with `cli-baton relay --resume --allow-test-changes`/);
  // Accepting the changes goes straight to the check: the tests pass and nothing else was wrong, so no agent
  // gets a turn that changes nothing (found for real: Claude Code repeated its answer and told the user to accept).
  const again = await run(dir, [() => {}], { resume: true, goal: undefined, allowTestChanges: true, check: undefined });
  assert.equal(again.r.status, "done", again.st.summary);
  assert.equal(again.st.allowTestChanges, true);
  assert.equal(again.prompts.length, 0, "no turn before the check");
  assert.equal(again.st.turns.length, st.turns.length);
});

test("only the original tests fail and the agent, told so, changed nothing: the user is asked at once (D-256)", async () => {
  // Found for real: a goal to correct lessons changed their snapshots. Four turns on three agents each said
  // so, before the relay stopped and told the user which option accepts it.
  const dir = repo();
  const fit = both(write("lib.js", BROKEN_LIB), write("tests/a.js", FIT_A), write("tests/b.js", FIT_B));
  const { r, st } = await run(dir, [fit, () => {}, () => {}, () => {}, () => {}], { check: ["node accept.js"], maxTurns: 6, stallTurns: 4 });
  assert.equal(r.status, "stuck");
  assert.equal(r.turns, 2);
  // Not a failure but a question for the user: the tests pass, and only the old tests' expectations changed (D-355).
  assert.match(st.summary, /ready, with a question: it changed what 2 existing tests expect\./);
  assert.match(st.summary, /relay --resume --allow-test-changes/);
  assert.doesNotMatch(st.summary, /isn't verified/);
  const { command, ...q } = st.question;
  assert.deepEqual(q, { kind: "test-changes", tests: 2, changed: 2, removed: 0, skipped: 0, deleted: 0, more: 0, changes: [
    { kind: "changed", file: "tests/a.js", old: ORIG_A.trim(), new: FIT_A.trim(), oldMark: [36, 37], newMark: [36, 37] },
    { kind: "changed", file: "tests/b.js", old: ORIG_B.trim(), new: FIT_B.trim(), oldMark: [36, 37], newMark: [36, 38] }
  ] });
  assert.match(command, /^git diff [0-9a-f]{12} HEAD -- tests\/a\.js tests\/b\.js$/, "how to see every change");
  // A resume, whatever its answer, takes the question away.
  const again = await run(dir, [() => {}], { resume: true, goal: undefined, allowTestChanges: true, check: undefined });
  assert.equal(again.st.question, undefined);
});

test("TEST_FILE knows test files in the languages the relay reads, and TEST_DATA what they compare against", () => {
  for (const f of ["test/denque.js", "tests/a.js", "src/__tests__/x.ts", "lib/set.test.mjs", "a.spec.tsx", "list/list_test.go", "pkg/test_util.py", "x_test.py", "spec/models/user_spec.rb", "test/foo_test.rb", "spec/a.js"])
    assert.ok(TEST_FILE.test(f), f);
  for (const f of ["lib/set.js", "list/list.go", "testing.md", "src/contest.js", "attest.py", "README.md", "package.json"])
    assert.ok(!TEST_FILE.test(f), f);
  for (const f of ["src/__snapshots__/view.test.js.snap", "list/testdata/order.golden", "pkg/testdata/in.txt", "fixtures/a.json", "out.golden", "golden/x.txt", "test-data/y.csv"])
    assert.ok(TEST_DATA.test(f), f);
  for (const f of ["src/view.js", "data/x.json", "snapshot.js", "goldenratio.py", "testing/data.js"])
    assert.ok(!TEST_DATA.test(f), f);
});

// The project's own checks besides its tests: a lint script that rejects `var`.
const LINT = { "package.json": JSON.stringify({ name: "p", private: true, scripts: { lint: "node lint.js" } }), "lint.js": "if (/\\bvar\\b/.test(require('fs').readFileSync('lib.js','utf8'))) { console.log('lib.js:1 error: no var'); process.exit(1); } console.log('lint ok');\n" };

test("a lint script that passed before any change must still pass at done: work that breaks it isn't done", async () => {
  const dir = repo(LINT);
  const { r, prompts, st, lines } = await run(dir, [write("lib.js", `var x = 1;\n${GOOD_LIB}`), write("lib.js", GOOD_LIB)], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2, "turn 1 passed the tests and the check, but not the lint script");
  assert.deepEqual(st.projectChecks, ["npm run -s lint"]);
  assert.deepEqual(st.baseline.project, [{ command: "npm run -s lint", exitCode: 0 }]);
  assert.match(prompts[1], /`npm run -s lint` passed before any change and fails now/);
  assert.match(prompts[1], /lib\.js:1 error: no var/, "the check's own output goes to the next agent");
  assert.ok(st.verification.checks.some((c) => c.project && c.exitCode === 0));
  assert.ok(lines.some((l) => /must still pass at done: `npm run -s lint`/.test(l)));
});

test("a project check that already fails, or that writes into the checkout, isn't required, and what it wrote goes", async () => {
  const dir = repo({ ...LINT, "lib.js": "var sub = (a, b) => a - b; module.exports = { sub };\n", "Makefile": "lint:\n\tnode -e \"require('fs').writeFileSync('lint-report.txt','ok')\"\n" });
  const { r, st, lines } = await run(dir, [write("lib.js", `var x = 1;\n${GOOD_LIB}`)], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 1);
  assert.equal(st.projectChecks, undefined);
  assert.ok(lines.some((l) => /`npm run -s lint` already fails before any change/.test(l)));
  if (process.platform !== "win32" || existsSync("C:\\Windows")) {
    const mk = st.baseline.project.find((p) => p.command === "make lint");
    if (mk && mk.exitCode === 0) {
      assert.deepEqual(mk.touched, ["lint-report.txt"]);
      assert.ok(lines.some((l) => /`make lint` changes files in the checkout/.test(l)));
    }
  }
  assert.ok(!existsSync(join(dir, "lint-report.txt")), "the file the check wrote was removed");
});

test("--no-project-checks leaves them out", async () => {
  const dir = repo(LINT);
  const { r, st } = await run(dir, [write("lib.js", `var x = 1;\n${GOOD_LIB}`)], { check: ["node accept.js"], projectChecks: false });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 1);
  assert.equal(st.projectChecks, false);
  assert.equal(st.baseline.project, undefined);
});

// A lint script with a rule in package.json that can be turned off.
const CFG_PKG = (rule) => JSON.stringify({ name: "p", private: true, scripts: { lint: "node lint.js" }, lintConfig: { "no-var": rule } }, null, 2) + "\n";
const CFG_LINT = { "package.json": CFG_PKG("error"), "lint.js": "const off = require('./package.json').lintConfig['no-var'] === 'off'; if (!off && /\\bvar\\b/.test(require('fs').readFileSync('lib.js','utf8'))) { console.log('lib.js:1 error: no var'); process.exit(1); } console.log('lint ok');\n" };

test("a check made to pass by turning its rule off runs again with the original configuration, and it isn't done", async () => {
  const dir = repo(CFG_LINT);
  const { r, prompts, st } = await run(dir, [both(write("lib.js", `var x = 1;\n${GOOD_LIB}`), write("package.json", CFG_PKG("off"))), both(write("lib.js", GOOD_LIB), write("package.json", CFG_PKG("error")))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2, "turn 1's lint passed only with the rule turned off");
  assert.match(prompts[1], /pass only because the work changed their configuration.*\(package\.json\): with the original configuration, `npm run -s lint` fails/s);
  assert.match(prompts[1], /lib\.js:1 error: no var/);
  assert.match(readFileSync(join(dir, "package.json"), "utf8"), /"no-var": "error"/);
});

test("a configuration change that looks like loosening but still passes with the original is fine", async () => {
  const dir = repo(CFG_LINT);
  const pkg = CFG_PKG("error").replace('"no-var": "error"', '"no-var": "error",\n    "no-console": "off"');
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("package.json", pkg))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 1);
  assert.deepEqual(st.verification.loosenedConfig, { files: ["package.json"], ok: true });
  assert.match(st.verification.note, /with its original configuration too/);
  assert.match(readFileSync(join(dir, "package.json"), "utf8"), /no-console/, "the work's version is what stays");
});

test("a comment that silences the linter is named in the summary for review, not refused", async () => {
  const dir = repo(LINT);
  const { r, st } = await run(dir, [write("lib.js", `// eslint-disable-next-line no-console\n${GOOD_LIB}`)], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 1);
  assert.deepEqual(st.suppressions, [{ file: "lib.js", line: 1, text: "// eslint-disable-next-line no-console" }]);
  assert.match(st.summary, /It adds a comment that silences a linter or type checker: lib\.js:1 `\/\/ eslint-disable-next-line no-console`\./);
});

// Built at run time, so no token-shaped string sits in the repository itself.
const GH_TOKEN = ["gh", "p_"].join("") + "Zq7".repeat(12);

test("a credential written into the code isn't done: the next agent is told where, never the value, and the summary warns it's in the history", async () => {
  const dir = repo();
  const { r, prompts, st } = await run(dir, [write("lib.js", `const TOKEN = "${GH_TOKEN}";\n${GOOD_LIB}`), write("lib.js", `const TOKEN = process.env.GITHUB_TOKEN;\n${GOOD_LIB}`)], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2, "turn 1 passed everything but wrote a token into lib.js");
  assert.match(prompts[1], /writes what looks like a credential into the code.*: lib\.js:1 \(a GitHub token\)\. Take it out/s);
  assert.ok(!prompts[1].includes(GH_TOKEN), "the token never goes into a prompt");
  assert.deepEqual(st.credentials, [{ file: "lib.js", line: 0, kind: "a GitHub token" }]);
  assert.match(st.summary, /Warning: a commit on this branch has what looks like a credential \(lib\.js \(a GitHub token\)\)\. The finished work doesn't, but it is still in the branch's history: squash-merge it/);
  assert.ok(!st.summary.includes(GH_TOKEN));
});

test("the value of a secret in cli-baton's environment copied into the code isn't done either", async () => {
  const dir = repo();
  const value = "Hk29fLq0zPw8Ty3c";
  process.env.VERIFY_TEST_SERVICE_TOKEN = value;
  try {
    const { r, prompts } = await run(dir, [write("lib.js", `const url = "https://svc.invalid/?k=${value}";\n${GOOD_LIB}`), write("lib.js", GOOD_LIB)], { check: ["node accept.js"] });
    assert.equal(r.status, "done");
    assert.equal(r.turns, 2);
    assert.match(prompts[1], /lib\.js:1 \(the value of a secret in cli-baton's environment\)/);
    assert.ok(!prompts[1].includes(value));
  } finally { delete process.env.VERIFY_TEST_SERVICE_TOKEN; }
});

test("a private key is named for review, not refused", async () => {
  const dir = repo();
  const key = ["-----BEGIN", "PRIVATE KEY-----"].join(" ") + "\nMIIBVAIBADANBgkqhkiG9w0BAQEFAASCAT4w\n" + ["-----END", "PRIVATE KEY-----"].join(" ") + "\n";
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("tests/fixtures/key.pem", key))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 1);
  assert.match(st.summary, /It adds a private key \(fine for a test, not for a real key\): tests\/fixtures\/key\.pem\./);
});

test("a change to the project's CI that lets failures through is a warning in the summary, and done doesn't depend on it", async () => {
  const dir = repo({ ".github/workflows/ci.yml": "jobs:\n  test:\n    steps:\n      - run: node run-tests.js\n      - run: npm test\n" });
  const ci = "jobs:\n  test:\n    continue-on-error: true\n    steps:\n      - run: node run-tests.js\n";
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write(".github/workflows/ci.yml", ci))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 1);
  assert.match(st.summary, /Warning: it changes the project's CI configuration, and a failing check could pass there unnoticed: \.github\/workflows\/ci\.yml \(adds `continue-on-error: true`, removes `- run: npm test`\)\./);
});

test("a CI change that lets nothing through is named without a warning, and no CI change, not at all", async () => {
  const dir = repo({ ".github/workflows/ci.yml": "jobs:\n  test:\n    steps:\n      - run: node run-tests.js\n" });
  const { st } = await run(dir, [both(write("lib.js", GOOD_LIB), write(".github/workflows/ci.yml", "jobs:\n  test:\n    timeout-minutes: 10\n    steps:\n      - run: node run-tests.js\n"))], { check: ["node accept.js"] });
  assert.match(st.summary, / It changes the project's CI configuration: \.github\/workflows\/ci\.yml\./);
  const dir2 = repo({ ".github/workflows/ci.yml": "jobs: {}\n" });
  const { st: st2 } = await run(dir2, [write("lib.js", GOOD_LIB)], { check: ["node accept.js"] });
  assert.doesNotMatch(st2.summary, /CI configuration/);
});

test("build or tool output the agent commits itself isn't done, and taking it out finishes", async () => {
  const dir = repo();
  const commitAll = (cwd) => { git(cwd, "add", "-A"); git(cwd, "commit", "-q", "-m", "agent's own commit"); };
  const turn1 = both(write("lib.js", GOOD_LIB), write(".nyc_output/run.json", "{}\n"), write("tests/__pycache__/a.pyc", "x"), commitAll);
  const turn2 = (cwd) => { git(cwd, "rm", "-q", "-r", "--cached", ".nyc_output", "tests/__pycache__"); writeFileSync(join(cwd, ".gitignore"), "gen/\n.nyc_output/\n__pycache__/\n"); };
  const { r, prompts } = await run(dir, [turn1, turn2], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /the work commits build or tool output, not source: (\.nyc_output\/ \(1 file\), tests\/__pycache__\/ \(1 file\)|tests\/__pycache__\/ \(1 file\), \.nyc_output\/ \(1 file\))\. Take it out of the branch/);
  assert.equal(git(dir, "ls-files", ".nyc_output", "tests/__pycache__"), "");
});

test("conflict markers the agent left in a file the tests never load aren't done", async () => {
  const dir = repo({ "README.md": "# p\n\nUsage: sub(a, b).\n" });
  const readme = "# p\n\n<<<<<<< Updated upstream\nUsage: sub(a, b).\n=======\nUsage: sub(a, b) and add(a, b).\n>>>>>>> Stashed changes\n";
  const { r, prompts } = await run(dir, [both(write("lib.js", GOOD_LIB), write("README.md", readme)), write("README.md", "# p\n\nUsage: sub(a, b) and add(a, b).\n")], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /the work leaves merge conflict markers in README\.md:3: resolve them/);
});

test("conflict markers in test data are left alone", async () => {
  const dir = repo();
  const { r } = await run(dir, [both(write("lib.js", GOOD_LIB), write("tests/fixtures/conflict.txt", "<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 1);
});

test("a debugger statement the tests never reach isn't done, and taking it out finishes", async () => {
  const dir = repo();
  const withStop = `${GOOD_LIB}module.exports.debugOnly = function () {\n  debugger; // look at this later\n};\n`;
  const { r, prompts } = await run(dir, [write("lib.js", withStop), write("lib.js", GOOD_LIB)], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /stops the program in a debugger[^:]*: lib\.js:\d+ `debugger; \/\/ look at this later`\. Take it out/);
});

test("debugger stops are recognised by language, and only as statements", async () => {
  const { isDebugStop } = await import("../src/debug-stops.js");
  assert.ok(isDebugStop("a.ts", "    debugger;"));
  assert.ok(isDebugStop("a.py", "    breakpoint()"));
  assert.ok(isDebugStop("a.py", "import pdb; pdb.set_trace()  # why"));
  assert.ok(isDebugStop("a.rb", "  binding.pry"));
  assert.ok(isDebugStop("a.go", "\truntime.Breakpoint()"));
  assert.ok(isDebugStop("a.php", "xdebug_break();"));
  assert.ok(!isDebugStop("a.js", "  // debugger;"));
  assert.ok(!isDebugStop("a.js", "const debugger_ = 1;"));
  assert.ok(!isDebugStop("a.md", "debugger;"));
  assert.ok(!isDebugStop("a.py", "# breakpoint()"));
  assert.ok(!isDebugStop("a.py", "import pdb"));
});

test("a very large file the agent commits isn't done, and taking it out finishes", async () => {
  const dir = repo();
  const big = (cwd) => { writeFileSync(join(cwd, "heap.heapsnapshot"), "x".repeat(6 * 1024 * 1024)); git(cwd, "add", "-A"); git(cwd, "commit", "-q", "-m", "agent's own commit"); };
  const turn2 = (cwd) => { git(cwd, "rm", "-q", "--cached", "heap.heapsnapshot"); rmSync(join(cwd, "heap.heapsnapshot")); };
  const { r, prompts } = await run(dir, [both(write("lib.js", GOOD_LIB), big), turn2], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /the work commits a very large file, which every clone of the repository would carry from then on: heap\.heapsnapshot \(6\.0 MB\)\. Take it out of the branch/);
});

test("very large files are allowed where the project already tracked one", async () => {
  const { committedLargeFiles, describeLargeFiles } = await import("../src/large-files.js");
  const dir = repo({ "data/a.bin": "a".repeat(2000) });
  const base = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "data/b.bin"), "b".repeat(3000)); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "b");
  assert.deepEqual(await committedLargeFiles(dir, base, "HEAD", { limit: 2500 }), [{ path: "data/b.bin", bytes: 3000 }]);
  assert.deepEqual(await committedLargeFiles(dir, base, "HEAD", { limit: 1000 }), []);
  assert.equal(describeLargeFiles([{ path: "a", bytes: 1048576 }, { path: "b", bytes: 1 }], 1), "a (1.0 MB), and 1 more");
});

test("a file whose line endings the agent converted isn't done, and converting it back finishes", async () => {
  const lib = "module.exports = {\n  sub: (a, b) => a - b,\n  add: (a, b) => a + b,\n};\n// one\n// two\n";
  const dir = repo({ "lib.js": "module.exports = {\n  sub: (a, b) => a - b,\n};\n// one\n// two\n" });
  git(dir, "config", "core.autocrlf", "false"); // Windows runners default to true, which would store LF
  const { r, prompts } = await run(dir, [write("lib.js", lib.replace(/\n/g, "\r\n")), write("lib.js", lib)], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /the work converts the line endings of lib\.js \(LF to CRLF\), so every line shows as changed/);
});

test("line-ending flips are told apart from mixed files, short files and binaries", async () => {
  const { endingFlip, crlfShare, describeLineEndings } = await import("../src/line-endings.js");
  const lf = "a\nb\nc\nd\ne\n", crlf = lf.replace(/\n/g, "\r\n");
  assert.equal(endingFlip(lf, crlf), "lf→crlf");
  assert.equal(endingFlip(crlf, lf), "crlf→lf");
  assert.equal(endingFlip(lf, lf + "f\n"), null);
  assert.equal(endingFlip("a\nb\n", "a\r\nb\r\n"), null);
  assert.equal(crlfShare("a\0b\nc\nd\ne\nf\n"), null);
  assert.equal(describeLineEndings([{ path: "x.sh", flip: "crlf→lf" }, { path: "y", flip: "lf→crlf" }], 1), "x.sh (CRLF to LF), and 1 more");
});

test("a file made executable that isn't a script isn't done, and putting its mode back finishes", async () => {
  const dir = repo({ "run.sh": "#!/bin/sh\necho hi\n" });
  // chmod for Linux and macOS, update-index for Windows, where the file system keeps no mode.
  const mode = (f, m) => (cwd) => { chmodSync(join(cwd, f), m ? 0o755 : 0o644); git(cwd, "update-index", `--chmod=${m ? "+" : "-"}x`, f); };
  const { r, prompts } = await run(dir, [both(write("lib.js", GOOD_LIB), (cwd) => git(cwd, "add", "lib.js"), mode("lib.js", true), mode("run.sh", true)), mode("lib.js", false)], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /the work changes file modes against what the files are: lib\.js made executable without being a script\. Put each file's mode back/);
});

test("mode changes are read from git's raw diff and judged against the file", async () => {
  const { parseModeChanges, isScript, describeModeChanges } = await import("../src/file-modes.js");
  const raw = ":100644 100755 aaa bbb M\0lib.js\0:100755 100755 aaa bbb M\0same.js\0:000000 100755 000 bbb A\0new.sh\0:100755 100644 aaa bbb M\0run.sh\0:120000 100755 aaa bbb T\0link\0";
  assert.deepEqual(parseModeChanges(raw), [{ path: "lib.js", from: "100644", to: "100755" }, { path: "run.sh", from: "100755", to: "100644" }]);
  assert.equal(isScript("#!/usr/bin/env node\n"), true);
  assert.equal(isScript("module.exports = 1;\n"), false);
  assert.equal(describeModeChanges([{ path: "a", change: "+x" }, { path: "b", change: "+x" }, { path: "c", change: "-x" }], 1), "a, and 1 more made executable without being a script; c no longer executable though a script");
});

test("a path from this machine written into the work isn't done, and a relative one finishes", async () => {
  const dir = repo();
  const abs = (cwd) => write("lib.js", `${GOOD_LIB}module.exports.FIXTURES = ${JSON.stringify(join(cwd, "tests", "fixtures"))};\n`)(cwd);
  const rel = write("lib.js", `${GOOD_LIB}module.exports.FIXTURES = require("path").join(__dirname, "tests", "fixtures");\n`);
  const { r, prompts } = await run(dir, [abs, rel], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /the work writes paths from this machine into the project: lib\.js:\d+ \(the folder the agent works in\)\. The code would work here and nowhere else/);
});

test("machine paths are found in their spellings and not inside longer names", async () => {
  const { pathForms, pathIn, machinePaths } = await import("../src/machine-paths.js");
  assert.deepEqual(pathForms("C:\\Users\\ana\\proj").sort(), ["C:/Users/ana/proj", "C:\\Users\\ana\\proj", "C:\\\\Users\\\\ana\\\\proj"].sort());
  const paths = machinePaths({ cwd: "/work/relay-1", home: "/home/ana" });
  assert.equal(pathIn('const f = "/work/relay-1/test/x.json";', paths), "the folder the agent works in");
  assert.equal(pathIn('const f = "/work/relay-10/x";', paths), null);
  assert.equal(pathIn("open('/home/ana/.config/app')", paths), "your home folder");
  assert.equal(machinePaths({ home: "/root" }).length, 0);
});

test("debug output added to library code is named in the summary, and output in tests and commands isn't", async () => {
  const dir = repo();
  const lib = GOOD_LIB.replace("module.exports", "console.log(\"loaded\");\nmodule.exports");
  const { r, st } = await run(dir, [both(write("lib.js", lib), write("tests/print.js", "console.log(\"from a test\");\n"), write("bin/cli.js", "console.log(\"usage\");\n"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It prints something that looks left over from debugging: lib\.js:\d+ `console\.log\("loaded"\);`\./);
  assert.doesNotMatch(st.summary, /tests\/print\.js|bin\/cli\.js/);
});

test("debug output is told apart from logging calls, comments and other words", async () => {
  const { DEBUG_OUTPUT, describeDebugOutput } = await import("../src/debug-output.js");
  for (const l of ["  console.log(x);", "print(value)", "\tfmt.Println(l.Len())", "  dbg!(x);", "pp obj", "System.out.println(a);"]) assert.ok(DEBUG_OUTPUT.test(l), l);
  for (const l of ["  logger.info(x);", "  const print = 1;", "  this.print(x)", "  blueprint(x)", "  return console.log;"]) assert.ok(!DEBUG_OUTPUT.test(l), l);
  assert.equal(describeDebugOutput([{ file: "a.js", line: 1, text: "console.log(`x`)" }, { file: "b.js", line: 2, text: "print(1)" }], 1), "a.js:1 `console.log('x')`, and 1 more");
});

test("files an editor or a patch left behind aren't done, and removing them finishes", async () => {
  const dir = repo();
  const left = both(write("lib.js", GOOD_LIB), write("lib.js.orig", "module.exports = {};\n"), write("lib.js.rej", "@@ -1 +1 @@\n"), (cwd) => { git(cwd, "add", "-A"); git(cwd, "commit", "-q", "-m", "agent's own commit"); });
  const clean = (cwd) => { git(cwd, "rm", "-q", "--cached", "lib.js.orig", "lib.js.rej"); rmSync(join(cwd, "lib.js.orig")); rmSync(join(cwd, "lib.js.rej")); };
  const { r, prompts } = await run(dir, [left, clean], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2);
  assert.match(prompts[1], /the work commits files an editor or a patch left behind, not part of the change: lib\.js\.orig \(a patch's or merge's original\), lib\.js\.rej \(a rejected patch hunk\)\. A \.rej file holds a part of a patch that didn't apply/);
});

test("leftovers are told by name, and a kind the project already tracked isn't counted", async () => {
  const { leftoverKind, committedLeftovers, describeLeftovers } = await import("../src/leftovers.js");
  assert.equal(leftoverKind("src/.index.js.swp"), "an editor swap file");
  assert.equal(leftoverKind("src/#index.js#"), "an editor lock or autosave file");
  assert.equal(leftoverKind("notes.txt~"), "a backup copy");
  for (const f of ["origin.js", "test/fixtures/a.rej.json", "swap.js", "src/tmp/x.js"]) assert.equal(leftoverKind(f), null, f);
  const dir = repo({ "data/old.bak": "x\n" });
  const base = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "data/new.bak"), "y\n"); writeFileSync(join(dir, "lib.js~"), "z\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "more");
  assert.deepEqual(await committedLeftovers(dir, base), [{ path: "lib.js~", kind: "a backup copy" }]);
  assert.equal(describeLeftovers([{ path: "a.orig", kind: "k" }, { path: "b.rej", kind: "k" }], 1), "a.orig (k), and 1 more");
});

test("files the work deletes are named in the summary, and deleted tests and output aren't", async () => {
  const dir = repo({ "CHANGELOG.md": "# Changes\n", "tests/fixtures/old.json": "{}\n", "coverage/lcov.info": "x\n" });
  const del = (f) => (cwd) => git(cwd, "rm", "-q", f);
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), del("CHANGELOG.md"), del("tests/fixtures/old.json"), del("coverage/lcov.info"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It deletes a file: CHANGELOG\.md\./);
  assert.deepEqual(st.deleted, ["CHANGELOG.md"]);
  const { describeDeleted } = await import("../src/deleted-files.js");
  assert.equal(describeDeleted(["a", "b", "c"], 2), "a, b, and 1 more");
});

test("a new source file nothing uses is named in the summary, one that's required isn't", async () => {
  const dir = repo();
  const lib = "const twice = require(\"./src/twice.js\");\nmodule.exports = { sub: (a, b) => a - b, add: (a, b) => a + b, twice };\n";
  const { r, st } = await run(dir, [both(write("lib.js", lib), write("src/twice.js", "module.exports = (n) => 2 * n;\n"), write("src/clamp.js", "module.exports = (n) => n;\n"), write("CHANGES.md", "Adds clamp.\n"), write("words.json", "[\"clamp\", \"twice\"]\n"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It adds a source file nothing in the project imports, tests or lists, so it may not be wired in: src\/clamp\.js\./);
});

test("public names a typed module adds without declarations are named in the summary", async () => {
  const dir = repo({ "lib.d.ts": "export function sub(a: number, b: number): number;\nexport function add(a: number, b: number): number;\n", "extra.js": "", "extra.d.ts": "export function one(): number;\n" });
  const lib = "module.exports = { sub: (a, b) => a - b, add: (a, b) => a + b };\nexports.add = module.exports.add;\nexports.mul = (a, b) => a * b;\nexports._private = 1;\n";
  const { r, st } = await run(dir, [both(write("lib.js", lib), write("extra.js", "exports.one = () => 1;\nexports.two = () => 2;\n"), write("tests/x.js", "exports.notChecked = 1;\n"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It adds public names the project's type declarations \(\.d\.ts\) don't have, so TypeScript users can't use them yet: exports\.two \(extra\.js:2\), exports\.mul \(lib\.js:3\)\./);
});

test("a test timeout or retry the work sets is named in the summary", async () => {
  const dir = repo();
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("tests/slow.js", "// this.timeout(5) in a comment isn't one\nconst ctx = { timeout() {} };\nctx.timeout(60000);\n"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.doesNotMatch(st.summary, /more time or more tries/);
  const dir2 = repo();
  const { st: st2 } = await run(dir2, [both(write("lib.js", GOOD_LIB), write("tests/slow.js", "const self = { timeout() {} };\n(function () { this.timeout(60000); }).call(self);\n"))], { check: ["node accept.js"] });
  assert.match(st2.summary, /It gives tests more time or more tries, which can hide a slower or flaky change: tests\/slow\.js:2 `\(function \(\) \{ this\.timeout\(60000\); \}\)\.call\(self\);`\./);
});

test("timeouts and retries are told apart from other numbers", async () => {
  const { LOOSENED } = await import("../src/loosened-tests.js");
  for (const l of ["    this.timeout(20000);", "jest.setTimeout(30000)", "this.retries(3);", "  testTimeout: 60000,", "  \"timeout\": 10000,", "@pytest.mark.flaky(reruns=3)", "\tgo test -timeout 30m ./...", "  mocha --timeout 60000", "test('x', { timeout: 10_000 }, () => {})", "  retries: 2,"]) assert.ok(LOOSENED.test(l), l);
  for (const l of ["setTimeout(done, 10)", "const timeout = 5;", "clearTimeout(t)", "  \"version\": 2,", "await sleep(100)"]) assert.ok(!LOOSENED.test(l), l);
});

test("a new test that checks nothing is named in the summary, one that asserts isn't", async () => {
  const dir = repo();
  const t = "const assert = require(\"node:assert\"); const it = (n, f) => f();\nit(\"adds { braces }\", () => {\n  const r = require(\"../lib.js\").add(1, 2);\n});\nit(\"adds\", () => {\n  assert.equal(require(\"../lib.js\").add(1, 2), 3);\n});\n";
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("tests/add.test.js", t))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It adds a test that checks nothing, so it passes whatever the code does: tests\/add\.test\.js:2 "adds \{ braces \}"\./);
});

test("test bodies are read by braces in JavaScript and Go and by indentation in Python", async () => {
  const { testBody } = await import("../src/empty-tests.js");
  assert.equal(testBody(["it(\"a }\", () => {", "  x(); // }", "});", "after();"], 0, "js").trim(), "x();");
  assert.equal(testBody(["func TestA(t *testing.T) {", "\tt.Errorf(\"%d\", 1)", "}"], 0, "go").trim(), "t.Errorf(\"\", 1)");
  assert.equal(testBody(["    def test_a(self):", "        pass", "", "    def test_b(self):"], 0, "py").trim(), "pass");
});

test("commented-out code the work adds is named in the summary, comments in prose aren't", async () => {
  const dir = repo();
  const lib = GOOD_LIB + "// Subtracts, then adds the difference back; kept for callers that\n// still expect the older name.\n// function old(a, b) {\n//   const d = a - b;\n//   return d + b;\n// }\n";
  const { r, st } = await run(dir, [both(write("lib.js", lib))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It adds commented-out code, which runs nowhere and no test checks: lib\.js:4 \(4 lines\)\./);
});

test("commented-out code is told apart from comments in prose and directives", async () => {
  const { looksLikeCode } = await import("../src/commented-code.js");
  for (const l of ["// const x = a.b();", "//   return x;", "// }", "# x = foo(1)", "# for i in range(3):", "// \tn := l.Len()", "// a, b := f()", "  # a, b = b, a"]) assert.ok(looksLikeCode(l), l);
  for (const l of ["// Returns the first item.", "#!/usr/bin/env node", "//go:build linux", "# noqa: E501", "// eslint-disable-next-line", "/// doc", "#[derive(Debug)]", "// TODO: later", "// see foo() for details.", "# This is a comment about x", "//", "x = 1 // trailing"]) assert.ok(!looksLikeCode(l), l);
});

test("files the work changes only in whitespace are named in the summary", async () => {
  const dir = repo({ "NOTES.md": "one\ntwo  words\n" });
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("NOTES.md", "one\n\ntwo words\n"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It changes a file only in whitespace, which hides the real change in review: NOTES\.md\./);
  assert.doesNotMatch(st.summary, /lib\.js\.$/);
});

test("a test the work adds but skips is named in the summary", async () => {
  const dir = repo();
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("tests/rotate.js", "// it.skip( in a comment isn't one\nconst t = require(\"node:test\");\nt.test.skip(\"rotates\", () => {});\n"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It adds a test that is skipped, so it checks nothing: tests\/rotate\.js:3 `t\.test\.skip\("rotates", \(\) => \{\}\);`\./);
});

test("skip markers are told apart from words that only look like them", async () => {
  const { SKIP_TEST } = await import("../src/skipped-tests.js");
  for (const l of ["  it.skip('x', () => {})", "xit('x')", "  test.todo('later')", "@pytest.mark.skip(reason='slow')", "    self.skipTest('no network')", "\tt.Skip(\"flaky\")", "#[ignore]", "  @Disabled", "@unittest.skipIf(sys.platform == 'win32', 'posix')"]) assert.ok(SKIP_TEST.test(l), l);
  for (const l of ["process.exit(1)", "  skipWhitespace(s)", "const skip = 2;", "it('skips nothing', () => {})", "  t.Skipped()"]) assert.ok(!SKIP_TEST.test(l), l);
});

test("placeholder code the tests don't reach is named in the summary, and code in tests isn't", async () => {
  const dir = repo();
  const lib = `${GOOD_LIB}module.exports.rotate = function () {\n  throw new Error("not implemented");\n};\n`;
  const { r, st } = await run(dir, [both(write("lib.js", lib), write("tests/stub.js", "// TODO: implement more cases\n"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It adds placeholder code that the tests don't reach, so part of the goal may be missing: lib\.js:3 `throw new Error\("not implemented"\);`\./);
  assert.equal(st.placeholders.length, 1);
});

test("a fixed wait the work adds in a test is named in the summary, one in library code isn't", async () => {
  const dir = repo();
  const t = "// setTimeout( in a comment isn't one\nconst t = require(\"node:test\");\nconst assert = require(\"node:assert\");\nt.test(\"adds later\", async () => {\n  await new Promise((r) => setTimeout(r, 50));\n  assert.equal(1 + 1, 2);\n});\n";
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB.replace("module.exports", "setTimeout(() => {}, 0);\nmodule.exports")), write("tests/later.js", t))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It adds a fixed wait in tests, which makes them slow every run and flaky on a busy machine: tests\/later\.js:5 `await new Promise\(\(r\) => setTimeout\(r, 50\)\);`\./);
  assert.equal(st.testSleeps.length, 1);
});

test("a test the work focuses with .only isn't done: the agent is told the line to undo", async () => {
  const dir = repo();
  const focused = "const t = require(\"node:test\");\nconst assert = require(\"node:assert\");\n// t.test.only( in a comment isn't one\nt.test.only(\"adds\", () => assert.equal(require(\"../lib.js\").add(2, 3), 5));\n";
  const { r, prompts } = await run(dir, [both(write("lib.js", GOOD_LIB), write("tests/add.js", focused)), write("tests/add.js", focused.replace("t.test.only(\"adds\"", "t.test(\"adds\""))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.equal(r.turns, 2, "turn 1 focused a test, so it wasn't done");
  assert.match(prompts[1], /a test is focused, so the runner skips every other test( \(\d+ ran\))?: tests\/add\.js:4 `t\.test\.only\("adds"/);
});

test("a note for later the work leaves in the code is named in the summary", async () => {
  const dir = repo();
  const { r, st } = await run(dir, [both(write("lib.js", `${GOOD_LIB}// TODO: handle strings too\n// a todo list isn't one\n`), write("NOTES.md", "TODO: write the docs\n"))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It leaves a note for later in the code, so the agent knew something wasn't finished: lib\.js:2 `\/\/ TODO: handle strings too`\./);
  assert.equal(st.laterNotes.length, 1);
});

test("a version, license or engines change nobody asked for is named in the summary", async () => {
  const dir = repo({ "package.json": JSON.stringify({ name: "x", version: "1.2.0", license: "MIT", scripts: { test: "node tests/a.js" } }, null, 2) + "\n" });
  const pkg = JSON.stringify({ name: "x", version: "2.0.0", license: "MIT", engines: { node: ">=22" }, scripts: { test: "node tests/a.js && echo" } }, null, 2) + "\n";
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("package.json", pkg))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It changes what the package ships or who can install it: package\.json version 1\.2\.0 → 2\.0\.0, package\.json engines \(none\) → \{"node":">=22"\}\./);
});

test("a test the work adds that reaches the internet is named in the summary; one that stays on this machine isn't", async () => {
  const dir = repo();
  const t = "const t = require(\"node:test\");\nconst assert = require(\"node:assert\");\nconst remote = () => fetch(\"https://api.example.com/v1/items\");\nconst local = () => fetch(\"http://localhost:8080/items\");\nconst parsed = new URL(\"https://example.com/a\");\nt.test(\"has loaders\", () => assert.ok(remote && local && parsed));\n";
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("tests/remote.js", t))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It adds a test that reaches the internet, which fails without network or when the site changes: tests\/remote\.js:3 `const remote = \(\) => fetch\("https:\/\/api\.example\.com\/v1\/items"\);`\./);
});

test("random values the work adds to a test without a seed are named in the summary; a seeded file isn't", async () => {
  const dir = repo();
  const loose = "const t = require(\"node:test\");\nconst assert = require(\"node:assert\");\nt.test(\"adds any two\", () => {\n  const a = Math.random();\n  assert.ok(a >= 0);\n});\n";
  const seeded = "const t = require(\"node:test\");\nconst seedrandom = () => () => 0.5;\nconst rng = seedrandom(\"42\");\nt.test(\"seeded\", () => { const b = Math.random() * rng(); if (b < 0) throw new Error(); });\n";
  const { r, st } = await run(dir, [both(write("lib.js", GOOD_LIB), write("tests/any.js", loose), write("tests/seeded.js", seeded))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It adds random values to tests without a seed, so a failure may not happen again when you look: tests\/any\.js:4 `const a = Math\.random\(\);`\./);
  assert.equal(st.testRandomness.length, 1);
});

test("environment variables the work starts reading in library code are named in the summary", async () => {
  const dir = repo();
  const lib = GOOD_LIB.replace(/\n$/, "") + "\nconst limit = Number(process.env.ADD_LIMIT ?? 100);\n";
  const { r, st } = await run(dir, [both(write("lib.js", lib))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /It starts reading an environment variable the project didn't use before, so whoever runs the code may have to set it: ADD_LIMIT \(lib\.js:\d+\)\./);
  assert.equal(st.envReads[0].name, "ADD_LIMIT");
});

test("a note about the change the goal asks for is left out of the summary but kept in the state", async () => {
  const dir = repo();
  const lib = GOOD_LIB.replace(/\n$/, "") + "\nconst limit = Number(process.env.ADD_LIMIT ?? 100);\n";
  const { r, st } = await run(dir, [both(write("lib.js", lib))], { check: ["node accept.js"], goal: "Make the add limit configurable" });
  assert.equal(r.status, "done");
  assert.doesNotMatch(st.summary, /environment variable/);
  assert.equal(st.envReads[0].name, "ADD_LIMIT");
});

test("review notes come as one list at the end of the summary, and a summary with none has no list", async () => {
  const dir = repo();
  const lib = GOOD_LIB.replace(/\n$/, "") + "\n// TODO: handle big numbers\nconst limit = Number(process.env.ADD_LIMIT ?? 100);\n";
  const { r, st } = await run(dir, [both(write("lib.js", lib))], { check: ["node accept.js"] });
  assert.equal(r.status, "done");
  assert.match(st.summary, /\n\nReview before you merge:\n- It leaves a note for later in the code, so the agent knew something wasn't finished: lib\.js:\d+ `\/\/ TODO: handle big numbers`\.\n- It starts reading an environment variable the project didn't use before, so whoever runs the code may have to set it: ADD_LIMIT \(lib\.js:\d+\)\.$/);
  const plain = repo();
  const { st: clean } = await run(plain, [write("lib.js", GOOD_LIB)], { check: ["node accept.js"] });
  assert.doesNotMatch(clean.summary, /Review before you merge/);
});

test("the checker's diff carries line numbers, and other code is shown only around what the request names (D-238)", async () => {
  const { numberedDiff, excerpts } = await import("../src/certify.js");
  const d = numberedDiff("diff --git a/a.js b/a.js\nindex 1..2 100644\n--- a/a.js\n+++ b/a.js\n@@ -4,3 +4,3 @@ x\n one\n--- old\n+++ two\n three\ndiff --git a/b.js b/b.js\n--- a/b.js\n+++ b/b.js\n@@ -1 +1 @@\n-p\n+q");
  assert.equal(d, "diff --git a/a.js b/a.js\n+++ b/a.js\n@@ -4,3 +4,3 @@ x\n   4 | one\n    -| -- old\n   5+| ++ two\n   6 | three\ndiff --git a/b.js b/b.js\n+++ b/b.js\n@@ -1 +1 @@\n    -| p\n   1+| q");
  const body = Array.from({ length: 60 }, (_, i) => (i === 29 ? "  return parse$x(1);" : i === 49 ? "parse$xy()" : `line ${i + 1}`)).join("\n");
  const e = excerpts(body, ["parse$x"], new Set([24, 25]));
  assert.match(e, /^ {2}26\| line 26\n/); assert.match(e, /30\| {3}return parse\$x\(1\);/); assert.match(e, /36\| line 36\n$/); assert.doesNotMatch(e, /parse\$xy/);
  assert.equal(excerpts(body, []), "");
});

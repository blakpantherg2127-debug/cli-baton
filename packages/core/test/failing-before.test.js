// D-193: tests that already failed before a relay started. Every prompt names them; done still needs
// them to pass unless --ignore-failing-before says they aren't the task; a relay stuck on them alone
// says so, and `report` counts the ones a finished relay left failing. Stand-in agents, a real git repo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay, writeRelay, turnPrompt, failingAtBaseline, passesTask, failingBeforeNote } from "../src/relay.js";
import { overnightReport, renderOvernight } from "../src/overnight.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const quiet = { verifyRequirements: false, out: { write() {} } };

// Two tests: the task's own ("needs 3 steps") and one that fails for a reason outside the code.
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "failing-before-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "tests.js"), `const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;
const fail = []; if (n < 3) fail.push('needs 3 steps'); if (!require('fs').existsSync('tool.ok')) fail.push('the tool is installed');
for (const f of fail) console.log('not ok 1 - ' + f);
console.log('# pass ' + (2 - fail.length) + '\\n# fail ' + fail.length); process.exit(fail.length ? 1 : 0);
`);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

function writer(log) {
  return { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    log.push(req.prompt);
    writeFileSync(join(req.cwd, "steps.txt"), "a\nb\nc\n");
    return { text: "wrote the steps", usage: { input: 1, output: 1 } };
  } };
}

async function setup(agents) {
  const dir = repo();
  const clock = { t: Date.parse("2026-12-21T10:00:00Z") };
  const gw = await createGateway({ adapters: agents, detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
  return { dir, gw, clock };
}
const run = (gw, dir, clock, extra) => relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node tests.js", setup: "none", now: () => clock.t, sleep: async () => assert.fail("no wait"), ...extra });

test("by default every prompt names the tests that failed before, done still needs them, and a relay stuck on them says how to go on", async () => {
  const log = [];
  const { dir, gw, clock } = await setup([writer(log)]);
  try {
    const r = await run(gw, dir, clock, { maxTurns: 2 });
    assert.notEqual(r.status, "done");
    const st = readRelay(gw);
    assert.deepEqual(st.failingBefore.sort(), ["needs 3 steps", "the tool is installed"]);
    assert.equal(log.length, 2);
    for (const p of log) assert.match(p, /These 2 tests already failed before any change: .*`the tool is installed`.*If one fails for a reason outside the code/s);
    assert.match(st.summary, /Every test still failing already failed before the relay started \(`the tool is installed`\)\. If they aren't part of the task, `cli-baton relay --resume --ignore-failing-before` finishes without them\./);
    // --resume with the flag finishes without them, and says so.
    const r2 = await run(gw, dir, clock, { resume: true, goal: undefined, ignoreFailingBefore: true });
    assert.equal(r2.status, "done", readRelay(gw).summary);
    const done = readRelay(gw);
    assert.match(done.summary, /passes but for the tests that failed before.*1 test was already failing before the relay started \(left out with --ignore-failing-before\)\./s);
    assert.deepEqual(done.leftFailing, ["the tool is installed"]);
  } finally { await gw.close(); }
});

test("--ignore-failing-before: the agent is told to leave them alone and done doesn't wait for them; a test the goal names is still the work", async () => {
  const log = [];
  const { dir, gw, clock } = await setup([writer(log)]);
  try {
    const r = await run(gw, dir, clock, { ignoreFailingBefore: true });
    assert.equal(r.status, "done", readRelay(gw).summary);
    assert.equal(readRelay(gw).turns.length, 1);
    assert.match(log[0], /already failed before any change and are not part of this task: .*Leave them alone/s);
  } finally { await gw.close(); }
  // The goal names "the tool is installed": it stays part of the task.
  const log2 = [];
  const b = await setup([writer(log2)]);
  try {
    const r = await run(b.gw, b.dir, b.clock, { ignoreFailingBefore: true, goal: "Write three steps and make sure the tool is installed.", maxTurns: 1 });
    assert.notEqual(r.status, "done");
    assert.match(log2[0], /also failed before, and the task names it, so it is part of the work: `the tool is installed`/);
  } finally { await b.gw.close(); }
});

test("the rules: only named failures count, a run passes the task only on excused failures, and no note without them", () => {
  assert.deepEqual(failingAtBaseline({ exitCode: 1, failed: 3, passed: 0, failures: [{ name: "a" }] }), [], "a failure without a name can't be told apart");
  assert.deepEqual(failingAtBaseline({ exitCode: 0, failed: 0, passed: 2, failures: [] }), []);
  const st = { goal: "Add a flag.", failingBefore: ["the cache warms up", "a"], turns: [] };
  const t = { exitCode: 1, failed: 2, passed: 3, failures: [{ name: "the cache warms up" }, { name: "a" }] };
  assert.equal(passesTask(st, t), false, "not without --ignore-failing-before");
  assert.equal(passesTask({ ...st, ignoreFailingBefore: true }, t), true);
  assert.equal(passesTask({ ...st, ignoreFailingBefore: true }, { ...t, failed: 2, failures: [{ name: "a" }, { name: "new" }] }), false, "a new failure still counts");
  assert.equal(passesTask({ ...st, ignoreFailingBefore: true }, { ...t, failed: 3 }), false, "an unnamed failure still counts");
  assert.equal(passesTask({ ...st, goal: "Fix the cache warms up test.", ignoreFailingBefore: true }, t), false, "a test the goal names is still the work");
  assert.equal(failingBeforeNote({ turns: [] }), "");
  assert.doesNotMatch(turnPrompt({ goal: "Add a flag.", verify: "npm test", turns: [] }, null), /already failed/);
});

test("report counts the tests a finished relay left failing with --ignore-failing-before", async () => {
  const proj = realpathSync(mkdtempSync(join(tmpdir(), "night-fb-")));
  const NOW = Date.parse("2026-12-21T08:00:00Z");
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, id: "a", repo: proj, goal: "Add a flag", branch: "baton/relay-a", status: "done", startedAt: NOW - 3600000, endedAt: NOW - 1800000, verification: { ok: true }, leftFailing: ["x", "y"], turns: [] });
  const r = await overnightReport({ projects: [{ name: "widget", path: proj, stateDir: join(proj, ".clibaton") }], since: NOW - 7200000, now: NOW, merged: async () => null });
  assert.deepEqual(r.alreadyFailing, [{ project: "widget", id: "a", tests: 2 }]);
  assert.match(renderOvernight(r), /widget · relay a: 2 tests were already failing before the relay started \(left out with --ignore-failing-before; worth a look\)\./);
});

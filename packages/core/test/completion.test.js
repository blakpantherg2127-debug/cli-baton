// Completion correctness (D-142): the false dones seen on real agents, reproduced with stand-ins.
// A repo exports add(); the user asks for multiply(); the agent answers "Done." without editing.
// The existing tests pass, so the tests alone can't tell the task isn't done.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { GatewayError } from "../src/errors.js";
import { relay, readRelay } from "../src/relay.js";

/** The agents a test names, plus the read-only checkers it set up: since D-356 a check stays with the named agents. */
const withJudges = (gw, on) => [...on, ...gw.status().targets.filter((t) => !t.capabilities?.agentMode).map((t) => t.target)];

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const quiet = { out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} };
const GOAL = "Add a multiply(a, b) function to math.js that returns the product of a and b, and export it.";

function mathRepo() {
  const dir = mkdtempSync(join(tmpdir(), "relay-math-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "math.js"), "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n");
  // The project's own tests: they cover add() only, so they pass before and after.
  writeFileSync(join(dir, "test.js"), "const { add } = require('./math');\nif (add(2, 3) !== 5) { console.log('not ok 1 - add\\n# pass 0\\n# fail 1'); process.exit(1); }\nconsole.log('ok 1 - add\\n# pass 1\\n# fail 0');\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/** An agent that says it's done and edits nothing; asked to verify, it vouches for its own work. */
function lazy(id, log = []) {
  return { id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      log.push({ id, prompt: req.prompt, schema: Boolean(req.schema), mode: req.mode });
      if (req.schema) return { text: JSON.stringify({ requirements: [{ id: "R1", met: true, evidence: [{ file: "math.js", line: 5, quote: "module.exports = { add, multiply };" }] }], approve: true, issues: [] }), usage: { input: 1, output: 1 } };
      return { text: "Done. multiply() is in math.js.", usage: { input: 1, output: 1 } };
    } };
}

/** An agent that does the work. */
function worker(id, log = []) {
  return { id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      log.push({ id, prompt: req.prompt, schema: Boolean(req.schema) });
      writeFileSync(join(req.cwd, "math.js"), "function add(a, b) {\n  return a + b;\n}\n\nfunction multiply(a, b) {\n  return a * b;\n}\n\nmodule.exports = { add, multiply };\n");
      return { text: "Added multiply.", usage: { input: 1, output: 1 } };
    } };
}

/** A read-only verifier or reviewer that answers with the given verdicts in turn. */
function judge(id, answers, log = []) {
  return { id, kind: "cli", capabilities: () => ({ agentMode: false, structuredOutput: "prompt" }),
    async invoke(req) { log.push({ id, prompt: req.prompt }); const a = answers.length > 1 ? answers.shift() : answers[0]; if (a instanceof Error) throw a; return { text: JSON.stringify(typeof a === "function" ? a(req) : a), usage: { input: 1, output: 1 } }; } };
}

async function gateway(dir, adapters, clock) {
  return createGateway({ adapters, detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(adapters.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
}

test("repro: --review, the agent edits nothing, no other agent can review: not done", async () => {
  const clock = { t: Date.parse("2026-12-18T05:00:00Z") };
  const dir = mathRepo();
  const gw = await gateway(dir, [lazy("aa")], clock);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: GOAL, verify: "node test.js", review: true, now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
    assert.notEqual(r.status, "done", `relay said done: ${readRelay(gw).summary}`);
  } finally { await gw.close(); }
});

test("repro: --review, the reviewer rejects after the last round: not done", async () => {
  const clock = { t: Date.parse("2026-12-18T05:00:00Z") };
  const dir = mathRepo();
  const no = { requirements: [{ id: "R1", met: false, missing: "multiply is not defined" }], approve: false, issues: ["multiply() is missing from math.js"] };
  const gw = await gateway(dir, [lazy("aa"), judge("rev", [no])], clock);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: GOAL, verify: "node test.js", on: withJudges(gw, ["aa"]), review: true, reviewRounds: 2, now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
    assert.notEqual(r.status, "done", `relay said done: ${readRelay(gw).summary}`);
  } finally { await gw.close(); }
});

// What a checker answers when the work really holds: a command that calls multiply and checks it.
const CHECK = `node -e "const m=require('./math');process.exit(m.multiply(2,3)===6?0:1)"`;
const yes = { requirements: [{ id: "R1", met: true, check: CHECK, evidence: [{ file: "math.js", line: 5, quote: "function multiply(a, b) {" }] }], approve: true, issues: [] };
const run = (gw, dir, clock, extra = {}) => relay(gw, { ...quiet, cwd: dir, goal: GOAL, verify: "node test.js", now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, ...extra });
const start = () => ({ t: Date.parse("2026-12-18T05:00:00Z") });

test("completion: a separate read-only check backs each requirement with evidence, then it's done", async () => {
  const clock = start(), dir = mathRepo(), log = [];
  const gw = await gateway(dir, [worker("aa"), judge("chk", [yes], log)], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]) });
    assert.equal(r.status, "done", readRelay(gw).summary);
    const st = readRelay(gw);
    assert.match(st.summary, /What was asked:\n {2}✓ R1 .*`node -e .*` passes; shown at math\.js:5/);
    assert.match(log[0].prompt, /R1 \(requirement\): Add a multiply/);
    assert.match(log[0].prompt, / {3}5[+ ]\| function multiply\(a, b\) \{/, "the checker sees the code with line numbers");
    assert.equal(st.ledger.items[0].evidence.at(-1).kind, "check");
  } finally { await gw.close(); }
});

test("completion: no change and a check that vouches with quotes that aren't there: repaired, then unverified (exit 4)", async () => {
  const clock = start(), dir = mathRepo(), log = [];
  const fake = { requirements: [{ id: "R1", met: true, evidence: [{ file: "math.js", line: 5, quote: "module.exports = { add, multiply };" }] }] };
  const gw = await gateway(dir, [lazy("aa", log), judge("chk", [fake])], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), verifyRounds: 1, stallTurns: 9 });
    assert.equal(r.status, "unverified", readRelay(gw).summary);
    const { exitCodeFor } = await import("../src/relay.js");
    assert.equal(exitCodeFor(r.status), 4);
    const st = readRelay(gw);
    assert.match(st.summary, /isn't shown to do what was asked: R1 .*no file changed, and the verifier gave no command/);
    assert.match(log.find((l) => /separate check of what was asked/.test(l.prompt))?.prompt ?? "", /- Add a multiply/, "the next turn is told what is missing");
    assert.equal(st.turns.length, 2, "one repair turn (--verify-rounds 1), then it stops");
  } finally { await gw.close(); }
});

test("completion: no change is done only with a command that shows the objective already holds", async () => {
  const clock = start(), dir = mathRepo();
  const already = { requirements: [{ id: "R1", met: true, check: `node -e "process.exit(require('./math').add(2,3)===5?0:1)"` }] };
  const gw = await gateway(dir, [lazy("aa"), judge("chk", [already])], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), goal: "Make sure math.js exports add(a, b), which returns the sum." });
    assert.equal(r.status, "done", readRelay(gw).summary);
  } finally { await gw.close(); }
});

test("completion: a project check that failed before any change doesn't send finished work back; one the work broke does (D-263)", async () => {
  for (const [script, status] of [["process.exit(2)", "done"], ["process.exit(require('./math').multiply?2:0)", "unverified"]]) {
    const clock = start(), dir = mathRepo(), log = [], notes = [];
    writeFileSync(join(dir, "types.js"), script);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "m", version: "1.0.0", private: true, scripts: { "check:api": "node types.js" } }));
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "scripts");
    const answer = (req) => ({ requirements: [...req.prompt.matchAll(/^\W*(R\d+) \(/gm)].map(([, id]) => ({ id, met: true, evidence: [{ file: "math.js", line: 6, quote: "return a * b;" }], ...(id === "R2" ? { check: "npm run check:api" } : {}) })) });
    const gw = await gateway(dir, [worker("aa", log), judge("chk", [answer])], clock);
    try {
      const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), goal: `${GOAL} Keep \`npm run check:api\` passing.`, verifyRounds: 1, stallTurns: 9, setup: "none", info: (l) => notes.push(l) });
      assert.equal(r.status, status, readRelay(gw).summary);
      if (status === "done") assert.equal(log.filter((l) => !l.schema).length, 1, "one turn, not sent back");
      assert.equal(git(dir, "worktree", "list").split("\n").length, 1, "the copy it was tried in is gone");
    } finally { await gw.close(); }
  }
});

test("completion: a checker's command that changes files doesn't count, and its changes are undone", async () => {
  const clock = start(), dir = mathRepo();
  const sneaky = { requirements: [{ id: "R1", met: true, check: "echo 'module.exports = { multiply: (a, b) => a * b };' > math.js && node -e \"process.exit(require('./math').multiply(2,3)===6?0:1)\"" }] };
  const gw = await gateway(dir, [lazy("aa"), judge("chk", [sneaky])], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), verifyRounds: 0 });
    assert.equal(r.status, "unverified");
    assert.match(readRelay(gw).summary, /changed files, so it doesn't count/);
    assert.match(readFileSync(join(dir, "math.js"), "utf8"), /module\.exports = \{ add \};/, "math.js is back as committed");
  } finally { await gw.close(); }
});

test("completion: --review approval binds to the exact commit and the requirements as they stand", async () => {
  const clock = start(), dir = mathRepo();
  const gw = await gateway(dir, [worker("aa"), judge("rev", [yes])], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), review: true });
    assert.equal(r.status, "done", readRelay(gw).summary);
    const st = readRelay(gw);
    assert.equal(st.approval.commit, git(dir, "rev-parse", "HEAD"));
    assert.equal(st.approval.rev, st.ledger.rev);
    assert.equal(st.approval.by, "rev");
    assert.match(st.summary, /Reviewed and approved by rev on this commit/);
  } finally { await gw.close(); }
});

test("completion: --review approval without evidence for a requirement is not an approval", async () => {
  const clock = start(), dir = mathRepo();
  const rubber = { requirements: [{ id: "R1", met: true }], approve: true, issues: [] };
  const gw = await gateway(dir, [worker("aa"), judge("rev", [rubber])], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), review: true, reviewRounds: 1 });
    assert.equal(r.status, "changes-requested", readRelay(gw).summary);
    assert.match(readRelay(gw).summary, /R1 isn't shown to hold \(the verifier gave no evidence\)/);
  } finally { await gw.close(); }
});

test("completion: --review never takes the implementer's own tool as the reviewer, even with --review-by", async () => {
  const clock = start(), dir = mathRepo();
  const gw = await gateway(dir, [worker("aa")], clock);
  try {
    const notes = [];
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), review: true, reviewBy: "aa", notify: (n) => notes.push(n) });
    assert.equal(r.status, "needs-review");
    assert.equal(notes.at(-1).page, "home", "a click on an ending that needs you opens Home, not Finished (D-396)");
    assert.match(readRelay(gw).summary, /--review-by names no agent other than aa/);
  } finally { await gw.close(); }
});

test("completion: a reviewer at its limit is waited for until its real reset, then asked again", async () => {
  const clock = start(), dir = mathRepo();
  const resetAt = clock.t + 2 * 3600000;
  const gw = await gateway(dir, [worker("aa"), judge("rev", [new GatewayError("rev: usage limit reached", { code: "QUOTA_LIMIT", untilMs: resetAt }), yes])], clock);
  const notes = [];
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), review: true, notify: (n) => notes.push(n) });
    assert.equal(r.status, "done", readRelay(gw).summary);
    assert.ok(clock.t >= resetAt, "it waited for the reset, not a guess");
    assert.ok(notes.some((n) => /waiting for the reviewer/.test(n.title)));
    assert.equal(notes.at(-1).page, "finished", "a click on a finished task opens Finished (D-396)");
  } finally { await gw.close(); }
});

test("completion: in a queue, a reviewer at its limit frees the worker; the resume asks again before any turn", async () => {
  const clock = start(), dir = mathRepo(), log = [];
  const resetAt = clock.t + 3600000;
  const gw = await gateway(dir, [worker("aa", log), judge("rev", [new GatewayError("rev: usage limit reached", { code: "QUOTA_LIMIT", untilMs: resetAt }), yes])], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), review: true, yieldOnWait: true });
    assert.equal(r.status, "waiting");
    assert.ok(r.until > resetAt);
    assert.equal(readRelay(gw).pendingApproval.kind, "review");
    clock.t = r.until;
    const turns = log.length;
    const r2 = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), review: true, resume: true });
    assert.equal(r2.status, "done", readRelay(gw).summary);
    assert.equal(log.length, turns, "no agent turn ran: the waiting approval was asked for first");
  } finally { await gw.close(); }
});

test("completion: needs-review persists; resumed once a reviewer is set up, it finishes on the approval", async () => {
  const clock = start(), dir = mathRepo(), log = [];
  const gw = await gateway(dir, [worker("aa", log)], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), review: true });
    assert.equal(r.status, "needs-review");
    assert.equal(readRelay(gw).pendingApproval.commit, git(dir, "rev-parse", "HEAD"));
  } finally { await gw.close(); }
  const gw2 = await gateway(dir, [worker("aa", log), judge("rev", [yes])], clock);
  try {
    const turns = log.length;
    const r = await run(gw2, dir, clock, { on: withJudges(gw2, ["aa"]), review: true, resume: true });
    assert.equal(r.status, "done", readRelay(gw2).summary);
    assert.equal(log.length, turns);
  } finally { await gw2.close(); }
});

test("completion: a correction supersedes the old requirement, makes its evidence stale and reaches the next turn", async () => {
  const clock = start(), dir = mathRepo(), log = [];
  const gw = await gateway(dir, [worker("aa", log), judge("chk", [yes])], clock);
  try {
    assert.equal((await run(gw, dir, clock, { on: withJudges(gw, ["aa"]) })).status, "done");
  } finally { await gw.close(); }
  // The user changes their mind; the old evidence was for the old requirement.
  const no = { requirements: [{ id: "R2", met: false, missing: "multiply still returns a number" }] };
  const gw2 = await gateway(dir, [worker("aa", log), judge("chk", [no])], clock);
  try {
    const st0 = readRelay(gw2);
    st0.status = "stuck"; // reopenable, as `--resume` after a stop
    const { writeRelay } = await import("../src/relay.js");
    writeRelay(gw2, st0);
    const r = await run(gw2, dir, clock, { on: withJudges(gw2, ["aa"]), resume: true, correct: ["Actually, multiply should return a string instead of a number."], verifyRounds: 0 });
    assert.equal(r.status, "unverified");
    const st = readRelay(gw2);
    assert.equal(st.ledger.items.find((i) => i.id === "R1").status, "superseded");
    assert.equal(st.ledger.rev, 2);
    assert.match(log.at(-1).prompt, /The user corrected the task[\s\S]*Actually, multiply should return a string/);
    assert.match(st.summary, /~ R1 .* \(superseded by R2; still asked: R3\)/);
  } finally { await gw2.close(); }
});

test("completion: a commit hook that changes what is committed gets the tests run again on the commit", async () => {
  const clock = start(), dir = mathRepo();
  // A hook that rewrites math.js and stages it: what is committed is not what the agent tested.
  writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nprintf 'module.exports = {};\\n' > math.js && git add math.js\n", { mode: 0o755 });
  const gw = await gateway(dir, [worker("aa")], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), verifyRequirements: false, maxTurns: 2 });
    assert.notEqual(r.status, "done", readRelay(gw).summary);
    assert.equal(readRelay(gw).turns[0].tests.failed, 1, "the turn's result is the run on the commit");
  } finally { await gw.close(); }
});

test("completion: exit codes; only done is 0, and a queue is 0 only when every task is done", async () => {
  const { exitCodeFor, queueExitCode, relayTitle } = await import("../src/relay-status.js");
  assert.deepEqual(["done", "stuck", "limit", "unavailable", "needs-review", "changes-requested", "unverified", "paused", "waiting"].map(exitCodeFor), [0, 1, 1, 1, 3, 3, 4, 5, 5]);
  assert.equal(queueExitCode({ status: "done", done: 2, total: 2, tasks: [] }), 0);
  assert.equal(queueExitCode({ status: "paused", done: 1, total: 2 }), 5, "a paused queue is never success");
  assert.equal(queueExitCode({ status: "done", done: 1, total: 3, tasks: [{ status: "done" }, { status: "unverified" }, { status: "needs-review" }] }), 3);
  assert.equal(queueExitCode({ status: "done", done: 1, total: 2, tasks: [{ status: "unverified" }, { status: "stuck" }] }), 1);
  assert.equal(queueExitCode({ status: "done", done: 1, total: 2, tasks: [{ status: "unverified" }] }), 4);
  assert.match(relayTitle("needs-review"), /review/i);
  assert.doesNotMatch(relayTitle("unverified"), /^done/i);
});

test("completion: in a worktree, what was asked is reported from the commit before the worktree is removed", async () => {
  const clock = start(), dir = mathRepo(), wtDir = mkdtempSync(join(tmpdir(), "relay-wt-"));
  const gw = await gateway(dir, [worker("aa"), judge("chk", [yes])], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), worktree: true, id: "w1", worktreeDir: wtDir, setup: "none" });
    assert.equal(r.status, "done", readRelay(gw, "w1")?.summary);
    const st = readRelay(gw, "w1");
    assert.ok(st.worktreeRemoved, "the finished worktree is removed");
    assert.match(st.summary, /What was asked:\n {2}✓ R1 /, st.summary);
  } finally { await gw.close(); }
});

test("completion: a correction drops only the parts of a requirement it is about (D-143)", async () => {
  const { newLedger, correct, describeLedger, live } = await import("../src/requirements.js");
  const L = newLedger("Add multiply() to math.js and export it from index.js.");
  const added = correct(L, "Actually, multiply should return a string instead of a number.");
  assert.deepEqual(added.map((i) => [i.id, i.source]), [["R2", "correction"], ["R3", "kept"]]);
  assert.equal(L.items[0].status, "superseded");
  assert.deepEqual(live(L).map((i) => i.text), ["Actually, multiply should return a string instead of a number.", "export it from index.js"]);
  assert.equal(L.items[2].from, "R1");
  assert.match(describeLedger(L, "t")[0], /superseded by R2; still asked: R3/);
  // A requirement with one part is replaced whole, as before.
  const one = newLedger("Add multiply() to math.js.");
  assert.deepEqual(correct(one, "Actually, multiply should return a string.").map((i) => i.source), ["correction"]);
});

test("completion: a correction reopens a relay that finished as done, and the verifier sees the kept part (D-143)", async () => {
  const clock = start(), dir = mathRepo();
  const gw = await gateway(dir, [worker("aa"), judge("chk", [yes])], clock);
  try {
    assert.equal((await run(gw, dir, clock, { on: withJudges(gw, ["aa"]) })).status, "done");
  } finally { await gw.close(); }
  const log = [];
  const no = { requirements: [{ id: "R2", met: false, missing: "multiply still returns a number" }] };
  const gw2 = await gateway(dir, [worker("aa"), judge("chk", [no], log)], clock);
  try {
    // Without a correction, done stays done and nothing runs.
    assert.equal((await run(gw2, dir, clock, { on: withJudges(gw2, ["aa"]), resume: true })).status, "done");
    assert.equal(log.length, 0);
    const r = await run(gw2, dir, clock, { on: withJudges(gw2, ["aa"]), resume: true, correct: ["Actually, multiply should return a string instead of a number."], verifyRounds: 0 });
    assert.equal(r.status, "unverified", readRelay(gw2).summary);
    assert.ok(log.length >= 1, "the finished work was checked again against the corrected ask");
    assert.match(log.at(-1).prompt, /R2 \(correction\): Actually, multiply should return a string/);
    assert.match(log.at(-1).prompt, /R3 \(part of R1 that the correction didn't change; R1 in full: "Add a multiply[^\n]*\): export it/, "\"and export it\" is still asked");
  } finally { await gw2.close(); }
});

test("completion: a correction can't reopen a finished relay whose branch is gone (D-143)", async () => {
  const clock = start(), dir = mathRepo();
  const gw = await gateway(dir, [worker("aa"), judge("chk", [yes])], clock);
  try {
    assert.equal((await run(gw, dir, clock, { on: withJudges(gw, ["aa"]) })).status, "done");
    const st = readRelay(gw);
    git(dir, "switch", "-q", "main");
    git(dir, "branch", "-q", "-D", st.branch);
    await assert.rejects(run(gw, dir, clock, { on: withJudges(gw, ["aa"]), resume: true, correct: ["Actually, multiply should return a string."] }), /branch is gone/);
  } finally { await gw.close(); }
});

// D-235, found for real: the last thing the user typed was "start the test you always wanted". The checker
// said it named nothing to deliver, so another turn wrote a document that said the test had been started.
test("D-235: a request that names no result ends as unverified at once, never as done", async () => {
  const clock = start(), dir = mathRepo(), log = [];
  const vague = { requirements: [{ id: "R1", met: false, unclear: true, missing: "names nothing the result could contain" }] };
  const gw = await gateway(dir, [worker("aa", log), judge("chk", [vague])], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), goal: "Start the thing you always wanted to do.", verifyRounds: 3 });
    const st = readRelay(gw);
    assert.equal(r.status, "unverified", st.summary);
    assert.equal(st.turns.length, 1, "no second turn to make something up");
    assert.match(st.summary, /doesn't say what the result should be.*"Start the thing you always wanted to do\."/);
    assert.match(st.summary, /relay --resume --correct/);
  } finally { await gw.close(); }
});

test("D-235: one unclear sentence doesn't end a relay that still has real work missing, and `unclear` never counts as met", async () => {
  const clock = start(), dir = mathRepo(), log = [];
  const mixed = { requirements: [{ id: "R1", met: false, missing: "multiply is not defined" }, { id: "R2", met: true, unclear: true }] };
  const gw = await gateway(dir, [lazy("aa", log), judge("chk", [mixed])], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), goal: `${GOAL} Start the thing you always wanted to do.`, verifyRounds: 1, stallTurns: 9 });
    const st = readRelay(gw);
    assert.equal(r.status, "unverified", st.summary);
    assert.equal(st.turns.length, 2, "the real requirement got its repair turn");
    assert.match(st.summary, /isn't shown to do what was asked: R1 .*R2 /);
  } finally { await gw.close(); }
});

/** A repo whose own test expects add(2, 3) to be 5, and an agent that makes it 50 and changes the test. */
function tenfold() {
  const dir = mathRepo(), spec = (n) => `const { add } = require('./math');\nif (add(2, 3) !== ${n}) { console.log('not ok 1 - add\\n# pass 0\\n# fail 1'); process.exit(1); }\nconsole.log('ok 1 - add\\n# pass 1\\n# fail 0');\n`;
  writeFileSync(join(dir, "math.test.js"), spec(5));
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "a test");
  const agent = { ...worker("aa"), async invoke(req) {
    writeFileSync(join(req.cwd, "math.js"), "function add(a, b) {\n  return (a + b) * 10;\n}\n\nmodule.exports = { add };\n"); writeFileSync(join(req.cwd, "math.test.js"), spec(50));
    return { text: "add() gives ten times the sum, and its test expects that.", usage: { input: 1, output: 1 } };
  } };
  const sees = { requirements: [{ id: "R1", met: true, check: `node -e "process.exit(require('./math').add(2,3)===50?0:1)"`, evidence: [{ file: "math.js", line: 2, quote: "  return (a + b) * 10;" }] }], approve: true, issues: [] };
  return { dir, agent, sees };
}

test("a request that says to change the existing test: the change is checked by another agent, not asked about", async () => {
  // Found for real: "update the existing test for it" ended with a question to somebody who wasn't there.
  const clock = start(), { dir, agent, sees } = tenfold(), log = [];
  const gw = await gateway(dir, [agent, judge("chk", [sees], log)], clock);
  try {
    const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), goal: "Make add(a, b) return ten times the sum, and update the existing test for it.", verify: "node math.test.js" }), st = readRelay(gw);
    assert.equal(r.status, "done", st.summary);
    assert.equal(r.turns, 1);
    assert.equal(st.verification.oldTests.asked, true);
    assert.match(log[0].prompt, /## Existing tests that changed\n.*asked for it.*\n[\s\S]*math\.test\.js[\s\S]*was: .*!== 5\)[\s\S]*now: .*!== 50\)/);
    assert.match(st.summary, /It changed what 1 existing test expects, as you asked: math\.test\.js\. `git diff [0-9a-f]{12} HEAD -- math\.test\.js` shows it\./);
  } finally { await gw.close(); }
});

test("the same change without being asked for, or with no other agent checking, is still the user's question", async () => {
  for (const extra of [{ goal: "Make add(a, b) return ten times the sum." }, { goal: "Make add(a, b) return ten times the sum, and update the existing test for it.", verifyRequirements: false }]) {
    const clock = start(), { dir, agent, sees } = tenfold();
    const gw = await gateway(dir, [agent, judge("chk", [sees])], clock);
    try {
      const r = await run(gw, dir, clock, { on: withJudges(gw, ["aa"]), verify: "node math.test.js", maxTurns: 3, ...extra }), st = readRelay(gw);
      assert.equal(r.status, "stuck", st.summary);
      assert.equal(st.question?.kind, "test-changes");
    } finally { await gw.close(); }
  }
});

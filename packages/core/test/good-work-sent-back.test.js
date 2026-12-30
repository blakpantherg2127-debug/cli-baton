// Good work sent back (D-273). Built from the refusals saved in bench/hard-relay-results/2026-12-26-*.json:
// work the hidden tests show right was refused because the checker's own command was no fair test, or
// because it wanted proof of "keep `npm test` passing" that the relay can get by running `npm test`.
// Each case has its other side: work that is unfinished, or that broke what it had to keep, still fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { newLedger, live, judgeVerdicts, settleNamedCommands, keepsSuitePassing, ranNothing, verificationPrompt } from "../src/requirements.js";
import { sameEnding } from "../src/relay.js";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";

/** The agents a test names, plus the read-only checkers it set up: since D-356 a check stays with the named agents. */
const withJudges = (gw, on) => [...on, ...gw.status().targets.filter((t) => !t.capabilities?.agentMode).map((t) => t.target)];

const quote = [{ file: "test.js", line: 1, quote: "const { add } = require('./math');" }];
const files = { "test.js": ["const { add } = require('./math');"] };

/** judgeVerdicts on one requirement, with stand-ins for the checkout. */
async function judged(ask, verdict, { run = { exitCode: 1 }, before = false } = {}) {
  const L = newLedger(ask), asked = [];
  const deps = {
    read: async (f) => files[f] ?? null,
    run: async () => run,
    failedBefore: async (cmd, now, opts) => { asked.push({ cmd, opts }); return before; }
  };
  const item = live(L).at(-1);
  const missing = await judgeVerdicts(L, [{ id: item.id, met: true, ...verdict }], { tree: "t", by: "chk", deps, items: [item] });
  return { missing, asked, ev: item.evidence.at(-1) };
}

test("good work: which sentences are about keeping the project's own suite passing (D-273)", () => {
  // The wording of the saved tasks.
  for (const s of ["Keep lint, the tests and the type tests passing.", "Keep the tests passing with the project's 100% coverage check.",
    "Keep `npm test` (lint, build, type check and all tests) passing.", "Keep the existing tests passing.", "Make sure `npm run lint` still passes."]) assert.ok(keepsSuitePassing(s), s);
  // Behaviour to keep, work to do, or something to make pass: never.
  for (const s of ["Keep add(2, 3) returning 5.", "Add multiply(a, b) and keep the tests passing.", "Make `npm test` pass on Windows.",
    "A version string that is too long must still throw TypeError.", "Keep exporting the existing regexes from internal/re.js unchanged."]) assert.ok(!keepsSuitePassing(s), s);
});

test("good work: a checker's own command for 'keep the tests passing' that fails the same way before any change doesn't count (pino, node-semver, D-273)", async () => {
  // pino-level-comparison, cut off halfway: the checker's own script fails where the project's suite passes.
  const pino = "node -e \"const s=require('child_process');for(const args of [['node_modules/standard/bin/cmd.js']]){if(s.spawnSync('node',args).status)process.exit(1)}\"";
  const same = await judged("Keep lint, the tests and the type tests passing.", { check: pino, evidence: quote }, { run: { exitCode: 1, output: "x" }, before: true });
  assert.deepEqual(same.missing, []);
  assert.match(same.ev.detail, /fails here, as it did before any change/);
  assert.equal(same.asked[0].opts?.exact, true, "a command of the checker's own must fail exactly as before, output and all");
  // node-semver: tap with a glob the shell doesn't expand, and an option of its own.
  const tap = "node node_modules/tap/bin/run.js --no-coverage --no-save test/**/*.js";
  assert.deepEqual((await judged("Keep the tests passing with the project's 100% coverage check.", { check: tap, evidence: quote }, { before: true })).missing, []);
  // The other side: it passed before, so the work broke it.
  const broke = await judged("Keep lint, the tests and the type tests passing.", { check: pino, evidence: quote }, { before: false });
  assert.equal(broke.missing.length, 1);
  assert.match(broke.missing[0].why, /failed \(exit 1\)/);
});

test("good work: the checker is told to give the project's own command for 'keep it passing', and a failure is the same only if its output ends the same (D-273)", () => {
  const p = verificationPrompt({ items: [{ id: "R1", kind: "constraint", source: "ask", text: "Keep lint passing." }], verify: "npm test", stat: "", diff: "" });
  assert.match(p, /give that command as `check`, not a script of your own/);
  assert.ok(sameEnding("ok 1\nnot ok 2 - lint (12ms)\nC:\\p\\x.js:3", "ok 1\nnot ok 2 - lint (40ms)\nC:/p/x.js:3"), "times and slashes aside");
  assert.ok(!sameEnding("Error: Cannot find module 'standard'", "x.js:3:1 Missing semicolon"));
});

test("good work: a checker's own test of something to build still counts when it failed before too (D-273)", async () => {
  // Failing before the work is what such a test is for, even in a sentence that also says "keep".
  for (const ask of ["Add multiply(a, b) to math.js and keep the tests passing.", "Keep add(2, 3) returning 5."]) {
    const r = await judged(ask, { check: "node -e \"process.exit(require('./math').multiply?0:1)\"", evidence: quote }, { before: true });
    assert.equal(r.missing.length, 1, ask);
    assert.deepEqual(r.asked, [], `${ask}: not even compared`);
  }
});

test("good work: a check whose own script never ran checked nothing; one that ran and failed still counts (D-273)", async () => {
  const evalSyntax = "[eval]:1\nconst a=require('assert'); a.equal(1,\n                                   \n\nSyntaxError: missing ) after argument list\n    at makeContextifyScript (node:internal/vm:185:14)\n    at node:internal/process/execution:107:22\n\nNode.js v22.13.0";
  const pySyntax = "  File \"<string>\", line 1\n    import os; if x print(1)\n                    ^^^^^\nSyntaxError: invalid syntax";
  assert.ok(ranNothing({ exitCode: 1, output: evalSyntax }));
  assert.ok(ranNothing({ exitCode: 1, output: pySyntax }));
  // These ran the project's code: the work is missing something, or broke a file.
  const missingFn = "[eval]:1\nrequire('./math').multiply(2,3)\n                  ^\n\nTypeError: require(...).multiply is not a function\n    at [eval]:1:19\n    at runScriptInThisContext (node:internal/vm:209:10)";
  const brokeFile = "/p/math.js:6\n  return a *\n          ^\n\nSyntaxError: Unexpected end of input\n    at wrapSafe (node:internal/modules/cjs/loader:1469:18)\n    at Module._compile (node:internal/modules/cjs/loader:1491:20)\n    at [eval]:1:1";
  const badJson = "[eval]:1\nJSON.parse(out)\n     ^\n\nSyntaxError: Unexpected token 'x', \"x\" is not valid JSON\n    at JSON.parse (<anonymous>)\n    at [eval]:1:6";
  const pyRun = "Traceback (most recent call last):\n  File \"<string>\", line 1, in <module>\n  File \"/p/mod.py\", line 3\n    def f(\n         ^\nSyntaxError: '(' was never closed";
  for (const output of [missingFn, brokeFile, badJson, pyRun, ""]) assert.ok(!ranNothing({ exitCode: 1, output }), output);
  assert.ok(!ranNothing({ exitCode: 0, output: evalSyntax }), "a pass is a pass");

  const ask = "Add a multiply(a, b) function to math.js.";
  // A script that never ran: the quotes decide, as when no command was given.
  assert.deepEqual((await judged(ask, { check: "node -e \"...\"", evidence: quote }, { run: { exitCode: 1, output: evalSyntax } })).missing, []);
  const noQuote = await judged(ask, { check: "node -e \"...\"" }, { run: { exitCode: 1, output: evalSyntax } });
  assert.equal(noQuote.missing.length, 1, "and without quotes there is no evidence at all");
  // One that ran and failed sends the work back.
  const ran = await judged(ask, { check: "node -e \"...\"", evidence: quote }, { run: { exitCode: 1, output: missingFn } });
  assert.equal(ran.missing.length, 1);
});

test("good work: a failed check keeps its whole command and the end of its output, so a refusal can be judged later (D-273)", async () => {
  const cmd = `node -e "${"x".repeat(200)}"`;
  const r = await judged("Add a multiply(a, b) function to math.js.", { check: cmd, evidence: quote }, { run: { exitCode: 1, output: `line\n${"y".repeat(3000)}\nAssertionError: 5 !== 6` } });
  assert.equal(r.ev.command, cmd);
  assert.match(r.ev.output, /AssertionError: 5 !== 6$/);
  assert.ok(r.ev.output.length <= 1200);
});

test("good work: the relay runs the project command a 'keep it passing' sentence names, with no model call (markdown-it, D-273)", async () => {
  const keep = "Keep `npm test` (lint, build, type check and all tests) passing.";
  const settle = async (ask, run, { before = false, verify = "node test.js" } = {}) => {
    const L = newLedger(ask), ran = [];
    const deps = { run: async (c) => { ran.push(c); return run; }, failedBefore: async () => before };
    const ids = await settleNamedCommands(L, "t", deps, { verify });
    return { ids, ran, ev: live(L)[0].evidence.at(-1) };
  };
  // markdownit-reference-token: refused twice for "evidence that the complete npm test pipeline passes".
  const passes = await settle(keep, { exitCode: 0, changed: false });
  assert.equal(passes.ids.length, 1);
  assert.deepEqual(passes.ran, ["npm test"]);
  assert.match(passes.ev.detail, /`npm test` passes/);
  // On one Windows PC npm test fails in the untouched project: the same failure as before settles it too.
  const asBefore = await settle(keep, { exitCode: 2, failures: [] }, { before: true });
  assert.equal(asBefore.ids.length, 1);
  assert.match(asBefore.ev.detail, /fails here, as it did before any change/);
  // The relay's own test command, which just passed: not run twice.
  const same = await settle(keep, { exitCode: 1 }, { verify: "npm test" });
  assert.equal(same.ids.length, 1);
  assert.deepEqual(same.ran, []);
  // The other side: broken by the work, a command that changes files, or not a sentence about keeping.
  assert.deepEqual((await settle(keep, { exitCode: 1 })).ids, []);
  assert.deepEqual((await settle(keep, { exitCode: 0, changed: true })).ids, []);
  assert.deepEqual((await settle("Make `npm test` pass on Windows.", { exitCode: 0 })).ids, []);
  assert.deepEqual((await settle("Keep `rm -rf build` passing.", { exitCode: 0 })).ran, [], "only the project's own commands");
});

// Through the relay, with stand-in agents.
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const GOAL = "Add a multiply(a, b) function to math.js that returns the product of a and b, and export it.";
const start = () => ({ t: Date.UTC(2026, 11, 27, 9) });

function mathRepo(scripts) {
  const dir = mkdtempSync(join(tmpdir(), "relay-good-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "math.js"), "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n");
  writeFileSync(join(dir, "test.js"), "const { add } = require('./math');\nif (add(2, 3) !== 5) { console.log('not ok 1 - add\\n# pass 0\\n# fail 1'); process.exit(1); }\nconsole.log('ok 1 - add\\n# pass 1\\n# fail 0');\n");
  if (scripts) writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "m", version: "1.0.0", private: true, scripts }));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}
const worker = (id, log) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
  async invoke(req) {
    log.push({ prompt: req.prompt });
    writeFileSync(join(req.cwd, "math.js"), "function add(a, b) {\n  return a + b;\n}\n\nfunction multiply(a, b) {\n  return a * b;\n}\n\nmodule.exports = { add, multiply };\n");
    return { text: "Added multiply.", usage: { input: 1, output: 1 } };
  } });
const checker = (id, answer, log) => ({ id, kind: "cli", capabilities: () => ({ agentMode: false, structuredOutput: "prompt" }),
  async invoke(req) { log.push({ prompt: req.prompt }); return { text: JSON.stringify(answer(req)), usage: { input: 1, output: 1 } }; } });
const ids = (req) => [...req.prompt.matchAll(/^\W*(R\d+) \(/gm)].map(([, id]) => id);
const shown = { file: "math.js", line: 9, quote: "module.exports = { add, multiply };" };

async function relayed(dir, answer, goal) {
  const clock = start(), work = [], checks = [];
  const adapters = [worker("aa", work), checker("chk", answer, checks)];
  const gw = await createGateway({ adapters, detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(adapters.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
  try {
    const r = await relay(gw, { cwd: dir, goal, verify: "node test.js", on: withJudges(gw, ["aa"]), verifyRounds: 1, stallTurns: 9, setup: "none", now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} });
    return { r, st: readRelay(gw), work, checks };
  } finally { await gw.close(); }
}

test("good work: 'provide evidence that npm test passes' no longer sends finished work back; work that breaks it is still sent back (D-273)", async () => {
  // The checker refuses the keep sentence for want of proof, as in markdownit-reference-token.
  const answer = (req) => ({ requirements: ids(req).map((id) => req.prompt.includes(`${id} (constraint): Keep`) ? { id, met: false, missing: "Provide evidence that `npm run check:api` passes." } : { id, met: true, evidence: [shown] }) });
  const goal = `${GOAL} Keep \`npm run check:api\` passing.`;
  const good = await relayed(mathRepo({ "check:api": "node -e \"process.exit(0)\"" }), answer, goal);
  assert.equal(good.r.status, "done", good.st.summary);
  assert.equal(good.work.length, 1, "one turn, not sent back");
  assert.ok(good.checks.every((c) => !/Keep `npm run check:api`/.test(c.prompt.split("## Requirements")[1]?.split("## Tests")[0] ?? "")), "the checker isn't asked about it at all");
  const bad = await relayed(mathRepo({ "check:api": "node -e \"process.exit(require('./math').multiply?2:0)\"" }), answer, goal);
  assert.notEqual(bad.r.status, "done", bad.st.summary);
  assert.ok(bad.work.length > 1, "sent back");
});

test("good work: a checker's own script for 'keep lint passing' that never worked doesn't send work back; one the work breaks does (D-273)", async () => {
  const goal = `${GOAL} Keep lint, the tests and the type tests passing.`;
  const own = (cmd) => (req) => ({ requirements: ids(req).map((id) => ({ id, met: true, evidence: [shown], ...(req.prompt.includes(`${id} (constraint): Keep lint`) ? { check: cmd } : {}) })) });
  // A path that isn't there, before or after the work: it checks nothing about the work. (A project with a
  // package.json, so the copy from before the change can be set up as the relay sets up its own.)
  const unfair = await relayed(mathRepo({ test: "node test.js" }), own("node -e \"process.exit(require('fs').existsSync('node_modules/standard')?0:1)\""), goal);
  assert.equal(unfair.r.status, "done", unfair.st.summary);
  assert.equal(unfair.work.length, 1);
  const broken = await relayed(mathRepo({ test: "node test.js" }), own("node -e \"process.exit(require('./math').multiply?1:0)\""), goal);
  assert.notEqual(broken.r.status, "done", broken.st.summary);
  assert.ok(broken.work.length > 1);
});

test("good work: asked to get the tests passing, or to pass in a new case, nothing is waved through (review of D-273)", async () => {
  const settle = async (ask, run, before) => {
    const L = newLedger(ask);
    return (await settleNamedCommands(L, "t", { run: async () => run, failedBefore: async () => before }, { verify: "node test.js" })).length;
  };
  // Failing before and still failing: fine when asked to keep it as it was, not when asked to make sure it passes.
  assert.equal(await settle("Keep `npm test` passing.", { exitCode: 1 }, true), 1);
  for (const ask of ["Make sure `npm test` passes.", "Ensure `npm run build` passes.", "Check that `npm test` passes."]) assert.equal(await settle(ask, { exitCode: 1 }, true), 0, ask);
  assert.equal(await settle("Make sure `npm test` passes.", { exitCode: 0 }, false), 1, "it does pass");
  // The old tests passing says nothing about the case the sentence adds: that is the checker's to judge.
  for (const ask of ["Make sure `npm test` passes with the new date format.", "Ensure `npm test` passes even when the config file is missing.", "Keep `npm test` passing on an empty list.", "Make sure `npm run lint` passes again."]) {
    assert.equal(keepsSuitePassing(ask), false, ask);
    assert.equal(await settle(ask, { exitCode: 0 }, false), 0, ask);
  }
  for (const ask of ["Keep `npm test` passing.", "All tests must still pass after the change.", "Keep lint, the tests and the type tests passing."]) assert.equal(keepsSuitePassing(ask), true, ask);
  // A checker's own command that fails as before counts against "make sure", not against "keep".
  const same = { run: { exitCode: 1, output: "x" }, before: true };
  assert.equal((await judged("Make sure the tests pass.", { check: "node my-check.js" }, same)).missing.length, 1);
});

// Where the time goes (D-275): work a relay did twice on the same code, now done once, and the minutes of each
// part recorded, so a bench run can show where they went. No check is dropped: each one still runs once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";

/** The agents a test names, plus the read-only checkers it set up: since D-356 a check stays with the named agents. */
const withJudges = (gw, on) => [...on, ...gw.status().targets.filter((t) => !t.capabilities?.agentMode).map((t) => t.target)];

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const GOAL = "Add a multiply(a, b) function to math.js that returns the product of a and b, and export it.";
const MULTIPLY = "function add(a, b) {\n  return a + b;\n}\n\nfunction multiply(a, b) {\n  return a * b;\n}\n\nmodule.exports = { add, multiply };\n";
const start = () => ({ t: Date.UTC(2026, 11, 27, 9) });

/** A project whose test command and scripts write a line to `log` each time they run, and where. */
function project(scripts = {}) {
  const log = join(mkdtempSync(join(tmpdir(), "waste-log-")), "runs.txt"), dir = mkdtempSync(join(tmpdir(), "relay-waste-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "math.js"), "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n");
  writeFileSync(join(dir, "note.js"), `require('fs').appendFileSync(${JSON.stringify(log)}, process.argv[2] + ' ' + process.cwd() + '\\n');\n`);
  writeFileSync(join(dir, "test.js"), `require('fs').appendFileSync(${JSON.stringify(log)}, 'tests ' + process.cwd() + '\\n');\nconsole.log('ok 1 - add\\n# pass 1\\n# fail 0');\n`);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "m", version: "1.0.0", private: true, scripts }));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return { dir, runs: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []) };
}
const worker = (log) => ({ id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
  async invoke(req) { log.push(req.prompt); writeFileSync(join(req.cwd, "math.js"), `${MULTIPLY}// turn ${log.length}\n`); return { text: "Added multiply.", usage: { input: 1, output: 1 } }; } });
const checker = (answers, log = []) => ({ id: "chk", kind: "cli", capabilities: () => ({ agentMode: false, structuredOutput: "prompt" }),
  async invoke(req) { log.push(req.prompt); const a = answers.length > 1 ? answers.shift() : answers[0]; return { text: JSON.stringify(a(req)), usage: { input: 1, output: 1 } }; } });
const ids = (req) => [...req.prompt.matchAll(/^\W*(R\d+) \(/gm)].map(([, id]) => id);
const shown = { file: "math.js", line: 9, quote: "module.exports = { add, multiply };" };

async function relayed(dir, adapters, goal, extra = {}) {
  const clock = start();
  const gw = await createGateway({ adapters, detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(adapters.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
  try {
    const r = await relay(gw, { cwd: dir, goal, verify: "node test.js", on: withJudges(gw, ["aa"]), stallTurns: 9, setup: "none", now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, out: { write() {} }, info: process.env.RELAY_DEBUG ? (l) => console.error(l) : () => {}, ...extra });
    return { r, st: readRelay(gw) };
  } finally { await gw.close(); }
}

test("waste: a checker's command that is the relay's own test command isn't run again on the commit where it just passed (D-275)", async () => {
  // Found in the saved hard-task runs: "The project's tests run with `node <work>/test.mjs`" became a requirement,
  // and the checker showed it by running the whole suite again, on the same commit, then again on each later one.
  const p = project(), work = [];
  const { r, st } = await relayed(p.dir, [worker(work), checker([(req) => ({ requirements: ids(req).map((id) => ({ id, met: true, evidence: [shown], check: "node test.js" })) })])], GOAL);
  assert.equal(r.status, "done", st.summary);
  assert.equal(p.runs().filter((l) => l.startsWith("tests")).length, 2, `once before any change, once after the turn: ${p.runs().join(" | ")}`);
  assert.match(st.summary, /`node test\.js` passes/);
});

test("waste: the same command for two requirements on the same commit runs once, and a command that fails is still a failure (D-275)", async () => {
  const p = project({ lint: "node note.js lint" }), work = [];
  const goal = `${GOAL} Keep \`npm run lint\` passing, and keep math.js small.`;
  const { r, st } = await relayed(p.dir, [worker(work), checker([(req) => ({ requirements: ids(req).map((id) => ({ id, met: true, evidence: [shown], check: "node note.js check" })) })])], goal, { projectChecks: false });
  assert.equal(r.status, "done", st.summary);
  assert.equal(p.runs().filter((l) => l.startsWith("check")).length, 1, p.runs().join(" | "));
  // The other side: a failing command fails every requirement that gave it, from one run.
  const q = project({ lint: "node note.js lint" });
  const failing = await relayed(q.dir, [worker([]), checker([(req) => ({ requirements: ids(req).map((id) => ({ id, met: true, evidence: [shown], check: "node -e \"require('./note.js');process.exit(1)\" check" })) })])], goal, { verifyRounds: 0, projectChecks: false });
  assert.notEqual(failing.r.status, "done");
  assert.ok(failing.st.ledger.items.filter((i) => i.status !== "superseded").every((i) => !i.evidence.at(-1).ok), "each requirement failed");
});

test("waste: a project command that failed before any change is run on the code from before once per relay, not once per check (D-275)", async () => {
  // "Keep `npm run check:api` passing", failing before and after (D-263): each check round made a fresh copy of the
  // project, ran its setup, and ran the command there again, though the code from before never changes.
  const p = project({ "check:api": "node note.js api && node -e \"process.exit(2)\"" }), work = [];
  const goal = `${GOAL} Keep \`npm run check:api\` passing.`;
  let round = 0;
  const answer = (req) => ({ requirements: ids(req).map((id) => (req.prompt.includes(`${id} (constraint)`) ? { id, met: true, evidence: [shown], check: "npm run check:api" } : ++round === 1 ? { id, met: false, missing: "Export multiply." } : { id, met: true, evidence: [shown] })) });
  const { r, st } = await relayed(p.dir, [worker(work), checker([answer])], goal, { projectChecks: false });
  assert.equal(r.status, "done", st.summary);
  assert.ok(work.length >= 2, "two check rounds");
  const before = p.runs().filter((l) => l.startsWith("api") && /clean-verify-/.test(l));
  assert.equal(before.length, 1, p.runs().join(" | "));
});

test("waste: the relay records where its minutes went: agent turns, checks, check commands and copies of the code from before (D-275)", async () => {
  const p = project(), work = [];
  const { r, st } = await relayed(p.dir, [worker(work), checker([(req) => ({ requirements: ids(req).map((id) => ({ id, met: true, evidence: [shown], check: "node -e \"process.exit(0)\"" })) })])], GOAL);
  assert.equal(r.status, "done", st.summary);
  for (const k of ["agent", "tests", "check", "checkCommands"]) assert.ok(Number.isInteger(st.timing?.[k]) && st.timing[k] >= 0, `${k}: ${JSON.stringify(st.timing)}`);
  assert.ok(Number.isInteger(st.timing.counts?.tests) && st.timing.counts.tests >= 2, JSON.stringify(st.timing));
});

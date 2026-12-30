// Cheaper verification (D-155): a requirement a passing behaviour check showed on an earlier commit
// is checked again by running that command, not by asking a model, and the checker is asked only
// about the requirements still to show.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { newLedger, record, carryOver, unmet } from "../src/requirements.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const quiet = { out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} };
const GOAL = "Add a multiply(a, b) function to math.js. Add a subtract(a, b) function to math.js.";

function mathRepo() {
  const dir = mkdtempSync(join(tmpdir(), "relay-carry-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "math.js"), "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n");
  writeFileSync(join(dir, "test.js"), "const { add } = require('./math');\nif (add(2, 3) !== 5) { console.log('not ok 1 - add\\n# pass 0\\n# fail 1'); process.exit(1); }\nconsole.log('ok 1 - add\\n# pass 1\\n# fail 0');\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const MUL = "function multiply(a, b) {\n  return a * b;\n}\n";
const SUB = "function subtract(a, b) {\n  return a - b;\n}\n";
/** Turn 1 adds multiply only; turn 2 adds subtract too. */
function stepper(id) {
  let n = 0;
  return { id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      n++;
      const fns = n === 1 ? MUL : MUL + "\n" + SUB;
      writeFileSync(join(req.cwd, "math.js"), `function add(a, b) {\n  return a + b;\n}\n\n${fns}\nmodule.exports = { add, multiply${n === 1 ? "" : ", subtract"} };\n`);
      return { text: n === 1 ? "Added multiply." : "Added subtract.", usage: { input: 1, output: 1 } };
    } };
}
function judge(id, answers, log) {
  return { id, kind: "cli", capabilities: () => ({ agentMode: false, structuredOutput: "prompt" }),
    async invoke(req) { log.push(req.prompt); const a = answers.length > 1 ? answers.shift() : answers[0]; return { text: JSON.stringify(a), usage: { input: 1, output: 1 } }; } };
}
const MUL_CHECK = `node -e "process.exit(require('./math').multiply(2,3)===6?0:1)"`;
const SUB_CHECK = `node -e "process.exit(require('./math').subtract(5,3)===2?0:1)"`;

test("carry-over: a requirement a check showed earlier isn't asked about again; the checker sees only the rest", async () => {
  const clock = { t: Date.parse("2026-12-19T05:00:00Z") }, dir = mathRepo(), log = [];
  const first = { requirements: [{ id: "R1", met: true, check: MUL_CHECK }, { id: "R2", met: false, missing: "subtract is missing" }] };
  const second = { requirements: [{ id: "R2", met: true, check: SUB_CHECK }] };
  const gw = await createGateway({ adapters: [stepper("aa"), judge("chk", [first, second], log)], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "aa" }, chk: { adapter: "chk", provider: "chk" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: GOAL, verify: "node test.js", on: ["aa", "chk"], now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
    assert.equal(r.status, "done", readRelay(gw).summary);
    assert.equal(log.length, 2, "two checker calls: one per commit");
    assert.match(log[0], /R1 \(requirement\)[\s\S]*R2 \(requirement\)/);
    assert.match(log[1], /R2 \(requirement\)/);
    assert.doesNotMatch(log[1], /R1 \(requirement\)/, "R1 wasn't asked about again");
    const st = readRelay(gw);
    const r1 = st.ledger.items.find((i) => i.id === "R1").evidence.at(-1);
    assert.equal(r1.carried, true);
    assert.match(st.summary, /✓ R1 .*passes again on this commit/);
  } finally { await gw.close(); }
});

test("carry-over: only a passing behaviour check carries; a quote, a failing check or a new ledger version doesn't", async () => {
  const L = newLedger("Add multiply. Add subtract.");
  record(L, "R1", { tree: "t1", rev: L.rev, kind: "check", by: "chk", ok: true, command: "good" });
  record(L, "R2", { tree: "t1", rev: L.rev, kind: "quote", by: "chk", ok: true });
  const ran = [];
  const deps = { run: async (cmd) => { ran.push(cmd); return { exitCode: cmd === "good" ? 0 : 1, changed: false } } };
  assert.deepEqual(await carryOver(L, "t2", deps), ["R1"]);
  assert.deepEqual(unmet(L, "t2").map((i) => i.id), ["R2"]);
  assert.deepEqual(ran, ["good"]);
  // The same check failing on the next commit carries nothing.
  record(L, "R1", { tree: "t2", rev: L.rev, kind: "check", by: "chk", ok: true, command: "bad" });
  assert.deepEqual(await carryOver(L, "t3", deps), []);
  // A check that changes files doesn't count.
  const dirty = { run: async () => ({ exitCode: 0, changed: true }) };
  assert.deepEqual(await carryOver(L, "t4", dirty), []);
  // A correction (new ledger version) makes all earlier evidence stale, carried or not.
  L.rev++;
  assert.deepEqual(await carryOver(L, "t5", deps), []);
});

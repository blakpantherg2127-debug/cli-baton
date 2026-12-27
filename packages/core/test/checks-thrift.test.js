import { test } from "node:test";
import assert from "node:assert/strict";
import { newLedger, settleByRelay, carryOver, judgeVerdicts, unmet, live } from "../src/requirements.js";
import { spentNote } from "../src/relay.js";

test("checks: how-to-work instructions are shown by the relay itself, with no model call (found for real, D-172)", () => {
  // The real ask of the ISO-week pickup: the checker was asked to prove the last sentence.
  const L = newLedger("Add ISO week support to src/cal.js. Add tests for the year boundaries. Run the tests as you go.");
  const byText = (t) => live(L).find((i) => i.text.startsWith(t));
  assert.equal(byText("Run the tests").kind, "process");
  assert.equal(byText("Add ISO week").kind, "requirement");
  const settled = settleByRelay(L, "tree1", { verify: "npm test" });
  assert.deepEqual(settled, [byText("Run the tests").id]);
  assert.deepEqual(unmet(L, "tree1").map((i) => i.id), [byText("Add ISO week").id, byText("Add tests").id], "what to build still goes to a checker");
});

test("checks: 'the tests must still pass' is the relay's own run only when that run is the whole suite (D-172)", () => {
  for (const s of ["All existing tests must still pass.", "Make sure the tests pass.", "Keep the tests green.", "Don't break the existing tests."]) {
    assert.equal(newLedger(s).items[0].kind, "tests-pass", s);
  }
  assert.equal(newLedger("The parser tests must cover empty input.").items[0].kind, "requirement", "a test to write is work, not a pass");
  const L = newLedger("Fix the date bug. All existing tests must still pass.");
  assert.equal(settleByRelay(L, "t", { verify: "npx vitest run tests/date.test.ts", verifyIsWhole: false }).length, 0, "a narrow command doesn't show the whole suite passes");
  assert.equal(settleByRelay(L, "t", { verify: "npm test", verifyIsWhole: true }).length, 1);
});

test("checks: a requirement shown by quoted code carries to the next commit while those lines are there; a constraint doesn't (D-172)", async () => {
  const L = newLedger("Add isoWeek to src/cal.js. Never use the local time zone.");
  const [req, con] = live(L);
  const files = { "src/cal.js": ["// cal", "export function isoWeek(date) {", "  return 1;", "}"] };
  const deps = { read: async (f) => files[f] ?? null, run: async () => ({ exitCode: 1 }) };
  const missing = await judgeVerdicts(L, [
    { id: req.id, met: true, evidence: [{ file: "src/cal.js", line: 2, quote: "export function isoWeek(date) {" }] },
    { id: con.id, met: true, evidence: [{ file: "src/cal.js", line: 3, quote: "return 1;" }] }
  ], { tree: "t1", by: "codex", deps });
  assert.deepEqual(missing, []);
  // The next commit changes another part of the file: the quoted line is still there.
  files["src/cal.js"] = ["// cal, v2", "export function isoWeek(date) {", "  return 2;", "}"];
  assert.deepEqual(await carryOver(L, "t2", deps), [req.id]);
  assert.deepEqual(unmet(L, "t2").map((i) => i.id), [con.id], "the constraint is asked again");
  // A commit that removes the quoted line: asked again too.
  files["src/cal.js"] = ["// gone"];
  assert.deepEqual(await carryOver(L, "t3", deps), []);
});

test("spending: the summary says what the work and the checks cost (D-172)", () => {
  assert.equal(spentNote({}), "");
  assert.equal(spentNote({ spent: { input: 300000, output: 14693, usd: 0 } }), " Spent 314,693 tokens.");
  assert.equal(spentNote({ spent: { input: 380000, output: 34693, usd: 0 }, spentBy: { work: { input: 340000, output: 24357, usd: 0 }, checks: { input: 40000, output: 10336, usd: 0 } } }),
    " Spent 414,693 tokens: 364,357 on the work, 50,336 on checking it.");
});

test("checks: a sentence where the checker's command belongs isn't a failed check; the quotes decide (found for real, D-172)", async () => {
  const L = newLedger("Add weekday(date) to src/cal.js.");
  const [req] = live(L);
  const files = { "src/cal.js": ["export function weekday(date) {", "  return DAYS[date.getUTCDay()];", "}"] };
  const ran = [];
  // What a shell answers to a sentence: no program by that name.
  const deps = { read: async (f) => files[f] ?? null, run: async (c) => { ran.push(c); return { exitCode: process.platform === "win32" ? 9009 : 127 }; } };
  const missing = await judgeVerdicts(L, [{ id: req.id, met: true, check: "weekday returns Mon..Sun by UTC", evidence: [{ file: "src/cal.js", line: 2, quote: "return DAYS[date.getUTCDay()];" }] }], { tree: "t1", by: "claude-sonnet", deps });
  assert.deepEqual(ran, ["weekday returns Mon..Sun by UTC"]);
  assert.deepEqual(missing, [], "shown by its quote");
  // A real command that fails still fails.
  const deps2 = { ...deps, run: async () => ({ exitCode: 1 }) };
  const L2 = newLedger("Add weekday(date) to src/cal.js.");
  const m2 = await judgeVerdicts(L2, [{ id: live(L2)[0].id, met: true, check: "node -e \"process.exit(1)\"", evidence: [{ file: "src/cal.js", line: 2, quote: "return DAYS[date.getUTCDay()];" }] }], { tree: "t1", by: "x", deps: deps2 });
  assert.equal(m2.length, 1);
});

test("checks: a checker's 'command' that starts with no program isn't run at all (D-172)", async () => {
  const { isRunnable } = await import("../src/certify.js");
  assert.equal(isRunnable("weekday returns Mon..Sun by UTC; daysBetween floors UTC day numbers", process.cwd()), false);
  assert.equal(isRunnable("Tests added for both functions.", process.cwd()), false);
  assert.equal(isRunnable(`"${process.execPath}" -e "1"`, process.cwd()), true);
  assert.equal(isRunnable("node -e 1", process.cwd()), true);
  assert.equal(isRunnable("echo ok", process.cwd()), true);
});

test("checks: the checker is told the order of work never counts against a result (found for real, D-174)", async () => {
  const { verificationPrompt } = await import("../src/requirements.js");
  const p = verificationPrompt({ items: [{ id: "R1", kind: "requirement", source: "ask", text: "First run the tests, then write them, then the code." }], verify: "npm test", stat: "", diff: "" });
  assert.match(p, /order of work can't be shown from the result and never counts against it/);
});

test("checks: a project command that already failed before any change can't count against work asked to keep it passing (found for real, D-263)", async () => {
  const quote = [{ file: "src/cal.js", line: 1, quote: "export const x = 1;" }];
  const judged = async (ask, verdict, before) => {
    const L = newLedger(ask), asked = [];
    const deps = { read: async () => ["export const x = 1;"], run: async () => ({ exitCode: 2 }), failedBefore: async (c) => { asked.push(c); return before; } };
    const missing = await judgeVerdicts(L, [{ id: live(L)[0].id, met: true, ...verdict }], { tree: "t", by: "x", deps });
    return { missing, asked, detail: live(L)[0].evidence.at(-1).detail };
  };
  const keep = "Keep `npm test` (lint, build, type check and all tests) passing.";
  const same = await judged(keep, { check: "npm test" }, true);
  assert.deepEqual(same.missing, []);
  assert.match(same.detail, /`npm test` fails here, as it did before any change/);
  assert.equal((await judged(keep, { check: "npm test" }, false)).missing.length, 1, "it passed before: the work broke it");
  assert.equal((await judged(keep, { check: "npm test", evidence: [{ file: "src/cal.js", line: 1, quote: "not there" }] }, true)).missing.length, 1, "quotes that aren't there still count");
  assert.deepEqual((await judged(keep, { check: "npm test", evidence: quote }, true)).missing, []);
  // Asked to make it pass, failing as before is the work not done.
  const fix = await judged("Make `npm test` pass on Windows.", { check: "npm test", evidence: quote }, true);
  assert.equal(fix.missing.length, 1);
  assert.deepEqual(fix.asked, [], "not even looked at");
  // The checker's own test of behaviour fails before the work by design.
  const own = await judged("Keep add(2, 3) returning 5.", { check: "node -e \"process.exit(1)\"", evidence: quote }, true);
  assert.equal(own.missing.length, 1);
  assert.deepEqual(own.asked, []);
});

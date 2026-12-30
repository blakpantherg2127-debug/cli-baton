// A checker whose own command fails sees that command's output once, before the work goes back to an agent:
// in the measured runs, finished work was sent back over a checker's own script that was wrong (HARD-TASKS.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { newLedger, live } from "../src/requirements.js";
import { ask, material } from "../src/certify.js";

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "cb-second-look-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main"); git("config", "user.name", "t"); git("config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "cal.js"), "export function weekday(d) { return DAYS[d.getUTCDay()]; }\n");
  git("add", "-A"); git("commit", "-q", "-m", "work");
  return dir;
}
const WRONG = "node -e \"require('./cal.cjs')\"", RIGHT = "node -e \"process.exit(0)\"";
/** A checker that answers from a list, one answer per question, and remembers what it was asked. */
function setup(answers, { maxPromptChars = null, bulk = 0 } = {}) {
  const dir = repo(), L = newLedger("Add weekday(date) to cal.js."), [req] = live(L), prompts = [];
  if (bulk) { // a middle-sized change on top
    writeFileSync(join(dir, "cal.js"), Array.from({ length: bulk }, (_, i) => `// line ${i} of the change`).join("\n") + "\n");
    execFileSync("git", ["commit", "-qam", "more"], { cwd: dir });
  }
  const gw = { config: { targets: { checker: { adapter: "x" } } }, caps: () => ({ maxPromptChars }), run: async (_, prompt, opts) => { prompts.push(prompt); (prompts.opts ??= []).push(opts); return { data: { requirements: answers(req.id)[prompts.length - 1] } }; } };
  const deps = { read: async () => null, run: async (cmd) => (cmd === WRONG ? { exitCode: 1, changed: false, output: "Error: Cannot find module './cal.cjs'\nRequire stack:\n- [eval]" } : { exitCode: 0, changed: false, output: "" }) };
  const o = { cwd: dir, signal: new AbortController().signal };
  return { L, req, prompts, run: async () => ask(gw, { ledger: L, learn: false }, o, () => {}, "checker", { tree: "t1", deps, at: 1, ...(bulk ? { mat: await material({}, o, live(L)) } : {}) }) };
}

test("a checker whose own command was wrong sees its output once, and its corrected check counts", async () => {
  const s = setup((id) => [[{ id, met: true, check: WRONG }], [{ id, met: true, check: RIGHT }]]);
  const r = await s.run();
  assert.equal(s.prompts.length, 2, "it was asked once more");
  assert.match(s.prompts[1], /Cannot find module '\.\/cal\.cjs'/, "with its command's output");
  assert.ok(s.prompts[1].includes(WRONG), "and the command");
  assert.equal(r.approve, true, "the work isn't sent back over a command that was wrong");
});

test("a checker that, seeing the output, finds the work isn't done, sends it back with what is missing", async () => {
  const s = setup((id) => [[{ id, met: true, check: WRONG }], [{ id, met: false, missing: "weekday is never exported under that name" }]]);
  const r = await s.run();
  assert.equal(r.approve, false);
  assert.match(r.missing[0].why, /never exported/);
});

test("the second look is once: a command that fails again sends the work back", async () => {
  const s = setup((id) => [[{ id, met: true, check: WRONG }], [{ id, met: true, check: WRONG }], [{ id, met: true, check: RIGHT }]]);
  const r = await s.run();
  assert.equal(s.prompts.length, 2, "no third question");
  assert.equal(r.approve, false);
  assert.match(r.missing[0].why, /failed/);
});

test("a checker with a small command line gets the work without the diff, and reads it itself (D-357)", async () => {
  // Found for real: Antigravity couldn't check 7 files and 119 lines because everything goes on its command line.
  const s = setup((id) => [[{ id, met: true, check: RIGHT }]], { maxPromptChars: 6000, bulk: 400 });
  await s.run();
  assert.equal(s.prompts.length, 1);
  assert.ok(s.prompts[0].length <= 6000, `prompt is ${s.prompts[0].length} chars`);
  assert.doesNotMatch(s.prompts[0], /line 399 of the change/, "the diff is left out");
  assert.match(s.prompts[0], /git diff HEAD~1\.\.HEAD/, "and it is told how to read it");
  assert.equal(s.prompts.opts[0].readHere, true, "and may read the project folder for it");
  const wide = setup((id) => [[{ id, met: true, check: RIGHT }]], { bulk: 400 });
  await wide.run();
  assert.match(wide.prompts[0], /line 399 of the change/, "a checker that takes it still gets the diff");
  assert.ok(!wide.prompts.opts[0].readHere);
});

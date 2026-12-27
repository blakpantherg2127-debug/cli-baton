// D-258: seen for real on 2026-12-26: "Done, every requirement shown to hold" for an app the agent itself
// said wasn't ready, and a turn spent on a checker's command that node refused to run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { stillOpen } from "../src/still-open.js";
import { newLedger, judgeVerdicts } from "../src/requirements.js";

test("a list under a heading that says it's still open", () => {
  const said = `I didn't change any code.

**What I verified:**
- \`npm test\` passes: 533 of 533 tests, exit 0.

**Still open for "ready for a class":** this check failing doesn't mean much on its own, because the real gaps are elsewhere:
- **Your decision:** accept the 64 snapshot changes.
- **Real-app checks:** not done. That covers phones and 30 kids at once.
- **Privacy policy and terms:** still have blanks for owner, contact and date.

The full list is in \`docs/CLASSROOM_READINESS.md\`.`;
  assert.deepEqual(stillOpen(said), ["Your decision: accept the 64 snapshot changes", "Real-app checks: not done. That covers phones and 30 kids at once", "Privacy policy and terms: still have blanks for owner, contact and date"]);
});

test("sentences that say so, a heading with its text on the same line, and numbered lists", () => {
  assert.deepEqual(stillOpen("`npm test` passed 533 of 533.\n\nThe app still isn't ready for a class. The real-app checks and the five-person review are still open, as listed in [READY.md](docs/READY.md)."),
    ["The app still isn't ready for a class", "The real-app checks and the five-person review are still open, as listed in READY.md"]);
  assert.deepEqual(stillOpen("Added the export.\n\nNot tested: Safari, since there is none here."), ["Safari, since there is none here"]);
  assert.deepEqual(stillOpen("- Added the page.\n- The phone check is still open."), ["The phone check is still open"]);
  assert.deepEqual(stillOpen("Still missing:\n- No privacy policy yet."), ["No privacy policy yet"]);
  assert.deepEqual(stillOpen("## Remaining release blockers\n\n1. Check it in a real browser.\n2. Fill in the owner's name.\n"), ["Check it in a real browser", "Fill in the owner's name"]);
});

test("a message that leaves nothing open gives nothing", () => {
  for (const t of ["Done. All tests pass.", "Remaining: none.", "Open http://127.0.0.1:8787 or use the shortcut.", "Open questions: no known issues.", "Still open: nothing.", "No known issues are still open.", "I fixed the leak: the file handle was still open after an error.", "Closes the menu when it is still open on Escape.", "```\nNot done: x\n```\nAll done.", "", null, "The parser isn't complete-word aware, so I added that.\n\nEverything passes."])
    assert.deepEqual(stillOpen(t), [], String(t));
});

test("a checker's command that node itself refuses isn't a failed check: the quotes decide", async () => {
  const deps = { read: async () => ["export const ready = true;"], run: async () => ({ exitCode: 9, changed: false }) };
  const v = (check, evidence) => [{ id: "R1", met: true, evidence, check }];
  const quote = [{ file: "a.js", line: 1, quote: "export const ready = true;" }];
  const judge = (verdicts) => { const L = newLedger("Make it ready."); return judgeVerdicts(L, verdicts, { tree: "t", by: "x", noChange: false, deps }); };
  assert.deepEqual(await judge(v("node --test-type=vitest -e 1", quote)), []);
  assert.equal((await judge(v("node --test-type=vitest -e 1", []))).length, 1, "with nothing else to show it, it isn't shown");
  assert.equal((await judge(v("./check.sh", quote))).length, 1, "9 from another program is its own answer");
});

test("a done relay says what the last agent left open, in its report and its notification", async () => {
  const dir = mkdtempSync(join(tmpdir(), "open-")), git = (...a) => execFileSync("git", a, { cwd: dir });
  git("init", "-q", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "check.js"), "if (!require('fs').existsSync('done.txt')) process.exit(1);\n");
  git("add", "-A"); git("commit", "-q", "-m", "init");
  const aa = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }), async invoke(req) { writeFileSync(join(req.cwd, "done.txt"), "x\n"); return { text: "Made it.\n\n**Still open:**\n- Try it on a real phone.\n- Fill in the privacy policy." }; } };
  const gw = await createGateway({ adapters: [aa], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  const said = [], notes = [];
  try {
    const r = await relay(gw, { goal: "Get it ready for class.", verify: "node check.js", on: ["aa"], cwd: dir, verifyRequirements: false, learn: false, info: (m) => said.push(m), notify: (n) => notes.push(n) });
    assert.equal(r.status, "done", said.join("\n"));
    assert.deepEqual(readRelay(gw).stillOpen, ["Try it on a real phone", "Fill in the privacy policy"]);
    assert.match(said.join("\n"), /Still open, says the agent that finished[\s\S]*- Try it on a real phone\n\s*- Fill in the privacy policy/);
    assert.match(notes.map((n) => `${n.title} ${n.message}`).join("\n"), /2 things still open/);
  } finally { await gw.close(); }
});

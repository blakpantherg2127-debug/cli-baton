// What "Accept the changes" is pressed on (D-355): every changed expectation, with removed checks first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { expectationChanges, questionWords } from "../src/question.js";

const LONG = "<tr>" + "<td>row</td>".repeat(300);
function repoWith(before, after) {
  const dir = mkdtempSync(join(tmpdir(), "cb-question-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main"); git("config", "user.name", "t"); git("config", "user.email", "t@example.invalid");
  const put = (files) => { for (const [f, body] of Object.entries(files)) { if (body == null) { rmSync(join(dir, f), { force: true }); continue; } mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), body); } };
  put(before); git("add", "-A"); git("commit", "-qm", "before");
  put(after); git("add", "-A"); git("commit", "-qm", "after");
  return git("diff", "-U0", "--no-color", "HEAD~1", "HEAD", "--", ".");
}

test("every changed expectation is shown, removed and skipped checks first, without imports, comments or spacing", () => {
  const money = (zero, refund, imports) => `${imports}\n// money formatting\ntest("zero", () => {\n  expect(fmt(0)).toBe('${zero}');\n${refund ? "  expect(refund).toBe(0);\n" : ""}});\ntest("neg", () => { expect(fmt(-1)).toBe('-$1.00'); });\n`;
  const diff = repoWith({
    "src/money.test.js": money("+$0.00", true, "import { neg, usd } from './money.js';"),
    "src/table.test.js.snap": `// Jest Snapshot v1\n\nexports[\`renders the totals 1\`] = \`"${LONG}<td>+$0.00</td>${LONG}"\`;\n`,
    "src/old.test.js": "test('old', () => { expect(1).toBe(1); });\n",
    "src/skip.test.js": "test('pays out', () => { expect(pay()).toBe(1); });\n",
    "src/space.test.js": "expect(a).toBe(1);\n"
  }, {
    "src/money.test.js": money("$0.00", false, "import { neg, usd, zero } from './money.js';").replace("// money formatting", "// formats money"),
    "src/table.test.js.snap": `// Jest Snapshot v1\n\nexports[\`renders the totals 1\`] = \`"${LONG}<td>$0.00</td>${LONG}"\`;\n`,
    "src/old.test.js": null,
    "src/skip.test.js": "test.skip('pays out', () => { expect(pay()).toBe(1); });\n",
    "src/space.test.js": "expect(a).toBe( 1 );\n"
  });
  const r = expectationChanges(diff);
  assert.deepEqual(r.list.map((c) => c.kind), ["removed", "skipped", "deleted", "changed", "changed"], JSON.stringify(r.list, null, 1));
  const removed = r.list[0];
  assert.equal(removed.file, "src/money.test.js");
  assert.equal(removed.old, "expect(refund).toBe(0);");
  assert.equal(r.list[2].file, "src/old.test.js");
  const zero = r.list.find((c) => c.kind === "changed" && c.file === "src/money.test.js");
  assert.deepEqual([zero.old, zero.new], ["expect(fmt(0)).toBe('+$0.00');", "expect(fmt(0)).toBe('$0.00');"]);
  // A long line: the part that differs, with some text around it, and the test's name from the snapshot's key.
  const snap = r.list.find((c) => c.file === "src/table.test.js.snap");
  assert.equal(snap.name, "renders the totals", "without the snapshot's number");
  assert.ok(snap.old.includes(" +$0.00 ") && snap.new.includes(" $0.00 ") && !/[<>]/.test(snap.old + snap.new), "the visible words: " + snap.old);
  assert.ok(snap.old.length < 200 && snap.old.startsWith("…") && snap.old.endsWith("…"), snap.old);
  assert.deepEqual([r.changed, r.removed, r.skipped, r.deleted, r.more], [2, 1, 1, 1, 0], "the import, the comment and the spacing don't count");
  assert.equal(questionWords(r), "it changed what 2 existing tests expect, removed 1 check, skipped 1 test and deleted 1 test file");
  assert.equal(questionWords({ changed: 1, removed: 2 }), "it changed what 1 existing test expects and removed 2 checks");
  assert.equal(questionWords({ tests: 4 }), "it changed what 4 existing tests expect", "a question recorded before these counts still reads");
});

test("a changed snapshot shows its visible words, with the part that differs marked (found by hand)", () => {
  // Found by hand: a snapshot line showed as markup, `…nowrap"><span>+$0.00</span></div>`, and its name as "step 1 1".
  const row = (amount) => `  <div class="row" style="white-space:nowrap"><span class="label">Refund</span> <span class="amount">${amount}</span></div>\n`;
  const r = expectationChanges(repoWith(
    { "src/__snapshots__/steps.test.js.snap": `exports[\`step 1 1\`] = \`\n${row("+$0.00")}\`;\n` },
    { "src/__snapshots__/steps.test.js.snap": `exports[\`step 1 1\`] = \`\n${row("$0.00")}\`;\n` }));
  const c = r.list[0];
  assert.deepEqual([c.kind, c.name, c.old, c.new], ["changed", "step 1", "Refund +$0.00", "Refund $0.00"]);
  assert.deepEqual([c.old.slice(...c.oldMark), c.new.slice(...c.newMark)], ["+", ""], "the part that differs");
  // A line of code is shown as it is, its differing part marked too.
  const code = expectationChanges(repoWith({ "a.test.js": "expect(fmt(0)).toBe('+$0.00');\n" }, { "a.test.js": "expect(fmt(0)).toBe('-$0.00');\n" })).list[0];
  assert.deepEqual([code.old, code.old.slice(...code.oldMark), code.new.slice(...code.newMark)], ["expect(fmt(0)).toBe('+$0.00');", "+", "-"]);
});

test("more than 20 changes: the first 20, and how many more", () => {
  const n = 30, before = {}, after = {};
  for (let i = 0; i < n; i++) { before[`t/a${i}.test.js`] = `expect(f(${i})).toBe(${i});\n`; after[`t/a${i}.test.js`] = `expect(f(${i})).toBe(${i + 1});\n`; }
  const r = expectationChanges(repoWith(before, after));
  assert.equal(r.list.length, 20);
  assert.equal(r.more, 10);
  assert.equal(r.changed, 30);
});

test("words are shown instead of markup only when the markup is the same, so no part of a change is left out", () => {
  const H = "diff --git a/a.test.jsx b/a.test.jsx\n--- a/a.test.jsx\n+++ b/a.test.jsx\n";
  const both = expectationChanges(`${H}@@ -5 +5 @@\n-  <div class="total">+$0.00</div>\n+  <div class="total hidden">$0.00</div>\n`).list[0];
  assert.ok(both.old.includes("+$0.00") && both.new.includes("$0.00") && both.new.includes("hidden"), "the words and the markup changed: " + both.new);
  const removed = expectationChanges(`${H}@@ -5 +4,0 @@\n-  render(<Button disabled />);\n`).list[0];
  assert.equal(removed.old, "render(<Button disabled />);", "code that is taken out is shown as it was");
});

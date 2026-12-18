// Review notes the goal already explains, and vendored code no check reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { explainedByGoal, EXPLAINABLE } from "../src/goal-notes.js";
import { VENDORED } from "../src/suppressions.js";

test("a goal explains the notes about the change it asks for, and only those", () => {
  assert.ok(explainedByGoal("manifestChanges", "chore(main): release 0.23.0"));
  assert.ok(explainedByGoal("manifestChanges", "Bump the version to 3.0.0"));
  assert.ok(explainedByGoal("manifestChanges", "2.1.0"));
  assert.ok(explainedByGoal("ciChanges", "ci: switch to GitHub Actions"));
  assert.ok(explainedByGoal("dependencies", "chore(deps): bump mocha from 9 to 10"));
  assert.ok(explainedByGoal("deleted", "Remove the old Travis config"));
  assert.ok(!explainedByGoal("deleted", "Add a remove(index) method"));
  assert.ok(!explainedByGoal("removedNames", "Add a remove(index) method"));
  assert.ok(explainedByGoal("removedNames", "Drop support for Python 3.8"));
  assert.ok(explainedByGoal("removedNames", "Rename peekAt to at"));
  assert.ok(explainedByGoal("whitespaceOnly", "Run prettier over lib/"));
  assert.ok(explainedByGoal("envReads", "Make the item limit configurable"));
  assert.ok(!explainedByGoal("manifestChanges", "Add a remove(index) method to the deque"));
  assert.ok(!explainedByGoal("ciChanges", "Add a peekAt method"));
  assert.ok(!explainedByGoal("laterNotes", "release 1.0, leave TODOs"));
  assert.ok(!explainedByGoal("manifestChanges", null));
  assert.equal(EXPLAINABLE.length, 7);
});

test("vendored code: dependency folders, minified files and copied test frameworks", () => {
  for (const f of ["node_modules/a/i.js", "vendor/x.go", "third_party/y.py", "lib/x.min.js", "test/env/mocha.js", "test/chai-4.3.7.js", "static/jquery.js"]) assert.ok(VENDORED.test(f), f);
  for (const f of ["lib/mocha-reporter.js", "test/sinon_test.js", ".mocharc.js", "src/vendored.js"]) assert.ok(!VENDORED.test(f), f);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEBUG_OUTPUT } from "../src/debug-output.js";
import { RANDOM, outsideStrings } from "../src/test-randomness.js";
import { namesReader } from "../src/names.js";
import { explainedByGoal } from "../src/goal-notes.js";

// Each case is a note the relay added to a commit the maintainers accepted, in Go's go-cmp or
// Python's itsdangerous, that told a reviewer nothing (D-140).

test("an assignment to a variable named pp or puts isn't debug output; the calls still are", () => {
  assert.ok(!DEBUG_OUTPUT.test("\tpp = [2]value.Pointer{value.PointerOf(vx), value.PointerOf(vy)}"));
  assert.ok(!DEBUG_OUTPUT.test("  puts := make([]string, 0)"));
  assert.ok(DEBUG_OUTPUT.test("  pp result"));
  assert.ok(DEBUG_OUTPUT.test("puts \"here\""));
});

test("random calls inside a string are test input, not randomness", () => {
  const line = '\tbytes.NewBuffer([]byte("package main\\n\\nimport \\"math/rand\\"\\n\\nfunc main() { rand.Intn(10) }")),';
  assert.ok(RANDOM.test(line), "the raw line matches");
  assert.ok(!RANDOM.test(outsideStrings(line)), "outside its strings it draws nothing");
  assert.ok(RANDOM.test(outsideStrings("\tn := rand.Intn(10) // \"a comment\"")));
  assert.ok(RANDOM.test(outsideStrings("x = random.choice('abc')")), "a string argument doesn't hide the call");
});

test("test files and docs have no public names", () => {
  for (const f of ["tests.py", "src/test.py", "docs/_themes/flask_theme_support.py", "doc/conf.py"]) assert.equal(namesReader(f), null, f);
  assert.ok(namesReader("src/itsdangerous/serializer.py"));
  assert.ok(namesReader("cmp/compare.go"));
  // Go lets no code outside the module import a package under internal/, so its names aren't public.
  assert.equal(namesReader("cmp/internal/value/zero.go"), null);
  assert.equal(namesReader("internal/flags/flags.go"), null);
});

test("goals that name the test matrix explain CI changes; a note for later is never explained (D-132)", () => {
  for (const g of ["Run tests on Go 1.19 (#309)", "Run tests for Go 1.20 version (#322)", "Update tested Go versions (#188)", "use tox and pytest runner, update test envs"]) assert.ok(explainedByGoal("ciChanges", g), g);
  for (const g of ["Add a test for the empty list", "Fix printing of types in reporter output", "Add tests for Python bytes handling"]) assert.ok(!explainedByGoal("ciChanges", g), g);
  assert.ok(!explainedByGoal("laterNotes", "Mention minimally supported Go version in TODO (#209)"));
});

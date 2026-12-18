// Random values the work adds in tests without a seed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { addedTestRandomness, describeTestRandomness } from "../src/test-randomness.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("unseeded randomness: JS, Python and Go tests; not seeded files, library code, comments or vendored code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "random-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
  for (const d of ["test", "tests", "pkg", "lib", "node_modules/x/test"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "test", "a.test.js"), "it('a', () => {});\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "one");
  const from = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "test", "a.test.js"), "it('a', () => {});\nit('b', () => { const n = Math.random(); });\n// Math.random() in a comment\n");
  writeFileSync(join(dir, "tests", "test_b.py"), "import random\n\ndef test_b():\n    n = random.randint(1, 9)\n");
  writeFileSync(join(dir, "tests", "test_seeded.py"), "import random\nrandom.seed(4)\n\ndef test_c():\n    n = random.randint(1, 9)\n");
  writeFileSync(join(dir, "pkg", "c_test.go"), "package pkg\n\nimport \"math/rand\"\n\nvar n = rand.Intn(10)\n");
  writeFileSync(join(dir, "pkg", "d_test.go"), "package pkg\n\nimport \"math/rand\"\n\nvar r = rand.New(rand.NewSource(1))\nvar m = rand.Intn(10)\n");
  writeFileSync(join(dir, "lib", "id.js"), "export const id = () => Math.random();\n");
  writeFileSync(join(dir, "node_modules", "x", "test", "z.test.js"), "Math.random();\n");
  git(dir, "add", "-A", "-f"); git(dir, "commit", "-q", "-m", "two");
  const got = await addedTestRandomness(dir, from, "HEAD");
  assert.deepEqual(got.map((g) => `${g.file}:${g.line}`).sort(), ["pkg/c_test.go:5", "test/a.test.js:2", "tests/test_b.py:4"]);
  assert.match(describeTestRandomness(got), /test\/a\.test\.js:2 `it\('b', \(\) => \{ const n = Math\.random\(\); \}\);`/);
  assert.match(describeTestRandomness([...got, ...got], 2), /, and 4 more$/);
  assert.ok(Array.isArray(await addedTestRandomness(dir, from, "nope").catch(() => [])));
});

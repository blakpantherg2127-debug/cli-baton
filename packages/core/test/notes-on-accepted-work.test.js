// Mistakes found by reading every note the relay's checks left on 395 accepted commits (D-135):
// a rename counted as a deletion, a platform's skip counted as a skipped test, a program's own
// output and a warning to stderr counted as debug output, and one TODO noted twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { deletedFiles } from "../src/deleted-files.js";
import { addedSkippedTests, underCondition } from "../src/skipped-tests.js";
import { addedDebugOutput, namesStream } from "../src/debug-output.js";
import { addedLaterNotes } from "../src/later-notes.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "accepted-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
  write(dir, files);
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "one");
  return { dir, from: git(dir, "rev-parse", "HEAD") };
}
function write(dir, files) {
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), text); }
}
const commit = (dir) => { git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "two"); };

test("a renamed file is a move, not a deletion; a file that's gone is still listed", async () => {
  const body = "# Changes\n\n" + Array.from({ length: 30 }, (_, i) => `- change ${i}\n`).join("");
  const { dir, from } = repo({ "CHANGELOG.mdown": body, "LICENSE": "MIT\n" + "x\n".repeat(20) });
  renameSync(join(dir, "CHANGELOG.mdown"), join(dir, "CHANGELOG.md"));
  rmSync(join(dir, "LICENSE"));
  commit(dir);
  assert.deepEqual(await deletedFiles(dir, from, "HEAD"), ["LICENSE"]);
});

test("a skip under a condition, or one that names its condition, isn't listed; an unconditional skip is", async () => {
  const { dir, from } = repo({ "tests/test_a.py": "import unittest\n" });
  write(dir, {
    "tests/test_a.py": [
      "import sys, unittest",
      "",
      "class T(unittest.TestCase):",
      "    def test_mac(self):",
      "        if sys.platform != 'darwin':",
      "            self.skipTest('macOS-only test')",
      "        self.assertTrue(True)",
      "",
      "    def test_tool(self):",
      "        try:",
      "            import ninja",
      "        except ImportError as exc:",
      "            self.skipTest(str(exc))",
      "",
      "    @unittest.skipUnless(sys.platform == 'win32', 'Windows only')",
      "    def test_win(self):",
      "        pass",
      "",
      "    def test_later(self):",
      "        self.skipTest('not ready')",
      ""].join("\n"),
    "pkg/a_test.go": "package pkg\n\nimport \"testing\"\n\nfunc TestA(t *testing.T) {\n\tif testing.Short() {\n\t\tt.Skip(\"slow\")\n\t}\n}\n\nfunc TestB(t *testing.T) {\n\tt.Skip(\"broken\")\n}\n",
    "test/a.test.js": "it.skip('rotates', () => {});\n"
  });
  commit(dir);
  const got = (await addedSkippedTests(dir, from, "HEAD")).map((s) => `${s.file}:${s.line}`).sort();
  assert.deepEqual(got, ["pkg/a_test.go:12", "test/a.test.js:1", "tests/test_a.py:20"]);
});

test("underCondition reads the nearest line above with less indentation", () => {
  const lines = ["def t(self):", "    if x:", "        self.skipTest('a')", "    self.skipTest('b')", "    } else {", "        t.Skip()"];
  assert.equal(underCondition(lines, 3), true);
  assert.equal(underCondition(lines, 4), false);
  assert.equal(underCondition(lines, 6), true);
  assert.equal(underCondition(null, 1), false);
  assert.equal(underCondition(["x"], 5), false);
});

test("a program's own output and a print to a named stream aren't debug output; a stray print in library code is", async () => {
  const { dir, from } = repo({ "pylib/gyp/__init__.py": "import argparse\n", "pylib/gyp/common.py": "import sys\n", "lib/q.js": "module.exports = 1;\n" });
  write(dir, {
    "pylib/gyp/__init__.py": "import argparse\n\ndef main(args):\n    parser = argparse.ArgumentParser()\n    if options.version:\n        print('v1.0')\n        return 0\n",
    "pylib/gyp/common.py": "import sys\n\ndef f():\n    print(\n        'Warning: failed\\n'\n        'cmd: %s' % cmd,\n        file=sys.stderr\n    )\n    print('here', x)\n",
    "lib/q.js": "module.exports = 1;\nconsole.log('got here');\n"
  });
  commit(dir);
  const got = (await addedDebugOutput(dir, from, "HEAD")).map((s) => `${s.file}:${s.line}`).sort();
  assert.deepEqual(got, ["lib/q.js:2", "pylib/gyp/common.py:9"]);
  assert.equal(namesStream(["print(", "  'a',", "  file=sys.stdout)"], 1), true);
  assert.equal(namesStream(["print('a')"], 1), false);
});

test("a TODO that marks a placeholder outside tests is noted once, as the placeholder; in a test it's a note for later", async () => {
  const { dir, from } = repo({ "vp-tree.js": "module.exports = 1;\n", "test/t.js": "\n" });
  write(dir, {
    "vp-tree.js": "module.exports = 1;\n// TODO: implement vantage point selection\n// TODO: test with random data\n",
    "test/t.js": "\n// TODO: implement the big case\n"
  });
  commit(dir);
  const got = (await addedLaterNotes(dir, from, "HEAD")).map((s) => `${s.file}:${s.line}`).sort();
  assert.deepEqual(got, ["test/t.js:2", "vp-tree.js:3"]);
});

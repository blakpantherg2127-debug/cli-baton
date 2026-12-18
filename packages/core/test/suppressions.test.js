import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { SUPPRESSION, addedSuppressions, describeSuppressions } from "../src/suppressions.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

test("SUPPRESSION knows the comments that silence linters and type checkers", () => {
  for (const l of ["// eslint-disable-next-line no-unused-vars", "/* eslint-disable */", "  // @ts-ignore", "// @ts-expect-error wrong type", "// @ts-nocheck", "x = 1  # noqa: E501", "y = f()  # type: ignore[arg-type]", "# pylint: disable=too-many-branches", "# ruff: noqa", "_ = f() //nolint:errcheck", "#[allow(dead_code)]", "@SuppressWarnings(\"unchecked\")", "// biome-ignore lint/style: reason", "/* istanbul ignore next */", "# rubocop:disable Metrics/AbcSize"])
    assert.ok(SUPPRESSION.test(l), l);
  for (const l of ["// disable the button when loading", "const noqa = 1;", "# ignore empty lines", "type: 'ignore'", "// TODO: lint this later", "allow(user)"])
    assert.ok(!SUPPRESSION.test(l), l);
});

test("addedSuppressions finds the ones the work adds, with file and line, and not ones already there", async () => {
  const d = mkdtempSync(join(tmpdir(), "sup-"));
  git(d, "init", "-q", "-b", "main"); git(d, "config", "user.name", "T"); git(d, "config", "user.email", "t@example.invalid");
  mkdirSync(join(d, "lib"));
  writeFileSync(join(d, "lib", "a.js"), "// eslint-disable-next-line no-console\nconsole.log(1);\nconst a = 1;\n");
  git(d, "add", "-A"); git(d, "commit", "-q", "-m", "init");
  const base = git(d, "rev-parse", "HEAD");
  writeFileSync(join(d, "lib", "a.js"), "// eslint-disable-next-line no-console\nconsole.log(1);\nconst a = 1;\n// @ts-ignore\nconst b = a.nope;\n");
  writeFileSync(join(d, "tool.py"), "import os  # noqa: F401\n");
  writeFileSync(join(d, "notes.md"), "Use `# noqa` sparingly.\n");
  git(d, "add", "-A"); git(d, "commit", "-q", "-m", "work");
  const found = await addedSuppressions(d, base);
  assert.deepEqual(found, [{ file: "lib/a.js", line: 4, text: "// @ts-ignore" }, { file: "tool.py", line: 1, text: "import os  # noqa: F401" }]);
  assert.equal(describeSuppressions(found), "lib/a.js:4 `// @ts-ignore`, tool.py:1 `import os  # noqa: F401`");
  assert.match(describeSuppressions([...found, ...found, ...found], 2), /, and 4 more$/);
});

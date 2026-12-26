// A test's stand-in clock isn't a wait (D-262): found with a real agent, whose good test was called slow and flaky.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { addedTestSleeps } from "../src/test-sleeps.js";

test("a function called setTimeout is a stand-in; a call to it is a wait", async () => {
  const d = mkdtempSync(join(tmpdir(), "sleeps-")), git = (...a) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...a], { cwd: d, stdio: "pipe" });
  git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "x");
  writeFileSync(join(d, "a.test.js"), ["const clock = {", "  setTimeout(fn, delay) { run = fn; }", "};", "function setTimeout(fn, ms = 0) {", "}", "setTimeout(done, 50);", "setTimeout(() => {", "}, 100);", "setTimeout(function () {", "}, 100);", "await sleep(100);", ""].join("\n"));
  git("add", "-A"); git("commit", "-q", "-m", "y");
  assert.deepEqual((await addedTestSleeps(d, "HEAD~1")).map((l) => l.line), [6, 7, 9, 11]);
});

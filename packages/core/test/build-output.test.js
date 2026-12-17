import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { committedOutput, describeOutput } from "../src/build-output.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const put = (d, f, body = "x\n") => { mkdirSync(join(d, f, ".."), { recursive: true }); writeFileSync(join(d, f), body); };

test("committedOutput groups the output the work adds, and leaves out what the project already tracked", async () => {
  const d = mkdtempSync(join(tmpdir(), "out-"));
  git(d, "init", "-q", "-b", "main"); git(d, "config", "user.name", "T"); git(d, "config", "user.email", "t@example.invalid");
  put(d, "lib/a.py"); put(d, "vendor/node_modules/left-pad/index.js"); put(d, "docs/coverage/badge.svg");
  git(d, "add", "-A"); git(d, "commit", "-q", "-m", "init");
  const base = git(d, "rev-parse", "HEAD");
  put(d, "lib/b.py");
  put(d, "lib/__pycache__/a.cpython-312.pyc"); put(d, "lib/__pycache__/b.cpython-312.pyc");
  put(d, ".nyc_output/1.json"); put(d, ".DS_Store");
  put(d, "vendor/node_modules/is-odd/index.js");
  put(d, "docs/coverage/report.html");
  put(d, "src/coverage.js"); put(d, "build/out.js");
  git(d, "add", "-A"); git(d, "commit", "-q", "-m", "work");
  const found = await committedOutput(d, base);
  assert.deepEqual(found.sort((a, b) => a.path.localeCompare(b.path)), [
    { path: ".DS_Store", files: 1 },
    { path: ".nyc_output/", files: 1 },
    { path: "lib/__pycache__/", files: 2 }
  ]);
  assert.equal(describeOutput([{ path: "lib/__pycache__/", files: 2 }, { path: ".nyc_output/", files: 1 }, { path: ".DS_Store", files: 1 }]), "lib/__pycache__/ (2 files), .nyc_output/ (1 file), .DS_Store");
  assert.deepEqual(await committedOutput(d, "HEAD"), []);
});

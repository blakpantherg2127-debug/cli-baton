// An argument the shell split in two is caught before a relay starts (found for real, D-152).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { splitArgumentProblem, unbalanced } from "../src/cli-args.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const VALUE = ["--verify", "--check", "--setup", "--on", "--max-turns"];

test("the relay refuses arguments Windows PowerShell 5.1 split, and starts nothing (found for real)", () => {
  const dir = mkdtempSync(join(tmpdir(), "split-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main"); git("config", "user.name", "T"); git("config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "a.txt"), "x\n"); git("add", "-A"); git("commit", "-qm", "init");
  // What node received from: --verify 'npx vitest run tests/a.test.ts -t "^(?!resume batch selection)"'
  const r = spawnSync(process.execPath, [CLI, "relay", "Fetch Ashby job descriptions.", "--verify", "npx vitest run tests/a.test.ts -t ^(?!resume", "batch", "selection)", "--on", "nobody"], { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "" } });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /split by your shell: --verify `npx vitest run tests\/a\.test\.ts -t \^\(\?!resume` leaves a bracket or quote open, and `batch selection\)` came after the options/);
  assert.ok(!existsSync(join(dir, ".clibaton", "relays")), "no relay was started");
});

test("splitArgumentProblem leaves ordinary command lines alone", () => {
  assert.equal(splitArgumentProblem(["fix", "the", "bug", "--verify", "npm test"], VALUE), null, "an unquoted goal before the options");
  assert.equal(splitArgumentProblem(["--verify", "npm test", "fix", "the", "bug"], VALUE), null, "the goal after the options");
  assert.equal(splitArgumentProblem(["Fix it.", "--verify", 'npx vitest run -t "^(?!slow tests)"', "--on", "claude"], VALUE), null, "a quoted filter that arrived whole");
  assert.equal(splitArgumentProblem(["--resume", "--max-turns", "5"], VALUE), null);
  assert.ok(splitArgumentProblem(["Fix it.", "--verify", "npm test", "extra"], VALUE), "a word after the options when the goal came first");
  assert.equal(unbalanced("python -c \"print('x')\""), false);
  assert.equal(unbalanced("pytest -k (a"), true);
});

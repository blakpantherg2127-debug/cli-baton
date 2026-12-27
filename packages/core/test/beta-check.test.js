// D-202: `cli-baton beta-check` runs, with no model call, what docs/BETA.md asks a tester to try, and
// prints one line per step with the fix for any that fails. Here with the fake Claude Code as the
// agent; then with no git on PATH, where the git step fails with its fix and the command exits 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { betaCheck, FAKE_AGENT } from "../src/beta-check.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const home = () => mkdtempSync(join(tmpdir(), "beta-check-home-"));
// The machine's own doctor finds the fake Claude Code, so the test needs no real agent.
const withFake = (h) => ({ ...process.env, HOME: h, USERPROFILE: h, XDG_STATE_HOME: join(h, "s"), LOCALAPPDATA: join(h, "l"), CLI_BATON_STATE_DIR: join(h, "state"), CLAUDE_BIN: FAKE_AGENT, FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: join(h, "fake"), CLI_BATON_NO_TIP: "1" });

test("with git and an agent, every step passes, one line each", async () => {
  const lines = [];
  const r = await betaCheck({ cli: CLI, env: withFake(home()), log: (s) => lines.push(s) });
  assert.equal(r.ok, true, lines.join("\n"));
  assert.deepEqual(r.steps.map((s) => s.name), [
    "git is installed",
    "doctor: Node and at least one coding agent",
    "continue --show: a handoff from a session that stopped",
    "relay: a worktree, a turn and the tests",
    "dashboard: served on this machine and opened",
    "report: what happened while you were away"
  ]);
  assert.ok(lines.slice(0, 6).every((l) => l.startsWith("✓ ")), lines.join("\n"));
  assert.match(lines.at(-1), /Ready for the beta: every step worked, with no model call\./);
});

test("with no git on PATH, the git step fails with its fix, the steps that need it say so, and the command exits 1", () => {
  // A PATH holding only node: a symlink to it, or on Windows, where those need an administrator, its own folder.
  const h = home(), win = process.platform === "win32", bin = win ? dirname(process.execPath) : join(h, "bin");
  if (!win) { mkdirSync(bin); symlinkSync(process.execPath, join(bin, "node")); }
  const r = spawnSync(process.execPath, [CLI, "beta-check"], { cwd: h, encoding: "utf8", timeout: 180000, env: { ...withFake(h), PATH: bin } });
  const out = `${r.stdout}${r.stderr}`;
  assert.equal(r.status, 1, out);
  assert.match(out, /✗ git is installed\n {4}fix: install git \(https:\/\/git-scm\.com\), then open a new terminal/);
  assert.match(out, /✗ relay: a worktree, a turn and the tests\n {4}fix: the steps below need git and a temp git project; fix git first/);
  assert.match(out, /✓ doctor: Node and at least one coding agent/, "a step that doesn't need git still runs");
  assert.match(out, /step\(s\) need a fix \(above\)\./);
});

test("it's in the CLI's help", () => {
  const r = spawnSync(process.execPath, [CLI, "help", "all"], { encoding: "utf8" });
  assert.match(r.stdout, /^ {2}beta-check \[--keep\] +is this machine ready for the beta\?/m);
});

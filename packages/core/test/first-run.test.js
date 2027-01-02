// D-200: a new user's first commands with no coding agent installed, or only one. `cli-baton` with no
// arguments, `setup` and `doctor` end with what to do next and exit 0. The real CLI runs with PATH set
// to a temp folder holding only node and git, then also one fake Claude Code; HOME is a temp folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { agentsFound, firstRunLines } from "../src/first-run.js";
import { FAKE_CLI_PATH } from "../src/testing/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));

test("the lines: none, one (the others suggested, not the one found), two or more say nothing", () => {
  const none = firstRunLines([], { platform: "linux" });
  assert.equal(none.length, 5);
  assert.ok(none.includes("  It also works with OpenCode and Pi."), "every agent it can use is named (D-399)");
  assert.match(none[0], /^No coding agent found\. Install one and sign in to it, then run `cli-baton doctor` again:$/);
  for (const p of ["npm i -g @anthropic-ai/claude-code", "npm i -g @openai/codex", "npm i -g @google/gemini-cli", "AGY_BIN"]) assert.ok(none.join("\n").includes(p), p);
  const one = firstRunLines(["codex"]);
  assert.equal(one.length, 2);
  assert.match(one[0], /One coding agent found: Codex\. relay still works: at a usage limit it waits for the reset and carries on with Codex\./);
  assert.match(one[1], /^A second agent lets it switch at a limit instead: Claude Code \(npm i -g @anthropic-ai\/claude-code\) or Gemini CLI/);
  assert.doesNotMatch(one[1], /Codex \(/);
  assert.deepEqual(firstRunLines(["claude", "codex"]), []);
  assert.deepEqual(agentsFound([{ adapter: "claude", found: true }, { adapter: "ollama", found: true }, { adapter: "codex", found: false }, { adapter: "gemini-cli", found: true }]), ["claude", "gemini-cli"]);
});

// A sealed machine: PATH holds node, git and (for one agent) a `claude` that is the fake CLI.
function machine({ claude = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "first-run-"));
  const bin = join(root, "bin"), home = join(root, "home");
  mkdirSync(bin); mkdirSync(home);
  symlinkSync(process.execPath, join(bin, "node"));
  const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  if (git) symlinkSync(git, join(bin, "git"));
  if (claude) {
    writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLI_PATH}" "$@"\n`);
    chmodSync(join(bin, "claude"), 0o755);
  }
  return (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: "utf8", timeout: 60000, env: { PATH: bin, HOME: home, TMPDIR: tmpdir(), TERM: "dumb", CLI_BATON_NO_APP_COPIES: "1", FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: join(root, "fake") } });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
}

const posix = process.platform === "win32" && "the sealed PATH and the fake `claude` are POSIX";

test("no agent: `cli-baton`, setup and doctor say what to install, and exit 0", { skip: posix }, () => {
  const baton = machine();
  for (const args of [[], ["setup"], ["doctor"]]) {
    const r = baton(...args);
    assert.equal(r.status, 0, `cli-baton ${args.join(" ")}:\n${r.out}`);
    assert.match(r.out, /No coding agent found\. Install one and sign in to it, then run `cli-baton doctor` again:\n {2}Claude Code: npm i -g @anthropic-ai\/claude-code {4}Codex: npm i -g @openai\/codex\n {2}Gemini CLI: npm i -g @google\/gemini-cli/, `cli-baton ${args.join(" ")}`);
  }
  // `help` and an unknown command are as before: help has no hint, an unknown command exits 2.
  assert.doesNotMatch(baton("help").out, /No coding agent found/);
  assert.equal(baton("teleport").status, 2);
});

test("one agent: relay still works with it, and a second lets it switch", { skip: posix }, () => {
  const baton = machine({ claude: true });
  for (const args of [[], ["setup"], ["doctor"]]) {
    const r = baton(...args);
    assert.equal(r.status, 0, `cli-baton ${args.join(" ")}:\n${r.out}`);
    assert.match(r.out, /One coding agent found: Claude Code\. relay still works: at a usage limit it waits for the reset and carries on with Claude Code\./, `cli-baton ${args.join(" ")}:\n${r.out}`);
    assert.match(r.out, /A second agent lets it switch at a limit instead: Codex/);
    assert.doesNotMatch(r.out, /No coding agent found/);
  }
});

test("only OpenCode or Pi installed: the terminal says so and how to add it; once in the order, it counts (D-399)", async () => {
  const { agentsHere } = await import("../src/first-run.js");
  const detected = [{ adapter: "claude", found: false }, { adapter: "opencode", found: true, targets: ["opencode"] }, { adapter: "pi", found: true, targets: ["pi"] }];
  const before = agentsHere(detected, null, {});
  assert.deepEqual(before, { agents: [], waiting: ["opencode", "pi"] });
  const lines = firstRunLines(before.agents, { waiting: before.waiting });
  assert.match(lines[0], /^OpenCode and Pi are installed, and get tasks once you add them: `cli-baton models`/);
  assert.doesNotMatch(lines.join("\n"), /No coding agent found/);
  const after = agentsHere(detected, { order: ["big-pickle"], skip: [], opencode: { "big-pickle": "opencode/big-pickle" } }, {});
  assert.deepEqual(after, { agents: ["opencode"], waiting: ["pi"] });
  assert.match(firstRunLines(after.agents)[0], /One coding agent found: OpenCode\./);
});

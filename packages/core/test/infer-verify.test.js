import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { cleanCommand, testCommandFromSession, projectTestCommand, inferVerify } from "../src/infer-verify.js";
import { createGateway } from "../src/index.js";
import { relay } from "../src/relay.js";

const dir = () => mkdtempSync(join(tmpdir(), "baton-infer-"));
const cmd = (command) => ({ type: "command", ts: "2026-12-20T10:00:00Z", command });

test("infer verify: the agent's own wrappers and output filters come off; chained or folder-changing commands are left out (D-170)", () => {
  assert.equal(cleanCommand("bash -lc 'npm test'", "linux"), "npm test");
  assert.equal(cleanCommand("powershell.exe -NoProfile -Command npx vitest run tests/a.test.ts", "win32"), "npx vitest run tests/a.test.ts");
  assert.equal(cleanCommand("npm test 2>&1 | tail -30", "linux"), "npm test");
  assert.equal(cleanCommand("& 'C:\\Chouse\\.venv\\Scripts\\python.exe' -m pytest -q", "win32"), '"C:\\Chouse\\.venv\\Scripts\\python.exe" -m pytest -q');
  assert.equal(cleanCommand("cd packages/core && node --test", "linux"), null);
  assert.equal(cleanCommand("npm ci && npm test", "linux"), null);
  assert.equal(cleanCommand("pytest -k 'slow and not db'", "win32"), null, "cmd would pass the single quotes through");
  assert.equal(cleanCommand("pytest -k 'slow and not db'", "linux"), "pytest -k 'slow and not db'");
});

test("infer verify: the last test command of the session, not a lint, an install or a watcher (D-170)", () => {
  const records = [cmd("npm ci"), cmd("npm test"), cmd("npx vitest run tests/resume.test.ts 2>&1 | tail -40"), cmd("npm run lint"), cmd("npx vitest --watch"), cmd("git status")];
  assert.equal(testCommandFromSession(records, "linux"), "npx vitest run tests/resume.test.ts");
  assert.equal(testCommandFromSession([cmd("git diff"), cmd("npm run build")], "linux"), null);
  assert.equal(testCommandFromSession(null), null);
});

test("infer verify: the project's own test command, with its runner and its virtual environment (D-170)", () => {
  const a = dir();
  writeFileSync(join(a, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
  assert.equal(projectTestCommand(a), "npm test");
  writeFileSync(join(a, "pnpm-lock.yaml"), "");
  assert.equal(projectTestCommand(a), "pnpm test");

  const b = dir();
  writeFileSync(join(b, "package.json"), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
  assert.equal(projectTestCommand(b), null, "npm's placeholder is not a test command");

  const c = dir();
  writeFileSync(join(c, "pyproject.toml"), "[tool.pytest.ini_options]\n");
  assert.match(projectTestCommand(c), /^python3? -m pytest -q$/);
  const venv = process.platform === "win32" ? join(c, ".venv", "Scripts") : join(c, ".venv", "bin");
  mkdirSync(venv, { recursive: true });
  writeFileSync(join(venv, process.platform === "win32" ? "python.exe" : "python"), "");
  assert.ok(projectTestCommand(c).includes(".venv"), "the project's venv python, not the system one");

  const d = dir();
  writeFileSync(join(d, "go.mod"), "module x\n");
  assert.equal(projectTestCommand(d), "go test ./...");
  assert.equal(projectTestCommand(dir()), null);

  // The session wins over the project: it is how the agent was checking this very work.
  assert.deepEqual(inferVerify({ cwd: a, records: [cmd("npx vitest run tests/x.test.ts")], tool: "codex", platform: "linux" }), { command: "npx vitest run tests/x.test.ts", from: "session", why: "the test command your Codex session last ran" });
  assert.deepEqual(inferVerify({ cwd: a, records: [] }), { command: "pnpm test", from: "project", why: "the project's own test command" });
});

test("relay without --verify: it uses the project's test command and says so; with none to find, it asks for one (D-170)", async () => {
  const repo = dir();
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
  git("init", "-q", "-b", "main"); git("config", "user.email", "t@example.com"); git("config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "x\n");
  git("add", "."); git("commit", "-qm", "init");
  const gw = await createGateway({ stateDir: join(repo, ".clibaton-state"), config: { targets: {} } });
  try {
    await assert.rejects(relay(gw, { cwd: repo, goal: "Do it.", worktree: false, info: () => {} }), (e) => /needs --verify/.test(e.message) && /found no test command/.test(e.hint));
    // --verify auto (what `watch --relay auto` passes): nobody is there to name one, so it goes on and says what done rests on (D-227).
    const auto = [];
    await relay(gw, { cwd: repo, goal: "Do it.", verify: "auto", worktree: false, maxTurns: 0, info: (s) => auto.push(s) }).catch((e) => auto.push(e.message));
    assert.ok(auto.some((s) => /no test command found.*checking the work against what you asked/.test(s)), auto.join("\n"));
    assert.ok(!auto.some((s) => /needs --verify/.test(s)), auto.join("\n"));
    git("checkout", "-q", "main"); rmSync(join(repo, ".clibaton"), { recursive: true, force: true }); rmSync(join(repo, ".clibaton-state"), { recursive: true, force: true });
    writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.exit(0)\"" } }));
    git("add", "."); git("commit", "-qm", "tests");
    const said = [];
    await relay(gw, { cwd: repo, goal: "Do it.", worktree: false, maxTurns: 0, info: (s) => said.push(s) }).catch(() => {});
    assert.ok(said.some((s) => /checking the work with `npm test` \(the project's own test command/.test(s)), said.join("\n"));
  } finally { await gw.close(); }
});

test("infer verify: the test step of a chained command, as real agents run it, after a cd into the project only (found for real, D-170)", async () => {
  const { commandSteps } = await import("../src/infer-verify.js");
  const proj = process.platform === "win32" ? "C:/work/cal" : "/work/cal";
  const gitBash = process.platform === "win32" ? "/c/work/cal" : proj;
  // The real session's commands (folder names changed): a cd, the tests, then output; a heredoc edit.
  const records = [
    cmd(`cd "${proj}" && node --test test/cal.test.js; echo ---; cat src/cal.js`),
    cmd(`cd "${proj}" && cat >> src/cal.js <<'EOF'\nexport const x = 1; npm test\nEOF\nnode --test test/cal.test.js 2>&1 | grep -E "^(ok|not ok)"`)
  ];
  assert.equal(testCommandFromSession(records, "linux", proj), "node --test test/cal.test.js");
  assert.equal(testCommandFromSession([cmd(`cd ${gitBash} && npx vitest run tests/a.test.ts`)], "linux", proj), "npx vitest run tests/a.test.ts", "Git Bash's /c/… is the same folder");
  assert.equal(testCommandFromSession([cmd(`cd /somewhere/else && npm test`)], "linux", proj), null, "tests run in another folder aren't this project's");
  assert.deepEqual(commandSteps("cd x && npm test 2>&1 | tail -5; echo 'a;b' || true"), ["cd x", "npm test 2>&1 | tail -5", "echo 'a;b'", "true"]);
});

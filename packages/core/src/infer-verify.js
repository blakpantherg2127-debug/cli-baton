// The command that proves a relay's task is done, when the user didn't give one (D-170).
//
// Someone whose agent hit its limit halfway wants the work finished, not to name a test command.
// The session already shows how the agent was checking its work: the last test command it ran.
// Failing that, the project says how it is tested (package.json, pytest, cargo, go, make).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";

/** A command that runs tests (not a linter, a build or an install). */
const TEST = /\b(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?test\b|\bnpx\s+(?:jest|vitest|mocha|ava|playwright\s+test)\b|\b(?:vitest|jest|mocha)\b|\bnode\s+--test\b|\bpytest\b|\b-m\s+(?:pytest|unittest)\b|\btox\b|\bnox\b|\bgo\s+test\b|\bcargo\s+(?:test|nextest)\b|\bmake\s+(?:test|check)\b|\bdotnet\s+test\b|\bmvn\w*\s+(?:-\S+\s+)*test\b|\bgradlew?\w*\s+test\b|\brspec\b|\bbundle\s+exec\s+(?:rspec|rake\s+test)\b|\bphpunit\b/;
/** Never a check: it waits for changes, or asks for input. */
const INTERACTIVE = /(?:^|\s)(?:--watch|-w|--ui|--interactive)(?=\s|=|$)|(?:^|\s)watch(?=\s|$)/;

/**
 * A session command as the relay's shell can run it, or null. The relay runs the check with the
 * system shell (cmd on Windows, sh elsewhere), so wrappers the agent's own shell needed come off
 * (bash -lc '…', powershell -Command …, PowerShell's & 'C:\…\python.exe'), and so do output
 * filters (2>&1, | tail …). Anything still chained, redirected or changing folder is left out:
 * cli-baton can't tell what it would mean in another shell.
 */
export function cleanCommand(raw, platform = process.platform) {
  let c = String(raw ?? "").trim();
  if (!c || c.includes("\n")) return null;
  // Wrappers: bash -lc '<cmd>' / sh -c "<cmd>" / powershell(.exe) [-NoProfile] -Command <cmd>
  let m = /^(?:\S*[\\/])?(?:bash|sh|zsh)(?:\.exe)?\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(c);
  if (m) c = m[2].trim();
  m = /^(?:\S*[\\/])?(?:powershell|pwsh)(?:\.exe)?\s+(?:-\w+\s+)*?-Command\s+([\s\S]+)$/i.exec(c);
  if (m) c = m[1].trim().replace(/^(['"])([\s\S]*)\1$/, "$2").trim();
  // Output filters and stderr merges say nothing about pass or fail.
  c = c.replace(/\s+\|\s*(?:tail|head|grep|findstr|Select-Object|Select-String|cat|less|more)\b[^|]*$/i, "").trim();
  c = c.replace(/\s+2>&1\s*$/, "").replace(/\s+2>&1(?=\s)/, "").trim();
  // PowerShell's call operator: & 'C:\path\python.exe' -m pytest  →  "C:\path\python.exe" -m pytest
  m = /^&\s+(['"])([^'"]+)\1(\s[\s\S]*)?$/.exec(c);
  if (m) c = `"${m[2]}"${m[3] ?? ""}`;
  if (/(?:&&|\|\||[;|<>`]|\$\(|^cd\s)/.test(c)) return null;
  // cmd treats single quotes as plain characters: a quoted argument would arrive with its quotes.
  if (platform === "win32" && c.includes("'")) return null;
  return c || null;
}

/**
 * The steps of a command line an agent ran, as separate commands: split on newlines, &&, || and ;
 * outside quotes, with heredoc bodies left out. Found for real: agents run
 * `cd "<project>" && node --test test/cal.test.js; echo ---; cat src/cal.js`, never the test alone.
 */
export function commandSteps(raw) {
  const text = String(raw ?? "");
  const steps = [];
  let cur = "", quote = null, heredoc = null;
  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (heredoc) { if (line.trim() === heredoc) heredoc = null; continue; }
    const h = /<<-?\s*['"]?(\w+)['"]?/.exec(line);
    for (let i = 0; i < line.length; i++) {
      const ch = line[i], two = line.slice(i, i + 2);
      if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
      if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
      if (two === "&&" || two === "||") { steps.push(cur); cur = ""; i++; continue; }
      if (ch === ";") { steps.push(cur); cur = ""; continue; }
      cur += ch;
    }
    if (!quote) { steps.push(cur); cur = ""; }
    if (h) heredoc = h[1];
  }
  if (cur) steps.push(cur);
  return steps.map((x) => x.trim()).filter(Boolean);
}

const samePath = (a, b) => { const n = (p) => resolve(String(p)).replace(/[\\/]+$/, ""); return process.platform === "win32" ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b); };
/** "/c/Users/…" (Git Bash) as "C:/Users/…". */
const fromGitBash = (p) => (process.platform === "win32" ? p.replace(/^\/([a-zA-Z])\//, "$1:/") : p);

/**
 * The last test command the agent ran in the session (records as imported from its log), or null.
 * A step after a `cd` into the project itself counts; after a `cd` anywhere else it doesn't, since
 * it ran in another folder.
 */
export function testCommandFromSession(records, platform = process.platform, cwd = null) {
  const cmds = (records ?? []).filter((r) => r?.type === "command" && r.command);
  for (let i = cmds.length - 1; i >= 0; i--) {
    let elsewhere = false, found = null;
    for (const step of commandSteps(cmds[i].command)) {
      const cd = /^(?:cd|Set-Location|pushd)\s+(?:-\w+\s+)?(['"]?)(.+?)\1\s*$/i.exec(step);
      if (cd) { const to = fromGitBash(cd[2]); elsewhere = !(cwd && (to === "." || (isAbsolute(to) && samePath(to, cwd)))); continue; }
      const c = cleanCommand(step, platform);
      if (c && !elsewhere && TEST.test(c) && !INTERACTIVE.test(c)) found = c;
    }
    if (found) return found;
  }
  return null;
}

const NPM_DEFAULT_TEST = /no test specified/;

/** The project's own test command, from the files that say how it is tested, or null. */
export function projectTestCommand(cwd) {
  const read = (f) => { try { return readFileSync(join(cwd, f), "utf8"); } catch { return null; } };
  const pkg = read("package.json");
  if (pkg) {
    let scripts = {};
    try { scripts = JSON.parse(pkg).scripts ?? {}; } catch { /* not JSON: look further */ }
    if (typeof scripts.test === "string" && scripts.test.trim() && !NPM_DEFAULT_TEST.test(scripts.test) && !INTERACTIVE.test(scripts.test)) {
      const runner = existsSync(join(cwd, "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(cwd, "yarn.lock")) ? "yarn" : existsSync(join(cwd, "bun.lockb")) || existsSync(join(cwd, "bun.lock")) ? "bun" : "npm";
      return runner === "npm" ? "npm test" : `${runner} test`;
    }
  }
  const pyproject = read("pyproject.toml") ?? "";
  const pytestConfig = /\[tool\.pytest/.test(pyproject) || existsSync(join(cwd, "pytest.ini")) || /\[tool:pytest\]/.test(read("setup.cfg") ?? "") || /\[pytest\]/.test(read("tox.ini") ?? "");
  const pyTests = ["tests", "test"].some((d) => { try { return readdirSync(join(cwd, d)).some((f) => /^test_.*\.py$|_test\.py$/.test(f)); } catch { return false; } });
  if (pytestConfig || (pyTests && (pyproject || existsSync(join(cwd, "setup.py")) || existsSync(join(cwd, "requirements.txt"))))) {
    // The project's own virtual environment, when it has one: the system python lacks its packages.
    const venv = [".venv", "venv"].map((d) => process.platform === "win32" ? join(cwd, d, "Scripts", "python.exe") : join(cwd, d, "bin", "python")).find((p) => existsSync(p));
    return `${venv ? `"${venv}"` : process.platform === "win32" ? "python" : "python3"} -m pytest -q`;
  }
  if (existsSync(join(cwd, "Cargo.toml"))) return "cargo test";
  if (existsSync(join(cwd, "go.mod"))) return "go test ./...";
  const make = read("Makefile") ?? read("makefile");
  if (make && /^test\s*:/m.test(make)) return "make test";
  return null;
}

/**
 * The check for a relay started without --verify: { command, why } or null. `records` are the
 * picked-up session's, when there is one.
 */
export function inferVerify({ cwd, records = null, tool = null, platform = process.platform }) {
  const fromSession = testCommandFromSession(records, platform, cwd);
  if (fromSession) return { command: fromSession, from: "session", why: `the test command your ${tool === "codex" ? "Codex" : tool === "agy" ? "Antigravity" : "Claude Code"} session last ran` };
  const fromProject = projectTestCommand(cwd);
  if (fromProject) return { command: fromProject, from: "project", why: "the project's own test command" };
  return null;
}

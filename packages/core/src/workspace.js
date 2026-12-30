// Workspace state for coding handoffs: git branch/head, changed files, a bounded diff, the last
// test result, the agent's plan/todos and the commands it ran. Recorded as a `workspace` record
// (cli-baton/session/1) after each agent turn and rendered into the handoff a new backend reads.
import { createHash } from "node:crypto";
import { runProcess, shellForScript } from "./process.js";
import { existsSync as exists } from "node:fs";
import { join as joinPath, delimiter } from "node:path";

/**
 * In a Python project, the checkout's own code comes first on PYTHONPATH (its src/ if there is one,
 * then its root), so a command run in a relay's worktree tests that worktree, not an editable
 * install of the user's own checkout that the shared virtualenv points at (found for real, D-150).
 */
export function pythonPathFirst(cwd, env) {
  if (!cwd || !["pyproject.toml", "setup.py", "setup.cfg"].some((f) => exists(joinPath(cwd, f)))) return env;
  const own = [exists(joinPath(cwd, "src")) ? joinPath(cwd, "src") : null, cwd].filter(Boolean);
  const rest = String(env.PYTHONPATH ?? "").split(delimiter).filter((p) => p && !own.includes(p));
  return { ...env, PYTHONPATH: [...own, ...rest].join(delimiter) };
}

/** The shell commands run in, as the checker is told it (D-150). */
export function shellNote(platform = process.platform) {
  return platform === "win32"
    ? "Commands run in cmd.exe on Windows, from the repository root: quote with double quotes only (single quotes are not quotes in cmd), use no PowerShell syntax (no `&`, `$env:`, here-strings), and inside a `python -c \"...\"` use single quotes for Python strings."
    : "Commands run in /bin/sh from the repository root.";
}

const MAX_DIFF = 12000;
const SKIP_DIFF = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|go\.sum)$|\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|wasm|lock|min\.js|map)$/i;

async function git(cwd, args, signal) {
  try {
    const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 15000, signal, maxOutputBytes: 4 * 1024 * 1024 });
    // `git diff --no-index` exits 1 when the files differ, which is the case we want.
    return r.code === 0 || (r.code === 1 && args.includes("--no-index")) ? r.stdout : null;
  } catch { return null; }
}

/** Parses `git status --porcelain=v1` into [{ path, status }]. */
export function parsePorcelain(text) {
  return String(text ?? "").split(/\r?\n/).filter((l) => l.length > 3).map((l) => {
    const status = l.slice(0, 2).trim() || "?";
    let path = l.slice(3);
    if (path.includes(" -> ")) path = path.split(" -> ").pop();
    return { path: path.replace(/^"|"$/g, ""), status };
  });
}

/**
 * Captures the git side of the workspace. Returns null outside a git repository.
 * `root` is an opaque identity (hash of the top-level path), never the path itself.
 */
export async function captureGit(cwd, { signal } = {}) {
  const top = await git(cwd, ["rev-parse", "--show-toplevel"], signal);
  if (top == null) return null;
  const [branch, head, status, stat] = await Promise.all([
    git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], signal),
    git(cwd, ["rev-parse", "--short", "HEAD"], signal),
    git(cwd, ["status", "--porcelain=v1", "-uall"], signal),
    git(cwd, ["diff", "--stat", "HEAD"], signal)
  ]);
  const changedFiles = parsePorcelain(status).slice(0, 200);
  const diffable = changedFiles.filter((f) => !SKIP_DIFF.test(f.path) && f.status !== "D").map((f) => f.path).slice(0, 40);
  let diff = "";
  if (diffable.length) {
    const tracked = (await git(cwd, ["diff", "HEAD", "--", ...diffable], signal)) ?? "";
    diff = tracked;
    // Untracked new files: show their contents as additions (bounded).
    for (const f of changedFiles.filter((x) => x.status === "??" && diffable.includes(x.path)).slice(0, 10)) {
      const body = (await git(cwd, ["diff", "--no-index", "--", process.platform === "win32" ? "NUL" : "/dev/null", f.path], signal)) ?? "";
      diff += body;
    }
  }
  if (diff.length > MAX_DIFF) diff = `${diff.slice(0, MAX_DIFF)}\n[… diff truncated at ${MAX_DIFF} characters …]`;
  return {
    branch: branch?.trim() || null,
    head: head?.trim() || null,
    root: createHash("sha256").update(top.trim()).digest("hex").slice(0, 16),
    diffStat: (stat ?? "").trim().split(/\r?\n/).pop() ?? "",
    changedFiles,
    diff
  };
}

/** Adds up every match of a pattern's first group (a runner that prints one summary per binary or file). */
function sumOf(s, re) { return [...s.matchAll(re)].reduce((a, m) => a + Number(m[1]), 0); }

/**
 * The failing tests in jest's or vitest's output, each once, by a name that stays the same from run to
 * run (D-353). vitest prints `× suite > name 27ms` and later `FAIL  file > suite > name`; jest prints
 * `✕ name (21 ms)` with --verbose and `● suite › name` under `FAIL file`. A name never keeps the time,
 * which differs on every run, and a file alone isn't a test. The full names (with their file) win; a short
 * one counts only when no full name ends with it.
 */
function jestVitestFailures(s) {
  // vitest prints its time after a name on the × and ✓ lines only, and only when it shows times: then every such
  // line ends in one. A name may end in a time of its own (`waits 50ms`), so only that last time comes off, and
  // the FAIL and ● lines, which never carry vitest's time, are kept whole. jest's time is in brackets.
  const marks = s.split("\n").filter((l) => /^\s*(?:×|✕|✓|√)\s/.test(l));
  const timed = marks.length > 0 && marks.every((l) => /\s\d+(?:\.\d+)?\s?m?s\s*$|\(\d+(?:\.\d+)?\s?m?s\)\s*$/.test(l));
  const keep = (n) => n.trim().slice(0, 200);
  const strip = (n) => keep(n.trim().replace(/\s+\(\d+(?:\.\d+)?\s?m?s\)$/, "").replace(timed ? /\s+\d+(?:\.\d+)?\s?m?s$/ : /$^/, ""));
  const full = [], short = [];
  let file = null;
  for (const line of s.split("\n")) {
    let m;
    if ((m = line.match(/^\s*FAIL\s+(.+?)\s*$/))) {
      const t = m[1];
      if (/ > /.test(t) || /\[ .+ \]$/.test(t)) full.push({ name: keep(t), raw: t.trim() }); // vitest: a test, or a file that failed to load
      else file = t.replace(/\s+\([\d.]+\s?m?s\)$/, ""); // jest: the file whose failures follow
      continue;
    }
    if ((m = line.match(/^\s*●\s+(.+)$/))) {
      const n = m[1].trim();
      if (n !== "Console") full.push({ name: keep(file ? `${file} › ${n}` : n), raw: n });
      continue;
    }
    if ((m = line.match(/^\s*(?:×|✕)\s+(.+)$/))) short.push({ name: strip(m[1]), raw: keep(m[1]) });
  }
  const out = [];
  for (const f of full) if (!out.some((x) => x.name === f.name)) out.push(f);
  for (const f of short) {
    // The same test as a full name, with or without the last time, also when only some of the lines show one.
    const same = (n) => [f.name, f.raw, f.raw.replace(/\s+\d+(?:\.\d+)?\s?m?s$/, "")].some((v) => n === v || n.endsWith(` > ${v}`) || n.endsWith(` › ${v}`));
    if (!out.some((x) => same(x.name))) out.push(f);
  }
  return out.map((f) => ({ name: f.name, message: "", raw: f.raw }));
}

/** A program's output without its colours: vitest prints in colour whenever CI is set, and none of its counts were read. */
const plainText = (t) => String(t ?? "").replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, "");

/**
 * Summarizes test output from common runners. Returns null when nothing recognizable is found.
 * @returns {{ passed:number, failed:number, summary:string, failures:Array<{name:string,message:string}> } | null}
 */
export function parseTestOutput(text) {
  // Windows runners print CRLF line endings; the patterns below expect LF.
  const s = plainText(text).replace(/\r\n/g, "\n");
  let passed = null, failed = null, packages = 0;
  const failures = [];
  const num = (re) => { const m = s.match(re); return m ? Number(m[1]) : null; };
  // node:test (TAP / spec reporter)
  if (/^# (pass|tests) \d+/m.test(s) || /ℹ (pass|tests) \d+/.test(s)) {
    // One summary per run: `npm test --workspaces` prints one for each workspace, so they are summed
    // (found for real: a three-workspace monorepo reported only its first package's totals).
    const sum = (re) => { const all = [...s.matchAll(re)]; return all.length ? all.reduce((a, m) => a + Number(m[1]), 0) : null; };
    const tap = /^# pass \d+/m.test(s);
    passed = tap ? sum(/^# pass (\d+)/gm) : sum(/ℹ pass (\d+)/g);
    failed = (tap ? sum(/^# fail (\d+)/gm) : sum(/ℹ fail (\d+)/g)) ?? 0;
    for (const m of s.matchAll(/^not ok \d+ - (.+)$/gm)) failures.push({ name: m[1].trim(), message: "" });
    for (const m of s.matchAll(/^✖ (.+?)(?: \([\d.]+ms\))?$/gm)) if (!failures.some((f) => f.name === m[1].trim())) failures.push({ name: m[1].trim(), message: "" });
  }
  // jest / vitest: "Tests:  2 failed, 10 passed, 12 total" | "Tests  2 failed | 10 passed (12)"
  else if (/^\s*Tests:?\s+.*(passed|failed)/m.test(s)) {
    // The summary line, not vitest's "⎯⎯ Failed Tests 2 ⎯⎯" heading above it (which read as 0 failed, 0 passed).
    const line = s.match(/^\s*Tests:?\s+([^\n]*(?:passed|failed)[^\n]*)/m)[1];
    passed = Number(line.match(/(\d+) passed/)?.[1] ?? 0);
    failed = Number(line.match(/(\d+) failed/)?.[1] ?? 0);
    for (const f of jestVitestFailures(s)) failures.push(f);
  }
  // cargo: "test result: FAILED. 10 passed; 2 failed;", one line per test binary (unit tests, each
  // file in tests/, doc-tests), so they are summed (found on a real crate: only the first was counted).
  else if (/test result: (ok|FAILED)\. \d+ passed; \d+ failed/.test(s)) {
    passed = sumOf(s, /test result: \w+\. (\d+) passed/g);
    failed = sumOf(s, /test result: \w+\. \d+ passed; (\d+) failed/g);
    for (const m of s.matchAll(/^---- (\S+) stdout ----$/gm)) failures.push({ name: m[1], message: "" });
    for (const m of s.matchAll(/^test (\S+) \.\.\. FAILED$/gm)) if (!failures.some((f) => f.name === m[1])) failures.push({ name: m[1], message: "" });
  }
  // pytest: "=== 2 failed, 10 passed in 0.5s ===", or with -q the bare "2 failed, 10 passed in 0.5s".
  // Errors (a test file that can't be imported) count as failures.
  // (cargo's "test result: ok. 3 passed; … finished in 0.49s" is cargo's, not pytest's: excluded.)
  else if (!/^test result: /m.test(s) && /^(?:=+ )?[^\n=]*\b\d+ (?:passed|failed|errors?)\b[^\n=]* in [\d.]+s/m.test(s)) {
    const line = s.match(/^(?:=+ )?([^\n=]*\b\d+ (?:passed|failed|errors?)\b[^\n=]*) in [\d.]+s/m)?.[1] ?? "";
    passed = Number(line.match(/(\d+) passed/)?.[1] ?? 0);
    failed = Number(line.match(/(\d+) failed/)?.[1] ?? 0) + Number(line.match(/(\d+) errors?\b/)?.[1] ?? 0);
    for (const m of s.matchAll(/^(?:FAILED|ERROR) (\S+)(?: - (.*))?$/gm)) failures.push({ name: m[1], message: (m[2] ?? "").slice(0, 300) });
  }
  // Python unittest: "Ran 5 tests in 0.001s" then "OK (skipped=1)" or "FAILED (failures=1, errors=1)".
  else if (/^Ran \d+ tests? in [\d.]+s\s*$/m.test(s)) {
    passed = 0; failed = 0;
    for (const m of s.matchAll(/^Ran (\d+) tests? in [\d.]+s\s*\n\s*\n?(OK|FAILED)\b([^\n]*)/gm)) {
      const n = (k) => Number(m[3].match(new RegExp(`${k}=(\\d+)`))?.[1] ?? 0);
      const bad = n("failures") + n("errors") + n("unexpected successes");
      failed += bad;
      passed += Number(m[1]) - bad - n("skipped") - n("expected failures");
    }
    for (const m of s.matchAll(/^(?:FAIL|ERROR): (\w+) \(([^)]+)\)[^\n]*\n-{20,}\n([\s\S]*?)(?=^={20,}|^-{20,})/gm)) {
      const name = m[2].endsWith(`.${m[1]}`) ? m[2] : `${m[2]}.${m[1]}`;
      const message = m[3].trim().split(/\r?\n/).pop().trim();
      failures.push({ name, message: message.slice(0, 300) });
    }
  }
  // Ruby minitest: "5 runs, 3 assertions, 1 failures, 1 errors, 1 skips".
  else if (/^\d+ runs, \d+ assertions, \d+ failures, \d+ errors, \d+ skips/m.test(s)) {
    const runs = sumOf(s, /^(\d+) runs, /gm), skips = sumOf(s, /^\d+ runs, \d+ assertions, \d+ failures, \d+ errors, (\d+) skips/gm);
    failed = sumOf(s, /^\d+ runs, \d+ assertions, (\d+) failures/gm) + sumOf(s, /^\d+ runs, \d+ assertions, \d+ failures, (\d+) errors/gm);
    passed = runs - failed - skips;
    for (const m of s.matchAll(/^\s*\d+\) (?:Failure|Error):\r?\n(\S+?)(?: \[[^\]\n]+\])?:\r?\n([^\n]*)/gm)) failures.push({ name: m[1], message: m[2].trim().slice(0, 300) });
  }
  // Ruby test-unit: "4 tests, 3 assertions, 1 failures, 0 errors, 1 pendings, 0 omissions, 0 notifications".
  else if (/^\d+ tests, \d+ assertions, \d+ failures, \d+ errors, \d+ pendings, \d+ omissions/m.test(s)) {
    const re = /^(\d+) tests, \d+ assertions, (\d+) failures, (\d+) errors, (\d+) pendings, (\d+) omissions/gm;
    passed = 0; failed = 0;
    for (const m of s.matchAll(re)) { failed += Number(m[2]) + Number(m[3]); passed += Number(m[1]) - Number(m[2]) - Number(m[3]) - Number(m[4]) - Number(m[5]); }
    for (const m of s.matchAll(/^(Failure|Error): (\w+)\(([^)]+)\)(?::\s*(.*))?\r?\n([\s\S]*?)(?=^={20,})/gm)) {
      const message = m[4] || m[5].split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^(=>\s*)?\d+:/.test(l) && !/:\d+:in /.test(l)) || "";
      failures.push({ name: `${m[3]}#${m[2]}`, message: message.slice(0, 300) });
    }
  }
  // bun test: " 2 pass", " 1 fail", "Ran 3 tests across 1 file." The error comes before its "(fail) name" line.
  else if (/^Ran \d+ tests? across \d+ files?\./m.test(s) && /^\s*\d+ pass$/m.test(s)) {
    passed = sumOf(s, /^\s*(\d+) pass$/gm);
    failed = sumOf(s, /^\s*(\d+) fail$/gm);
    let from = 0;
    for (const m of s.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/gm)) {
      const before = s.slice(from, m.index);
      const err = [...before.matchAll(/^error: (.*)$/gm)].pop();
      failures.push({ name: m[1].trim().slice(0, 200), message: (err?.[1] ?? "").trim().slice(0, 300) });
      from = m.index + m[0].length;
    }
  }
  // mocha (spec, dot and most reporters): "  52 passing (54ms)", "  2 failing", then "  1) suite\n       test:".
  // Summed, since a script may run mocha more than once (found on Denque, Mnemonist and Lunr).
  else if (/^\s*\d+ passing \(/m.test(s) || /^\s*\d+ failing$/m.test(s)) {
    const sum = (re) => [...s.matchAll(re)].reduce((a, m) => a + Number(m[1]), 0);
    passed = sum(/^\s*(\d+) passing\b/gm);
    failed = sum(/^\s*(\d+) failing\b/gm);
    for (const m of s.matchAll(/^\s{2}\d+\) (.+)\n((?:\s{5,}.+\n)*)/gm)) {
      // The title runs until the line that ends with ":"; the error follows.
      const lines = [m[1], ...m[2].split("\n")].map((l) => l.trim()).filter(Boolean);
      const end = lines.findIndex((l) => l.endsWith(":"));
      const name = lines.slice(0, end < 0 ? 1 : end + 1).join(" ").replace(/:$/, "");
      const message = end < 0 ? "" : lines.slice(end + 1).find((l) => /error|expected|assert/i.test(l)) ?? "";
      if (!failures.some((f) => f.name === name)) failures.push({ name: name.slice(0, 200), message: message.slice(0, 300) });
    }
  }
  // go test. With -v each test prints "--- PASS: TestX" (subtests indented under it); only leaf tests
  // count, so a test with subtests isn't counted twice. Without -v a passing package prints only
  // "ok  <tab>example.com/pkg", so each such package counts as one and the summary says so.
  else if (/^\s*--- (FAIL|PASS|SKIP): |^(ok|FAIL) *\t\S+/m.test(s)) {
    passed = 0; failed = 0;
    let tests = [];
    for (const line of s.split(/\r?\n/)) {
      const t = line.match(/^\s*--- (PASS|FAIL|SKIP): (\S+)/);
      if (t) { tests.push({ status: t[1], name: t[2], message: "" }); continue; }
      // The first "file_test.go:12: message" line under a failing test is its message.
      const msg = line.match(/^\s+\S+\.go:\d+: (.+)$/);
      const last = tests.at(-1);
      if (msg && last?.status === "FAIL" && !last.message) { last.message = msg[1].trim(); continue; }
      const p = line.match(/^(ok|FAIL) *\t(\S+)(?:\s+(.*))?$/); // go separates with a tab: "ok  \texample.com/pkg\t0.01s"
      if (!p) continue;
      const leaves = tests.filter((x) => !tests.some((y) => y.name.startsWith(`${x.name}/`)));
      const pass = leaves.filter((x) => x.status === "PASS").length, fail = leaves.filter((x) => x.status === "FAIL");
      passed += pass; failed += fail.length;
      for (const f of fail) failures.push({ name: f.name, message: f.message.slice(0, 300) });
      if (!leaves.length && p[1] === "ok" && !/no test files/.test(p[3] ?? "")) { passed += 1; packages += 1; }
      if (!fail.length && p[1] === "FAIL") { failed += 1; failures.push({ name: p[2], message: (p[3] ?? "").replace(/^[\d.]+s$/, "").trim() }); }
      tests = [];
    }
    // Test lines with no package line after them (output cut short).
    for (const x of tests.filter((x) => !tests.some((y) => y.name.startsWith(`${x.name}/`)))) {
      if (x.status === "PASS") passed += 1;
      if (x.status === "FAIL") { failed += 1; failures.push({ name: x.name, message: x.message.slice(0, 300) }); }
    }
  }
  if (passed == null && failed == null) return null;
  // Attach a short message to each failure from the lines after its name.
  for (const f of failures.slice(0, 10)) {
    if (f.message) continue;
    const key = f.raw ?? f.name;
    // jest and vitest name a failure again where they explain it, below its first mention.
    const i = f.raw ? s.lastIndexOf(key) : s.indexOf(key);
    if (i >= 0) {
      const after = s.slice(i + key.length, i + key.length + 900).split(/\r?\n/).map((l) => l.trim())
        .filter((l) => /error|expected|assert|actual|≠|!==|Error/i.test(l))
        .filter((l) => !/^(error|stack):\s*\|-?$/.test(l) && !/^(code|name|failureType|operator|stack):/.test(l))
        .map((l) => l.replace(/^error:\s*/, "").replace(/^'(.*)'$/, "$1"));
      f.message = (after[0] ?? "").slice(0, 300);
    }
  }
  const whole = packages ? ` (${packages === 1 ? "a package counted as one test" : `${packages} packages counted as one test each`}; \`go test -v\` counts each test)` : "";
  return { passed: passed ?? 0, failed: failed ?? 0, summary: `${failed ?? 0} failed, ${passed ?? 0} passed${whole}`, failures: failures.slice(0, 20).map(({ raw, ...f }) => f) };
}

/**
 * Runs the user's verify command (e.g. "npm test") in cwd and summarizes the result. The command
 * is the user's own choice: cli-baton only runs one when it is configured.
 */
export async function runVerify(command, cwd, { signal, timeoutMs = 300000, env, maxOutputBytes = 8 * 1024 * 1024 } = {}) {
  // Windows: a program that is a "#!" script (a ~/bin/make wrapper, say) runs through Git's sh, since
  // cmd.exe can't run it (D-215).
  const sh = process.platform === "win32" ? shellForScript(/^\s*([^\s"'&|<>]+)/.exec(command)?.[1], env ?? process.env) : null;
  const isWin = process.platform === "win32" && !sh;
  const bin = sh ?? (isWin ? (process.env.ComSpec || "cmd.exe") : "/bin/sh");
  // Windows: cmd /s /c "<command>" with verbatim arguments, as Node's own shell option does, so a
  // command with quotes ("C:\path with spaces\python.exe" -m pytest) reaches cmd as written. Without
  // it Node escapes the quotes and cmd can't find the program (found on a real project).
  const args = isWin ? ["/d", "/s", "/c", `"${command}"`] : ["-c", command];
  const t0 = Date.now();
  // A parent `node --test` sets NODE_TEST_CONTEXT, which makes a child test run report to the
  // parent instead of printing results. The verify command must run as if started by hand.
  const childEnv = pythonPathFirst(cwd, { ...(env ?? process.env) });
  delete childEnv.NODE_TEST_CONTEXT;
  // CI=true makes test runners that watch for changes by default (Jest under react-scripts, Vitest
  // and others) run once and exit, as they do on a CI server. A CI value already set is kept.
  if (childEnv.CI === undefined) childEnv.CI = "true";
  let r;
  try {
    r = await runProcess({ bin, args, cwd, signal, timeoutMs, env: childEnv, maxOutputBytes, verbatim: isWin });
  } catch (e) {
    if (signal?.aborted) throw e;
    // The check didn't finish (too much output, a timeout, a shell that won't start). That is a
    // result of its own, never a pass, so an earlier passing result can't stand in for it.
    const timedOut = e.code === "TIMEOUT";
    return { command, exitCode: null, incomplete: e.code ?? "ERROR", durationMs: Date.now() - t0, passed: 0, failed: 0,
      summary: timedOut ? `did not finish within ${minutes(timeoutMs)} and was stopped (a test that never ends, or a command that waits for changes?)` : `did not finish: ${e.message}`, failures: [], output: "" };
  }
  const out = plainText(`${r.stdout}\n${r.stderr}`);
  const parsed = parseTestOutput(out);
  return {
    command,
    exitCode: r.code,
    durationMs: Date.now() - t0,
    passed: parsed?.passed ?? (r.code === 0 ? 1 : 0),
    failed: parsed?.failed ?? (r.code === 0 ? 0 : 1),
    counted: Boolean(parsed), // false: no test counts in the output, passed/failed only reflect the exit code
    summary: parsed?.summary ?? (r.code === 0 ? "passed" : `exit code ${r.code}`),
    failures: parsed?.failures ?? [],
    output: out.trim().split(/\r?\n/).slice(-30).join("\n").slice(-4000)
  };
}

/** "5 minutes", "90 seconds": a time limit as people say it. */
export function minutes(ms) {
  if (ms < 1000) return "under a second";
  if (ms < 60000) { const n = Math.round(ms / 1000); return n === 1 ? "1 second" : `${n} seconds`; }
  const m = Math.round(ms / 60000);
  return m === 1 ? "1 minute" : `${m} minutes`;
}

/** Builds the `workspace` record for a turn from git state, agent activity and an optional verify run. */
export function workspaceRecord({ git, todos, commands, fileChanges, tests }) {
  const rec = { type: "workspace" };
  if (git) Object.assign(rec, { branch: git.branch, head: git.head, root: git.root, diffStat: git.diffStat, changedFiles: git.changedFiles, ...(git.diff ? { diff: git.diff } : {}) });
  else if (fileChanges?.length) rec.changedFiles = fileChanges.map((f) => ({ path: f.path, status: f.kind ?? "M" }));
  if (todos?.length) rec.todos = todos.map((t) => ({ text: t.text, status: t.status ?? "pending" }));
  if (commands?.length) rec.commands = commands.slice(-20).map((c) => ({ command: String(c.command ?? "").slice(0, 500), exitCode: c.exitCode ?? null }));
  if (tests) rec.tests = { command: tests.command, ...(Number.isInteger(tests.exitCode) ? { exitCode: tests.exitCode } : {}), ...(tests.incomplete ? { incomplete: tests.incomplete } : {}), ...(tests.runId ? { runId: tests.runId } : {}), passed: tests.passed, failed: tests.failed, summary: tests.summary, failures: tests.failures, ...(Number.isFinite(tests.durationMs) ? { durationMs: tests.durationMs } : {}) };
  return rec;
}

/** Renders workspace state for a handoff, most decision-relevant first. */
export function renderWorkspace(ws, { diff = true } = {}) {
  if (!ws) return "";
  const lines = ["### Workspace"];
  if (ws.branch || ws.head) lines.push(`Branch ${ws.branch ?? "?"} at ${ws.head ?? "?"}${ws.diffStat ? `; ${ws.diffStat}` : ""}`);
  if (ws.todos?.length) {
    lines.push("Plan:");
    for (const t of ws.todos) lines.push(`- [${t.status === "completed" ? "x" : t.status === "in_progress" ? "~" : " "}] ${t.text}`);
  }
  if (ws.tests) {
    lines.push(`Tests (${ws.tests.command ?? "verify"}): ${ws.tests.summary ?? `${ws.tests.failed} failed, ${ws.tests.passed} passed`}`);
    for (const f of (ws.tests.failures ?? []).slice(0, 8)) lines.push(`- FAILING ${f.name}${f.message ? `: ${f.message}` : ""}`);
  }
  if (ws.changedFiles?.length) lines.push(`Changed files: ${ws.changedFiles.slice(0, 30).map((f) => `${f.path} (${f.status})`).join(", ")}`);
  if (ws.commands?.length) lines.push(`Recent commands: ${ws.commands.slice(-6).map((c) => `\`${c.command}\`${c.exitCode != null ? ` → ${c.exitCode}` : ""}`).join("; ")}`);
  if (diff && ws.diff) lines.push("Current diff:\n```diff\n" + ws.diff + "\n```");
  return lines.join("\n");
}

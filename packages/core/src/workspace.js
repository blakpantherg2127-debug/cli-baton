// Workspace state for coding handoffs: git branch/head, changed files, a bounded diff, the last
// test result, the agent's plan/todos and the commands it ran. Recorded as a `workspace` record
// (cli-baton/session/1) after each agent turn and rendered into the handoff a new backend reads.
import { createHash } from "node:crypto";
import { runProcess } from "./process.js";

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

/**
 * Summarizes test output from common runners. Returns null when nothing recognizable is found.
 * @returns {{ passed:number, failed:number, summary:string, failures:Array<{name:string,message:string}> } | null}
 */
export function parseTestOutput(text) {
  const s = String(text ?? "");
  let passed = null, failed = null;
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
  else if (/Tests:?\s+.*(passed|failed)/.test(s)) {
    const line = s.match(/Tests:?\s+([^\n]*)/)[1];
    passed = Number(line.match(/(\d+) passed/)?.[1] ?? 0);
    failed = Number(line.match(/(\d+) failed/)?.[1] ?? 0);
    for (const m of s.matchAll(/^\s*(?:●|FAIL|×|✕)\s+(.+)$/gm)) failures.push({ name: m[1].trim().slice(0, 200), message: "" });
  }
  // pytest: "=== 2 failed, 10 passed in 0.5s ===", or with -q the bare "2 failed, 10 passed in 0.5s".
  // Errors (a test file that can't be imported) count as failures.
  else if (/^(?:=+ )?[^\n=]*\b\d+ (?:passed|failed|errors?)\b[^\n=]* in [\d.]+s/m.test(s)) {
    const line = s.match(/^(?:=+ )?([^\n=]*\b\d+ (?:passed|failed|errors?)\b[^\n=]*) in [\d.]+s/m)?.[1] ?? "";
    passed = Number(line.match(/(\d+) passed/)?.[1] ?? 0);
    failed = Number(line.match(/(\d+) failed/)?.[1] ?? 0) + Number(line.match(/(\d+) errors?\b/)?.[1] ?? 0);
    for (const m of s.matchAll(/^(?:FAILED|ERROR) (\S+)(?: - (.*))?$/gm)) failures.push({ name: m[1], message: (m[2] ?? "").slice(0, 300) });
  }
  // cargo: "test result: FAILED. 10 passed; 2 failed;"
  else if (/test result: (ok|FAILED)\. \d+ passed; \d+ failed/.test(s)) {
    passed = num(/test result: \w+\. (\d+) passed/);
    failed = num(/(\d+) failed;/);
    for (const m of s.matchAll(/^---- (\S+) stdout ----$/gm)) failures.push({ name: m[1], message: "" });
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
  // go test: "--- FAIL: TestX" / "--- PASS: TestY"
  else if (/^(--- (FAIL|PASS):|ok\s+\S+|FAIL\s+\S+)/m.test(s)) {
    passed = [...s.matchAll(/^--- PASS:/gm)].length;
    failed = [...s.matchAll(/^--- FAIL: (\S+)/gm)].length;
    for (const m of s.matchAll(/^--- FAIL: (\S+)/gm)) failures.push({ name: m[1], message: "" });
    if (!passed && !failed) { passed = /^ok\s/m.test(s) ? 1 : 0; failed = /^FAIL\s/m.test(s) ? 1 : 0; }
  }
  if (passed == null && failed == null) return null;
  // Attach a short message to each failure from the lines after its name.
  for (const f of failures.slice(0, 10)) {
    if (f.message) continue;
    const i = s.indexOf(f.name);
    if (i >= 0) {
      const after = s.slice(i + f.name.length, i + f.name.length + 900).split(/\r?\n/).map((l) => l.trim())
        .filter((l) => /error|expected|assert|actual|≠|!==|Error/i.test(l))
        .filter((l) => !/^(error|stack):\s*\|-?$/.test(l) && !/^(code|name|failureType|operator|stack):/.test(l))
        .map((l) => l.replace(/^error:\s*/, "").replace(/^'(.*)'$/, "$1"));
      f.message = (after[0] ?? "").slice(0, 300);
    }
  }
  return { passed: passed ?? 0, failed: failed ?? 0, summary: `${failed ?? 0} failed, ${passed ?? 0} passed`, failures: failures.slice(0, 20) };
}

/**
 * Runs the user's verify command (e.g. "npm test") in cwd and summarizes the result. The command
 * is the user's own choice: cli-baton only runs one when it is configured.
 */
export async function runVerify(command, cwd, { signal, timeoutMs = 300000, env, maxOutputBytes = 8 * 1024 * 1024 } = {}) {
  const isWin = process.platform === "win32";
  const bin = isWin ? (process.env.ComSpec || "cmd.exe") : "/bin/sh";
  // Windows: cmd /s /c "<command>" with verbatim arguments, as Node's own shell option does, so a
  // command with quotes ("C:\path with spaces\python.exe" -m pytest) reaches cmd as written. Without
  // it Node escapes the quotes and cmd can't find the program (found on a real project).
  const args = isWin ? ["/d", "/s", "/c", `"${command}"`] : ["-c", command];
  const t0 = Date.now();
  // A parent `node --test` sets NODE_TEST_CONTEXT, which makes a child test run report to the
  // parent instead of printing results. The verify command must run as if started by hand.
  const childEnv = { ...(env ?? process.env) };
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
  const out = `${r.stdout}\n${r.stderr}`;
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
  if (tests) rec.tests = { command: tests.command, ...(Number.isInteger(tests.exitCode) ? { exitCode: tests.exitCode } : {}), ...(tests.incomplete ? { incomplete: tests.incomplete } : {}), ...(tests.runId ? { runId: tests.runId } : {}), passed: tests.passed, failed: tests.failed, summary: tests.summary, failures: tests.failures };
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

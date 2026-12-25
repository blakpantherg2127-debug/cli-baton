#!/usr/bin/env node
// Proves hard benchmark tasks (hard-tasks.json), in the spirit of `real-repos.mjs --check-tasks`:
//   before    : the pinned parent commit of a real merged change. Visible and hidden checks must fail
//               (hidden: 3 runs in a row), and the project's own test suite is recorded.
//   reference : the real upstream change, its source files only (solutions/<id>.patch). Visible and
//               hidden checks pass (hidden: 3 runs in a row), and the project's own suite passes.
//   overfit   : a believable but incomplete solution (solutions/<id>.overfit.patch). The project's
//               own suite and the visible check pass, the hidden check fails 3 runs in a row.
// A hidden run over 180 s counts as a failure of the task (too slow).
//   node prove.mjs <id> [--repos <dir>] [--out <dir>]
// Python repos run with BENCH_PYTHON_<REPO> (else BENCH_PYTHON, else python3); JS repos get their
// node_modules from a cached `npm ci` of the same lock file.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, mkdirSync, symlinkSync, cpSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url)), args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const SPEC = JSON.parse(readFileSync(join(HERE, "hard-tasks.json"), "utf8"));
const REPOS = resolve(opt("--repos", join(homedir(), ".cache", "cli-baton-hard-repos")));
const OUT = resolve(opt("--out", join(HERE, "proofs")));
const MODS = join(REPOS, ".modules");
// The suites are POSIX shell commands: on Windows they run in Git's bash.
const SHELL = process.platform === "win32" ? process.env.BENCH_BASH ?? "C:/Program Files/Git/bin/bash.exe" : true;
const HIDDEN_LIMIT_S = 180, RUNS = 3;
const git = (cwd, ...a) => { const r = spawnSync("git", a, { cwd, encoding: "utf8", maxBuffer: 256 << 20 }); if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };

function source(name) {
  const r = SPEC.repos[name], dir = join(REPOS, r.cache ?? name);
  if (!existsSync(dir)) { mkdirSync(REPOS, { recursive: true }); git(REPOS, "clone", "-q", r.url, name); }
  return dir;
}
function pythonFor(name) { return process.env[`BENCH_PYTHON_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`] ?? process.env.BENCH_PYTHON ?? "python3"; }
function envFor(task) {
  const r = SPEC.repos[task.repo];
  return { ...process.env, ...(r.env ?? {}), BENCH_PYTHON: pythonFor(task.repo), PYTHONDONTWRITEBYTECODE: "1", NO_COLOR: "1", CI: "1", ...(SHELL === true ? {} : { npm_config_script_shell: SHELL }) };
}
function sh(cmd, cwd, env, timeoutS = 900) {
  const t0 = Date.now();
  const r = spawnSync(...(SHELL === true ? [cmd, []] : [SHELL, ["-c", cmd]]), { cwd, env, shell: SHELL === true, encoding: "utf8", timeout: timeoutS * 1000, maxBuffer: 256 << 20 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return { exit: r.status ?? (r.signal ? 124 : 1), seconds: +((Date.now() - t0) / 1000).toFixed(1), tail: out.trimEnd().split("\n").slice(-12).join("\n") };
}
function checkout(task) {
  const src = source(task.repo), root = mkdtempSync(join(tmpdir(), `hard-${task.id}-`)), dir = join(root, "repo");
  git(root, "-c", "core.autocrlf=false", "clone", "-q", "--no-local", "-c", "core.autocrlf=false", src, dir);
  git(dir, "checkout", "-q", task.commit);
  git(dir, "config", "user.name", "Bench"); git(dir, "config", "user.email", "bench@example.invalid");
  const lock = ["package-lock.json", "package.json"].find((f) => existsSync(join(dir, f)));
  if (SPEC.repos[task.repo].language !== "python" && lock) {
    const key = createHash("sha1").update(readFileSync(join(dir, lock))).digest("hex").slice(0, 12), mods = join(MODS, `${task.repo}-${key}`);
    if (!existsSync(join(mods, "node_modules"))) {
      mkdirSync(mods, { recursive: true });
      for (const f of ["package.json", "package-lock.json"]) if (existsSync(join(dir, f))) cpSync(join(dir, f), join(mods, f));
      const i = spawnSync(existsSync(join(mods, "package-lock.json")) ? "npm ci --ignore-scripts --no-audit --no-fund" : "npm install --ignore-scripts --no-audit --no-fund", { cwd: mods, shell: true, stdio: "inherit" });
      if (i.status !== 0) throw new Error(`npm install failed for ${task.repo}`);
    }
    symlinkSync(join(mods, "node_modules"), join(dir, "node_modules"), "junction");
    writeFileSync(join(dir, ".git", "info", "exclude"), "node_modules\n");
  }
  return { root, dir };
}
function apply(dir, patch) { git(dir, "apply", "--whitespace=nowarn", join(HERE, "solutions", patch)); }

async function prove(task) {
  const env = envFor(task), suite = SPEC.repos[task.repo].suite, log = [], problems = [], result = { id: task.id, repo: task.repo, commit: task.commit, upstream: task.upstream, at: new Date().toISOString(), node: process.version, states: {} };
  const say = (l) => { log.push(l); console.log(l); };
  const hiddenCmd = `node ${JSON.stringify(join(HERE, "hidden", `${task.id}.cjs`))}`;
  say(`# ${task.id}  (${task.repo} @ ${task.commit}, upstream ${task.upstream.commit})`);
  for (const [state, patch, want] of [["before", null, { visible: false, hidden: false }], ["reference", task.patch, { visible: true, hidden: true, suite: true }], ["overfit", task.overfit, { visible: true, hidden: false, suite: true }]]) {
    const { root, dir } = checkout(task), s = { };
    try {
      if (patch) apply(dir, patch);
      if (patch) { git(dir, "add", "-A"); s.diffstat = git(dir, "diff", "--cached", "--stat").split("\n").at(-1).trim(); git(dir, "reset", "-q"); }
      s.suite = sh(suite, dir, env);
      say(`\n## ${state}${patch ? ` (${patch}: ${s.diffstat})` : ""}\n$ ${suite}\n  exit ${s.suite.exit} in ${s.suite.seconds}s\n${indent(s.suite.tail)}`);
      s.visible = sh(`node ${JSON.stringify(join(HERE, "checks", `${task.id}.cjs`))}`, dir, env, 300);
      say(`$ node checks/${task.id}.cjs   (visible check)\n  exit ${s.visible.exit} in ${s.visible.seconds}s\n${indent(s.visible.tail)}`);
      s.hidden = [];
      for (let i = 1; i <= RUNS; i++) {
        const h = sh(hiddenCmd, dir, env, HIDDEN_LIMIT_S + 30); s.hidden.push(h);
        say(`$ node hidden/${task.id}.cjs   (hidden check, run ${i} of ${RUNS})\n  exit ${h.exit} in ${h.seconds}s\n${indent(h.tail)}`);
        if (h.seconds > HIDDEN_LIMIT_S) problems.push(`${state}: hidden run ${i} took ${h.seconds}s`);
      }
      const vOk = s.visible.exit === 0, hRuns = s.hidden.map((h) => h.exit === 0);
      if (vOk !== want.visible) problems.push(`${state}: visible check ${vOk ? "passes" : "fails"}, expected it to ${want.visible ? "pass" : "fail"}`);
      if (hRuns.some((x) => x !== want.hidden)) problems.push(`${state}: hidden check ${hRuns.map((x) => (x ? "pass" : "fail")).join("/")}, expected ${want.hidden ? "pass" : "fail"} every run`);
      if (want.suite && s.suite.exit !== 0) problems.push(`${state}: the project's own suite fails`);
    } finally { rmSync(root, { recursive: true, force: true }); }
    result.states[state] = s;
  }
  if (result.states.before.suite.exit !== 0) problems.push("before: the project's own suite fails at the pinned commit");
  result.problems = problems; result.proven = problems.length === 0;
  say(`\n${result.proven ? "PROVEN" : "NOT PROVEN"}${problems.length ? `:\n- ${problems.join("\n- ")}` : ": hidden fails 3/3 before, passes 3/3 with the real change, fails 3/3 with the incomplete solution while the project's suite and the visible check pass."}`);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${task.id}.txt`), log.join("\n") + "\n");
  writeFileSync(join(OUT, `${task.id}.json`), JSON.stringify(result, null, 1) + "\n");
  return result;
}
const indent = (t) => t.split("\n").map((l) => `    ${l}`).join("\n");

const ids = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
const tasks = SPEC.tasks.filter((t) => !ids.length || ids.includes(t.id));
let bad = 0;
for (const t of tasks) if (!(await prove(t)).proven) bad++;
process.exitCode = bad ? 1 : 0;

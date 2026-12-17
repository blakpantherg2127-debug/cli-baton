// Checks the project already has besides its tests: a type check, a linter, `go vet`. Work can
// pass every test and still break one of them (a type declaration that no longer matches, an
// unused variable the linter rejects), and the project's CI would then fail on the branch. So the
// ones that pass before any change must still pass at done. A check that already fails, or that
// changes files in the checkout, isn't required.

import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runProcess } from "./process.js";
import { runVerify } from "./workspace.js";

/** package.json scripts that check the code without testing it, in the order they are tried. */
export const SCRIPT_NAMES = ["typecheck", "type-check", "check-types", "types", "typescript", "tsc", "lint"];
/** package.json scripts that check formatting without changing it; the first one found is used. */
export const FORMAT_SCRIPTS = ["format:check", "check-format", "format-check", "check:format", "prettier:check", "fmt:check", "lint:format"];
/** Makefile targets of the same kinds. */
export const MAKE_TARGETS = ["typecheck", "lint", "vet", "format-check", "fmt-check", "check-format"];
/** Commands that report a problem by printing it, with a zero exit code. */
export const FAILS_ON_OUTPUT = new Set(["gofmt -l ."]);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The commands of the project's own checks, found in package.json scripts, a Makefile and go.mod,
 * leaving out any the test command already runs (`npm test` whose script ends in
 * `npm run lint`, say). Nothing is run here.
 */
export function projectChecks(cwd, verify = "") {
  const out = [];
  let scripts = {};
  try { scripts = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).scripts ?? {}; } catch { /* none */ }
  // What the test command runs: itself, and the scripts it names through npm, pnpm, yarn or bun.
  const runs = [String(verify)];
  const pm = String(verify).match(/^\s*(?:npm|pnpm|yarn|bun)\s+(?:run\s+(?:-s\s+|--silent\s+)?)?([\w:.-]+)/);
  if (pm) {
    const name = pm[1] === "t" ? "test" : pm[1];
    if (typeof scripts[name] === "string") runs.push(scripts[name]);
    for (const pre of [`pre${name}`, `post${name}`]) if (typeof scripts[pre] === "string") runs.push(scripts[pre]);
  }
  const ran = (name, body) => runs.some((t) => new RegExp(`\\brun(?:\\s+-s|\\s+--silent)?\\s+${esc(name)}(?![\\w:.-])|\\b(?:run-[sp]|npm-run-all)\\b[^&;|]*\\s${esc(name)}(?![\\w:.-])`).test(t) || (body && t.includes(body)));
  const taken = new Set();
  for (const name of SCRIPT_NAMES) {
    const body = scripts[name];
    if (typeof body !== "string" || !body.trim() || /--watch\b|\bwatch\b/.test(body)) continue;
    taken.add(name === "type-check" || name === "check-types" || name === "types" || name === "typescript" || name === "tsc" ? "typecheck" : name);
    if (!ran(name, body.trim())) out.push(`npm run -s ${name}`);
  }
  for (const name of FORMAT_SCRIPTS) {
    const body = scripts[name];
    if (typeof body !== "string" || !body.trim() || /--watch\b|\bwatch\b|--write\b/.test(body)) continue;
    taken.add("format");
    if (!ran(name, body.trim())) out.push(`npm run -s ${name}`);
    break;
  }
  // A build that is the TypeScript compiler and nothing else is the project's type check, where it
  // has no other (a test runner that strips types, like Vitest or tsx, never checks them).
  if (!taken.has("typecheck") && typeof scripts.build === "string" && /^\s*tsc(\s+(-p|--project|-b|--build)\s+\S+|\s+--noEmit)*\s*$/.test(scripts.build)) {
    taken.add("typecheck");
    if (!ran("build", scripts.build.trim())) out.push("npm run -s build");
  }
  try {
    const mk = readFileSync(join(cwd, "Makefile"), "utf8");
    for (const t of MAKE_TARGETS) {
      const kind = /f(or)?m(a)?t/.test(t) ? "format" : t;
      if (taken.has(kind) || !new RegExp(`^${t}\\s*:(?!=)`, "m").test(mk)) continue;
      if (!new RegExp(`\\bmake\\b[^&;|]*\\s${t}(?![\\w-])`).test(String(verify))) out.push(`make ${t}`);
      taken.add(kind);
    }
  } catch { /* none */ }
  if (existsSync(join(cwd, "go.mod")) && !taken.has("vet") && !/\bgo\s+vet\b/.test(String(verify))) out.push("go vet ./...");
  // gofmt is part of Go itself, and Go projects keep their code formatted with it.
  if (existsSync(join(cwd, "go.mod")) && !taken.has("format") && !/\bgofmt\b|\bgo\s+fmt\b/.test(String(verify))) { out.push("gofmt -l ."); taken.add("format"); }
  // Python: the linters and type checker a project configures. Where one isn't installed it fails
  // before any change, so it isn't required.
  const read = (f) => { try { return readFileSync(join(cwd, f), "utf8"); } catch { return ""; } };
  const pyproject = read("pyproject.toml"), setupCfg = read("setup.cfg"), tox = read("tox.ini");
  const has = (word) => new RegExp(`\\b${word}\\b`).test(String(verify));
  if (!taken.has("lint") && !has("ruff") && (/^\[tool\.ruff[\].]/m.test(pyproject) || existsSync(join(cwd, "ruff.toml")) || existsSync(join(cwd, ".ruff.toml")))) out.push("ruff check");
  if (!taken.has("lint") && !has("flake8") && (existsSync(join(cwd, ".flake8")) || /^\[flake8\]/m.test(setupCfg) || /^\[flake8\]/m.test(tox))) out.push("flake8");
  // mypy with no arguments checks the files its config names, so only a config that names them.
  const mypyCfg = [pyproject.match(/^\[tool\.mypy\]([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1], read("mypy.ini"), read(".mypy.ini"), setupCfg.match(/^\[mypy\]([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1]].filter(Boolean).join("\n");
  if (!taken.has("typecheck") && !has("mypy") && /^\s*files\s*=/m.test(mypyCfg)) out.push("mypy");
  // A formatter the project configures, in check mode.
  if (!taken.has("format") && !has("black") && /^\[tool\.black\]/m.test(pyproject)) out.push("black --check .");
  else if (!taken.has("format") && !/\bruff\s+format\b/.test(String(verify)) && /^\[tool\.ruff\.format\]/m.test(pyproject)) out.push("ruff format --check");
  return out;
}

/** Whether a failed run means the tool isn't there at all, rather than that the check failed. */
export function notInstalled(r) {
  return r?.exitCode === 127 || /\b(command not found|is not recognized as an internal or external command|No such file or directory|ENOENT)\b/.test(String(r?.output ?? r?.summary ?? ""));
}

async function porcelain(cwd, signal) {
  const r = await runProcess({ bin: "git", args: ["status", "--porcelain", "--untracked-files=all"], cwd, timeoutMs: 60000, signal }).catch(() => null);
  return r?.code === 0 ? new Set(String(r.stdout).split(/\r?\n/).filter(Boolean)) : null;
}

/**
 * Runs one check and puts back what it changed in the checkout: a file it created goes, a tracked
 * file it changed is checked out again. Everything of the agent's is committed or set aside before
 * a check runs, so only the check's own output is touched. Returns the run and the paths it changed.
 */
export async function runProjectCheck(command, cwd, opts = {}) {
  const before = await porcelain(cwd, opts.signal);
  let r = await runVerify(command, cwd, opts).catch((e) => ({ exitCode: null, summary: e.message, output: "" }));
  // gofmt -l lists the files that aren't formatted and exits 0 either way.
  if (FAILS_ON_OUTPUT.has(command) && r.exitCode === 0 && String(r.output ?? "").trim()) {
    const files = String(r.output).trim().split(/\r?\n/);
    r = { ...r, exitCode: 1, summary: `${files.length} file${files.length === 1 ? " isn't" : "s aren't"} formatted: ${files.slice(0, 5).join(", ")}` };
  }
  const after = await porcelain(cwd, opts.signal);
  const touched = [];
  if (before && after) {
    for (const line of after) {
      if (before.has(line)) continue;
      const path = line.slice(3).replace(/^"|"$/g, "");
      touched.push(path);
      if (line.startsWith("??")) rmSync(join(cwd, path), { force: true, recursive: true });
      else await runProcess({ bin: "git", args: ["checkout", "HEAD", "--", path], cwd, timeoutMs: 60000, signal: opts.signal }).catch(() => null);
    }
  }
  return { ...r, touched };
}

/** Why a project check that passed before any change fails now, for the agent. */
export function describeProjectFailure(command, r) {
  const tail = String(r.output ?? "").trim().split(/\r?\n/).slice(-12).join("\n");
  return `\`${command}\` passed before any change and fails now (${r.summary ?? `exit ${r.exitCode}`}). It isn't a test, so the tests don't show it: fix what the change broke${tail ? `. Its output ends:\n${tail}` : ""}`;
}

/**
 * Files that configure a type check or a linter: what can turn one off without touching the code.
 * package.json is among them (eslintConfig, the scripts themselves), as are setup.cfg, tox.ini and
 * pyproject.toml, which hold the Python tools' settings.
 */
export const CHECK_CONFIG = /(^|\/)(\.prettierrc(\.[\w]+)?|prettier\.config\.[cm]?js|\.prettierignore|\.editorconfig|\.eslintrc(\.[\w]+)?|eslint\.config\.[cm]?[jt]s|\.eslintignore|tsconfig[\w.-]*\.json|jsconfig\.json|biome\.jsonc?|\.oxlintrc\.json|\.golangci\.(ya?ml|toml|json)|ruff\.toml|\.ruff\.toml|\.flake8|mypy\.ini|\.mypy\.ini|setup\.cfg|tox\.ini|pyproject\.toml|package\.json|Makefile)$/;
/** A line that turns a rule or a check off, lowers it to a warning, or leaves files out. */
export const LOOSENS = /(:|=)\s*(0|false|["']?(off|warn|warning)["']?)\s*[,}\]]?\s*$|\b(skipLibCheck|ignorePatterns|ignores?|exclude|extend-ignore|per-file-ignores|extend-exclude|ignore_errors|ignore_missing_imports|disable(_error_code)?|noCheck)\b/i;

/**
 * The configuration files the work changed in a way that may turn a check off: changed (or added)
 * check configuration with at least one added line that LOOSENS matches. Returns [{ file, added }].
 */
export async function loosenedConfig(cwd, from, { signal } = {}) {
  const names = await runProcess({ bin: "git", args: ["diff", "--name-status", "--no-renames", from, "HEAD"], cwd, timeoutMs: 15000, signal }).catch(() => null);
  if (names?.code !== 0) return [];
  const files = String(names.stdout).split(/\r?\n/).map((l) => l.split("\t")).filter(([s, f]) => f && /^[AM]/.test(s) && CHECK_CONFIG.test(f)).map(([s, f]) => ({ file: f, added: s.startsWith("A") }));
  const out = [];
  for (const f of files) {
    const d = await runProcess({ bin: "git", args: ["diff", "-U0", from, "HEAD", "--", f.file], cwd, timeoutMs: 15000, signal }).catch(() => null);
    const lines = String(d?.stdout ?? "").split(/\r?\n/).filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1));
    if (lines.some((l) => LOOSENS.test(l))) out.push(f);
  }
  return out;
}

/**
 * Runs the checks with the configuration files put back as they were at `from`, then puts the
 * work's versions back. Every change is committed by then. Returns the first failing run, or null.
 */
export async function checksWithOriginalConfig(commands, files, cwd, from, opts = {}) {
  const changed = files.filter((f) => !f.added).map((f) => f.file);
  if (changed.length) await runProcess({ bin: "git", args: ["checkout", from, "--", ...changed], cwd, timeoutMs: 60000, signal: opts.signal });
  for (const f of files) if (f.added) rmSync(join(cwd, f.file), { force: true });
  try {
    for (const c of commands) {
      const r = await runProjectCheck(c, cwd, opts);
      if (r.exitCode !== 0) return { command: c, ...r };
    }
    return null;
  } finally {
    await runProcess({ bin: "git", args: ["checkout", "HEAD", "--", ...files.map((f) => f.file)], cwd, timeoutMs: 60000, signal: opts.signal });
  }
}

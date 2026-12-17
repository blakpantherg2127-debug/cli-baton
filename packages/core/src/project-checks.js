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
/** Makefile targets of the same kind. */
export const MAKE_TARGETS = ["typecheck", "lint", "vet"];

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
  // A build that is the TypeScript compiler and nothing else is the project's type check, where it
  // has no other (a test runner that strips types, like Vitest or tsx, never checks them).
  if (!taken.has("typecheck") && typeof scripts.build === "string" && /^\s*tsc(\s+(-p|--project|-b|--build)\s+\S+|\s+--noEmit)*\s*$/.test(scripts.build)) {
    taken.add("typecheck");
    if (!ran("build", scripts.build.trim())) out.push("npm run -s build");
  }
  try {
    const mk = readFileSync(join(cwd, "Makefile"), "utf8");
    for (const t of MAKE_TARGETS) {
      if (taken.has(t) || !new RegExp(`^${t}\\s*:(?!=)`, "m").test(mk)) continue;
      if (!new RegExp(`\\bmake\\b[^&;|]*\\s${t}(?![\\w-])`).test(String(verify))) out.push(`make ${t}`);
      taken.add(t);
    }
  } catch { /* none */ }
  if (existsSync(join(cwd, "go.mod")) && !taken.has("vet") && !/\bgo\s+vet\b/.test(String(verify))) out.push("go vet ./...");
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
  const r = await runVerify(command, cwd, opts).catch((e) => ({ exitCode: null, summary: e.message, output: "" }));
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

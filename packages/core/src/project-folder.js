// The folder cli-baton works on. A relay needs a git project (D-295): its work goes on a branch of its own, so
// yours stays as it is. For a folder without git there is one answer, `needsGit`, and no second way of working.
import { existsSync, mkdirSync, openSync } from "node:fs";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { realPath as real } from "./locate.js";
import { GatewayError } from "./errors.js";

const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);

/** Whether a folder is inside a git repository (a .git here or above). */
export function inGit(cwd) {
  for (let d = real(cwd); ; d = dirname(d)) { if (existsSync(join(d, ".git"))) return true; if (dirname(d) === d) return false; }
}

/** The state folder of a project: .clibaton in it. */
export const projectStateDir = (cwd) => join(cwd, ".clibaton");

/** Opens a relay's log for appending, in the project's state folder: { fd, path, shown }. */
export function openRelayLog(cwd) {
  const dir = projectStateDir(cwd), path = join(dir, "relay.log");
  mkdirSync(dir, { recursive: true });
  return { fd: openSync(path, "a"), path, shown: ".clibaton/relay.log" };
}

/** Why a folder can't be one project (a drive, the home folder, Downloads …), or null. */
export function notOneProject(root) {
  const r = real(root), home = real(homedir()), is = (p) => fold(r) === fold(resolve(p));
  if (parse(r).root === r) return "it is a whole drive";
  if (is(home)) return "it is your home folder";
  if (fold(home).startsWith(fold(r + (r.endsWith(sep) ? "" : sep)))) return "your home folder is inside it";
  const parent = dirname(r), homes = fold(parent) === fold(home) || (fold(dirname(parent)) === fold(home) && /^OneDrive\b/i.test(basename(parent)));
  if (homes && /^(?:Desktop|Documents|Downloads|OneDrive\b.*)$/i.test(basename(r))) return `it is your ${basename(r)} folder, which holds more than one project`;
  return null;
}

/** What to tell someone whose folder has no git: { message, hint }. */
export function needsGitWords(cwd) {
  const no = notOneProject(cwd);
  return {
    message: `${resolve(cwd)} isn't a git project, and a relay needs one: its work goes on a branch of its own, so yours stays as it is`,
    hint: no ? `This folder can't be made one: ${no}. Go to the project's own folder and run it there.`
      : "Make it one, once (nothing leaves your computer): run `git init`, then `git add -A`, then `git commit -m start` in it. If it holds files with keys or passwords, name them in a .gitignore file first. Then run this again."
  };
}
export function needsGit(cwd) { const w = needsGitWords(cwd); return new GatewayError(w.message, { code: "INVALID_REQUEST", hint: w.hint }); }

/**
 * The folder a stopped session's work belongs in: { folder, several }. A session opened in a folder without
 * git that edited files of one git project inside it was working on that project. `several`: the git
 * projects it worked on, when there is more than one.
 */
export function workFolder(cwd, edited = []) {
  if (inGit(cwd)) return { folder: cwd, several: [] };
  const root = real(cwd), inside = (d) => fold(d + sep).startsWith(fold(root + (root.endsWith(sep) ? "" : sep)));
  // Files outside the folder (its notes, a temp file) say nothing about the project.
  const dirs = edited.map((f) => real(dirname(resolve(root, f)))).filter(inside), projects = new Set();
  let rest = 0;
  for (const dir of dirs) {
    let d = dir;
    while (!existsSync(join(d, ".git")) && fold(d) !== fold(root) && dirname(d) !== d) d = dirname(d);
    if (existsSync(join(d, ".git"))) projects.add(d); else rest++;
  }
  if (projects.size > 1) return { folder: cwd, several: [...projects] };
  return { folder: projects.size && !rest ? [...projects][0] : cwd, several: [] };
}

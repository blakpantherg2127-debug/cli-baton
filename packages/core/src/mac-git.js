// A Mac without Apple's command line tools (D-393): /usr/bin/git is then only a stand-in, and every call of it opens
// Apple's "install the command line developer tools" window. cli-baton calls git often (the setup check, a look at each
// project, every relay), so on such a Mac that window came back again and again. When git would be /usr/bin/git and
// `xcode-select -p` says the tools aren't there, a small `git` of cli-baton's own goes first on the PATH, for
// cli-baton and everything it starts: it opens nothing and says what to do. "No" there counts as no git.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { findExecutable } from "./process.js";
import { defaultSharedDir } from "./state.js";

export const APPLE_GIT_STUB = "/usr/bin/git";
export const NO_GIT_MESSAGE = "git isn't installed on this Mac: run `xcode-select --install`, or install it from https://git-scm.com/install/mac";

/** True when git would be Apple's stand-in and Apple's command line tools aren't installed. */
export function appleToolsMissing({ env = process.env, platform = process.platform, run = spawnSync } = {}) {
  if (platform !== "darwin") return false;
  if (findExecutable("git", env) !== APPLE_GIT_STUB) return false;
  const r = run("/usr/bin/xcode-select", ["-p"], { encoding: "utf8", timeout: 5000 });
  return r.status !== 0;
}

/** On such a Mac, puts cli-baton's own `git` first on env.PATH. Returns the folder it is in, or null. */
export function guardAppleGit({ env = process.env, platform = process.platform, run = spawnSync, dir } = {}) {
  if (!appleToolsMissing({ env, platform, run })) return null;
  const at = dir ?? join(defaultSharedDir(env, platform), "no-git");
  try {
    mkdirSync(at, { recursive: true });
    const stub = join(at, "git");
    writeFileSync(stub, stubScript());
    chmodSync(stub, 0o755);
  } catch { return null; }
  env.PATH = [at, env.PATH ?? ""].filter(Boolean).join(delimiter);
  return at;
}

// The stand-in asks xcode-select each time it runs: once the tools are installed (Install Git), it runs their git,
// also in a dashboard that was started before, so cli-baton doesn't say git is missing until it is opened again.
function stubScript() {
  const said = NO_GIT_MESSAGE.replace(/[`"$\\]/g, "\\$&");
  return [
    "#!/bin/sh",
    "# cli-baton's stand-in for Apple's git while its command line tools aren't installed (D-393).",
    'd=$("${CLI_BATON_TEST_XCODE_SELECT:-/usr/bin/xcode-select}" -p 2>/dev/null) && [ -x "$d/usr/bin/git" ] && exec "$d/usr/bin/git" "$@"',
    `echo "${said}" >&2`,
    "exit 127",
    ""
  ].join("\n");
}

/** Whether a path is cli-baton's own stand-in for git. */
export const isGitStandIn = (bin) => Boolean(bin) && basename(bin) === "git" && basename(dirname(bin)) === "no-git";

/**
 * The git that would really run, or null when there is none: not cli-baton's stand-in while the tools are missing,
 * and not Apple's stand-in without them.
 */
export function realGit({ env = process.env, platform = process.platform, run = spawnSync } = {}) {
  const bin = findExecutable("git", env);
  if (!bin || platform !== "darwin") return bin;
  if (isGitStandIn(bin)) {
    const r = run(env.CLI_BATON_TEST_XCODE_SELECT ?? "/usr/bin/xcode-select", ["-p"], { encoding: "utf8", timeout: 5000 });
    const git = r.status === 0 ? join(String(r.stdout).trim(), "usr", "bin", "git") : null;
    return git && existsSync(git) ? git : null;
  }
  return appleToolsMissing({ env, platform, run }) ? null : bin;
}

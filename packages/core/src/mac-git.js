// A Mac without Apple's command line tools (D-393): /usr/bin/git is then only a stand-in, and every call of it opens
// Apple's "install the command line developer tools" window. cli-baton calls git often (the setup check, a look at each
// project, every relay), so on such a Mac that window came back again and again. When git would be /usr/bin/git and
// `xcode-select -p` says the tools aren't there, a small `git` of cli-baton's own goes first on the PATH, for
// cli-baton and everything it starts: it opens nothing and says what to do. "No" there counts as no git.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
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
    writeFileSync(stub, `#!/bin/sh\necho "${NO_GIT_MESSAGE.replace(/[`"$\\]/g, "\\$&")}" >&2\nexit 127\n`);
    chmodSync(stub, 0o755);
  } catch { return null; }
  env.PATH = [at, env.PATH ?? ""].filter(Boolean).join(delimiter);
  return at;
}

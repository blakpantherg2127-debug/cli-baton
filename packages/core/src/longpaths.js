/**
 * Long paths on Windows. A relay's worktree lives under the app data folder, a prefix of about 90
 * characters (more where the folder is redirected), so a project file that checks out fine in the
 * user's own checkout can pass Windows' 260-character limit there, and git stops with "Filename too
 * long". git can handle longer paths when core.longpaths is on. cli-baton turns it on through git's
 * environment configuration (GIT_CONFIG_COUNT/KEY/VALUE, git 2.31+), so it reaches cli-baton's own
 * git calls and the agents' alike, and never writes to the user's git config.
 */

/** Adds core.longpaths=true to `env`'s git configuration, in place, once. Returns `env`. */
export function enableGitLongPaths(env, platform = process.platform) {
  if (platform !== "win32" || !env) return env;
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10);
  const n = Number.isFinite(count) && count > 0 ? count : 0;
  for (let i = 0; i < n; i++) if (String(env[`GIT_CONFIG_KEY_${i}`]).toLowerCase() === "core.longpaths") return env;
  env[`GIT_CONFIG_KEY_${n}`] = "core.longpaths";
  env[`GIT_CONFIG_VALUE_${n}`] = "true";
  env.GIT_CONFIG_COUNT = String(n + 1);
  return env;
}

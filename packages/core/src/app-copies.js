// The Claude and Codex desktop apps carry their own copy of `claude` and `codex` (D-262). Someone who only
// uses the apps has no such command, and was told "No coding agent found". The copies are ordinary command
// line programs: Codex's shares the app's login (~/.codex), Claude's has to be signed in once.
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

const isFile = (f) => { try { return statSync(f).isFile(); } catch { return false; } };
const folders = (d) => { try { return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(d, e.name)); } catch { return []; } };

/** The folders the apps keep them in. An update adds a folder and may leave the old one. */
function places(tool, { env, platform, home }) {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || join(home, "AppData", "Local"), roaming = env.APPDATA || join(home, "AppData", "Roaming");
    return tool === "codex" ? [join(local, "OpenAI", "Codex", "bin")] : [join(roaming, "Claude", "claude-code")];
  }
  if (platform !== "darwin") return [];
  return tool === "codex" ? [...(process.env.CLI_BATON_NO_APP_COPIES === "1" ? [] : ["/Applications"]), join(home, "Applications")].map((d) => join(d, "Codex.app", "Contents", "Resources"))
    : [join(home, "Library", "Application Support", "Claude", "claude-code")];
}

/** The newest copy of `claude` or `codex` in its desktop app, or null. CLI_BATON_NO_APP_COPIES=1 turns this off. */
export function appCopy(tool, { env = process.env, platform = process.platform, home = env.USERPROFILE || env.HOME || homedir() } = {}) {
  if (env.CLI_BATON_NO_APP_COPIES === "1" || !["claude", "codex"].includes(tool)) return null;
  const name = platform === "win32" ? `${tool}.exe` : tool, found = [];
  for (const top of places(tool, { env, platform, home })) {
    // <top>, <top>/<version>, <top>/<version>/<build>; on a Mac also inside <version>/claude.app.
    const dirs = [top, ...folders(top).flatMap((d) => [d, ...folders(d).flatMap((x) => [x, join(x, "Contents", "MacOS")])])];
    for (const d of tool === "codex" && platform === "darwin" ? [top] : dirs) { const f = join(d, name); if (isFile(f)) found.push({ f, at: statSync(f).mtimeMs }); }
  }
  return found.sort((a, b) => b.at - a.at)[0]?.f ?? null;
}

/** Whether a program is one of the apps' copies: typing `claude` or `codex` doesn't start it. */
export const isAppCopy = (bin) => [`${sep}OpenAI${sep}Codex${sep}bin${sep}`, `${sep}Claude${sep}claude-code${sep}`, `${sep}Codex.app${sep}`].some((p) => String(bin ?? "").includes(p));

/** What to type to run it: its name, or the whole path of an app's copy. */
export function howToRun(bin, name, platform = process.platform) {
  return isAppCopy(bin) ? `${platform === "win32" ? "& " : ""}"${bin}"` : name;
}

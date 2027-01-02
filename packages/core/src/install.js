// Install, first-run setup, upgrade and uninstall. The install scripts (scripts/install.sh and
// scripts/install.ps1 at the repo root) put a clone in an app folder and link the command from
// it; `setup` checks what's there and offers to start the watcher; `upgrade` and `uninstall` work
// out how this copy was installed and act on that, and only that.
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, realpathSync, readdirSync, rmdirSync } from "node:fs";
import { join, dirname, resolve, sep, parse } from "node:path";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync, spawn } from "node:child_process";
import { agentsHere, firstRunLines, worthListing, AGENT_CLIS } from "./first-run.js";
import { defaultSharedDir, legacySharedDir, LEGACY_MARKER, holdsOldState, onlyWatcherLog } from "./state.js";
import { configDir } from "./settings.js";

/** The marker the install scripts leave in the app folder: only a folder with it is ever deleted. */
export const MARKER = ".cli-baton-install.json";
/** The marker the Windows and Mac apps' builds leave beside their own copy of cli-baton (D-332, D-383): { app: "windows" | "mac", version }. */
export const APP_MARKER = ".cli-baton-app.json";
const PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Where the install scripts put the app by default. */
export function defaultAppDir(env = process.env, platform = process.platform) {
  if (env.CLI_BATON_HOME) return resolve(env.CLI_BATON_HOME);
  // Not %LOCALAPPDATA%, which Store apps redirect (D-196); the same place as state (D-192).
  if (platform === "win32") return join(env.USERPROFILE ?? homedir(), ".cli-baton", "app");
  return join(env.HOME ?? homedir(), ".cli-baton", "app");
}

function readJson(f) { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } }
function real(p) { try { return realpathSync(p); } catch { return resolve(p); } }

/**
 * How this copy of cli-baton got here:
 * - "script": a clone made by the install script (its marker is in the clone's root);
 * - "git": any other clone of the repo, such as a contributor's checkout linked with npm;
 * - "npm": a package installed from the registry (no repo around it);
 * - "npx": a temporary npx copy, which there is nothing to upgrade or remove from;
 * - "app": the copy inside the Windows app (D-332), which the app updates and removes as a whole.
 */
export function installInfo({ pkgDir = PKG_DIR } = {}) {
  const dir = real(pkgDir);
  const version = readJson(join(dir, "package.json"))?.version ?? null;
  if (/[\\/]_npx[\\/]/.test(dir)) return { method: "npx", pkgDir: dir, version };
  const root = resolve(dir, "..", "..");
  const app = readJson(join(root, APP_MARKER));
  if (app) return { method: "app", pkgDir: dir, appDir: root, version, marker: app };
  const isRepo = existsSync(join(root, ".git")) && readJson(join(root, "package.json"))?.name === "cli-baton-monorepo";
  if (isRepo) {
    const marker = readJson(join(root, MARKER));
    return { method: marker ? "script" : "git", pkgDir: dir, appDir: root, version, marker };
  }
  return { method: "npm", pkgDir: dir, version };
}

/** Writes the marker: called by the install scripts through `cli-baton setup --installed <dir>`. */
export function writeMarker(appDir, extra = {}, now = Date.now()) {
  const f = join(appDir, MARKER);
  const prev = readJson(f) ?? {};
  writeFileSync(f, JSON.stringify({ ...prev, installedAt: prev.installedAt ?? now, updatedAt: now, ...extra }, null, 2) + "\n");
  return f;
}

/** The commands that bring this copy up to date. Each is [program, ...args] with a cwd and a why. */
export function upgradePlan(info, { ref = null, npm = "npm" } = {}) {
  if (info.method === "npx") return { steps: [], note: "This is a temporary npx copy: npx fetches the newest version itself. Nothing to upgrade." };
  if (info.method === "npm") return { steps: [{ cmd: [npm, "install", "-g", "cli-baton@latest"], why: "install the newest release from npm" }] };
  if (info.method === "app") return { steps: [], note: `This copy came with the cli-baton app for ${info.marker?.app === "mac" ? "Mac" : "Windows"}: update it from the app (Settings, then Check for updates), which replaces the whole app at once.` };
  const cwd = info.appDir;
  const branch = ref ?? info.marker?.ref ?? null;
  const steps = [
    // npm marks the command's files executable in the app folder; git took that for a change of the
    // user's and refused the update (D-310). Only the script's own folder: a contributor's stays as it is.
    info.method === "script" ? { cmd: ["git", "config", "core.fileMode", "false"], cwd, why: "let npm's executable mark on the command's files not count as a change", quiet: true } : null,
    { cmd: ["git", "fetch", "--quiet", "origin"], cwd, why: "fetch the newest code" },
    branch ? { cmd: ["git", "checkout", "--quiet", branch], cwd, why: `stay on ${branch}` } : null,
    { cmd: ["git", "merge", "--ff-only", "--quiet", branch ? `origin/${branch}` : "@{upstream}"], cwd, why: "move to it (fast-forward only: a clone with your own commits is left alone)" },
    // A contributor's checkout keeps its dev tools; the script's app folder needs only what runs.
    info.method === "script" ? { cmd: [npm, "ci", "--omit=dev", "--no-audit", "--no-fund"], cwd, why: "install its dependencies" } : { cmd: [npm, "install", "--no-audit", "--no-fund"], cwd, why: "update its dependencies" }
  ].filter(Boolean);
  // A contributor's own checkout gets the same steps, but they may have local work: say so first.
  return { steps, note: info.method === "git" ? `This copy is the git checkout in ${cwd}. Upgrading fast-forwards it; uncommitted edits or local commits stop the upgrade instead of being overwritten.` : null };
}

/** The commit an app folder is on, or null. */
export const commitOf = (dir) => { const r = dir ? spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 10000, windowsHide: true }) : null; return r?.status === 0 ? r.stdout.trim() : null; };

/** What an upgrade brought, newest first, in the words of each change (without its numbers). */
export function whatsNew(dir, from, to) {
  if (!dir || !from || !to || from === to) return [];
  const r = spawnSync("git", ["-C", dir, "log", "--no-merges", "--format=%s", `${from}..${to}`], { encoding: "utf8", timeout: 10000, windowsHide: true });
  return r.status === 0 ? r.stdout.split(/\r?\n/).map((l) => l.replace(/(?:\s*\((?:#\d+|D-\d+(?:, D-\d+)*)\))+\s*$/, "").trim()).filter(Boolean) : [];
}

/** What `uninstall` removes. Nothing outside this list is touched. */
export function uninstallPlan(info, { purge = false, env = process.env, npm = "npm", sharedDir = defaultSharedDir(env), loginItemFile = null, hookFile = null, codexHookFile = null, skillFiles = [] } = {}) {
  const steps = [];
  if (loginItemFile && existsSync(loginItemFile)) steps.push({ kind: "login-item", path: loginItemFile, why: "stop and remove the watcher that starts at login" });
  if (hookFile) steps.push({ kind: "hook", path: hookFile, why: "remove the cli-baton hook from Claude Code's user settings (other hooks stay)" });
  if (codexHookFile) steps.push({ kind: "hook", path: codexHookFile, why: "remove the cli-baton hook from Codex's hooks file (other hooks stay)" });
  // Before the state goes: the list of what install-skill wrote is kept there (D-212).
  if (skillFiles.some((f) => existsSync(f))) steps.push({ kind: "skills", why: "remove the cli-baton skill and /baton command from Claude Code and Codex (a file you edited since stays)" });
  // The script links into the global npm folder, or into its own prefix when that isn't writable.
  const prefix = info.marker?.prefix;
  if (info.method === "script" || info.method === "npm") steps.push({ kind: "command", cmd: [npm, "uninstall", "-g", ...(prefix ? ["--prefix", prefix] : []), "cli-baton"], why: "remove the cli-baton command", afterExit: true });
  // Only a folder the install script made (it has the marker) is deleted; a contributor's checkout never is.
  if (info.method === "script" && info.appDir && existsSync(join(info.appDir, MARKER))) steps.push({ kind: "dir", path: info.appDir, why: "delete the app folder the install script made" });
  // Your settings and the keys of `notify setup` live apart from the state: --purge left them there (D-291).
  const config = configDir(env), own = ["settings.json", "notify.json"].map((n) => join(config, n)).filter((f) => existsSync(f));
  if (purge && own.length) steps.push({ kind: "files", files: own, path: config, why: "delete your cli-baton settings and saved phone-message keys" });
  if (purge && sharedDir && existsSync(sharedDir)) steps.push({ kind: "dir", path: sharedDir, why: "delete cli-baton's shared state: cooldowns, quota history, track record, relay registry and token", thenEmptyParent: /[\\/]\.cli-baton[\\/]state$/.test(sharedDir) });
  // Before D-295 relays also worked in folders without git and saved a copy of them; on a Mac, apart from the state.
  const folders = join(homedir(), "Library", "Application Support", "cli-baton", "folders");
  if (purge && sharedDir && process.platform === "darwin" && sharedDir === defaultSharedDir({}) && existsSync(folders)) steps.push({ kind: "dir", path: folders, why: "delete the copies an older cli-baton saved of folders without git" });
  // Windows state from before D-192: the old folder, once its contents were copied to the new one.
  const legacy = process.platform === "win32" || env.CLIBATON_TEST_LEGACY ? legacySharedDir(env) : null;
  const legacyOld = legacy && legacy !== sharedDir && existsSync(join(legacy, LEGACY_MARKER)) && holdsOldState(legacy);
  if (purge && legacy && legacy !== sharedDir && onlyWatcherLog(legacy)) steps.push({ kind: "dir", path: legacy, why: "delete the watcher's log" });
  const holdsApp = legacyOld && info.appDir && resolve(info.appDir).toLowerCase().startsWith(resolve(legacy).toLowerCase() + sep);
  if (purge && legacyOld && !holdsApp) steps.push({ kind: "dir", path: legacy, why: "delete the old state from before cli-baton moved it (D-192), already copied to the new folder" });
  const kept = [];
  if (info.method === "app") kept.push(info.marker?.app === "mac" ? `the cli-baton app in ${info.appDir}: Uninstall in the app's Settings removes it` : `the cli-baton app in ${info.appDir}: the app's own uninstaller removes it (Settings in the app, or Windows' Installed apps)`);
  if (info.method === "git") kept.push(`the git checkout in ${info.appDir} (yours; unlink it with \`npm uninstall -g cli-baton\` and delete it yourself if you want)`);
  if (!purge && own.length) kept.push(`your settings and saved phone-message keys in ${config} (add --purge to delete them)`);
  if (!purge && sharedDir && existsSync(sharedDir)) kept.push(`the shared state in ${sharedDir} (add --purge to delete it)`);
  // Windows state from before D-192 stays where it was when it was copied to the new folder.
  if (legacyOld && (!purge || holdsApp)) kept.push(`the old state in ${legacy}, copied to ${sharedDir} when cli-baton moved it (${holdsApp ? "it holds the app folder; delete it yourself after uninstalling" : "add --purge to delete it"})`);
  kept.push("each project's .clibaton/ folder (sessions, relays, lessons): delete those per project if you want");
  return { steps, kept };
}

/** Runs one step of a plan. Returns { ok, detail }. */
export function runStep(step, { platform = process.platform, run = (cmd, cwd) => spawnSync(cmd[0], cmd.slice(1), { cwd, encoding: "utf8", shell: process.platform === "win32", timeout: 600000 }), later = laterOnWindows, remove = (p) => rmSync(p, { recursive: true, force: true }), thenRemove = [] } = {}) {
  // On Windows the command runs from a .cmd shim that cmd.exe is still reading: removing it now
  // would break this very command, so it is removed a moment after this process exits. The app
  // folder the command links to goes after it (npm can't unlink a package whose folder is gone).
  if (step.cmd && step.afterExit && platform === "win32") {
    const dirs = thenRemove.filter((p) => safeToDelete(p));
    later(step.cmd, dirs);
    return { ok: true, detail: "", later: true };
  }
  if (step.cmd) {
    const r = run(step.cmd, step.cwd);
    const out = `${r.stderr ?? ""}${r.stdout ?? ""}`.trim().split(/\r?\n/).slice(-6).join("\n");
    return { ok: r.status === 0, detail: r.error ? r.error.message : out };
  }
  if (step.kind === "files") {
    for (const f of step.files) rmSync(f, { force: true });
    removeIfEmpty(step.path);
    return { ok: !step.files.some((f) => existsSync(f)), detail: "" };
  }
  if (step.kind === "dir") {
    // Never delete a home folder, a drive root or anything shallower than two levels.
    const p = resolve(step.path);
    if (!safeToDelete(p)) return { ok: false, detail: `refusing to delete ${p}` };
    remove(p);
    // %USERPROFILE%\.cli-baton is cli-baton's own; once its state folder is gone and it's empty, it goes too.
    if (step.thenEmptyParent) removeIfEmpty(dirname(p));
    return { ok: !existsSync(p), detail: "" };
  }
  return { ok: true, detail: "" };
}

/** Removes a folder only when it is empty and safe to delete. */
export function removeIfEmpty(dir) {
  try { if (safeToDelete(dir) && !readdirSync(dir).length) rmdirSync(dir); } catch { /* not empty, or gone */ }
}

/** Never a home folder, a drive root or anything shallower than two levels. */
function safeToDelete(path) {
  const p = resolve(path), parts = p.slice(parse(p).root.length).split(sep).filter(Boolean);
  return parts.length >= 2 && p !== resolve(homedir());
}

/** Where the deferred Windows removal writes what it did, for when something stays behind. */
export const laterLog = (env = process.env) => join(env.TEMP || tmpdir(), "cli-baton-uninstall.log");

function laterOnWindows(cmd, dirs = []) {
  const q = (a) => (/[\s&()^]/.test(a) ? `"${a}"` : a);
  const log = q(laterLog());
  const line = [`ping -n 3 127.0.0.1 >nul`, `${cmd.map(q).join(" ")} >${log} 2>&1`, ...dirs.map((d) => `rmdir /s /q ${q(d)} >>${log} 2>&1`)].join(" & ");
  spawn("cmd.exe", ["/d", "/s", "/c", `"${line}"`], { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }).unref();
}

/** cli-baton saves every step with git, so without it no relay starts: said by setup and doctor too (D-290). */
export const GIT_MISSING = `git isn't installed: cli-baton works on git projects, each relay on a branch of its own. ${process.platform === "win32" ? "Paste: winget install --id Git.Git -e   or get it at" : "Get it at"} https://git-scm.com/downloads, then open a new terminal`;
export const hasGit = () => spawnSync("git", ["--version"], { timeout: 10000, windowsHide: true }).status === 0;

/** First-run setup: what's installed, what's signed in, and the one optional step (the watcher). */
export function setupReport({ detected = [], nodeVersion = process.versions.node, watcherInstalled = false, git = true, order = null, targets = {} } = {}) {
  const [major, minor] = nodeVersion.split(".").map(Number);
  const nodeOk = major > 22 || (major === 22 && minor >= 13);
  const found = detected.filter((d) => d.found);
  // Found but never signed in isn't ready: "✓ claude … Ready" was said to someone whose first relay would
  // have failed (D-262). The command to sign in comes with it.
  const signedOut = found.filter((d) => d.signedIn === false);
  // "gemini-cli" is the Gemini CLI's adapter name; "gemini" is kept for configs that name it so.
  const here = agentsHere(detected, order, targets), agents = found.filter((d) => !signedOut.includes(d) && (here.agents.includes(d.adapter) || d.adapter === "gemini"));
  const lines = [];
  lines.push(`${nodeOk ? "✓" : "✗"} Node ${nodeVersion}${nodeOk ? "" : " (cli-baton needs 22.13 or newer: https://nodejs.org)"}`);
  if (!git) lines.push(`✗ ${GIT_MISSING}`);
  const list = worthListing(detected);
  for (const d of list.rows) lines.push(signedOut.includes(d) ? `! ${d.adapter.padEnd(18)} installed, but not signed in` : `${d.found ? "✓" : "·"} ${d.adapter.padEnd(18)} ${d.found ? d.targets.join(", ") : d.reason ?? "not found"}`);
  lines.push(...list.rest);
  const next = [];
  // None or one agent: the same next step `doctor` and `cli-baton` give (D-200).
  const first = firstRunLines(agents.map((a) => (a.adapter === "gemini" ? "gemini-cli" : a.adapter)), { waiting: here.waiting });
  if (first.length && !signedOut.length) lines.push("", ...first);
  for (const d of signedOut) next.push(`Sign in to ${AGENT_CLIS[d.adapter]?.name ?? d.adapter}${agents.length ? ", so a relay can use it too" : ""}. Paste this here: ${d.fix}`);
  if (!agents.length && !signedOut.length) next.push(here.waiting.length ? `Add ${here.waiting.map((a) => (a === "pi" ? "Pi" : "OpenCode")).join(" and ")} to the agents that get tasks: \`cli-baton models\`.` : "Install a coding agent and sign in to it: the commands are above.");
  if (!git) next.push("Install git (above), then open a new terminal.");
  if (!watcherInstalled) next.push("Start the watcher at login, so a usage limit in Claude Code or Codex is noticed without you: `cli-baton watch --install`.");
  next.push("In a project where an agent stopped at its limit: `cli-baton continue` (or `cli-baton relay --pickup` to let it finish unattended; it uses the test command the session or the project shows).");
  next.push("See everything at once: `cli-baton dashboard`.");
  // Set once (D-271): someone new doesn't know these exist until they're told.
  next.push("Get a message on your phone when a task is done or stuck: `cli-baton notify setup` (it asks which app, you paste one thing).");
  next.push("Choose what it may do on its own: `cli-baton settings guide` (four questions), or the Settings part of the dashboard.");
  return { nodeOk, agents: agents.map((a) => a.adapter), lines, next, ready: nodeOk && git && agents.length > 0 };
}

/** Remembers that setup ran, so the first-run tip stops showing. */
export function markSetupDone(sharedDir = defaultSharedDir(), now = Date.now()) {
  mkdirSync(sharedDir, { recursive: true });
  writeFileSync(join(sharedDir, "setup.json"), JSON.stringify({ at: now }) + "\n");
}
export function setupDone(sharedDir = defaultSharedDir()) { return existsSync(join(sharedDir, "setup.json")); }

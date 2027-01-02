// Noticing the wall for you. `cli-baton hooks install` registers an opt-in Claude Code
// `StopFailure` hook (matcher `rate_limit`) that runs `cli-baton wall`. When Claude Code's turn ends
// on its usage limit, cli-baton records the wall (so it routes around Claude until the reset), shows
// a desktop notification, and sends a terminal notification sequence, all pointing at
// `cli-baton continue`. StopFailure output can't appear in Claude Code's own UI (its docs: only
// `terminalSequence` is honored), hence the desktop notification.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseResetTime, classifyText } from "./errors.js";
import { SELF } from "./self.js";
import { GatewayError } from "./errors.js";
import { homeOf } from "./home.js";

export const WALL_MESSAGE = `Claude Code hit its usage limit. Continue on another agent: ${SELF} continue`;
const MARK = /cli-baton(?:\.js)?"?\s+wall\b/;

// The pages a click on cli-baton's own notification may open in its app: a finished task on Finished, anything that
// asks something of you on Home. Nothing else is passed on.
const NOTE_PAGES = new Set(["home", "finished"]);

/**
 * The Mac or Windows app that shows cli-baton's notifications, or null: the app says where it is when it starts
 * cli-baton (CLI_BATON_APP); a cli-baton inside the app (the watcher it set up) finds it from its own place; a
 * cli-baton from the terminal uses the app beside it, where its installers put it, when that one is new enough to
 * know --notify (0.2.1 would open its window instead).
 */
export function ownApp({ platform = process.platform, env = process.env, entry = process.argv[1], exists = existsSync, read = (f) => readFileSync(f, "utf8") } = {}) {
  const exe = platform === "darwin" ? /(?:^|\/)cli-baton\.app\/Contents\/MacOS\/cli-baton$/ : platform === "win32" ? /[\\/]cli-baton\.exe$/i : null;
  if (!exe) return null;
  const said = env.CLI_BATON_APP;
  if (said && exe.test(said) && exists(said)) return said;
  const e = String(entry ?? "");
  const m = platform === "darwin" ? /^(.*\/cli-baton\.app)\/Contents\/Resources\/engine\//.exec(e) : /^(.*?)[\\/]engine[\\/]packages[\\/]core[\\/]bin[\\/]cli-baton\.js$/i.exec(e);
  if (m) {
    const app = platform === "darwin" ? `${m[1]}/Contents/MacOS/cli-baton` : `${m[1]}\\cli-baton.exe`;
    return exists(app) ? app : null;
  }
  return besideApp({ platform, env, exists, read });
}

const KNOWS_NOTIFY = [0, 2, 2]; // the first version whose app answers --notify
const newEnough = (v) => {
  const p = String(v ?? "").match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!p) return false;
  for (let i = 0; i < 3; i++) { const d = Number(p[i + 1]) - KNOWS_NOTIFY[i]; if (d) return d > 0; }
  return true;
};

function besideApp({ platform, env, exists, read }) {
  try {
    if (platform === "darwin") {
      const home = env.HOME || homedir();
      for (const dir of [env.CLI_BATON_APP_DIR, "/Applications", `${home}/Applications`].filter(Boolean)) {
        const exe = `${dir}/cli-baton.app/Contents/MacOS/cli-baton`;
        if (!exists(exe)) continue;
        const plist = read(`${dir}/cli-baton.app/Contents/Info.plist`);
        const v = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
        return newEnough(v) ? exe : null;
      }
      return null;
    }
    const local = env.LOCALAPPDATA || (env.USERPROFILE ? `${env.USERPROFILE}\\AppData\\Local` : null);
    if (!local) return null;
    const dir = `${local}\\Programs\\cli-baton`, exe = `${dir}\\cli-baton.exe`;
    if (!exists(exe)) return null;
    return newEnough(JSON.parse(read(`${dir}\\installed.json`)).version) ? exe : null;
  } catch { return null; }
}

// What the app's --notify says: 0 shown; 5 handed to the system without its answer (so not shown again another way);
// anything else (not allowed, no app, a failure before it was handed on) means it wasn't shown.
const APP_SHOWN = new Set([0, 5]);

/**
 * Desktop notification. With cli-baton's Mac or Windows app, from the app, with its name and icon, and a click opens
 * the app on `page` (D-396). Otherwise, or when the app can't show it (notifications not allowed), as before: a
 * toast on Windows, osascript on macOS, notify-send on Linux. Shown once at most. Never throws.
 */
export async function desktopNotify({ title, message, page = "home", platform = process.platform, spawnFn = spawn, env: env0 = process.env, entry = process.argv[1], exists = existsSync, appTimeoutMs = 20000 }) {
  const app = ownApp({ platform, env: env0, entry, exists });
  if (app) {
    const code = await new Promise((done) => {
      try {
        const p = spawnFn(app, ["--notify", String(title).slice(0, 120), String(message).slice(0, 400), NOTE_PAGES.has(page) ? page : "home"], { windowsHide: true, stdio: "ignore", env: env0 });
        // Not answered in time: it may have been shown, so it isn't shown again another way.
        const t = setTimeout(() => { try { p.kill(); } catch { /* gone */ } done(5); }, appTimeoutMs);
        p.on("error", () => { clearTimeout(t); done(null); });
        p.on("close", (c) => { clearTimeout(t); done(c); });
      } catch { done(null); }
    });
    if (APP_SHOWN.has(code)) return true;
  }
  return systemNotify({ title, message, platform, spawnFn, env: env0 });
}

function systemNotify({ title, message, platform, spawnFn, env: env0 }) {
  let cmd, args, env = env0;
  if (platform === "win32") {
    // Text travels in env vars, never interpolated into the script.
    cmd = "powershell.exe";
    args = ["-NoProfile", "-NonInteractive", "-Command", [
      "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null",
      "$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
      "$x = $t.GetElementsByTagName('text')",
      "$x.Item(0).AppendChild($t.CreateTextNode($env:BATON_TOAST_TITLE)) > $null",
      "$x.Item(1).AppendChild($t.CreateTextNode($env:BATON_TOAST_BODY)) > $null",
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($t))"
    ].join("; ")];
    env = { ...env0, BATON_TOAST_TITLE: title.slice(0, 120), BATON_TOAST_BODY: message.slice(0, 400) };
  } else if (platform === "darwin") {
    cmd = "osascript";
    args = ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, message];
  } else {
    cmd = "notify-send";
    args = [title, message];
  }
  return new Promise((done) => {
    try {
      const p = spawnFn(cmd, args, { windowsHide: true, stdio: "ignore", env });
      p.on("error", () => done(false));
      p.on("close", (code) => done(code === 0));
    } catch { done(false); }
  });
}

/**
 * Handles one StopFailure event (the JSON Claude Code passes on stdin). Returns
 * { handled, until, output } where output is the hook's stdout (a terminalSequence), or null.
 */
export async function handleWall(gw, input, { notify = desktopNotify, now = Date.now() } = {}) {
  const text = [input?.last_assistant_message, input?.error_details].filter(Boolean).join(" ");
  if (gw.stateDir) {
    mkdirSync(gw.stateDir, { recursive: true });
    writeFileSync(join(gw.stateDir, "last-wall.json"), JSON.stringify({ at: new Date(now).toISOString(), error: input?.error ?? null, text }, null, 2));
  }
  const isWall = input?.error === "rate_limit" || classifyText(text).cls === "quota";
  if (!isWall) return { handled: false, until: null, output: null };
  const reset = parseResetTime(text, new Date(now));
  const until = reset ?? now + (gw.settings?.cooldowns?.quota_fallback_ms ?? 1800000);
  const claudeTargets = Object.entries(gw.config.targets).filter(([, t]) => t.adapter === "claude");
  for (const [id, t] of claudeTargets) gw.state.setCooldown([id], { until, cls: "quota", code: "QUOTA_LIMIT", reason: text || "Claude Code usage limit (StopFailure rate_limit)", provider: t.provider ?? "anthropic" });
  const when = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const message = `${WALL_MESSAGE}${reset ? ` (Claude resets at ${when})` : ""}`;
  await notify({ title: "cli-baton", message });
  // OSC 9 is a terminal notification (iTerm2, Windows Terminal, WezTerm, Kitty); BEL as a fallback.
  return { handled: true, until, output: JSON.stringify({ terminalSequence: `\u001b]9;${message}\u0007` }) };
}

/** Where the hook goes: project-local (default, not committed) or user-wide. */
export function settingsPath({ user = false, cwd = process.cwd(), env = process.env } = {}) {
  return user ? join(env.CLAUDE_CONFIG_DIR || join(homeOf(env), ".claude"), "settings.json") : join(cwd, ".claude", "settings.local.json");
}

// How a hook starts this install. A Mac app is usually taken away by dragging it to the Trash, which leaves its hooks
// in the agents' settings: they then end quietly, instead of showing an error at every prompt. Only for a cli-baton
// inside an app: no other install's command changes, because Codex asks again whether you trust a changed one.
function startCommand(node, script) {
  const fwd = (p) => p.replace(/\\/g, "/"), run = `"${fwd(node)}" "${fwd(script)}"`;
  return /\.app\/Contents\//.test(script) ? `[ ! -x "${node}" ] || exec ${run}` : run;
}

/** The command the hook runs: npx when cli-baton came from npx, else this exact install. */
export function hookCommand({ entry = process.argv[1], node = process.execPath } = {}) {
  if (!entry) return "cli-baton wall --from claude";
  if (/[\\/]_npx[\\/]/.test(entry)) return "npx -y cli-baton wall --from claude";
  return `${startCommand(node, entry)} wall --from claude`;
}

// Your agent's own settings file: never overwritten with something cli-baton couldn't read, kept once
// as it was before cli-baton first changed it, and written whole or not at all (a crash mid-write would
// leave Claude Code with broken settings). Prompted by Bifrost's restore receipts (D-216).
const readJson = (file) => {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, "utf8");
  try { return JSON.parse(text.replace(/^\uFEFF/, "") || "{}"); }
  catch (e) { throw new GatewayError(`${file} isn't valid JSON (${e.message}), so cli-baton left it alone`, { code: "CONFIG_INVALID", hint: "Fix the file (Claude Code reads it too), then run the command again." }); }
};
export const settingsBackup = (file) => `${file}.before-cli-baton`;
function writeSettings(file, s) {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file) && !existsSync(settingsBackup(file))) copyFileSync(file, settingsBackup(file));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(tmp, file);
}

// From this file, not from the command that ran: on macOS and Linux that is a link in another folder.
const RESTART_SCRIPT = fileURLToPath(new URL("../bin/cli-baton-restart.js", import.meta.url));

/** The hook that answers Claude Code's own restart at the reset (D-230), or null for a temporary npx copy. */
export function restartHookCommand({ script = RESTART_SCRIPT, node = process.execPath } = {}) {
  if (/[\\/]_npx[\\/]/.test(script)) return null;
  return startCommand(node, script);
}
const RESTART_HOOK = { event: "UserPromptSubmit", mark: /cli-baton-restart\.js"?\s*$/ };
const HANDOVER_HOOK = { event: "PostToolUse", mark: /cli-baton-handover\.js"?\s/ };
const HANDOVER_SCRIPT = fileURLToPath(new URL("../bin/cli-baton-handover.js", import.meta.url));

/** The hook that passes on a hand-over before the limit (D-319), for "claude" or "codex", or null for a temporary npx copy. */
export function handOverHookCommand(tool, dir, { script = HANDOVER_SCRIPT, node = process.execPath } = {}) {
  if (/[\\/]_npx[\\/]/.test(script)) return null;
  return `${startCommand(node, script)} ${tool} "${dir.replace(/\\/g, "/")}"`;
}

/** What Codex calls the hook in /hooks, where you decide whether to trust it ("Unnamed hook" without this), and while it runs. */
export const HANDOVER_NAME = "cli-baton: hand over before the limit";

/** Codex's own hooks file (its documented place for hooks of yours). On Windows Codex runs a hook in PowerShell, where a quoted program needs "& " before it: commandWindows. */
export const codexHooksPath = (env = process.env) => join(env.CODEX_HOME || join(homeOf(env), ".codex"), "hooks.json");
const which = ({ restart = false, handover = false }) => (handover ? HANDOVER_HOOK : restart ? RESTART_HOOK : { event: "StopFailure", mark: MARK });

/**
 * Adds a hook (idempotent): the StopFailure one, or with `restart` the UserPromptSubmit one. The
 * restart hook's command is brought up to date when cli-baton moved. `name` is what Codex calls it: it
 * counts in what you trusted, so a hook already there only gets it when its command changes anyway.
 * Returns { file, added }.
 */
export function installHook({ file, command, commandWindows = null, name = null, matcher = "rate_limit", restart = false, handover = false }) {
  const s = readJson(file);
  const { event, mark } = which({ restart, handover });
  s.hooks ??= {};
  s.hooks[event] ??= [];
  const ours = s.hooks[event].flatMap((g) => g.hooks ?? []).find((h) => mark.test(h.command ?? ""));
  if (!ours) s.hooks[event].push({ ...(restart ? {} : { matcher: handover ? "*" : matcher }), hooks: [{ type: "command", command, ...(commandWindows ? { commandWindows } : {}), timeout: restart || handover ? 10 : 30, ...(name ? { statusMessage: name } : {}) }] });
  const moved = (restart || handover) && ours && (ours.command !== command || (commandWindows && ours.commandWindows !== commandWindows));
  if (moved) { ours.command = command; if (commandWindows) ours.commandWindows = commandWindows; if (name) ours.statusMessage = name; }
  if (!ours || moved) writeSettings(file, s);
  return { file, added: !ours };
}

/** Removes cli-baton's StopFailure hook (with `restart`, the other one), leaving everything else as it was. Returns { file, removed }. */
export function uninstallHook({ file, restart = false, handover = false }) {
  if (!existsSync(file)) return { file, removed: 0 };
  const s = readJson(file);
  const { event, mark } = which({ restart, handover });
  const groups = s.hooks?.[event] ?? [];
  let removed = 0;
  const kept = groups.map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => { const ours = mark.test(h.command ?? ""); if (ours) removed++; return !ours; }) })).filter((g) => g.hooks.length);
  if (s.hooks) { if (kept.length) s.hooks[event] = kept; else delete s.hooks[event]; if (!Object.keys(s.hooks).length) delete s.hooks; }
  if (removed) {
    // Nothing else changed since cli-baton added its hook: the original goes back byte for byte (its
    // formatting too) and the backup with it. Otherwise your later edits are kept, and so is the backup.
    let orig = null;
    try { orig = JSON.parse(readFileSync(settingsBackup(file), "utf8").replace(/^\uFEFF/, "") || "{}"); } catch { /* no backup */ }
    if (orig && JSON.stringify(orig) === JSON.stringify(s)) renameSync(settingsBackup(file), file);
    else writeSettings(file, s);
  }
  return { file, removed };
}

/**
 * Whether Claude Code goes on with a task by itself when its limit resets, as long as it is open (on unless you turned it
 * off; its settings for the project come before yours). For work a `relay` took over, the hook of D-230 stops that.
 */
export function restartsItself({ cwd, env = process.env, relay = false }) {
  const user = settingsPath({ user: true, env }), read = (f) => { try { return readJson(f); } catch { return {}; } };
  const set = [settingsPath({ cwd }), join(cwd, ".claude", "settings.json"), user].map((f) => read(f).autoContinueAtUsageLimit).find((v) => typeof v === "boolean");
  try { return set !== false && !(relay && hookStatus({ file: user, restart: true })); } catch { return true; }
}

export function hookStatus({ file, restart = false, handover = false }) {
  const s = existsSync(file) ? readJson(file) : {};
  const { event, mark } = which({ restart, handover });
  return (s.hooks?.[event] ?? []).some((g) => (g.hooks ?? []).some((h) => mark.test(h.command ?? "")));
}

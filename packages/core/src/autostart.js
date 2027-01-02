// `cli-baton watch --install`: start `watch` at login, per user, no admin rights.
//   Windows  a hidden launcher (.vbs) in the user's Startup folder
//   macOS    a LaunchAgent (~/Library/LaunchAgents), loaded with launchctl
//   Linux    a systemd user service, or an XDG autostart entry when systemd isn't there
// The plan is pure data (path, file content, commands), so it is testable on any platform; install
// writes one file and runs at most two commands. A PID lock keeps one watcher per user.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, openSync, closeSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { pidAlive } from "./supervise.js";
import { homeOf } from "./home.js";

export const LABEL = "dev.clibaton.watch";

const vbsQuote = (s) => `"${String(s).replace(/"/g, '""')}"`;
const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sh = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/**
 * What --install would do on this platform.
 * @returns {{ platform: string, file: string, content: string, enable: string[][], disable: string[][], log: string }}
 */
export function loginItem({ platform = process.platform, node = process.execPath, entry = process.argv[1], args = [], env = process.env, home = homeOf(env, platform), log, systemd } = {}) {
  const cmd = [node, entry, "watch", ...args];
  if (platform === "win32") {
    const appData = env.APPDATA || join(home, "AppData", "Roaming");
    const logFile = log ?? join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "cli-baton", "watch.log");
    const run = [...cmd, "--log", logFile].map(vbsQuote).join(" ");
    return {
      platform, log: logFile,
      file: join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "cli-baton-watch.vbs"),
      // Window style 0: no console window. False: don't wait.
      content: `' cli-baton watch at login. Remove with: cli-baton watch --uninstall\r\nCreateObject("WScript.Shell").Run ${vbsQuote(run)}, 0, False\r\n`,
      enable: [], disable: []
    };
  }
  if (platform === "darwin") {
    const logFile = log ?? join(home, "Library", "Logs", "cli-baton-watch.log");
    const file = join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
    const argsXml = [...cmd, "--log", logFile].map((a) => `    <string>${xml(a)}</string>`).join("\n");
    return {
      platform, log: logFile, file,
      content: `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>Label</key><string>${LABEL}</string>\n  <key>ProgramArguments</key>\n  <array>\n${argsXml}\n  </array>\n  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\n  <key>ProcessType</key><string>Background</string>\n</dict>\n</plist>\n`,
      enable: [["launchctl", "load", "-w", file]], disable: [["launchctl", "unload", "-w", file]]
    };
  }
  const logFile = log ?? join(env.XDG_STATE_HOME || join(home, ".local", "state"), "cli-baton", "watch.log");
  const line = [...cmd, "--log", logFile].map(sh).join(" ");
  if (systemd ?? hasSystemdUser(env)) {
    return {
      platform, log: logFile,
      file: join(env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user", "cli-baton-watch.service"),
      content: `[Unit]\nDescription=cli-baton watch: notice agent usage limits\n\n[Service]\nExecStart=${line}\nRestart=on-failure\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n`,
      enable: [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "--now", "cli-baton-watch.service"]],
      disable: [["systemctl", "--user", "disable", "--now", "cli-baton-watch.service"]]
    };
  }
  return {
    platform, log: logFile,
    file: join(env.XDG_CONFIG_HOME || join(home, ".config"), "autostart", "cli-baton-watch.desktop"),
    content: `[Desktop Entry]\nType=Application\nName=cli-baton watch\nExec=${line}\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n`,
    enable: [], disable: []
  };
}

function hasSystemdUser(env) {
  if (env.CLIBATON_NO_SYSTEMD) return false;
  return existsSync("/run/systemd/system") && spawnSync("systemctl", ["--user", "--version"], { stdio: "ignore", timeout: 5000 }).status === 0;
}

// CLIBATON_NO_SERVICE_START=1 (tests only): write and remove the login item's file, but never ask
// launchctl or systemctl to start or stop it (D-212).
const noServiceStart = () => process.env.CLIBATON_NO_SERVICE_START === "1";

export function installLoginItem(plan, { env = process.env, run = (c) => spawnSync(c[0], c.slice(1), { encoding: "utf8", timeout: 20000 }) } = {}) {
  mkdirSync(dirname(plan.file), { recursive: true });
  mkdirSync(dirname(plan.log), { recursive: true });
  writeFileSync(plan.file, plan.content);
  const failed = noServiceStart() ? null : plan.enable.map(run).find((r) => r.status !== 0);
  // An autostart entry runs when a desktop session starts: a server or a container has none (D-236).
  const noDesktop = plan.platform === "linux" && !plan.enable.length && !env.DISPLAY && !env.WAYLAND_DISPLAY && !env.XDG_CURRENT_DESKTOP;
  if (!failed && noDesktop) return { file: plan.file, log: plan.log, warning: "this computer has no systemd and no desktop session, so nothing will start the watcher after a reboot. Run `cli-baton watch --install` again then, or add `cli-baton watch --relay auto` to what starts your machine." };
  return { file: plan.file, log: plan.log, warning: failed ? `${String(failed.stderr || failed.stdout || "").trim().slice(0, 300)}` : null };
}

export function uninstallLoginItem(plan, { run = (c) => spawnSync(c[0], c.slice(1), { encoding: "utf8", timeout: 20000 }) } = {}) {
  if (!existsSync(plan.file)) return { removed: false, file: plan.file };
  if (!noServiceStart()) for (const c of plan.disable) run(c);
  rmSync(plan.file, { force: true });
  return { removed: true, file: plan.file };
}

/** Whether the watcher's startup entry starts relays by itself (`watch --install --relay`). */
export function startsRelays(env = process.env) {
  try { return readFileSync(loginItem({ env }).file, "utf8").includes("--relay"); } catch { return false; }
}

export const loginItemStatus = (plan) => ({ installed: existsSync(plan.file), file: plan.file, log: plan.log });

// ---- one watcher, always on the installed version (D-234): after an upgrade the watcher that was running
// kept the old code until the next login, and on Windows a new one wasn't started before it either.

/** Whether this system's service manager runs the watcher (launchd, systemd), and restarts it when it fails. */
const isService = (plan) => plan.enable.length > 0;

/** The command that runs an installed login item now, as the login does; null where a service manager does. */
export function startCommand(plan) {
  if (isService(plan)) return null;
  if (plan.platform === "win32") return ["wscript.exe", "//B", plan.file];
  const exec = /^Exec=(.*)$/m.exec(readFileSync(plan.file, "utf8"))?.[1];
  return exec ? ["sh", "-c", `exec ${exec}`] : null;
}

/** Starts the installed login item now, apart from this process. */
export function startNow(plan, { launch = (c) => spawn(c[0], c.slice(1), { detached: true, stdio: "ignore", windowsHide: true, cwd: homedir() }).on("error", () => {}).unref() } = {}) {
  const c = startCommand(plan);
  if (c) launch(c);
  return Boolean(c);
}

const requestFile = (dir) => join(dir, "watch-restart.json");
const readRequest = (dir) => { try { return JSON.parse(readFileSync(requestFile(dir), "utf8")); } catch { return null; } };

/** The pid of the watcher that is running now, or null. */
export function runningWatcher(dir) {
  try {
    const file = join(dir, "watch.pid"), pid = Number(readFileSync(file, "utf8").trim());
    return pid && pidAlive(pid, statSync(file).mtimeMs) ? pid : null;
  } catch { return null; }
}

/**
 * Has the installed watcher run the code that is installed now. A running one is never ended from
 * outside: it is asked, and restarts itself once no relay of its own is running or about to start.
 * @returns {Promise<{ state: "started"|"restarted"|"later"|"old"|"failed"|"off", pid?: number }>}
 *   "later": it will when its relay is done; "old": it is from a version that can't restart itself.
 */
export async function freshWatcher(plan, dir, { waitMs = 15000, everyMs = 250, launch } = {}) {
  if (noServiceStart() || !existsSync(plan.file)) return { state: "off" };
  const before = runningWatcher(dir), at = Date.now();
  if (before) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(requestFile(dir), JSON.stringify({ at }));
  } else if (!startNow(plan, launch ? { launch } : {})) {
    // A service that ended is started again; one that install just enabled is already on its way.
    for (const c of plan.enable) spawnSync(c[0], c.slice(1), { stdio: "ignore", timeout: 20000 });
  }
  for (const until = at + waitMs; Date.now() < until;) {
    await new Promise((r) => setTimeout(r, everyMs));
    const pid = runningWatcher(dir);
    if (pid && pid !== before) return { state: before ? "restarted" : "started", pid };
    if (before && readRequest(dir)?.busy === before) return { state: "later", pid: before };
  }
  if (!before) return { state: "failed" };
  // It answered and is on its way out: a service manager starts the next one after up to 30 seconds.
  return readRequest(dir)?.leaving === before ? { state: "restarted" } : { state: "old", pid: before };
}

/**
 * Has the running watcher stop, after its login item is gone (D-291): asked the same way, it leaves, and
 * with no login item nothing starts it again. Never in the middle of a relay.
 * @returns {Promise<{ state: "none"|"stopped"|"later"|"running", pid?: number }>}
 */
export async function stopWatcher(dir, { waitMs = 8000, everyMs = 200 } = {}) {
  const pid = runningWatcher(dir), at = Date.now();
  if (!pid) return { state: "none" };
  try { writeFileSync(requestFile(dir), JSON.stringify({ at })); } catch { return { state: "running", pid }; }
  while (Date.now() < at + waitMs) {
    await new Promise((r) => setTimeout(r, everyMs));
    if (runningWatcher(dir) !== pid) return { state: "stopped" };
    if (readRequest(dir)?.busy === pid) return { state: "later", pid };
  }
  return { state: "running", pid };
}

/** What `watch --uninstall` and `uninstall` say about it. */
export function describeStop({ state, pid }) {
  if (state === "stopped") return "The watcher has stopped.";
  if (state === "later") return "The watcher stops when the relay it started is done.";
  if (state === "running") return `A watcher is still running (pid ${pid}): press Ctrl-C in the window it runs in, or restart the computer.`;
  return "";
}

/**
 * The watcher's side: looks for a request made after it started. Calls `restart` once `idle()`.
 * @returns {{ close(): void }}
 */
export function answerRestarts(dir, { idle, restart, since = Date.now(), pid = process.pid, everyMs = 1000 }) {
  let asked = null; // remembered: `uninstall --purge` deletes the request with the state
  const timer = setInterval(() => {
    const now = readRequest(dir);
    if (now?.at >= since) asked = now;
    const r = asked;
    if (!r) return;
    const say = (o) => { try { writeFileSync(requestFile(dir), JSON.stringify({ at: r.at, ...o })); } catch { /* it still restarts */ } };
    if (!idle()) { if (r.busy !== pid) say({ busy: pid }); return; }
    clearInterval(timer);
    say({ leaving: pid });
    restart();
  }, everyMs);
  return { close: () => clearInterval(timer) };
}

/**
 * Whether the watcher runs, for `watch --status`, and when it doesn't, the last thing its log says (D-236:
 * "its log says why" sent a new user to a file, and from there to another command).
 */
export function watcherStatus(plan, dir) {
  const pid = runningWatcher(dir);
  if (pid) return { running: true, line: `running now (pid ${pid})` };
  let last = [];
  try { last = readFileSync(plan.log, "utf8").trim().split(/\r?\n/).filter(Boolean).slice(-3); } catch { /* it never ran */ }
  return { running: false, line: `not running now${last.length ? `; the end of its log:\n${last.map((l) => `  ${l}`).join("\n")}` : ""}` };
}

/** What to tell the user about it. */
export function describeWatcher(r) {
  return {
    started: "✓ the watcher is running",
    restarted: "✓ the watcher restarted on this version",
    later: "✓ the watcher will restart on this version as soon as the relay it started is done",
    old: "! The watcher that is running is from an older version, which can't restart itself. Restart your computer once; after that, upgrades do it for you.",
    failed: "! The watcher did not start. `cli-baton watch --status` shows why."
  }[r.state] ?? null;
}

/**
 * One watcher per user: takes <dir>/watch.pid unless a live process holds it.
 * @returns {{ ok: true, release(): void } | { ok: false, pid: number }}
 */
export function takeWatchLock(dir, pid = process.pid) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "watch.pid");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeFileSync(fd, String(pid));
      closeSync(fd);
      return { ok: true, release: () => { try { if (readFileSync(file, "utf8").trim() === String(pid)) rmSync(file, { force: true }); } catch { /* gone */ } } };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const other = Number(readFileSync(file, "utf8").trim());
      if (other && other !== pid && alive(other)) return { ok: false, pid: other };
      rmSync(file, { force: true }); // stale: its process is gone
    }
  }
  return { ok: false, pid: 0 };
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

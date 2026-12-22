// `cli-baton watch --install`: start `watch` at login, per user, no admin rights.
//   Windows  a hidden launcher (.vbs) in the user's Startup folder
//   macOS    a LaunchAgent (~/Library/LaunchAgents), loaded with launchctl
//   Linux    a systemd user service, or an XDG autostart entry when systemd isn't there
// The plan is pure data (path, file content, commands), so it is testable on any platform; install
// writes one file and runs at most two commands. A PID lock keeps one watcher per user.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, openSync, closeSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";

export const LABEL = "dev.clibaton.watch";

const vbsQuote = (s) => `"${String(s).replace(/"/g, '""')}"`;
const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sh = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/**
 * What --install would do on this platform.
 * @returns {{ platform: string, file: string, content: string, enable: string[][], disable: string[][], log: string }}
 */
export function loginItem({ platform = process.platform, node = process.execPath, entry = process.argv[1], args = [], env = process.env, home = env.HOME || env.USERPROFILE || homedir(), log, systemd } = {}) {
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

export function installLoginItem(plan, { run = (c) => spawnSync(c[0], c.slice(1), { encoding: "utf8", timeout: 20000 }) } = {}) {
  mkdirSync(dirname(plan.file), { recursive: true });
  mkdirSync(dirname(plan.log), { recursive: true });
  writeFileSync(plan.file, plan.content);
  const failed = noServiceStart() ? null : plan.enable.map(run).find((r) => r.status !== 0);
  return { file: plan.file, log: plan.log, warning: failed ? `${String(failed.stderr || failed.stdout || "").trim().slice(0, 300)}` : null };
}

export function uninstallLoginItem(plan, { run = (c) => spawnSync(c[0], c.slice(1), { encoding: "utf8", timeout: 20000 }) } = {}) {
  if (!existsSync(plan.file)) return { removed: false, file: plan.file };
  if (!noServiceStart()) for (const c of plan.disable) run(c);
  rmSync(plan.file, { force: true });
  return { removed: true, file: plan.file };
}

export const loginItemStatus = (plan) => ({ installed: existsSync(plan.file), file: plan.file, log: plan.log });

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

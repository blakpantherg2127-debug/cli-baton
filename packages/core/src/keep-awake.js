// Keep the computer awake while a relay works (D-322). A computer that goes to sleep by itself stops the
// relay with it; the screen may still turn off. One small helper process holds the system awake and ends by
// itself as soon as the relay's process does, also when the relay is killed:
//   Windows  a hidden PowerShell that calls SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)
//   macOS    caffeinate -i -w <pid>
//   Linux    systemd-inhibit --what=idle:sleep, where it exists
// Not while the relay waits hours for a usage reset. Setting `keep-awake`: on (default), plugged-in (only on
// mains power) or off. Closing a laptop's lid still puts it to sleep: nothing here changes that.
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WAIT_FOR = (pid) => `const p=${Number(pid)};const t=setInterval(()=>{try{process.kill(p,0)}catch(e){if(e.code!=="EPERM"){clearInterval(t);process.exit(0)}}},5000);`;

/** The program and arguments that hold the system awake until process `pid` ends, or null where there is none. */
export function awakeCommand({ platform = process.platform, pid = process.pid, node = process.execPath, has = whichCmd, env = process.env } = {}) {
  if (platform === "win32") {
    // Stops with an error where it can't hold (Add-Type is blocked by some company policies, say), so it is told.
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$s = Add-Type -Name A -Namespace CliBaton -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'`,
      "if ($s::SetThreadExecutionState([uint32]2147483649) -eq 0) { exit 3 }",
      `try { Wait-Process -Id ${Number(pid)} -ErrorAction Stop } catch { }`,
      "[void]$s::SetThreadExecutionState([uint32]2147483648)"
    ].join("; ");
    return { bin: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script], how: "Windows' SetThreadExecutionState" };
  }
  if (platform === "darwin") return has("caffeinate", env) ? { bin: "caffeinate", args: ["-i", "-w", String(pid)], how: "caffeinate" } : null;
  if (has("systemd-inhibit", env)) return { bin: "systemd-inhibit", args: ["--what=idle:sleep", "--who=cli-baton", "--why=A relay is working", "--mode=block", node, "-e", WAIT_FOR(pid)], how: "systemd-inhibit" };
  return null;
}

function whichCmd(name, env = process.env) {
  return String(env.PATH ?? "").split(":").filter(Boolean).some((d) => existsSync(join(d, name)));
}

/**
 * Whether the computer runs on mains power: true, false, or null when it can't tell (a desktop with no battery
 * says true). Read from the system, never changed.
 */
export async function onMains({ platform = process.platform, run, sysDir = "/sys/class/power_supply" } = {}) {
  try {
    if (platform === "linux") {
      let kinds = [];
      try { kinds = readdirSync(sysDir).map((d) => ({ type: readFileSync(join(sysDir, d, "type"), "utf8").trim(), online: (() => { try { return readFileSync(join(sysDir, d, "online"), "utf8").trim(); } catch { return null; } })() })); } catch { return true; }
      const mains = kinds.filter((k) => k.type === "Mains" && k.online != null);
      if (mains.length) return mains.some((k) => k.online === "1");
      return kinds.some((k) => k.type === "Battery") ? false : true;
    }
    const runProcess = run ?? (await import("./process.js")).runProcess;
    if (platform === "darwin") { const r = await runProcess({ bin: "pmset", args: ["-g", "batt"], timeoutMs: 10000 }); return /AC Power/.test(r.stdout) ? true : /Battery Power/.test(r.stdout) ? false : null; }
    if (platform === "win32") {
      const r = await runProcess({ bin: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus"], timeoutMs: 15000 });
      return /Online/.test(r.stdout) ? true : /Offline/.test(r.stdout) ? false : null;
    }
  } catch { /* can't tell */ }
  return null;
}

/**
 * Keeps the system awake for this process. Returns { hold(), release(), close(), how } : hold starts the helper
 * (again after a release), release ends it (a long wait for a reset), close ends it for good. `say` is told once
 * when it can't. `mode`: "on", "plugged-in" or "off".
 */
export function keepAwake({ mode = "on", pid = process.pid, platform = process.platform, spawn = nodeSpawn, say = () => {}, mains = () => onMains({ platform }), command = awakeCommand({ platform, pid }) } = {}) {
  let child = null, closed = false, said = false;
  const tell = (m) => { if (!said) { said = true; say(m); } };
  const hold = async () => {
    if (child) return true;
    if (closed || mode === "off") return false;
    if (!command) { tell("This computer may go to sleep while the relay works: cli-baton has no way to keep it awake here (systemd-inhibit or caffeinate wasn't found). The relay carries on."); return false; }
    if (mode === "plugged-in" && (await mains()) === false) return false;
    if (closed || child) return Boolean(child);
    try {
      child = spawn(command.bin, command.args, { stdio: "ignore", detached: platform !== "win32", windowsHide: true });
      child.on("error", () => { child = null; tell(`This computer may go to sleep while the relay works: ${command.how} couldn't be started. The relay carries on.`); });
      const mine = child, at = Date.now();
      child.on("exit", (code) => { if (child === mine) { child = null; if (code && Date.now() - at < 30000) tell(`This computer may go to sleep while the relay works: ${command.how} refused (exit code ${code}). The relay carries on.`); } });
      child.unref?.();
      return true;
    } catch { child = null; tell(`This computer may go to sleep while the relay works: ${command.how} couldn't be started. The relay carries on.`); return false; }
  };
  const release = () => { const c = child; child = null; try { c?.kill(); } catch { /* gone */ } };
  return { hold, release, close: () => { closed = true; release(); }, get holding() { return Boolean(child); }, how: command?.how ?? null };
}

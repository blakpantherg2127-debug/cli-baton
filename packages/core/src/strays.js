// Processes an agent's turn left running (a dev server, a watcher, a test run it backgrounded).
//
// Every process cli-baton starts for a relay (the agent CLIs, the test command, the checks)
// carries CLI_BATON_RELAY=<marker> in its environment, and so does everything those start, unless
// a program clears its environment on purpose. Once a turn has ended, cli-baton has nothing of its
// own running, so any process still carrying the marker was left behind. Matching on the marker,
// not on a folder or a name, means a process you started yourself is never touched.
//
// A process whose parent chain leads back to cli-baton itself is still cli-baton's (a long-lived
// agent server such as `codex app-server`, and what it runs), so only orphans count: a process
// whose parent exited, which is what a backgrounded command becomes once the agent's shell ends.
// A parent that started after its child is a new process with an old number, not the parent.
//
// Linux reads /proc/<pid>/environ and macOS `ps -E`, both only for your own processes. Windows has
// no command that shows another process's environment, so there a short C# program, compiled by
// Windows PowerShell's own Add-Type (nothing is installed), reads it from each process's memory the
// way debuggers do: only processes of yours it is allowed to open, and only 64-bit ones.
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

export const MARKER_VAR = "CLI_BATON_RELAY";

/**
 * `exclude`: processes to leave out, as numbers or as an earlier findStrays gave them.
 * @returns {{ pid: number, command: string, started?: number }[] | null} null where this platform can't be checked.
 */
export function findStrays(marker, { platform = process.platform, exclude = [], self = process.pid } = {}) {
  if (!marker) return [];
  const listed = listMarked(marker, platform, new Set([self, process.ppid]));
  if (!listed) return null;
  const known = exclude.map((x) => (typeof x === "number" ? { pid: x } : x));
  return orphans(listed, self).filter((p) => !known.some((k) => sameProcess(k, p))).map(({ pid, command, started }) => ({ pid, command, ...(started != null ? { started } : {}) }));
}

/** Whether two records are one process, and not two that had the same number one after the other. */
export const sameProcess = (a, b) => a.pid === b.pid && (a.started == null || b.started == null || a.started === b.started);

/**
 * The listed processes whose parents don't lead back to `self`. A parent is older than its child,
 * so a "parent" that started later is a new process that was given the number of one that ended
 * (Windows gives numbers out again quickly), and the chain stops there.
 * @param {{ pid: number, ppid: number, started?: number, command: string }[]} listed
 */
export function orphans(listed, self) {
  const byPid = new Map(listed.map((p) => [p.pid, p]));
  const ours = (p) => {
    for (let q = p, n = 0; q && n < 64; n++) {
      if (q.ppid === self) return true;
      const up = byPid.get(q.ppid);
      if (up && up.started != null && q.started != null && up.started > q.started) return false;
      q = up;
    }
    return false;
  };
  return listed.filter((p) => !ours(p));
}

function listMarked(marker, platform, skip) {
  const tag = `${MARKER_VAR}=${marker}`;
  if (platform === "linux") {
    let pids;
    try { pids = readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(Number); } catch { return null; }
    const found = [];
    for (const pid of pids) {
      if (skip.has(pid)) continue;
      let env;
      try { env = readFileSync(`/proc/${pid}/environ`, "latin1"); } catch { continue; }
      if (!env.split("\0").includes(tag)) continue;
      let command = "", ppid = 0, started;
      try { command = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).join(" "); } catch {}
      // After the name: state, parent, …, and the start time (in clock ticks after boot) 20th.
      try { const f = readFileSync(`/proc/${pid}/stat`, "utf8"); const st = f.slice(f.lastIndexOf(")") + 2).split(" "); ppid = Number(st[1]); started = Number(st[19]); } catch {}
      found.push({ pid, ppid, started, command: command || `pid ${pid}` });
    }
    return found;
  }
  if (platform === "darwin") {
    const uid = typeof process.getuid === "function" ? String(process.getuid()) : null;
    const ps = spawnSync("ps", ["-E", "-ww", "-o", "pid=,ppid=,command=", ...(uid ? ["-U", uid] : [])], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (ps.status !== 0 || !ps.stdout) return null;
    const pids = [], parent = new Map();
    for (const line of ps.stdout.split("\n")) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!m || skip.has(Number(m[1]))) continue;
      if ((` ${m[3]} `).includes(` ${tag} `)) { pids.push(Number(m[1])); parent.set(Number(m[1]), Number(m[2])); }
    }
    if (!pids.length) return [];
    // The same listing without -E, for a command line that isn't followed by the environment.
    const names = spawnSync("ps", ["-ww", "-o", "pid=,command=", "-p", pids.join(",")], { encoding: "utf8" });
    const byPid = new Map(String(names.stdout ?? "").split("\n").map((l) => l.match(/^\s*(\d+)\s+(.*)$/)).filter(Boolean).map((m) => [Number(m[1]), m[2].trim()]));
    return pids.map((pid) => ({ pid, ppid: parent.get(pid), command: byPid.get(pid) ?? `pid ${pid}` }));
  }
  if (platform === "win32") return listMarkedWindows(tag, skip);
  return null;
}

// Windows: for every process this user may open with PROCESS_QUERY_LIMITED_INFORMATION and
// PROCESS_VM_READ, find its PEB, then RTL_USER_PROCESS_PARAMETERS (x64 offsets: Environment at
// 0x80, CommandLine at 0x70, EnvironmentSize at 0x3F0), and look for the marker among the
// environment's NAME=value strings. Prints "pid<TAB>parent pid<TAB>start time<TAB>command line" for
// each match; the start time comes from GetProcessTimes, in 100 ns steps since 1601.
const WINDOWS_READER = `
using System; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text;
public static class CliBatonStrays {
  [StructLayout(LayoutKind.Sequential)] struct PBI { public IntPtr ExitStatus; public IntPtr Peb; public IntPtr Affinity; public IntPtr Priority; public IntPtr Pid; public IntPtr ParentPid; }
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, ref PBI pbi, int len, out int ret);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr h, out bool wow);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr at, byte[] buf, IntPtr size, out IntPtr read);
  static byte[] Read(IntPtr h, IntPtr at, int n) {
    if (n <= 0 || at == IntPtr.Zero) return null;
    var b = new byte[n]; IntPtr r;
    return ReadProcessMemory(h, at, b, (IntPtr)n, out r) && (long)r == n ? b : null;
  }
  public static string Find(string tag) {
    if (IntPtr.Size != 8) return "UNSUPPORTED";
    var sb = new StringBuilder();
    foreach (var p in Process.GetProcesses()) {
      IntPtr h = OpenProcess(0x1000 | 0x0010, false, p.Id);
      if (h == IntPtr.Zero) continue;
      try {
        bool wow; if (!IsWow64Process(h, out wow) || wow) continue;
        var pbi = new PBI(); int got;
        if (NtQueryInformationProcess(h, 0, ref pbi, Marshal.SizeOf(pbi), out got) != 0) continue;
        var pp = Read(h, IntPtr.Add(pbi.Peb, 0x20), 8); if (pp == null) continue;
        var par = Read(h, (IntPtr)BitConverter.ToInt64(pp, 0), 0x3F8); if (par == null) continue;
        var envAt = (IntPtr)BitConverter.ToInt64(par, 0x80);
        long size = BitConverter.ToInt64(par, 0x3F0);
        byte[] env = null;
        foreach (long n in new long[] { size, 65536, 16384, 4096 }) { if (n > 0 && n <= 4194304) { env = Read(h, envAt, (int)n); if (env != null) break; } }
        if (env == null) continue;
        bool hit = false;
        foreach (var v in Encoding.Unicode.GetString(env).Split((char)0)) { if (v.Length == 0) break; if (v == tag) { hit = true; break; } }
        if (!hit) continue;
        var cmd = Read(h, (IntPtr)BitConverter.ToInt64(par, 0x78), BitConverter.ToUInt16(par, 0x70));
        var line = cmd == null ? "" : Encoding.Unicode.GetString(cmd).Replace((char)9, ' ').Replace((char)13, ' ').Replace((char)10, ' ');
        long created, x1, x2, x3; if (!GetProcessTimes(h, out created, out x1, out x2, out x3)) created = 0;
        sb.Append(p.Id).Append((char)9).Append((long)pbi.ParentPid).Append((char)9).Append(created).Append((char)9).Append(line).Append((char)10);
      } catch { } finally { CloseHandle(h); }
    }
    return sb.ToString();
  }
}`;

function listMarkedWindows(tag, skip) {
  // The marker is cli-baton's own hex string; anything else would be pasted into a script.
  if (!/^[A-Za-z0-9_=-]+$/.test(tag)) return null;
  const script = `Add-Type -TypeDefinition @'\n${WINDOWS_READER}\n'@\n[Console]::Out.Write([CliBatonStrays]::Find('${tag}'))`;
  const ps = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 * 1024 });
  if (ps.status !== 0 || ps.stdout == null || ps.stdout.startsWith("UNSUPPORTED")) return null;
  const found = [];
  for (const line of ps.stdout.split(/\r?\n/)) {
    const m = line.match(/^(\d+)\t(\d+)\t(\d+)\t(.*)$/);
    if (!m || skip.has(Number(m[1]))) continue;
    found.push({ pid: Number(m[1]), ppid: Number(m[2]), started: Number(m[3]) || undefined, command: m[4].trim() || `pid ${m[1]}` });
  }
  return found;
}

/** Whether the process is still running: `s.pid`, and, where Linux tells when it started, the same process. */
function alive(s, kill) {
  try { kill(s.pid, 0); } catch (e) { return e.code === "EPERM"; }
  // A zombie has exited and only waits for its parent to collect it.
  try { const f = readFileSync(`/proc/${s.pid}/stat`, "utf8"), st = f.slice(f.lastIndexOf(")") + 2).split(" "); return st[0] !== "Z" && (s.started == null || Number(st[19]) === s.started); } catch { return true; }
}

/**
 * Asks each process to stop (SIGTERM), waits up to `graceMs`, then stops what is left (SIGKILL).
 * On Windows the first signal already ends the process, and its number can belong to a new one a moment later
 * (seen on CI, D-369): there the number is never signalled a second time, since that could end a program of the
 * person's, and a number still in use doesn't mean that the process is.
 */
export async function stopStrays(strays, { graceMs = 2000, platform = process.platform, kill = (pid, sig) => process.kill(pid, sig) } = {}) {
  const windows = platform === "win32", refused = new Set();
  for (const s of strays) { try { kill(s.pid, "SIGTERM"); } catch (e) { if (e.code !== "ESRCH") refused.add(s); } }
  const until = Date.now() + (windows ? Math.min(graceMs, 500) : graceMs);
  while (strays.some((s) => alive(s, kill)) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  if (windows) return strays.map((s) => ({ ...s, stopped: !refused.has(s) }));
  for (const s of strays) if (alive(s, kill)) { try { kill(s.pid, "SIGKILL"); } catch {} }
  await new Promise((r) => setTimeout(r, 50));
  return strays.map((s) => ({ ...s, stopped: !alive(s, kill) }));
}

/** "node server.js (pid 123), npm run dev (pid 456)", shortened for a note. */
export function describeStrays(strays, max = 3) {
  const short = (c) => { const t = String(c).replace(/\s+/g, " ").trim(); return t.length > 80 ? `${t.slice(0, 79)}…` : t; };
  const names = strays.slice(0, max).map((s) => `${short(s.command)} (pid ${s.pid})`);
  return names.join(", ") + (strays.length > max ? `, and ${strays.length - max} more` : "");
}

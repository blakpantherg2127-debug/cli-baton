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
//
// Linux reads /proc/<pid>/environ and macOS `ps -E`, both only for your own processes. Windows has
// no way to read another process's environment without native code, so nothing is found there.
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

export const MARKER_VAR = "CLI_BATON_RELAY";

/** @returns {{ pid: number, command: string }[] | null} null where this platform can't be checked. */
export function findStrays(marker, { platform = process.platform, exclude = [], self = process.pid } = {}) {
  if (!marker) return [];
  const listed = listMarked(marker, platform, new Set([self, process.ppid, ...exclude]));
  if (!listed) return null;
  const byPid = new Map(listed.map((p) => [p.pid, p]));
  const ours = (p) => { for (let q = p, n = 0; q && n < 64; q = byPid.get(q.ppid), n++) if (q.ppid === self) return true; return false; };
  return listed.filter((p) => !ours(p)).map(({ pid, command }) => ({ pid, command }));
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
      let command = "", ppid = 0;
      try { command = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).join(" "); } catch {}
      try { const st = readFileSync(`/proc/${pid}/stat`, "utf8"); ppid = Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[1]); } catch {}
      found.push({ pid, ppid, command: command || `pid ${pid}` });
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
  return null;
}

function alive(pid) {
  try { process.kill(pid, 0); } catch (e) { return e.code === "EPERM"; }
  // A zombie has exited and only waits for its parent to collect it.
  try { const st = readFileSync(`/proc/${pid}/stat`, "utf8"); return st[st.lastIndexOf(")") + 2] !== "Z"; } catch { return true; }
}

/** Asks each process to stop (SIGTERM), waits up to `graceMs`, then stops what is left (SIGKILL). */
export async function stopStrays(strays, { graceMs = 2000 } = {}) {
  for (const s of strays) { try { process.kill(s.pid, "SIGTERM"); } catch {} }
  const until = Date.now() + graceMs;
  while (strays.some((s) => alive(s.pid)) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  for (const s of strays) if (alive(s.pid)) { try { process.kill(s.pid, "SIGKILL"); } catch {} }
  await new Promise((r) => setTimeout(r, 50));
  return strays.map((s) => ({ ...s, stopped: !alive(s.pid) }));
}

/** "node server.js (pid 123), npm run dev (pid 456)", shortened for a note. */
export function describeStrays(strays, max = 3) {
  const short = (c) => { const t = String(c).replace(/\s+/g, " ").trim(); return t.length > 80 ? `${t.slice(0, 79)}…` : t; };
  const names = strays.slice(0, max).map((s) => `${short(s.command)} (pid ${s.pid})`);
  return names.join(", ") + (strays.length > max ? `, and ${strays.length - max} more` : "");
}

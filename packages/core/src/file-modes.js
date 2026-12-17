// File modes the work changes against what the file is. An agent that runs `chmod -R +x`, or works
// in a checkout on a drive that marks every file executable, commits mode changes on files that
// aren't programs; one that copies files through a tool that drops modes makes a script stop
// running. The tests pass either way, but every such file shows as changed in review, and a
// script that lost its executable bit fails for whoever runs it next. A mode change that agrees
// with the file (a script with a `#!` line made executable, or a file without one that stops
// being executable) is left alone, since that can be what the task asked for (D-110).

import { runProcess } from "./process.js";

async function git(cwd, args, signal) {
  const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 30000, signal }).catch(() => null);
  return r?.code === 0 ? String(r.stdout) : null;
}

/** Parses `git diff --raw -z` output into [{ path, from, to }] for mode changes of regular files. */
export function parseModeChanges(raw) {
  const out = [];
  const parts = String(raw ?? "").split("\0");
  for (let i = 0; i + 1 < parts.length; i++) {
    const m = /^:(\d{6}) (\d{6}) \S+ \S+ ([A-Z])\d*$/.exec(parts[i]);
    if (!m) continue;
    const [, from, to, status] = m;
    const path = parts[i + 1];
    i += status === "R" || status === "C" ? 2 : 1;
    if (status !== "M" || from === to) continue;
    if (!/^100(644|664|755)$/.test(from) || !/^100(644|755)$/.test(to)) continue;
    out.push({ path, from, to });
  }
  return out;
}

/** True when a file's text starts with a `#!` line, so it is meant to run as a program. */
export function isScript(text) {
  return typeof text === "string" && text.startsWith("#!");
}

/** The files whose mode the work changed against what they are: [{ path, change }], change
 *  "+x" for a file without a `#!` line made executable, "-x" for a script that stopped being one. */
export async function wrongModeChanges(cwd, from, to = "HEAD", { signal } = {}) {
  const raw = await git(cwd, ["diff", "--raw", "-z", "--no-renames", from, to], signal);
  const out = [];
  for (const c of parseModeChanges(raw).slice(0, 500)) {
    if (/(^|\/)(node_modules|vendor)\//.test(c.path)) continue;
    const text = await git(cwd, ["show", `${to}:${c.path}`], signal);
    if (text === null) continue;
    if (c.to === "100755" && !isScript(text)) out.push({ path: c.path, change: "+x" });
    else if (c.to === "100644" && isScript(text)) out.push({ path: c.path, change: "-x" });
  }
  return out;
}

/** "lib.js and 2 more made executable; run.sh no longer executable", for the next agent. */
export function describeModeChanges(list, max = 5) {
  const group = (change, words) => {
    const files = list.filter((f) => f.change === change).map((f) => f.path);
    if (!files.length) return null;
    const shown = files.slice(0, max).join(", ") + (files.length > max ? `, and ${files.length - max} more` : "");
    return `${shown} ${words}`;
  };
  return [group("+x", "made executable without being a script"), group("-x", "no longer executable though a script")].filter(Boolean).join("; ");
}

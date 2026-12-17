// Paths from this machine that the work writes into the project: the worktree the agent works
// in, your own checkout, or your home folder. The code and tests run here, where the path
// exists, and the fresh checkout runs here too, so everything passes; on anyone else's machine,
// in CI, or once the worktree is gone, the file isn't there. The relay sends the work back to
// use a path relative to the file or the project instead (D-111).

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { addedLines } from "./suppressions.js";

const SKIP = /(^|\/)(node_modules|vendor)\/|\.(lock|map|min\.js)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|Cargo\.lock|poetry\.lock)$/;

const real = (p) => { try { return realpathSync(p); } catch { return p; } };
/** A home folder counts only with two segments or more (`/home/ana`, `C:\Users\ana`), so a bare
 *  `/root` doesn't match every "/root/" in a URL. */
const deepEnough = (p) => String(p).replace(/^[A-Za-z]:/, "").split(/[\\/]/).filter(Boolean).length >= 2;

/** The spellings of a path to look for: as is, resolved, with either slash, and JSON-escaped. */
export function pathForms(p) {
  const out = new Set();
  for (const base of new Set([p, real(p)])) {
    const s = String(base).replace(/[\\/]+$/, "");
    if (!s) continue;
    const fwd = s.replace(/\\/g, "/"), back = s.replace(/\//g, "\\");
    for (const f of [s, fwd, back, back.replace(/\\/g, "\\\\")]) out.add(f);
  }
  return [...out].filter((f) => f.length >= 6).sort((a, b) => b.length - a.length);
}

/** The machine paths to look for, each with a word for what it is. */
export function machinePaths({ cwd, checkout, home = homedir() } = {}) {
  const list = [];
  if (cwd) list.push({ what: "the folder the agent works in", forms: pathForms(cwd) });
  if (checkout && checkout !== cwd) list.push({ what: "your own checkout", forms: pathForms(checkout) });
  if (home && deepEnough(home)) list.push({ what: "your home folder", forms: pathForms(home) });
  return list;
}

/** Which machine path a line holds, followed by a separator or the end of a string, or null. */
export function pathIn(text, paths) {
  for (const p of paths) {
    for (const f of p.forms) {
      let i = text.indexOf(f);
      while (i >= 0) {
        const next = text[i + f.length];
        if (next === undefined || /[\\/"'`\s,;:)\]}]/.test(next)) return p.what;
        i = text.indexOf(f, i + 1);
      }
    }
  }
  return null;
}

/** The lines the work adds between two revisions that hold a path from this machine. */
export async function addedMachinePaths(cwd, from, to = "HEAD", { signal, checkout, home } = {}) {
  const paths = machinePaths({ cwd, checkout, home });
  if (!paths.length) return [];
  return (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .map((l) => ({ file: l.file, line: l.line, what: pathIn(l.text, paths) }))
    .filter((l) => l.what);
}

/** "lib.js:12 (the folder the agent works in)", for the next agent. */
export function describeMachinePaths(list, max = 5) {
  const shown = list.slice(0, max).map((l) => `${l.file}:${l.line} (${l.what})`);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

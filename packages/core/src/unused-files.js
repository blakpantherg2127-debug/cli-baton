// Source files the work adds that nothing in the project uses: no import or require names them,
// no test reaches them, and no manifest, build file or script lists them. Either the wiring is
// missing (the feature isn't reachable) or the file is dead. A file can be loaded in ways this
// can't see (a glob, a plugin folder), so these are named in the summary for review, not refused
// (D-123). Go is left out: every file in a package is compiled with it.

import { basename, extname } from "node:path";
import { runProcess } from "./process.js";
import { NOT_LIBRARY } from "./debug-output.js";

const SOURCE = /\.([cm]?[jt]sx?|py|rb)$/;
const SKIP = /(^|\/)(node_modules|vendor|dist|build|types|perf|benchmarks?)\/|\.d\.ts$|(^|\/)(index|main|__init__|__main__|setup|conftest)\.\w+$/;

const PROSE_OR_DATA = /\.(md|markdown|rst|txt|csv|tsv|json)$/i;
const CONFIG = /(^|\/)(package|tsconfig|jsconfig|composer|deno)\.json$|rc\.json$/;

const git = async (cwd, args, signal) => { const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 30000, signal }).catch(() => null); return r ? { code: r.code, out: String(r.stdout) } : { code: 1, out: "" }; };

/** New source files between two revisions that no other file at `to` refers to: [path]. */
export async function unusedNewFiles(cwd, from, to = "HEAD", { signal } = {}) {
  const added = (await git(cwd, ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", from, to], signal)).out.split("\0").filter((f) => SOURCE.test(f) && !SKIP.test(f) && !NOT_LIBRARY.test(f));
  const out = [];
  for (const file of added) {
    const stem = basename(file, extname(file));
    if (stem.length < 3) continue;
    // Any other tracked file that refers to it as a module: a path in a string (an import, a
    // require, a manifest), a path in a build list, or a Python import.
    const st = stem.replace(/[.]/g, "[.]");
    const r = await git(cwd, ["grep", "-l", "-E",
      "-e", `['"/]${st}([.][a-z]+)?['"]`,
      "-e", `/${st}[.][a-z]+([[:space:],)]|$)`,
      "-e", `^[[:space:]]*(from|import)[[:space:]].*(^|[^A-Za-z0-9_])${st}([^A-Za-z0-9_]|$)`,
      // One name a line inside `from x import (` … `)`.
      "-e", `^[[:space:]]+${st},?[[:space:]]*$`,
      to, "--", ".", `:(exclude)${file}`], signal);
    const others = r.out.split("\n").filter(Boolean).map((l) => l.replace(`${to}:`, ""));
    // Mentioned only in prose (a changelog, a README) or in data (a word list) isn't used.
    if (!others.every((f) => PROSE_OR_DATA.test(f) && !CONFIG.test(f))) continue;
    // A folder loaded by name (`"gyp.generator." + name`, `require("./plugins/" + name)`) uses
    // every file in it.
    const folder = file.split("/").slice(-2, -1)[0]?.replace(/[.]/g, "[.]");
    if (folder) {
      const dynamic = await git(cwd, ["grep", "-l", "-E", "-e", `['"]([A-Za-z0-9_]+[.])*${folder}[.]['"] *[+]|['"]([.]{0,2}/)?([A-Za-z0-9_.-]+/)*${folder}/['"] *[+]|[\`]([.]{0,2}/)?([A-Za-z0-9_.-]+/)*${folder}/[$][{]`, to, "--", ".", `:(exclude)${file}`], signal);
      if (dynamic.out.trim()) continue;
    }
    out.push(file);
  }
  return out;
}

/** "lib/clamp.js, pylib/gyp/helpers.py", for the summary. */
export function describeUnused(list, max = 5) {
  return list.slice(0, max).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

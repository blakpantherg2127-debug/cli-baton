// Answers from git that can't change, kept for a while (D-308). After a turn, a relay reads the same diff between two
// commits for each thing it looks for: one real turn ran the same `git diff` 17 times, and 127 git commands took 14
// seconds on Windows, where starting a program is slow. What two commits hold never changes, so such a read is
// answered from memory while HEAD stays the same. HEAD itself is read from git's own files, with no program.
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const MAX = 200, MAX_BYTES = 512 * 1024, TTL_MS = 10 * 60000;
const kept = new Map();

export function clearGitMemo() { kept.clear(); }

/** The commit HEAD is at in `cwd`, from the files of its git folder, or null when they don't say it plainly. */
export function headOf(cwd) {
  try {
    for (let d = resolve(cwd); ; d = dirname(d)) {
      const g = join(d, ".git");
      let st = null; try { st = statSync(g); } catch { if (dirname(d) === d) return null; continue; }
      const dir = st.isDirectory() ? g : resolve(d, /^gitdir:\s*(.+)$/m.exec(readFileSync(g, "utf8"))[1].trim());
      const head = readFileSync(join(dir, "HEAD"), "utf8").trim();
      if (SHA.test(head)) return head;
      const ref = /^ref: (refs\/\S+)$/.exec(head)?.[1];
      if (!ref) return null;
      let common = dir; try { common = resolve(dir, readFileSync(join(dir, "commondir"), "utf8").trim()); } catch { /* the main checkout */ }
      let sha = null;
      try { sha = readFileSync(join(common, ref), "utf8").trim(); } catch { sha = readFileSync(join(common, "packed-refs"), "utf8").split("\n").find((l) => l.endsWith(` ${ref}`))?.slice(0, -ref.length - 1) ?? null; }
      return SHA.test(sha ?? "") ? sha : null;
    }
  } catch { return null; }
}

/** Whether these arguments only read what commits hold: a diff of two commits, a file or the tree of one. */
function fixed(args) {
  const [cmd, ...rest] = args, rev = (r) => r === "HEAD" || SHA.test(r);
  if (cmd === "rev-parse") return rest.length === 1 && (rest[0] === "HEAD" || rest[0] === "HEAD^{tree}");
  const cut = rest.indexOf("--"), before = cut < 0 ? rest : rest.slice(0, cut), revs = before.filter((a) => !a.startsWith("-"));
  if (before.some((a) => /^--(?:cached|staged|no-index|merge-base|output)/.test(a))) return false;
  if (cmd === "diff") return revs.length === 2 && revs.every(rev);
  if (cmd === "show") return cut < 0 && revs.length === 1 && rev(revs[0].split(":")[0]) && revs[0].includes(":");
  if (cmd === "ls-tree") return revs.length >= 1 && rev(revs[0]);
  return false;
}

/** What to look the answer up by, or null for a command that must run. */
export function gitMemoKey({ bin, args = [], cwd, stdin, env, onStdout }) {
  if (bin !== "git" || stdin || onStdout || !cwd || !fixed(args)) return null;
  if (env && Object.keys(env).some((k) => /^GIT_/i.test(k) && env[k] !== process.env[k])) return null;
  const head = headOf(cwd);
  return head ? `${resolve(cwd)}\0${head}\0${args.join("\0")}` : null;
}

export function gitMemoGet(key, now = Date.now()) {
  const x = kept.get(key);
  if (!x || now - x.at > TTL_MS) return null;
  return { ...x.result };
}

/** Keeps a good answer, unless HEAD moved while git ran (`again` is the key as it is now). */
export function gitMemoPut(key, again, result, now = Date.now()) {
  if (key !== again || result?.code !== 0 || String(result.stdout).length > MAX_BYTES) return;
  kept.delete(key); kept.set(key, { at: now, result: { ...result } });
  if (kept.size > MAX) kept.delete(kept.keys().next().value);
}

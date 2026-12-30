// Whether a project can get a pull request from cli-baton: a GitHub remote, and GitHub's command `gh`, installed
// and signed in. Found by hand: in a project without GitHub, "Open a pull request" said "Opening the pull
// request…" and nothing more. A project that can't get one isn't offered the button; it is told why, and how
// to get the work instead. Read again only when the repository's remotes, gh or its sign-in can have changed: the
// open app asks at every refresh, and the answer started processes every few minutes while nothing changed.
import { statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { runProcess, findExecutable } from "./process.js";
import { configStamp, headStamp, refsStamp } from "./git-stamp.js";

const seen = new Map();
/** Where gh keeps its sign-in: a stamp that changes when someone signs in or out. */
function ghStamp(env) {
  const dir = env.GH_CONFIG_DIR || (process.platform === "win32" && env.APPDATA ? join(env.APPDATA, "GitHub CLI") : join(env.XDG_CONFIG_HOME || join(env.HOME || env.USERPROFILE || homedir(), ".config"), "gh"));
  try { const s = statSync(join(dir, "hosts.yml")); return `${s.mtimeMs}:${s.size}`; } catch { return "-"; }
}

/** { ok: true } or { ok: false, why: "<one sentence>" } */
export async function prReady(repo, env = process.env, now = Date.now()) {
  const key = `${repo}|${env?.PATH ?? ""}`, stamp = `${configStamp(repo)}|${findExecutable("gh", env) ?? ""}|${ghStamp(env)}`, hit = seen.get(key);
  // A no is asked again after 5 minutes: gh also says no when the computer is offline.
  if (hit && hit.stamp === stamp && (hit.r.ok || now - hit.at < 300000)) return hit.r;
  const r = await read(repo, env);
  seen.set(key, { stamp, r, at: now });
  return r;
}

async function read(repo, env) {
  const remotes = await runProcess({ bin: "git", args: ["remote", "-v"], cwd: repo, timeoutMs: 15000 }).then((x) => (x.code === 0 ? String(x.stdout) : ""), () => "");
  if (!/github\.com[:/]/i.test(remotes)) return { ok: false, why: "This project has no GitHub remote, so there is no pull request to open." };
  const gh = findExecutable("gh", env);
  if (!gh) return { ok: false, why: "GitHub's command gh isn't installed, so cli-baton can't open a pull request. Install it from cli.github.com and sign in with gh auth login." };
  const auth = await runProcess({ bin: gh, args: ["auth", "status"], cwd: repo, env, timeoutMs: 15000 }).then((x) => x.code, () => 1);
  if (auth !== 0) return { ok: false, why: "GitHub's command gh isn't signed in, so cli-baton can't open a pull request. Run gh auth login once." };
  return { ok: true };
}

/** The branch a folder has checked out, or null (a detached head, or no repository). */
const heads = new Map();
export async function checkedOutBranch(repo) {
  const stamp = headStamp(repo), hit = heads.get(repo);
  if (stamp && hit?.stamp === stamp) return hit.branch;
  const out = await runProcess({ bin: "git", args: ["symbolic-ref", "--quiet", "--short", "HEAD"], cwd: repo, timeoutMs: 15000 }).then((x) => (x.code === 0 ? String(x.stdout).trim() : null), () => null);
  if (stamp) heads.set(repo, { stamp, branch: out || null });
  return out || null;
}

const diffs = new Map();

/**
 * The files a branch changed against its target, with lines added and removed: at most 30, and how many more.
 * Read once for each task and kept: `ran` (the task's end time) is part of the key, so a task that ran again
 * is read again. Found by hand: it ran for every unmerged task at each refresh, every 15 seconds.
 */
export async function changedFiles(repo, into, branch, ran = null) {
  // Asked again when either branch moved (D-362: the tip shown is the one Keep it puts in).
  const key = ran == null ? null : JSON.stringify([repo, into, branch, ran, refsStamp(repo, [into, branch])]);
  if (key && diffs.has(key)) return diffs.get(key);
  const r = await readChanged(repo, into, branch);
  if (key && r) { if (diffs.size > 200) diffs.clear(); diffs.set(key, r); }
  return r;
}

async function readChanged(repo, into, branch) {
  const out = await runProcess({ bin: "git", args: ["diff", "--numstat", "--no-renames", `${into}...${branch}`, "--", ".", ":(exclude).clibaton"], cwd: repo, timeoutMs: 20000 }).then((x) => (x.code === 0 ? String(x.stdout) : null), () => null);
  if (out == null) return null;
  const all = out.split(/\r?\n/).filter(Boolean).map((l) => { const [a, d, ...f] = l.split("\t"); return { file: f.join("\t"), added: Number(a) || 0, removed: Number(d) || 0 }; });
  const tip = await runProcess({ bin: "git", args: ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`], cwd: repo, timeoutMs: 20000 }).then((x) => (x.code === 0 ? String(x.stdout).trim() : null), () => null);
  return { files: all.slice(0, 30), added: all.reduce((s, f) => s + f.added, 0), removed: all.reduce((s, f) => s + f.removed, 0), more: Math.max(0, all.length - 30), tip };
}

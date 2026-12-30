// Whether a project can get a pull request from cli-baton: a GitHub remote, and GitHub's command `gh`, installed
// and signed in. Found by hand: in a project without GitHub, "Open a pull request" said "Opening the pull
// request…" and nothing more. A project that can't get one isn't offered the button; it is told why, and how
// to get the work instead. Read at most every 5 minutes for each folder.
import { runProcess, findExecutable } from "./process.js";

const seen = new Map();

/** { ok: true } or { ok: false, why: "<one sentence>" } */
export async function prReady(repo, env = process.env, now = Date.now()) {
  const key = `${repo}|${env?.PATH ?? ""}`, hit = seen.get(key);
  if (hit && now - hit.at < 300000) return hit.r;
  const r = await read(repo, env);
  seen.set(key, { at: now, r });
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

/** The files a branch changed against its target, with lines added and removed: at most 30, and how many more. */
export async function changedFiles(repo, into, branch) {
  const out = await runProcess({ bin: "git", args: ["diff", "--numstat", "--no-renames", `${into}...${branch}`, "--", ".", ":(exclude).clibaton"], cwd: repo, timeoutMs: 20000 }).then((x) => (x.code === 0 ? String(x.stdout) : null), () => null);
  if (out == null) return null;
  const all = out.split(/\r?\n/).filter(Boolean).map((l) => { const [a, d, ...f] = l.split("\t"); return { file: f.join("\t"), added: Number(a) || 0, removed: Number(d) || 0 }; });
  return { files: all.slice(0, 30), added: all.reduce((s, f) => s + f.added, 0), removed: all.reduce((s, f) => s + f.removed, 0), more: Math.max(0, all.length - 30) };
}

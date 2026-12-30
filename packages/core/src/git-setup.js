// A folder that isn't a git project yet, made one from the app (found reading the README as someone who only uses
// the desktop apps: a session that stopped in such a folder could only be told to run `git init` in a terminal).
// `gitSetupPlan` says what a first commit would hold, before anything is pressed; `gitSetup` does exactly that:
// `git init`, and one commit of the files shown. Secrets and built or downloaded folders are left out and kept
// out (git's own list for this copy, .git/info/exclude); a .gitignore is proposed only where there is none, and
// one that is there is never changed. Without a git name and email, that one commit gets a neutral local one,
// and the person's git settings stay as they are.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync, appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { runProcess, findExecutable } from "./process.js";
import { inGit, notOneProject } from "./project-folder.js";
import { credentialsIn } from "./credentials.js";

// Folders a build or a package manager makes: never in a first commit.
const MADE = { node_modules: "downloaded", bower_components: "downloaded", ".venv": "downloaded", venv: "downloaded", ".gradle": "downloaded",
  dist: "built", build: "built", out: "built", target: "built", ".next": "built", ".nuxt": "built", ".svelte-kit": "built", coverage: "built",
  __pycache__: "built", ".pytest_cache": "built", ".mypy_cache": "built", ".tox": "built", ".parcel-cache": "built", ".turbo": "built", ".clibaton": "cli-baton's own" };
const WHY = { downloaded: "it is downloaded, not written", built: "it is built from the code", "cli-baton's own": "it is cli-baton's own record" };
// Files named like a secret; an example or template of one is fine.
const SECRET_NAME = /^(?:\.env(?:\..+)?|.*\.(?:pem|key|p12|pfx|jks|keystore)|id_(?:rsa|dsa|ecdsa|ed25519)|\.npmrc|\.pypirc|\.netrc|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml))$/i;
const NOT_SECRET = /\.(?:example|sample|template|dist)$/i;
const PRIVATE_KEY = /-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY( BLOCK)?-----/;
const NOISE = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
const MAX_FILES = 20000, READ_LIMIT = 1024 * 1024;

const GET_GIT = process.platform === "win32" ? { label: "Get Git for Windows", url: "https://git-scm.com/install/windows" } : { label: "Get Git", url: "https://git-scm.com/downloads" };

async function git(bin, args, { cwd, env, input = "" } = {}) {
  const r = await runProcess({ bin, args, cwd, env, stdin: input, timeoutMs: 120000 });
  return { ok: r.code === 0, out: String(r.stdout ?? ""), err: String(r.stderr ?? "") };
}

/**
 * What setting a folder up would do: { refuse, git, files, bytes, leftOut: [{ path, why }], gitignore }. `refuse`
 * is why it can't be done here (a whole drive, the home folder, Desktop …; already in git; no Git), else null.
 * `gitignore` is the .gitignore proposed when there is none, else null.
 */
export async function gitSetupPlan(dir, { env = process.env } = {}) {
  const plan = { refuse: null, git: true, files: [], bytes: 0, leftOut: [], gitignore: null };
  const bin = findExecutable("git", env);
  if (!bin) return { ...plan, git: false, refuse: "Git isn't on this computer. cli-baton keeps every step of the work with it, on a branch of its own, so it is needed.", getGit: GET_GIT };
  const no = notOneProject(dir);
  if (no) return { ...plan, refuse: `This folder can't be one project: ${no}. Open the project's own folder in your agent and work there.` };
  if (inGit(dir)) return { ...plan, refuse: "This folder is already a git project." };
  // The files git would take (a .gitignore that is there counts), read through an empty repository elsewhere,
  // so nothing is written in the folder.
  const scratch = mkdtempSync(join(tmpdir(), "cli-baton-git-setup-"));
  try {
    if (!(await git(bin, ["init", "-q", "--bare", join(scratch, "r")], { env })).ok) return { ...plan, refuse: "Git couldn't look at this folder." };
    const base = ["--git-dir", join(scratch, "r"), "--work-tree", dir, "ls-files", "--others", "-z"];
    const made = Object.keys(MADE).map((d) => `--exclude=${d}/`);
    const listed = await git(bin, [...base, "--exclude-standard", ...made], { env });
    const dirs = await git(bin, [...base, "--ignored", "--directory", ...made], { env });
    if (!listed.ok) return { ...plan, refuse: "Git couldn't list this folder's files." };
    const all = listed.out.split("\0").filter(Boolean);
    if (all.length > MAX_FILES) return { ...plan, refuse: `This folder holds more than ${MAX_FILES.toLocaleString("en-US")} files, more than a first commit from here should take. The commands below do it by hand.` };
    for (const d of dirs.out.split("\0").filter(Boolean)) {
      const kind = MADE[basename(d.replace(/\/$/, ""))];
      if (kind) plan.leftOut.push({ path: d.endsWith("/") ? d : `${d}/`, why: WHY[kind] });
    }
    for (const f of all) {
      const name = basename(f);
      if (NOISE.has(name)) { plan.leftOut.push({ path: f, why: "it is a file the system makes" }); continue; }
      if (SECRET_NAME.test(name) && !NOT_SECRET.test(name)) { plan.leftOut.push({ path: f, why: "it looks like a secret (keys or passwords)" }); continue; }
      let size = 0;
      try { size = statSync(join(dir, f)).size; } catch { continue; }
      if (size <= READ_LIMIT) {
        let text = "";
        try { text = readFileSync(join(dir, f), "utf8"); } catch { /* unreadable: taken as it is */ }
        const kinds = credentialsIn(text);
        if (PRIVATE_KEY.test(text)) kinds.push("a private key");
        if (kinds.length) { plan.leftOut.push({ path: f, why: `it holds ${kinds[0]}` }); continue; }
      }
      plan.files.push(f);
      plan.bytes += size;
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  plan.files.sort();
  if (!existsSync(join(dir, ".gitignore")) && plan.leftOut.length) plan.gitignore = plan.leftOut.map((x) => x.path);
  return plan;
}

/**
 * Makes `dir` a git project with one first commit of the files `gitSetupPlan` shows: { ok, files }. Throws with
 * the reason when it can't. Only ever called for one press of the button.
 */
export async function gitSetup(dir, { env = process.env } = {}) {
  const plan = await gitSetupPlan(dir, { env });
  if (plan.refuse) throw Object.assign(new Error(plan.refuse), { status: 409 });
  const bin = findExecutable("git", env);
  const files = [...plan.files];
  if (plan.gitignore) {
    writeFileSync(join(dir, ".gitignore"), `# Left out of git by cli-baton's first commit: secrets, and what is built or downloaded.\n${plan.gitignore.map((p) => `/${p}`).join("\n")}\n`);
    files.push(".gitignore");
  }
  if (!(await git(bin, ["init", "-q"], { cwd: dir, env })).ok) throw new Error("git init failed in this folder.");
  // What is left out stays out of later commits too, without changing a .gitignore of theirs.
  if (plan.leftOut.length) {
    mkdirSync(join(dir, ".git", "info"), { recursive: true });
    appendFileSync(join(dir, ".git", "info", "exclude"), `\n# Left out by cli-baton's first commit\n${plan.leftOut.map((x) => `/${x.path}`).join("\n")}\n`);
  }
  const add = await git(bin, ["add", "--pathspec-from-file=-", "--pathspec-file-nul", "--"], { cwd: dir, env, input: files.join("\0") });
  if (!add.ok) throw new Error(`git couldn't add the files: ${add.err.trim().split("\n")[0]}`);
  // A name and email for this one commit only, when git has none: the person's settings stay as they are.
  const who = async (k, v) => (await git(bin, ["config", k], { cwd: dir, env })).out.trim() || env[v] || "";
  const name = await who("user.name", "GIT_AUTHOR_NAME"), email = await who("user.email", "GIT_AUTHOR_EMAIL");
  const once = { ...env, ...(name ? {} : { GIT_AUTHOR_NAME: "cli-baton", GIT_COMMITTER_NAME: "cli-baton" }), ...(email ? {} : { GIT_AUTHOR_EMAIL: "cli-baton@localhost", GIT_COMMITTER_EMAIL: "cli-baton@localhost" }) };
  const commit = await git(bin, ["commit", "-q", "--no-verify", "-m", "start"], { cwd: dir, env: once });
  if (!commit.ok) throw new Error(`git couldn't make the first commit: ${commit.err.trim().split("\n")[0]}`);
  return { ok: true, files: files.length };
}

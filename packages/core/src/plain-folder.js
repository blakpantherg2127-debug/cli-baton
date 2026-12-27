// A folder without git (D-260). A relay needs checkpoints, a diff and a way back, and people who open a
// plain folder in the Claude or Codex app shouldn't have to learn git for that. So cli-baton keeps a git
// history of its own for the folder, in its state folder, and adds nothing to the folder itself.
//
//   <shared state>/folders/<name>-<hash>/git          the history: reached only through --git-dir and
//                                                     --work-tree arguments, never environment variables,
//                                                     which an agent or a test that runs git would inherit
//                                       /state        what .clibaton/ holds in a repository
//                                       /folder.json  { root, running, job }
//
// Undo doesn't rest on the relay's branch. Each job has whole-folder snapshots: `start` (the moment of the
// limit), `end` (when the relay stopped), and one more before every undo, so an undo can be taken back.
// Files are listed by cli-baton's own walk, not by git's ignore rules: a file a .gitignore names is still
// somebody's file.
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { defaultSharedDir } from "./state.js";
import { realPath as real, realFile } from "./locate.js";
import { runProcess } from "./process.js";
import { GatewayError } from "./errors.js";

export const LIMITS = { files: 50000, bytes: 2 * 1024 ** 3 };
export const BIG_FILE = 50 * 1024 * 1024;
export const KEEP_MS = 30 * 86400000;

const KEY = /^(?:\.env.*|.*\.(?:pem|key|p12|pfx|jks|keystore|ppk|kdbx)|id_(?:rsa|dsa|ecdsa|ed25519).*|credentials(?:\.\w+)?|client_secret.*\.json|service[-_]?account.*\.json|secrets?\.(?:json|ya?ml|toml|ini|txt)|\.(?:npmrc|pypirc|netrc|pgpass|git-credentials|htpasswd))$/i;
// The same names for git, so a key an agent makes during the job isn't saved either.
const KEY_IGNORES = [".env*", ...["pem", "key", "p12", "pfx", "jks", "keystore", "ppk", "kdbx"].map((x) => `*.${x}`), ...["rsa", "dsa", "ecdsa", "ed25519"].map((x) => `id_${x}*`), "credentials", "credentials.*", "client_secret*.json", "service-account*.json", "service_account*.json", "serviceaccount*.json", ...["json", "yml", "yaml", "toml", "ini", "txt"].flatMap((x) => [`secret.${x}`, `secrets.${x}`]), ".npmrc", ".pypirc", ".netrc", ".pgpass", ".git-credentials", ".htpasswd"];
const PACKAGES = new Set(["node_modules", ".venv", "venv", "__pycache__", ".next", ".nuxt", ".turbo", ".cache", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".nox", ".gradle", ".parcel-cache", ".svelte-kit", ".nyc_output", ".hypothesis", ".eggs", "bower_components", ".angular"]);
// Names that are also ordinary folders: build output only beside the file that makes them so.
const PROJECT = /^(?:package\.json|pyproject\.toml|setup\.py|build\.gradle(?:\.kts)?|CMakeLists\.txt)$/;
const BUILT = { dist: PROJECT, build: PROJECT, out: PROJECT, coverage: PROJECT, htmlcov: PROJECT, target: /^(?:Cargo\.toml|pom\.xml)$/, bin: /\.(?:cs|fs|vb)proj$/, obj: /\.(?:cs|fs|vb)proj$/ };

const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

// A job whose process was killed counts as going on for as long as a cut-off relay is resumed by itself. After
// that, a .git in the folder is the person's own.
const CUT_OFF_MS = 3 * 86400000;
const goingOn = (meta) => Boolean(meta?.running && Date.now() - (meta.job?.wentOnAt ?? meta.job?.at ?? 0) < CUT_OFF_MS);

/** Whether a folder is inside a git repository (a .git here or above). */
export function inGit(cwd) {
  for (let d = real(cwd); ; d = dirname(d)) { if (existsSync(join(d, ".git"))) return true; if (dirname(d) === d) return false; }
}

/** Holds the histories. On a Mac the shared state is in Caches, which the system may empty: no place for what undo needs. */
export function foldersDir(shared = defaultSharedDir(), { platform = process.platform, home = homedir() } = {}) {
  return platform === "darwin" && shared === join(home, "Library", "Caches", "cli-baton") ? join(home, "Library", "Application Support", "cli-baton", "folders") : join(shared, "folders");
}

/** Where cli-baton keeps what belongs to a folder without git, whether or not anything is there yet. */
export function folderEntry(root, shared = defaultSharedDir()) {
  const r = real(root), name = basename(r).normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 40) || "folder";
  const dir = join(foldersDir(shared), `${name}-${createHash("sha256").update(fold(r)).digest("hex").slice(0, 12)}`);
  return { root: r, dir, git: join(dir, "git"), state: join(dir, "state"), file: join(dir, "folder.json") };
}

/**
 * The hidden history that git commands run in `cwd` belong to, or null: { root, git, state }. A folder
 * with a .git is that repository's, except while a job runs: an agent may run `git init` halfway.
 */
export function hiddenHistory(cwd, shared = defaultSharedDir()) {
  if (!cwd || !existsSync(foldersDir(shared))) return null;
  for (let d = real(cwd); ; d = dirname(d)) {
    const e = folderEntry(d, shared), git = existsSync(join(d, ".git"));
    if (existsSync(join(e.git, "HEAD")) && (!git || goingOn(readJson(e.file)))) return e;
    if (git || dirname(d) === d) return null;
  }
}

/** git's arguments for a command run in `cwd`: as given, or on the folder's hidden history. */
export function gitArgs(cwd, args) {
  const h = hiddenHistory(cwd ?? process.cwd());
  return h ? [`--git-dir=${h.git}`, `--work-tree=${h.root}`, ...args] : args;
}

/** The state folder of a project: .clibaton in it, or cli-baton's own place for a folder without git. */
export function projectStateDir(cwd, shared = defaultSharedDir()) {
  const own = join(cwd, ".clibaton"), e = folderEntry(cwd, shared), meta = readJson(e.file), git = inGit(cwd);
  // Where the last job kept it: `cli-baton continue` may have made a .clibaton there since.
  if (meta?.job && (!git || goingOn(meta))) return meta.state ?? e.state;
  return git || existsSync(own) ? own : e.state;
}

/** Opens a relay's log for appending, in the project's state folder: { fd, path, shown }. */
export function openRelayLog(cwd) {
  const dir = projectStateDir(cwd), path = join(dir, "relay.log");
  mkdirSync(dir, { recursive: true });
  return { fd: openSync(path, "a"), path, shown: dir === join(cwd, ".clibaton") ? ".clibaton/relay.log" : path };
}

/**
 * The folder a stopped session's work belongs in: { folder, several }. A session opened in a folder without
 * git that edited files of one git project inside it was working on that project. One opened in the home
 * folder (or another that can't be taken as one project) was working on the folder in it that its edits
 * share. `several`: the git projects it worked on, when there is more than one.
 */
export function workFolder(cwd, edited = []) {
  if (inGit(cwd)) return { folder: cwd, several: [] };
  const root = real(cwd), inside = (d) => fold(d + sep).startsWith(fold(root + (root.endsWith(sep) ? "" : sep)));
  // Files outside the folder (its notes, a temp file) say nothing about the project.
  const dirs = edited.map((f) => real(dirname(resolve(root, f)))).filter(inside);
  if (!dirs.length) return { folder: cwd, several: [] };
  const projects = new Set(), rest = [];
  for (const dir of dirs) {
    let d = dir;
    while (!existsSync(join(d, ".git")) && fold(d) !== fold(root) && dirname(d) !== d) d = dirname(d);
    if (existsSync(join(d, ".git"))) projects.add(d); else rest.push(dir);
  }
  if (projects.size > 1) return { folder: cwd, several: [...projects] };
  if (projects.size && !rest.length) return { folder: [...projects][0], several: [] };
  let at = root;
  while (refusal(at)) {
    const next = new Set(dirs.map((d) => (fold(d) === fold(at) ? null : fold(relative(at, d).split(sep)[0]))));
    if (next.size !== 1 || next.has(null)) return { folder: cwd, several: [] };
    at = join(at, relative(at, dirs[0]).split(sep)[0]);
  }
  return { folder: fold(at) === fold(root) ? cwd : at, several: [] };
}

/** The folder, here or above, whose last job `changes` and `undo` mean, or null. */
export function jobRoot(cwd) {
  for (let d = real(cwd); ; d = dirname(d)) { if (readJson(folderEntry(d).file)?.job) return d; if (existsSync(join(d, ".git")) || dirname(d) === d) return null; }
}

/** Why a relay must not work on this folder as one project, or null. */
export function refusal(root) {
  const r = real(root), home = real(homedir()), is = (p) => fold(r) === fold(resolve(p));
  if (parse(r).root === r) return "it is a whole drive";
  if (is(home)) return "it is your home folder";
  if (fold(home).startsWith(fold(r + (r.endsWith(sep) ? "" : sep)))) return "your home folder is inside it";
  const parent = dirname(r), homes = is(join(parent, basename(r))) && (fold(parent) === fold(home) || (fold(dirname(parent)) === fold(home) && /^OneDrive\b/i.test(basename(parent))));
  if (homes && /^(?:Desktop|Documents|Downloads|OneDrive\b.*)$/i.test(basename(r))) return `it is your ${basename(r)} folder, which holds more than one project`;
  return null;
}

const sha = (f) => { const h = createHash("sha256"), fd = openSync(f, "r"), buf = Buffer.alloc(1 << 20); try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { closeSync(fd); } return h.digest("hex"); };

/**
 * What is in the folder: `files` to save, and `notSaved` with a fingerprint of each, so a change can be
 * told: keys, files over 50 MB, git projects inside it, links to folders. Installed packages and build
 * output are in neither. `empty` lists folders with nothing in them.
 */
export async function scan(root, { bigFile = BIG_FILE, limits = null, signal } = {}) {
  const r = real(root), files = [], notSaved = [], skipped = [], empty = [], inner = [];
  let bytes = 0;
  const walk = (dir) => {
    signal?.throwIfAborted();
    let entries; try { entries = readdirSync(join(r, dir), { withFileTypes: true }); } catch { notSaved.push({ path: dir || ".", why: "it can't be read", print: null }); return; }
    if (!entries.length && dir) empty.push(dir);
    for (const e of entries) {
      const path = dir ? `${dir}/${e.name}` : e.name, abs = join(r, path);
      if (e.name === ".git") { if (!dir) notSaved.push({ path, why: "a git project made in this folder", print: "made" }); continue; }
      if (e.name === ".clibaton") continue;
      if (e.isDirectory()) {
        if (existsSync(join(abs, ".git"))) inner.push(path);
        else if (PACKAGES.has(e.name) || (BUILT[e.name] && entries.some((x) => BUILT[e.name].test(x.name))) || (e.name === "env" && existsSync(join(abs, "pyvenv.cfg")))) skipped.push(path);
        else walk(path);
        continue;
      }
      let st; try { st = lstatSync(abs); } catch { continue; } // gone meanwhile
      if (KEY.test(e.name)) { let print = null; try { print = st.size > BIG_FILE ? `${st.size}:${st.mtimeMs}` : sha(abs); } catch { /* unreadable */ } notSaved.push({ path, why: "a key or password file", print }); continue; }
      if (st.isSymbolicLink() && process.platform === "win32") { notSaved.push({ path, why: "a link", print: null }); continue; }
      if (!st.isFile() && !st.isSymbolicLink()) continue;
      if (st.size > bigFile) { notSaved.push({ path, why: "a very large file", print: `${st.size}:${st.mtimeMs}` }); continue; }
      files.push(path);
      bytes += st.size;
      if (limits && files.length > limits.files) throw tooBig(r, `it has more than ${limits.files.toLocaleString("en-US")} files`);
      if (limits && bytes > limits.bytes) throw tooBig(r, `it is too big to save (over ${Math.round(limits.bytes / 1024 ** 3 * 10) / 10} GB)`);
    }
  };
  walk("");
  for (const path of inner) {
    const g = async (args) => { const x = await runProcess({ bin: "git", args, cwd: join(r, path), timeoutMs: 60000, signal, maxOutputBytes: 64 * 1024 * 1024 }).catch(() => null); return x?.code === 0 ? x.stdout : ""; };
    const parts = [await g(["rev-parse", "-q", "--verify", "HEAD"]), await g(["status", "--porcelain", "-uall"]), await g(["diff", "HEAD"])];
    notSaved.push({ path, why: "a git project of its own", print: createHash("sha256").update(parts.join("\0")).digest("hex") });
  }
  return { files, notSaved, skipped, empty, bytes };
}
const tooBig = (root, why) => new GatewayError(`cli-baton can't take over in ${root}: ${why}`, { code: "INVALID_REQUEST", hint: "It saves the folder first, so that everything can be undone. Work in a smaller folder, or make this one a git repository." });

// ── the history ────────────────────────────────────────────────────────────────────

/** Runs git on the hidden history. `index`: an index of its own, so the relay's is left alone. */
async function hidden(e, args, { index, stdin, signal, ok = false } = {}) {
  const env = index ? { ...process.env, GIT_INDEX_FILE: join(e.git, index) } : process.env;
  const r = await runProcess({ bin: "git", args: [`--git-dir=${e.git}`, `--work-tree=${e.root}`, ...args], cwd: e.root, env, stdin: stdin ?? "", signal, timeoutMs: 20 * 60000, maxOutputBytes: 256 * 1024 * 1024, raw: true });
  if (r.code !== 0 && !ok) throw Object.assign(new GatewayError(`cli-baton could not save ${e.root}: ${String(r.stderr).trim().split("\n")[0] || `git ${args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "-c")} ended with ${r.code ?? r.signal} and said nothing`}`, { code: "BACKEND_ERROR", hint: "Nothing in the folder was changed." }), { stderr: String(r.stderr) });
  return { ok: r.code === 0, out: r.stdout };
}

async function create(e, signal) {
  if (existsSync(join(e.git, "HEAD"))) return;
  mkdirSync(e.git, { recursive: true, mode: 0o700 });
  await hidden(e, ["init", "-q", "--template="], { signal });
  mkdirSync(join(e.git, "info"), { recursive: true });
  const none = join(e.git, "none").replace(/\\/g, "/"), config = readFileSync(join(e.git, "config"), "utf8").replace(/^\s*(?:bare|worktree)\s*=.*\r?\n/gm, "");
  // The person's own git settings must not change a file on its way in or out, or run or ask anything.
  writeFileSync(join(e.git, "config"), `${config}[core]\n\tbare = false\n\tautocrlf = false\n\tsafecrlf = false\n\tlongpaths = true\n\tfsmonitor = false\n\thooksPath = "${none}"\n\texcludesFile = "${none}"\n\tattributesFile = "${none}"\n[commit]\n\tgpgsign = false\n[gc]\n\tauto = 0\n[user]\n\tname = cli-baton\n\temail = cli-baton@users.noreply.github.com\n`);
  writeFileSync(join(e.git, "info", "attributes"), "* -text -filter -ident -working-tree-encoding\n");
  await hidden(e, ["symbolic-ref", "HEAD", "refs/heads/main"], { signal });
}

/** Whether this git's update-index keeps what one call saves in one pack (2.37 and later, "git version 2.47.1.windows.1"). */
export function packsInOneCall(version) {
  const m = /\bgit version (\d+)\.(\d+)/.exec(String(version ?? ""));
  return Boolean(m) && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 37));
}
let packsInOneAnswer = null;
const packsInOne = async (signal) => (packsInOneAnswer ??= runProcess({ bin: "git", args: ["--version"], signal, timeoutMs: 30000 }).then((r) => packsInOneCall(r.stdout), () => false));

const nul = (list) => list.map((f) => `${f}\0`).join("");
const split = (out) => String(out).split("\0").filter(Boolean);

/** Saves the files as they are now. Returns the snapshot's tree. A file that can't be read moves to `notSaved`. */
async function snapshot(e, s, signal) {
  const index = "snapshot.index", keep = new Set(s.files);
  const stale = split((await hidden(e, ["ls-files", "-z"], { index, signal })).out).filter((f) => !keep.has(f));
  if (stale.length) await hidden(e, ["update-index", "--force-remove", "-z", "--stdin"], { index, stdin: nul(stale), signal });
  for (let left = 200; ; left--) {
    // core.bigFileThreshold=1, for this command only: git puts what it saves into one pack instead of writing
    // an object file per file. On a Windows PC the first save of 1,200 files went from 8.2 to 0.6 seconds (a
    // prototype of Rowan's); 3,000 had taken 17 (D-265). Never in the history's settings: there it would make
    // `changes --diff` call every file binary. A later save writes only what changed, so one small pack.
    // Only from git 2.37, whose update-index keeps the files of one call in one pack; an older git would write
    // a pack per file, slower to read than what it saves.
    const fast = await packsInOne(signal) ? ["-c", "core.bigFileThreshold=1"] : [];
    try { await hidden(e, [...fast, "update-index", "--add", "--remove", "--replace", "-z", "--stdin"], { index, stdin: nul(s.files), signal }); break; } catch (err) {
      // Open in a program that locks it: left out and named, like any other file that isn't saved.
      const bad = left > 0 ? s.files.find((f) => String(err.stderr ?? "").split("\n").some((l) => /^(?:error|fatal):/.test(l) && (l.includes(`"${f}"`) || l.includes(`'${f}'`) || l.endsWith(` ${f}`)))) : null;
      if (!bad) throw err;
      s.files.splice(s.files.indexOf(bad), 1);
      s.notSaved.push({ path: bad, why: "it can't be read (is it open in a program?)", print: null });
    }
  }
  return (await hidden(e, ["write-tree"], { index, signal })).out.trim();
}

/** Keeps a snapshot from being cleaned up, as a ref of its own. */
const keepTree = async (e, name, tree, signal) => {
  const c = (await hidden(e, ["commit-tree", tree, "-m", `cli-baton: ${name}`], { signal })).out.trim();
  await hidden(e, ["update-ref", `refs/cli-baton/${name}`, c], { signal });
};

const saveMeta = (e, meta) => {
  const tmp = `${e.file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(meta, null, 2));
  // Windows refuses to replace a file another process has open for a moment (the dashboard reading it).
  for (let left = 20; ; left--) { try { renameSync(tmp, e.file); return; } catch (err) { if (!left || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } }
};
const escapeIgnore = (p) => `/${p.replace(/([\\*?[\]!#])/g, "\\$1").replace(/ $/, "\\ ")}`;

/**
 * Starts a job on a folder without git: saves it as it is, and gives the relay a history whose one commit
 * is the folder without what the session edited (`edited`), so that those files show as the session's work.
 */
export async function startJob(root, { edited = [], state = null, limits, signal, now = Date.now } = {}) {
  const e = folderEntry(root), why = refusal(root);
  if (why) throw new GatewayError(`cli-baton can't take over in ${e.root}: ${why}`, { code: "INVALID_REQUEST", hint: "Open the project's own folder in Claude Code or Codex next time, and a relay can finish the work there." });
  const s = await scan(root, { limits: { ...LIMITS, ...limits }, signal });
  await create(e, signal);
  const start = await snapshot(e, s, signal), id = `${now().toString(36)}`;
  await keepTree(e, `${id}/start`, start, signal);
  writeFileSync(join(e.git, "info", "exclude"), [".clibaton/", ...KEY_IGNORES, ...[...PACKAGES].map((d) => `${d}/`), ...s.skipped.map((p) => `${escapeIgnore(p)}/`), ...s.notSaved.map((n) => escapeIgnore(n.path))].join("\n") + "\n");
  copyFileSync(join(e.git, "snapshot.index"), join(e.git, "index"));
  const saved = new Map(s.files.map((f) => [fold(f), f]));
  const theirs = [...new Set(edited.map((f) => saved.get(fold(relative(e.root, realFile(resolve(e.root, f))).replace(/\\/g, "/")))).filter(Boolean))];
  if (theirs.length) await hidden(e, ["update-index", "--force-remove", "-z", "--stdin"], { stdin: nul(theirs), signal });
  const first = (await hidden(e, ["commit-tree", (await hidden(e, ["write-tree"], { signal })).out.trim(), "-m", "The folder before the job"], { signal })).out.trim();
  await hidden(e, ["symbolic-ref", "HEAD", "refs/heads/main"], { signal });
  await hidden(e, ["update-ref", "refs/heads/main", first], { signal });
  mkdirSync(e.state, { recursive: true, mode: 0o700 });
  dropOld(undefined, now(), e.dir);
  const job = { id, at: now(), start, notSaved: s.notSaved, empty: s.empty };
  saveMeta(e, { root: e.root, ...(state ? { state } : {}), running: true, job });
  return job;
}

/** Whether a job on this folder hasn't been closed yet. */
export const jobRunning = (root) => Boolean(readJson(folderEntry(root).file)?.running);

/** Marks a job as going on again (a resumed relay). */
export function reopenJob(root) {
  const e = folderEntry(root), meta = readJson(e.file);
  if (meta?.job) saveMeta(e, { ...meta, running: true, job: { ...meta.job, wentOnAt: Date.now() } });
}

/** Saves the folder as the relay leaves it. Returns whether there was a job. */
export async function endJob(root, { now = Date.now, signal } = {}) {
  const e = folderEntry(root), meta = readJson(e.file);
  if (!meta?.job) return false;
  const s = await scan(root, { signal }), end = await snapshot(e, s, signal);
  await keepTree(e, `${meta.job.id}/end`, end, signal);
  saveMeta(e, { ...meta, running: false, job: { ...meta.job, end, endedAt: now(), undone: false, notCovered: differs(meta.job.notSaved, s.notSaved) } });
  return true;
}

/** What wasn't saved and isn't as it was. Something that can't be fingerprinted counts only when it is new or gone. */
function differs(was, now) {
  const a = new Map(was.map((x) => [x.path, x])), b = new Map(now.map((x) => [x.path, x]));
  return [...new Set([...a.keys(), ...b.keys()])].filter((p) => !a.has(p) || !b.has(p) || (a.get(p).print && b.get(p).print && a.get(p).print !== b.get(p).print)).map((p) => ({ path: p, why: (b.get(p) ?? a.get(p)).why }));
}

async function open(root, signal) {
  const e = folderEntry(root);
  let meta = readJson(e.file);
  if (!meta?.job) throw new GatewayError(`nothing to show or undo in ${e.root}`, { code: "INVALID_REQUEST", hint: "`changes` and `undo` are for work a relay did in a folder without git. In a git repository, the work is on the relay's branch." });
  // Its process ended before it could save the folder: what is there now is where it stopped.
  if (!meta.job.end) { await endJob(root, { signal }); meta = readJson(e.file); }
  return { e, meta, job: meta.job };
}

async function diff(e, a, b, signal) {
  const out = split((await hidden(e, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", a, b], { signal })).out), list = [];
  for (let i = 0; i + 1 < out.length; i += 2) list.push({ status: out[i] === "T" ? "M" : out[i], path: out[i + 1] });
  return list;
}

/** What the last job here changed: { files: [{ status: A|M|D, path }], notCovered: [{ path, why }], undone, at, endedAt }. */
export async function changesOf(root, { signal } = {}) {
  const { e, job } = await open(root, signal);
  const [a, b] = job.undone ? [job.end, job.start] : [job.start, job.end];
  return { root: e.root, files: await diff(e, a, b, signal), notCovered: job.notCovered ?? [], undone: Boolean(job.undone), at: job.at, endedAt: job.endedAt };
}

/** The last job's changes as a diff, for reading. */
export async function diffOf(root, { signal, max = 200000 } = {}) {
  const { e, job } = await open(root, signal), [a, b] = job.undone ? [job.end, job.start] : [job.start, job.end];
  const text = (await hidden(e, ["diff", "--no-color", "--no-ext-diff", a, b], { signal })).out;
  return text.length > max ? `${text.slice(0, max)}\n(cut: the changes are longer than this)` : text;
}

/** What an undo would do now: { changes, edited }, where `edited` are files changed since the job ended. */
export async function undoPlan(root, { signal } = {}) {
  const { e, job } = await open(root, signal), s = await scan(root, { signal }), now = await snapshot(e, s, signal);
  // After going back to a checkpoint (D-270), what is there now is cli-baton's too: from now to the start.
  const back = job.left ? await diff(e, now, job.start, signal) : await diff(e, job.end, job.start, signal);
  const since = await yoursSince(e, job, now, signal), open_ = new Set((await diff(e, now, job.start, signal)).map((x) => x.path));
  const todo = back.filter((c) => open_.has(c.path)); // one already as it was needs nothing
  return { changes: todo, edited: todo.filter((c) => since.has(c.path)).map((c) => c.path), undone: Boolean(job.undone), now };
}

/**
 * Puts the folder back as it was when the job started; after an undo, takes that undo back. A file edited
 * since is kept, unless `replace`. Returns { restored, removed, kept, failed, notCovered, undone }.
 */
export async function undoJob(root, { replace = false, signal } = {}) {
  const { e, meta, job } = await open(root, signal), plan = await undoPlan(root, { signal });
  const kept = replace ? [] : plan.edited, todo = plan.changes.filter((c) => !kept.includes(c.path));
  const n = (job.undos ?? 0) + 1;
  await keepTree(e, `${job.id}/before-undo-${n}`, plan.now, signal);
  // Added files go first: a folder may stand where a file was.
  const removed = todo.filter((c) => c.status === "D").map((c) => c.path), restored = todo.filter((c) => c.status !== "D").map((c) => c.path), failed = [];
  for (const f of removed) { try { rmSync(join(e.root, f), { force: true }); } catch { failed.push(f); } }
  const wasEmpty = new Set(job.empty ?? []);
  for (const d of new Set(removed.map((f) => dirname(f)))) for (let p = d; p !== "." && !wasEmpty.has(p); p = dirname(p)) { try { rmdirSync(join(e.root, p)); } catch { break; } }
  if (restored.length) {
    await hidden(e, ["read-tree", job.start], { index: "undo.index", signal });
    await hidden(e, ["checkout-index", "-f", "-q", "-z", "--stdin"], { index: "undo.index", stdin: nul(restored), signal, ok: true });
  }
  // Said only of what is really back: a file open in a program may refuse.
  const s = await scan(root, { signal }), after = await snapshot(e, s, signal);
  const wrong = new Set((await diff(e, after, job.start, signal)).map((x) => x.path));
  for (const f of [...removed, ...restored]) if (wrong.has(f) && !failed.includes(f)) failed.push(f);
  await keepTree(e, `${job.id}/after-undo-${n}`, after, signal);
  saveMeta(e, { ...meta, job: { ...job, start: plan.now, end: after, undone: !job.undone, undos: n, empty: s.empty, left: undefined, yours: undefined } });
  const good = (list) => list.filter((f) => !failed.includes(f));
  return { restored: good(restored), removed: good(removed), kept, failed, notCovered: job.notCovered ?? [], undone: !job.undone };
}

/**
 * The files that are yours: changed since cli-baton last left the folder (the job's end, or a checkpoint it
 * went back to), and the ones it kept for you then. Those are part of how it left the folder, so without the
 * list the next step back would take them for the relay's and overwrite them.
 */
async function yoursSince(e, job, now, signal) {
  return new Set([...(await diff(e, job.left ?? job.end, now, signal)).map((x) => x.path), ...(job.yours ?? [])]);
}

/**
 * What going back to a checkpoint would do (D-270): the folder as it was after one of the relay's turns
 * (`commit`, from the relay's own record), or before it started (no commit). Returns { changes, edited, now,
 * target }: `changes` as from now to there; `edited` are files changed since the relay ended.
 */
export async function checkpointPlan(root, { commit = null, signal } = {}) {
  const { e, job } = await open(root, signal);
  if (job.undone) throw new GatewayError(`you undid the relay's work in ${basename(e.root)}, so there is no checkpoint to go to`, { code: "INVALID_REQUEST", hint: "`cli-baton undo` brings the work back; then a checkpoint can be chosen." });
  let target = job.start;
  if (commit) {
    const t = await hidden(e, ["rev-parse", "-q", "--verify", `${String(commit).replace(/[^0-9a-f]/gi, "")}^{tree}`], { signal, ok: true });
    if (!t.ok || !t.out.trim()) throw new GatewayError("that checkpoint isn't in the folder's saved history any more", { code: "INVALID_REQUEST", hint: "`cli-baton undo --list` shows the ones there are." });
    target = t.out.trim();
  }
  const s = await scan(root, { signal }), now = await snapshot(e, s, signal);
  const changes = await diff(e, now, target, signal);
  const since = await yoursSince(e, job, now, signal);
  return { changes, edited: changes.filter((c) => since.has(c.path)).map((c) => c.path), now, target, empty: s.empty };
}

/**
 * Puts the folder back as it was at a checkpoint (D-270). A file you changed since the relay ended is kept,
 * unless `replace`. The job's start and end stay as they are, so `undo` still goes all the way back and the
 * relay's last checkpoint brings its work back. Returns { restored, removed, kept, failed }.
 */
export async function undoToCheckpoint(root, { commit = null, replace = false, signal } = {}) {
  const { e, meta, job } = await open(root, signal), plan = await checkpointPlan(root, { commit, signal });
  const kept = replace ? [] : plan.edited, todo = plan.changes.filter((c) => !kept.includes(c.path));
  const n = (job.undos ?? 0) + 1;
  await keepTree(e, `${job.id}/before-undo-${n}`, plan.now, signal);
  // From now to the checkpoint: D is a file the checkpoint didn't have.
  const removed = todo.filter((c) => c.status === "D").map((c) => c.path), restored = todo.filter((c) => c.status !== "D").map((c) => c.path), failed = [];
  for (const f of removed) { try { rmSync(join(e.root, f), { force: true }); } catch { failed.push(f); } }
  const wasEmpty = new Set(job.empty ?? []);
  for (const d of new Set(removed.map((f) => dirname(f)))) for (let p = d; p !== "." && !wasEmpty.has(p); p = dirname(p)) { try { rmdirSync(join(e.root, p)); } catch { break; } }
  if (restored.length) {
    await hidden(e, ["read-tree", plan.target], { index: "undo.index", signal });
    await hidden(e, ["checkout-index", "-f", "-q", "-z", "--stdin"], { index: "undo.index", stdin: nul(restored), signal, ok: true });
  }
  const s = await scan(root, { signal }), after = await snapshot(e, s, signal);
  const wrong = new Set((await diff(e, after, plan.target, signal)).map((x) => x.path));
  for (const f of [...removed, ...restored]) if (wrong.has(f) && !failed.includes(f) && !kept.includes(f)) failed.push(f);
  await keepTree(e, `${job.id}/after-undo-${n}`, after, signal);
  // Where cli-baton left the folder: a change after this is yours, and so is what it just kept.
  saveMeta(e, { ...meta, job: { ...job, undos: n, left: after, yours: replace ? [] : [...new Set([...(job.yours ?? []), ...kept])] } });
  const good = (list) => list.filter((f) => !failed.includes(f));
  return { restored: good(restored), removed: good(removed), kept, failed };
}

/** Deletes histories whose job ended over 30 days ago (or was cut off and never touched again). Returns what went. */
export function dropOld(shared = defaultSharedDir(), now = Date.now(), except = null) {
  const gone = [];
  let names; try { names = readdirSync(foldersDir(shared)); } catch { return gone; }
  for (const n of names) {
    const dir = join(foldersDir(shared), n), meta = readJson(join(dir, "folder.json"));
    if (!meta?.root || !meta.job || dir === except) continue;
    if (now - (meta.job.endedAt ?? meta.job.at) <= KEEP_MS) continue;
    try { rmSync(dir, { recursive: true, force: true }); gone.push(meta.root); } catch { /* next time */ }
  }
  return gone;
}

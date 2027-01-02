// Keep it, and Undo it (D-362): finished work put into the person's own branch from the app, and taken back out
// again. It touches their files, so everything is prepared in git's own storage first and the folder changes in one
// step at the end; whatever of theirs that step would touch is looked at before, and the step is refused, naming the
// file, rather than touch it.
//
//   Keep it   a fast-forward needs nothing prepared. Otherwise git puts the two together in its storage (merge-tree)
//             and one merge commit is made from that (commit-tree), signed when the person's git settings say so.
//             Then a single `merge --ff-only` moves the branch and the files. For work done in place, the branch the
//             person was on is moved to it, then the folder goes back to that branch.
//   Undo it   when nothing came after Keep it and it wasn't pushed, the files move back as a switch of branches
//             would move them (read-tree, which keeps every change of the person's), then the branch. Otherwise git works out in its storage what the branch looks like without the work
//             (merge-tree with the work as the base), one commit is made from that, and the branch moves to it.
//             Nothing is reset over changes, nothing is forced, nothing is sent anywhere.
//
// The person's unsaved changes stay as they are: in files the step doesn't touch they come through byte for byte;
// when the step touches such a file, or adds a file where one of theirs already is (untracked or ignored), it is
// refused and the file is named. A step stopped halfway is finished when git shows it done; otherwise only a file
// whose content is exactly what the step writes is put back, and anything else is the person's and is named.
// Never `merge --abort`, `clean`, or a switch of branches for something this didn't provably do itself.
//
// The project's own git hooks don't run here: the work was already checked by the project's tests and checks, a hook
// that edits files or waits for an answer would leave a half-done step behind a window, and no terminal is there to
// answer one. An editor never opens (GIT_EDITOR, -m).
import { existsSync, mkdtempSync, openSync, closeSync, lstatSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { PICKED_UP } from "./locate.js";
import { runProcess } from "./process.js";
import { agentsWorking } from "./stopped-sessions.js";

let noHooks = null;
const hooksOff = () => (noHooks ??= mkdtempSync(join(tmpdir(), "cli-baton-no-hooks-")));
const QUIET = { GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no", GIT_ASKPASS: "", SSH_ASKPASS: "", GIT_LITERAL_PATHSPECS: "1", LC_ALL: "C" };
const PLAIN = /^(?!-)[\w./+@-]+$/;

/**
 * For the test that tries to make Keep it and Undo it lose something (D-367): called before each git command that
 * changes the folder, its index or a branch, and before a file is removed. A hook that throws stops the step there,
 * as a crash or a power cut would.
 */
let beforeChange = null;
const CHANGES = new Set(["merge", "update-ref", "switch", "read-tree", "restore", "update-index"]);
export function stopsForTests(fn) { beforeChange = fn; }

async function git(cwd, args, env = process.env) {
  if (beforeChange && CHANGES.has(args[0])) await beforeChange({ cwd, args });
  const r = await runProcess({ bin: "git", args: ["-c", `core.hooksPath=${hooksOff()}`, "-c", "core.quotepath=false", ...args], cwd, env: { ...env, ...QUIET }, timeoutMs: 120000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  // Only the end is trimmed: a status line can start with a space that is part of it.
  return { ok: r.code === 0, out: `${r.stdout ?? ""}`.trimEnd(), err: `${r.stderr ?? ""}`.trim() };
}
const sha = async (cwd, ref, env) => { const r = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], env); return r.ok ? r.out.trim() : null; };
const isAncestor = async (cwd, a, b, env) => Boolean(a && b) && (await git(cwd, ["merge-base", "--is-ancestor", a, b], env)).ok;
const inside = (dir, p) => { const r = relative(resolve(dir), resolve(p)); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const names = (list) => `${list.slice(0, 3).join(", ")}${list.length > 3 ? ` and ${many(list.length - 3, "other")}` : ""}`;

/** Which git this computer has, as [major, minor], or null. merge-tree --write-tree needs 2.38, --merge-base 2.40. */
let version = null;
async function gitVersion(dir, env) {
  if (version) return version;
  const m = /(\d+)\.(\d+)/.exec((await git(dir, ["version"], env)).out);
  return (version = m ? [Number(m[1]), Number(m[2])] : null);
}
async function tooOld(dir, env, need) {
  const v = await gitVersion(dir, env), [a, b] = need.split(".").map(Number);
  if (v && (v[0] > a || (v[0] === a && v[1] >= b))) return null;
  return `This needs git ${need} or newer, and this computer has ${v ? `git ${v.join(".")}` : "a git that doesn't say its version"}. Nothing was changed. Install the newer git from git-scm.com, or use "Do it by hand instead".`;
}

/** One Keep it or Undo it at a time in each folder, whichever task it is for. */
const working = new Set();
const lockKey = (dir) => (process.platform === "win32" || process.platform === "darwin" ? resolve(dir).toLowerCase() : resolve(dir));
async function oneAtATime(dir, fn) {
  const key = lockKey(dir);
  if (working.has(key)) return { ok: false, why: "Something is already being kept or taken out in this folder. Try again in a moment." };
  working.add(key);
  try { return await fn(); } finally { working.delete(key); }
}

/** The folder and branches a finished relay's work goes between: { dir, into, branch, inPlace }. */
export function keepPlace(st, projectPath) {
  const inPlace = !st.worktree;
  return { dir: inPlace ? resolve(projectPath) : resolve(st.repo ?? projectPath), into: inPlace ? st.startBranch ?? null : st.into ?? null, branch: st.branch ?? null, inPlace };
}

/** Why nothing should be changed in that folder now, in one sentence with what to do, or null. */
async function busyWhy(dir, { env, running = [], now = Date.now(), ended = null }) {
  if (running.some((r) => r.path && (inside(dir, r.path) || inside(r.path, dir)))) return "A task is still running in this folder. Try again once it has finished.";
  const agents = agentsWorking({ env, now, ended }).filter((a) => a.cwd && (inside(dir, a.cwd) || inside(a.cwd, dir)));
  if (agents.length) return `${PICKED_UP[agents[0].tool]} has been working in ${lockKey(agents[0].cwd) === lockKey(dir) ? "this folder" : agents[0].cwd} in the last two minutes. Try again once it has finished.`;
  for (const [file, what] of [["MERGE_HEAD", "a merge"], ["rebase-merge", "a rebase"], ["rebase-apply", "a rebase"], ["CHERRY_PICK_HEAD", "a cherry-pick"], ["REVERT_HEAD", "a revert"], ["BISECT_LOG", "a bisect"]]) {
    const p = await git(dir, ["rev-parse", "--git-path", file], env);
    if (p.ok && existsSync(resolve(dir, p.out.trim()))) return `Git is in the middle of ${what} in this folder. Finish it or call it off first (your editor's git panel can do that), then try again.`;
  }
  return null;
}

/** What differs between two commits or trees: [{ s: "A"|"M"|"D"|"T", path }], paths from the top of the repository. */
async function changes(dir, from, to, env) {
  const r = await git(dir, ["diff-tree", "-r", "--no-renames", "--no-commit-id", "-z", "--name-status", from, to], env);
  if (!r.ok) return null;
  const parts = r.out.split("\0"), out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) out.push({ s: parts[i][0], path: parts[i + 1] });
  return out;
}

/** The files with changes of the person's that git doesn't have yet (staged or not), from the top of the repository. */
async function unsaved(dir, env) {
  const r = await git(dir, ["status", "--porcelain=v2", "-z", "--untracked-files=no", "--ignore-submodules=all"], env);
  if (!r.ok) return null;
  const parts = r.out.split("\0"), out = new Set();
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i], f = e.split(" ");
    if (e[0] === "1") out.add(f.slice(8).join(" "));
    else if (e[0] === "2") { out.add(f.slice(9).join(" ")); i++; }
    else if (e[0] === "u") out.add(f.slice(10).join(" "));
  }
  return out;
}

/** Whether another program holds the file open, so it can't even be read (Windows). */
function held(file) {
  if (process.platform !== "win32") return false;
  try { closeSync(openSync(file, "r")); return false; } catch (x) { return /^(EBUSY|EPERM|EACCES)$/.test(x?.code ?? ""); }
}
const there = (file) => { try { return lstatSync(file); } catch { return null; } };

/** One name for a file, however it is written, where the system doesn't tell upper and lower case apart. */
const same = (p) => (process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p);
const goesAway = (ch) => new Set(ch.filter((x) => x.s === "D").map((x) => same(x.path)));

/** Whether everything in a folder goes away with the step: nothing of the person's is in it, ignored files included. */
function allGoes(top, dir, goes) {
  try { return readdirSync(join(top, dir), { withFileTypes: true }).every((e) => (e.isDirectory() ? allGoes(top, `${dir}/${e.name}`, goes) : goes.has(same(`${dir}/${e.name}`)))); } catch { return false; }
}

/**
 * Whether the step from `from` to `to` can be taken in this folder without touching anything of the person's:
 * { ok: true, changes } or { ok: false, why }. Anything of theirs it would touch is named.
 */
async function stepCheck(dir, top, from, to, env, what) {
  const ch = await changes(dir, from, to, env);
  if (!ch) return { ok: false, why: "Git couldn't tell which files this changes, so nothing was changed." };
  const mine = await unsaved(dir, env);
  if (!mine) return { ok: false, why: "Git can't read this folder, so nothing was changed." };
  const clash = ch.filter((c) => mine.has(c.path)).map((c) => c.path);
  const busy = clash.filter((p) => held(join(top, p)));
  if (busy.length) return { ok: false, why: `Another program has ${names(busy)} open, so git can't tell whether it changed. Nothing was changed. Close it (an editor, a preview or a running app), then try again.` };
  if (clash.length) return { ok: false, why: `Your own changes to ${names(clash)} aren't in git yet, and ${what} ${clash.length === 1 ? "changes that file" : "changes those files"} too. Nothing was changed, so yours are safe. Finish with ${clash.length === 1 ? "that file" : "them"} in your editor, or use "Do it by hand instead", then try again.` };
  // A file of theirs that git doesn't keep (untracked or ignored) where the step adds one: git would refuse or,
  // for an ignored file, write over it.
  // What the step itself takes away is not in the way: a name that only changes its case, a file that becomes a folder.
  const goes = goesAway(ch);
  const inTheWay = [];
  for (const c of ch.filter((x) => x.s === "A")) {
    const segs = c.path.split("/");
    for (let i = 1; i <= segs.length; i++) {
      const p = segs.slice(0, i).join("/"), s = there(join(top, p));
      if (!s || goes.has(same(p))) break;
      if (i === segs.length && s.isDirectory() && allGoes(top, p, goes)) break; // a folder that becomes a file
      if (i === segs.length || !s.isDirectory()) { inTheWay.push(p); break; }
    }
  }
  if (inTheWay.length) return { ok: false, why: `There is already ${inTheWay.length === 1 ? "a file" : "something"} called ${names([...new Set(inTheWay)])} in this folder that git doesn't keep, and ${what} adds one with the same name. Nothing was changed, so yours is safe. Rename or move yours, then try again.` };
  return { ok: true, changes: ch };
}

/**
 * Puts back what a step that didn't finish wrote: only a file whose content is exactly what the step writes is
 * restored (or removed, when the step added it). Anything else is the person's: left as it is, and returned.
 */
async function putBack(dir, top, from, to, env) {
  const ch = (await changes(dir, from, to, env)) ?? [];
  const left = [];
  const blob = async (rev, path) => { const r = await git(dir, ["rev-parse", "--verify", "--quiet", `${rev}:${path}`], env); return r.ok ? r.out.trim() : null; };
  const goes = goesAway(ch), comes = new Map(ch.filter((x) => x.s === "A").map((x) => [same(x.path), x.path]));
  // Folders the step takes files out of: one still standing where the step puts a file is the folder it was.
  const folders = new Set(ch.filter((x) => x.s === "D").flatMap((x) => x.path.split("/").slice(0, -1).map((_, i, a) => same(a.slice(0, i + 1).join("/")))));
  // What the step wrote goes first, then what it took away comes back: a file that became a folder (or the other way)
  // has its new one taken out before the old one is put back.
  const order = [...ch.slice(0, 5000)].sort((a, b) => (a.s === "D") - (b.s === "D"));
  for (const c of order) {
    if (c.s === "A" && goes.has(same(c.path))) { // only the case of its name changed: the same file, put back under its old name
      await git(top, ["update-index", "--force-remove", "--", c.path], env); // `rm` leaves names outside a sparse checkout
      continue;
    }
    const file = join(top, c.path);
    // A folder where the step took a file away: the folders the step made, left empty above, go first.
    if (c.s === "D" && there(file)?.isDirectory()) await emptyFolders(top, c.path, from, env);
    const s = there(file);
    const now = c.s === "D" ? null : await blob(to, c.path), was = c.s === "A" ? null : await blob(from, c.path);
    // Where only the case of the name changed, the step's new file stands at the old one's place.
    const wrote = c.s === "D" && comes.has(same(c.path)) ? await blob(to, comes.get(same(c.path))) : now;
    let disk = null;
    if (s && s.isFile()) { const h = await git(top, ["hash-object", `--path=${c.path}`, "--", file], env); disk = h.ok ? h.out.trim() : "?"; }
    else if (s?.isDirectory() && was === null && folders.has(same(c.path))) disk = null; // still the folder it was: the step didn't get here
    else if (s) disk = "?";
    // The index's entry for this very path (a folder's name would also match what is inside it).
    const idx = async () => { const e = (await git(top, ["ls-files", "-s", "-z", "--", c.path], env)).out.split("\0").find((l) => l.slice(l.indexOf("\t") + 1) === c.path); return e ? e.split(" ")[1] : null; };
    // A file of the person's where a folder of the step would go back (they wrote it after a stop): never replaced.
    const blocked = c.path.split("/").slice(0, -1).some((_, i, a) => { const p = there(join(top, ...a.slice(0, i + 1))); return p && !p.isDirectory(); });
    if (blocked && disk === null && was) left.push(c.path);
    else if (disk === was) { /* as it was */ }
    else if (disk === now || disk === wrote) {
      // With the index too when it holds the same, so that git doesn't take the file for changed afterwards.
      if (was) { const i = await idx(); await git(top, ["restore", `--source=${from}`, ...(i === was || i === now ? ["--staged"] : []), "--worktree", "--", c.path], env); }
      else {
        if (beforeChange) await beforeChange({ cwd: top, args: ["unlink", c.path] });
        rmSync(file, { force: true });
        await emptyFolders(top, c.path.split("/").slice(0, -1).join("/"), from, env, true);
      }
    } else left.push(c.path);
    // The index too, where it holds what the step wrote (also a file the step took out of it).
    if ((await idx()) === now && now !== was) await git(top, ["restore", `--source=${from}`, "--staged", "--", c.path], env);
  }
  return left;
}

/**
 * Takes out folders the step made that are empty now: `rel` and what is below it, or, with `up`, `rel` and the
 * folders above it. Never a folder git had before the step, and never one with anything in it.
 */
async function emptyFolders(top, rel, from, env, up = false) {
  const had = async (p) => (await git(top, ["cat-file", "-t", `${from}:${p}`], env)).out.trim() === "tree";
  const down = (p) => { for (const e of (() => { try { return readdirSync(join(top, p), { withFileTypes: true }); } catch { return []; } })()) if (e.isDirectory()) down(`${p}/${e.name}`); try { rmdirSync(join(top, p)); } catch { /* not empty: it holds something */ } };
  if (!rel) return;
  if (!up) { down(rel); return; }
  for (let p = rel; p; p = p.split("/").slice(0, -1).join("/")) {
    if (await had(p)) return;
    try { rmdirSync(join(top, p)); } catch { return; }
  }
}

const identity = async (dir, env) => ((await git(dir, ["config", "user.email"], env)).out && (await git(dir, ["config", "user.name"], env)).out ? [] : ["-c", "user.name=cli-baton", "-c", "user.email=cli-baton@localhost"]);
async function commitTree(dir, tree, parents, message, env) {
  const sign = (await git(dir, ["config", "--bool", "commit.gpgsign"], env)).out.trim() === "true" ? ["-S"] : [];
  const r = await git(dir, [...(await identity(dir, env)), "commit-tree", ...parents.flatMap((p) => ["-p", p]), ...sign, "-m", message, tree], env);
  return r.ok ? { ok: true, commit: r.out.trim() } : { ok: false, why: `Git couldn't make the commit: ${firstLine(r.err)}. Nothing was changed.` };
}

/**
 * What Keep it would do now, without changing anything: { ok: true, how: "fast-forward"|"merge", ... } or
 * { ok: false, why }. `tip` is the commit the page showed: work that changed since isn't kept unseen.
 */
export async function keepCheck(st, projectPath, { env = process.env, running = [], tip = null, now = Date.now() } = {}) {
  const { dir, into, branch, inPlace } = keepPlace(st, projectPath);
  if (st.status !== "done") return { ok: false, why: "Only finished work can be kept." };
  // Kept before and then corrected: the new part can be kept too. Work that is all in is said so below.
  if (!into || !branch || !PLAIN.test(into) || !PLAIN.test(branch)) return { ok: false, why: "cli-baton doesn't know which branch this work is for, so it can't put it in for you." };
  const busy = await busyWhy(dir, { env, running, now, ended: st.endedAt });
  if (busy) return { ok: false, why: busy };
  const cur = (await git(dir, ["branch", "--show-current"], env)).out.trim();
  if (inPlace ? cur !== branch && cur !== into : cur !== into) return { ok: false, why: `This folder is on the branch ${cur || "(none: a detached checkout)"}, and the work is for ${into}. Go back to ${into} first, then try again.` };
  const [tipNow, intoNow, head] = [await sha(dir, branch, env), await sha(dir, into, env), await sha(dir, "HEAD", env)];
  if (!tipNow || !intoNow) return { ok: false, why: `The branch ${!tipNow ? branch : into} isn't in this folder's git any more, so there is nothing to put it into.` };
  if (tip && tip !== tipNow) return { ok: false, why: "The work changed since this was shown. Look at it again, then keep it." };
  if (await isAncestor(dir, tipNow, intoNow, env)) return { ok: false, why: `This work is already in ${into}.` };
  const ff = await isAncestor(dir, intoNow, tipNow, env);
  let tree = null;
  if (!ff) {
    const old = await tooOld(dir, env, "2.38");
    if (old) return { ok: false, why: old };
    const t = await git(dir, ["merge-tree", "--write-tree", "--name-only", "--no-messages", intoNow, tipNow], env);
    const lines = t.out.split("\n").filter(Boolean);
    if (!t.ok) {
      const files = lines.slice(1);
      if (files.length) return { ok: false, why: `${into} changed since the work started, and ${many(files.length, "file")} changed in both (${files.slice(0, 3).join(", ")}${files.length > 3 ? " …" : ""}). Putting them together needs a person: "Do it by hand instead" shows how.` };
      return { ok: false, why: "Git couldn't tell whether this work fits with your branch, so nothing was changed." };
    }
    tree = lines[0].trim();
  }
  const top = (await git(dir, ["rev-parse", "--show-toplevel"], env)).out.trim() || dir;
  const step = await stepCheck(dir, top, head, ff ? tipNow : tree, env, "the work");
  if (!step.ok) return step;
  return { ok: true, dir, top, into, branch, inPlace, from: cur, tip: tipNow, before: intoNow, head, tree, how: ff ? "fast-forward" : "merge" };
}

/**
 * Keep it: puts the finished work into the branch it was for. `save(st)` writes the relay's record (before the step,
 * so a stop halfway can be finished or put back). Returns { ok, text } or { ok: false, why }.
 */
export async function keepWork(st, projectPath, { save, env = process.env, running = [], tip = null, now = Date.now } = {}) {
  return oneAtATime(keepPlace(st, projectPath).dir, async () => {
    const c = await keepCheck(st, projectPath, { env, running, tip, now: now() });
    if (!c.ok) return c;
    let commit = c.tip;
    if (c.how === "merge") {
      const m = await commitTree(c.dir, c.tree, [c.before, c.tip], `Keep the work: ${oneLine(st.goal ?? c.branch)}`, env);
      if (!m.ok) return m;
      commit = m.commit;
    }
    const journal = { at: now(), dir: c.dir, into: c.into, branch: c.branch, from: c.from, tip: c.tip, before: c.before, head: c.head, commit, how: c.how };
    save({ ...st, keeping: journal });
    const kept = (extra = {}) => save({ ...st, keeping: undefined, stopped: undefined, kept: { at: now(), into: c.into, before: c.before, after: commit, tip: c.tip, how: c.how, ...extra } });
    if (c.from === c.into) {
      const m = await git(c.dir, ["merge", "--ff-only", "--no-edit", commit], env);
      if ((await sha(c.dir, c.into, env)) === commit) { kept(); return { ok: true, text: `The work is in ${c.into}.` }; }
      const left = await putBack(c.dir, c.top, c.head, commit, env);
      save({ ...st, keeping: undefined, ...(left.length ? { stopped: { at: now(), what: "keep", left } } : {}) });
      const why = heldWords(m.err) ?? `Git couldn't put the work in: ${firstLine(m.err)}.`;
      return { ok: false, why: left.length ? `${why} ${leftWords(left)}` : `${why} Nothing was changed.` };
    }
    // Work done in place: the branch the person was on moves to the work (one step, only if it is still where it
    // was), then the folder goes back to that branch.
    const u = await git(c.dir, ["update-ref", "-m", "cli-baton: keep it", `refs/heads/${c.into}`, commit, c.before], env);
    if (!u.ok) { save({ ...st, keeping: undefined }); return { ok: false, why: `Git couldn't put the work in: ${firstLine(u.err)}. Nothing was changed.` }; }
    const sw = await git(c.dir, ["switch", "--no-guess", c.into], env);
    if (sw.ok) { kept(); return { ok: true, text: `The work is in ${c.into}, and the folder is back on ${c.into}.` }; }
    const left = await putBack(c.dir, c.top, c.head, commit, env);
    kept();
    return { ok: true, text: `The work is in ${c.into}. The folder is still on ${c.branch}, because git couldn't go back to ${c.into}: ${heldWords(sw.err) ?? firstLine(sw.err)}.${left.length ? ` ${leftWords(left)}` : ""}` };
  });
}

/**
 * What Undo it would do now: { ok: true, how: "move back"|"take out", text } or { ok: false, why }. Moving back is
 * offered only when nothing came after Keep it and it wasn't pushed; otherwise one commit takes the work back out.
 */
export async function undoCheck(st, projectPath, { env = process.env, running = [], now = Date.now() } = {}) {
  const k = st.kept;
  if (!k) return { ok: false, why: "This work wasn't put in from here, so there is nothing to take back out." };
  const dir = keepPlace(st, projectPath).dir;
  const busy = await busyWhy(dir, { env, running, now, ended: st.endedAt });
  if (busy) return { ok: false, why: busy };
  const cur = (await git(dir, ["branch", "--show-current"], env)).out.trim(), onInto = cur === k.into;
  const head = await sha(dir, k.into, env);
  if (!head || !k.after || !(await isAncestor(dir, k.after, head, env))) return { ok: false, gone: true, why: `The work isn't in ${k.into} as it was put in any more, so there is nothing to take out.` };
  // Sent somewhere as part of a branch other than the relay's own: moving back would change history someone has.
  const pushed = (await git(dir, ["branch", "-r", "--contains", k.after], env)).out.split("\n").map((s) => s.trim().replace(/^\S+ -> /, "")).filter((r) => r && !r.endsWith(`/${st.branch}`) && !/\/baton\//.test(r) && !/\/HEAD$/.test(r));
  let how = "move back", target = k.before, text = `${k.into} goes back to how it was before.`;
  if (head !== k.after || pushed.length) {
    const old = await tooOld(dir, env, "2.40");
    if (old) return { ok: false, why: old };
    const t = await git(dir, ["merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${k.after}`, head, k.before], env);
    const lines = t.out.split("\n").filter(Boolean);
    if (!t.ok) return { ok: false, why: lines.length > 1 ? `What came after it changed the same lines (${names(lines.slice(1))}), so taking it out needs a person. Nothing was changed.` : "Git couldn't work out how to take it out, so nothing was changed." };
    const later = head === k.after ? 0 : Number((await git(dir, ["rev-list", "--count", `${k.after}..${head}`], env)).out) || 0;
    const reason = pushed.length ? `it was already sent to ${pushed[0].split("/")[0]}` : `${many(later, "commit")} came after it`;
    how = "take out"; target = lines[0].trim();
    text = `Because ${reason}, Undo adds one commit that takes the work back out, and keeps everything else.`;
  }
  // A hand-over in place: the stopped session's unsaved work is the first commit of the relay's branch, so it goes
  // out with the rest. It isn't lost: the relay's branch keeps it.
  const left = st.pickedUp?.left?.commit;
  if (left && (await isAncestor(dir, left, k.after, env)) && !(await isAncestor(dir, left, k.before, env))) text += ` This also takes out your own unsaved changes from before the hand-over; they are still in ${st.branch}.`;
  const top = (await git(dir, ["rev-parse", "--show-toplevel"], env)).out.trim() || dir;
  if (onInto) {
    const step = await stepCheck(dir, top, head, target, env, "taking it out");
    if (!step.ok) return step;
  }
  return { ok: true, dir, top, how, target, head, onInto, text };
}

/** Undo it. Returns { ok, text } or { ok: false, why }. */
export async function undoKeep(st, projectPath, { save, env = process.env, running = [], now = Date.now } = {}) {
  return oneAtATime(keepPlace(st, projectPath).dir, async () => {
    const c = await undoCheck(st, projectPath, { env, running, now: now() });
    if (!c.ok) { if (c.gone) save({ ...st, kept: undefined }); return c; }
    const k = st.kept;
    let commit = k.before;
    if (c.how === "take out") {
      const m = await commitTree(c.dir, c.target, [c.head], `Undo: ${oneLine(st.goal ?? st.branch)}`, env);
      if (!m.ok) return m;
      commit = m.commit;
    }
    save({ ...st, undoing: { at: now(), how: c.how, head: c.head, commit, onInto: c.onInto } });
    const done = () => save({ ...st, undoing: undefined, kept: undefined, stopped: undefined, undone: { at: now(), how: c.how } });
    const said = c.how === "move back" ? `The work is out of ${k.into}, which is as it was before.` : `The work is out of ${k.into}; what came after it stays.`;
    if (!c.onInto) {
      // The folder is on another branch: only the branch moves, and no file in the folder changes.
      const u = await git(c.dir, ["update-ref", "-m", "cli-baton: undo it", `refs/heads/${k.into}`, commit, c.head], env);
      if (!u.ok) { save({ ...st, undoing: undefined }); return { ok: false, why: `Git couldn't take it out: ${firstLine(u.err)}. Nothing was changed.` }; }
      done(); return { ok: true, text: said };
    }
    // Moving back: the files first (a two-tree read-tree, which keeps what the person staged in other files, as a
    // switch of branches does), then the branch. Taking out: one fast-forward to the commit that takes it out.
    let r;
    if (c.how === "move back") {
      r = await git(c.dir, ["read-tree", "-m", "-u", c.head, commit], env);
      if (r.ok) r = await git(c.dir, ["update-ref", "-m", "cli-baton: undo it", `refs/heads/${k.into}`, commit, c.head], env);
    } else r = await git(c.dir, ["merge", "--ff-only", "--no-edit", commit], env);
    if ((await sha(c.dir, k.into, env)) === commit) { done(); return { ok: true, text: said }; }
    const left = await putBack(c.dir, c.top, c.head, commit, env);
    save({ ...st, undoing: undefined, ...(left.length ? { stopped: { at: now(), what: "undo", left } } : {}) });
    const why = heldWords(r.err) ?? `Git couldn't take it out: ${firstLine(r.err)}.`;
    return { ok: false, why: left.length ? `${why} ${leftWords(left)}` : `${why} Nothing was changed.` };
  });
}

/**
 * A Keep it or Undo it that stopped halfway (the app or the computer stopped): finished when git shows it done, else
 * put back, file by file, as putBack says. Returns "finished", "put back", or null when nothing was waiting.
 */
export async function finishHalfway(st, projectPath, { save, env = process.env, now = Date.now } = {}) {
  if (st.keeping) {
    const k = st.keeping;
    if (!k.commit || !k.head) { save({ ...st, keeping: undefined }); return "put back"; } // nothing of a step is written down
    const top = (await git(k.dir, ["rev-parse", "--show-toplevel"], env)).out.trim() || k.dir;
    const cur = (await git(k.dir, ["branch", "--show-current"], env)).out.trim(), head = await sha(k.dir, "HEAD", env);
    const intoNow = await sha(k.dir, k.into, env);
    const stillThere = cur === k.from && head === k.head; // the folder is as the step left it, not moved on since
    if (intoNow && (intoNow === k.commit || (await isAncestor(k.dir, k.commit, intoNow, env)))) {
      // In git. For work done in place, a stop while going back to the branch may have written some files.
      const left = k.from !== k.into && stillThere ? await putBack(k.dir, top, k.head, k.commit, env) : [];
      save({ ...st, keeping: undefined, stopped: left.length ? { at: now(), what: "keep", left } : undefined, kept: { at: k.at, into: k.into, before: k.before, after: k.commit, tip: k.tip, how: k.how } });
      return "finished";
    }
    const left = stillThere ? await putBack(k.dir, top, k.head, k.commit, env) : [];
    save({ ...st, keeping: undefined, stopped: left.length ? { at: now(), what: "keep", left } : undefined });
    return "put back";
  }
  if (st.undoing && st.kept) {
    const k = st.kept, u = st.undoing, dir = keepPlace(st, projectPath).dir;
    const intoNow = await sha(dir, k.into, env);
    if (intoNow && u.commit && (intoNow === u.commit || (u.how === "take out" && (await isAncestor(dir, u.commit, intoNow, env))))) {
      save({ ...st, undoing: undefined, kept: undefined, stopped: undefined, undone: { at: u.at, how: u.how } });
      return "finished";
    }
    const top = (await git(dir, ["rev-parse", "--show-toplevel"], env)).out.trim() || dir;
    const cur = (await git(dir, ["branch", "--show-current"], env)).out.trim(), head = await sha(dir, "HEAD", env);
    const left = u.onInto && u.commit && cur === k.into && head === u.head ? await putBack(dir, top, u.head, u.commit, env) : [];
    save({ ...st, undoing: undefined, stopped: left.length ? { at: now(), what: "undo", left } : undefined });
    return "put back";
  }
  return null;
}

const leftWords = (left) => `${names(left)} ${left.length === 1 ? "was" : "were"} changed since, so ${left.length === 1 ? "it was" : "they were"} left as ${left.length === 1 ? "it is" : "they are"}. Look at ${left.length === 1 ? "it" : "them"} before you try again.`;
const firstLine = (s) => String(s ?? "").split("\n").find((l) => l.trim())?.replace(/^(fatal|error): /, "").trim() || "it gave no reason";
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 72);
/** A file another program holds open (Windows), from git's own words: said plainly, with what to do. */
function heldWords(err) {
  const m = /(?:unable to unlink|unable to create file|cannot (?:unlink|open)|Permission denied|Invalid argument|Device or resource busy)[^']*'([^']+)'/i.exec(String(err));
  return m ? `Another program has ${m[1]} open, so git couldn't change it. Close it (an editor, a preview or a running app), then try again.` : null;
}

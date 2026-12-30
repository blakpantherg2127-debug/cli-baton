// Keep it, and Undo it (D-362): finished work put into the person's own branch from the app, and taken back out
// again. It touches their files, so it looks first and changes nothing when it can't be done cleanly; each step is
// written down before it is taken, so a stop halfway (a crash, the power) is finished or put back at the next look.
//
//   Keep it   the checkout is on the branch the work was for (or, for work done in place, on the relay's branch, as
//             the relay left it), with nothing unsaved. The relay's branch goes in by fast-forward when it can, else
//             by one merge commit that git makes without an editor. The relay's branch itself stays.
//   Undo it  takes exactly that back out. When nothing came after it and it wasn't pushed, the branch moves back to
//             where it was; otherwise one new commit takes the work out and leaves what came after. Nothing is
//             reset over changes, nothing is forced, nothing is sent anywhere.
//
// The project's own git hooks don't run here: the work was already checked by the project's tests and checks, a hook
// that edits files or waits for an answer would leave a half-done merge behind a window, and no terminal is there to
// answer one. An editor never opens (GIT_EDITOR, --no-edit). Commits are signed as the person's git settings say.
import { existsSync, mkdtempSync, openSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { runProcess } from "./process.js";
import { agentsWorking } from "./stopped-sessions.js";

let noHooks = null;
const hooksOff = () => (noHooks ??= mkdtempSync(join(tmpdir(), "cli-baton-no-hooks-")));
const QUIET = { GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no", GIT_ASKPASS: "", SSH_ASKPASS: "", LC_ALL: "C" };
const PLAIN = /^(?!-)[\w./+@-]+$/;

async function git(cwd, args, env = process.env) {
  const r = await runProcess({ bin: "git", args: ["-c", `core.hooksPath=${hooksOff()}`, "-c", "core.quotepath=false", ...args], cwd, env: { ...env, ...QUIET }, timeoutMs: 120000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  return { ok: r.code === 0, out: `${r.stdout ?? ""}`.trim(), err: `${r.stderr ?? ""}`.trim() };
}
const sha = async (cwd, ref, env) => { const r = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], env); return r.ok ? r.out : null; };
const isAncestor = async (cwd, a, b, env) => (await git(cwd, ["merge-base", "--is-ancestor", a, b], env)).ok;
const inside = (dir, p) => { const r = relative(resolve(dir), resolve(p)); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The folder and branches a finished relay's work goes between: { dir, into, branch, inPlace }. */
export function keepPlace(st, projectPath) {
  const inPlace = !st.worktree;
  return { dir: inPlace ? resolve(projectPath) : resolve(st.repo ?? projectPath), into: inPlace ? st.startBranch ?? null : st.into ?? null, branch: st.branch ?? null, inPlace };
}

/** Why nothing should be changed in that folder now, in one sentence with what to do, or null. */
async function busyWhy(dir, { env, running = [], now = Date.now() }) {
  if (running.some((r) => r.path && (inside(dir, r.path) || inside(r.path, dir)))) return "A task is still running in this folder. Try again once it has finished.";
  const working = agentsWorking({ env, now }).filter((a) => a.cwd && (inside(dir, a.cwd) || inside(a.cwd, dir)));
  if (working.length) return `${working[0].tool === "codex" ? "Codex" : "Claude Code"} has been working in this folder in the last two minutes. Try again once it has finished.`;
  for (const [file, what] of [["MERGE_HEAD", "a merge"], ["rebase-merge", "a rebase"], ["rebase-apply", "a rebase"], ["CHERRY_PICK_HEAD", "a cherry-pick"], ["REVERT_HEAD", "a revert"], ["BISECT_LOG", "a bisect"]]) {
    const p = await git(dir, ["rev-parse", "--git-path", file], env);
    if (p.ok && existsSync(resolve(dir, p.out))) return `Git is in the middle of ${what} in this folder. Finish it or call it off first (your editor's git panel can do that), then try again.`;
  }
  const dirty = await git(dir, ["status", "--porcelain", "--untracked-files=no", "--", ".", ":(exclude).clibaton"], env);
  if (!dirty.ok) return `Git can't read this folder: ${dirty.err.split("\n")[0].replace(/^fatal: /, "")}.`;
  const files = dirty.out ? dirty.out.split("\n").length : 0;
  const held = files ? await heldFile(dir, env) : null;
  if (held) return `Another program has ${held} open, so git can't tell whether it changed. Close it (an editor, a preview or a running app), then try again.`;
  if (files) return `${many(files, "file")} in this folder ${files === 1 ? "has" : "have"} changes not saved in git. Commit them or put them aside first, so nothing of yours gets mixed in, then try again.`;
  return null;
}

/**
 * What Keep it would do now, without changing anything: { ok: true, how: "fast-forward"|"merge", ... } or
 * { ok: false, why }. `tip` is the commit the page showed: work that changed since isn't kept unseen.
 */
export async function keepCheck(st, projectPath, { env = process.env, running = [], tip = null, now = Date.now() } = {}) {
  const { dir, into, branch, inPlace } = keepPlace(st, projectPath);
  if (st.status !== "done") return { ok: false, why: "Only finished work can be kept." };
  if (st.kept) return { ok: false, why: "This work is already in your branch." };
  if (!into || !branch || !PLAIN.test(into) || !PLAIN.test(branch)) return { ok: false, why: "cli-baton doesn't know which branch this work is for, so it can't put it in for you." };
  const busy = await busyWhy(dir, { env, running, now });
  if (busy) return { ok: false, why: busy };
  const cur = (await git(dir, ["branch", "--show-current"], env)).out;
  if (inPlace ? cur !== branch && cur !== into : cur !== into) return { ok: false, why: `This folder is on the branch ${cur || "(none: a detached checkout)"}, and the work is for ${into}. Go back to ${into} first, then try again.` };
  const [tipNow, intoNow] = [await sha(dir, branch, env), await sha(dir, into, env)];
  if (!tipNow || !intoNow) return { ok: false, why: `The branch ${!tipNow ? branch : into} isn't in this folder's git any more, so there is nothing to put it into.` };
  if (tip && tip !== tipNow) return { ok: false, why: "The work changed since this was shown. Look at it again, then keep it." };
  if (await isAncestor(dir, tipNow, intoNow, env)) return { ok: false, why: `This work is already in ${into}.` };
  const ff = await isAncestor(dir, intoNow, tipNow, env);
  if (!ff) {
    const t = await git(dir, ["merge-tree", "--write-tree", "--name-only", "--no-messages", intoNow, tipNow], env);
    if (!t.ok) {
      const files = t.out.split("\n").slice(1).filter(Boolean);
      if (t.out && files.length) return { ok: false, why: `${into} changed since the work started, and ${many(files.length, "file")} changed in both (${files.slice(0, 3).join(", ")}${files.length > 3 ? " …" : ""}). Putting them together needs a person: the commands below do it by hand.` };
      return { ok: false, why: "Git couldn't tell whether this work fits with your branch (it needs git 2.38 or newer), so nothing was changed." };
    }
  }
  return { ok: true, dir, into, branch, inPlace, from: cur, tip: tipNow, before: intoNow, how: ff ? "fast-forward" : "merge" };
}

/** The files a step may have changed: everything that differs between the two commits. */
async function touched(dir, a, b, env) {
  const r = await git(dir, ["diff", "--name-only", "--no-renames", a, b], env);
  return r.ok && r.out ? r.out.split("\n") : [];
}

/** Puts the files a failed step changed back as they are in HEAD, and nothing else. True when the folder is clean again. */
async function putBack(dir, files, env) {
  if (existsSync(resolve(dir, (await git(dir, ["rev-parse", "--git-path", "MERGE_HEAD"], env)).out || "-"))) await git(dir, ["merge", "--abort"], env);
  for (const f of ["REVERT_HEAD", "CHERRY_PICK_HEAD"]) if (existsSync(resolve(dir, (await git(dir, ["rev-parse", "--git-path", f], env)).out || "-"))) await git(dir, [f === "REVERT_HEAD" ? "revert" : "cherry-pick", "--abort"], env);
  const dirty = await git(dir, ["status", "--porcelain", "--untracked-files=all", "-z", "--", ".", ":(exclude).clibaton"], env);
  const ours = new Set(files);
  const left = dirty.out ? dirty.out.split("\0").filter(Boolean).map((l) => ({ code: l.slice(0, 2), path: l.slice(3) })) : [];
  const back = left.filter((x) => ours.has(x.path));
  for (let i = 0; i < back.length; i += 100) {
    const part = back.slice(i, i + 100);
    const tracked = part.filter((x) => x.code !== "??").map((x) => x.path), added = part.filter((x) => x.code === "??").map((x) => x.path);
    if (tracked.length) await git(dir, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...tracked], env);
    if (added.length) await git(dir, ["clean", "-f", "-q", "--", ...added], env);
  }
  return !(await git(dir, ["status", "--porcelain", "--untracked-files=no", "--", ".", ":(exclude).clibaton"], env)).out;
}

const identity = async (dir, env) => ((await git(dir, ["config", "user.email"], env)).out && (await git(dir, ["config", "user.name"], env)).out ? [] : ["-c", "user.name=cli-baton", "-c", "user.email=cli-baton@localhost"]);

/**
 * Keep it: puts the finished work into the branch it was for. `save(st)` writes the relay's record (before each
 * step, so a stop halfway can be finished or put back). Returns { ok, text } or { ok: false, why }.
 */
export async function keepWork(st, projectPath, { save, env = process.env, running = [], tip = null, now = Date.now } = {}) {
  const c = await keepCheck(st, projectPath, { env, running, tip, now: now() });
  if (!c.ok) return c;
  const files = await touched(c.dir, c.before, c.tip, env);
  save({ ...st, keeping: { at: now(), dir: c.dir, into: c.into, branch: c.branch, from: c.from, tip: c.tip, before: c.before, how: c.how } });
  const fail = async (why) => {
    const clean = await putBack(c.dir, files, env);
    if (c.inPlace && c.from !== c.into && (await git(c.dir, ["branch", "--show-current"], env)).out !== c.from) await git(c.dir, ["switch", c.from], env);
    const same = (await sha(c.dir, c.into, env)) === c.before && clean;
    if (same) save({ ...st, keeping: undefined });
    return { ok: false, why: same ? `${why} Nothing was changed.` : `${why} Some files couldn't be put back yet; cli-baton tries again the next time it looks.` };
  };
  if (c.inPlace && c.from !== c.into) {
    const sw = await git(c.dir, ["switch", c.into], env);
    if (!sw.ok) return fail(`Git couldn't go back to ${c.into}: ${firstLine(sw.err)}.`);
  }
  const m = c.how === "fast-forward"
    ? await git(c.dir, ["merge", "--ff-only", "--no-edit", c.tip], env)
    : await git(c.dir, [...(await identity(c.dir, env)), "merge", "--no-ff", "--no-edit", "-m", `Keep the work: ${oneLine(st.goal ?? c.branch)}`, c.tip], env);
  if (!m.ok) return fail(heldWords(m.err) ?? `Git couldn't put the work in: ${firstLine(m.err)}.`);
  const after = await sha(c.dir, c.into, env);
  save({ ...st, keeping: undefined, kept: { at: now(), into: c.into, before: c.before, after, tip: c.tip, how: c.how } });
  return { ok: true, text: `The work is in ${c.into}${c.inPlace && c.from !== c.into ? `, and the folder is back on ${c.into}` : ""}.` };
}

/**
 * What Undo it would do now: { ok: true, how: "move back"|"take out", text } or { ok: false, why }. Moving back is
 * offered only when nothing came after Keep it and it wasn't pushed; otherwise one commit takes the work back out.
 */
export async function undoCheck(st, projectPath, { env = process.env, running = [], now = Date.now() } = {}) {
  const k = st.kept;
  if (!k) return { ok: false, why: "This work wasn't put in from here, so there is nothing to take back out." };
  const dir = keepPlace(st, projectPath).dir;
  const busy = await busyWhy(dir, { env, running, now });
  if (busy) return { ok: false, why: busy };
  const cur = (await git(dir, ["branch", "--show-current"], env)).out;
  if (cur !== k.into) return { ok: false, why: `This folder is on the branch ${cur || "(none: a detached checkout)"}, and the work went into ${k.into}. Go back to ${k.into} first, then try again.` };
  const head = await sha(dir, "HEAD", env);
  if (!head || !k.after || !(await isAncestor(dir, k.after, head, env))) return { ok: false, gone: true, why: `The work isn't in ${k.into} as it was put in any more, so there is nothing to take out.` };
  // Sent somewhere as part of a branch other than the relay's own: moving back would change history someone has.
  const pushed = (await git(dir, ["branch", "-r", "--contains", k.after], env)).out.split("\n").map((s) => s.trim().replace(/^\S+ -> /, "")).filter((r) => r && !r.endsWith(`/${st.branch}`) && !/\/baton\//.test(r) && !/\/HEAD$/.test(r));
  if (head === k.after && !pushed.length) return { ok: true, dir, how: "move back", text: `${k.into} goes back to how it was before.` };
  const later = head === k.after ? 0 : Number((await git(dir, ["rev-list", "--count", `${k.after}..${head}`], env)).out) || 0;
  const reason = pushed.length ? `it was already sent to ${pushed[0].split("/")[0]}` : `${many(later, "commit")} came after it`;
  return { ok: true, dir, how: "take out", text: `Because ${reason}, Undo adds one commit that takes the work back out, and keeps everything else.` };
}

/** Undo it. Returns { ok, text } or { ok: false, why }. */
export async function undoKeep(st, projectPath, { save, env = process.env, running = [], now = Date.now } = {}) {
  const c = await undoCheck(st, projectPath, { env, running, now: now() });
  if (!c.ok) { if (c.gone) save({ ...st, kept: undefined }); return c; }
  const k = st.kept, head = await sha(c.dir, "HEAD", env);
  const files = await touched(c.dir, k.before, head, env);
  save({ ...st, undoing: { at: now(), how: c.how, head } });
  const fail = async (why) => {
    const clean = await putBack(c.dir, files, env);
    const same = clean && (await sha(c.dir, "HEAD", env)) === head;
    if (same) save({ ...st, undoing: undefined });
    return { ok: false, why: same ? `${why} Nothing was changed.` : `${why} Some files couldn't be put back yet; cli-baton tries again the next time it looks.` };
  };
  if (c.how === "move back") {
    const r = await git(c.dir, ["reset", "--keep", k.before], env);
    if (!r.ok) return fail(heldWords(r.err) ?? `Git couldn't move ${k.into} back: ${firstLine(r.err)}.`);
  } else {
    const r = k.how === "merge"
      ? await git(c.dir, [...(await identity(c.dir, env)), "revert", "--no-edit", "-m", "1", k.after], env)
      : await git(c.dir, ["revert", "--no-edit", "--no-commit", `${k.before}..${k.after}`], env);
    if (!r.ok) return fail(/conflict/i.test(r.err + r.out) ? "What came after it changed the same lines, so taking it out needs a person." : heldWords(r.err) ?? `Git couldn't take it out: ${firstLine(r.err)}.`);
    if (k.how !== "merge") {
      const cm = await git(c.dir, [...(await identity(c.dir, env)), "commit", "--no-edit", "-m", `Undo: ${oneLine(st.goal ?? st.branch)}`], env);
      if (!cm.ok) return fail(`Git couldn't make the commit that takes it out: ${firstLine(cm.err)}.`);
    }
  }
  save({ ...st, undoing: undefined, kept: undefined, undone: { at: now(), how: c.how } });
  return { ok: true, text: c.how === "move back" ? `The work is out of ${k.into}, which is as it was before.` : `The work is out of ${k.into}; what came after it stays.` };
}

/**
 * A Keep it or Undo it that stopped halfway (the app or the computer stopped): finished when git shows it done, else
 * put back. Changes only the files that step changes. Returns what happened, or null when nothing was waiting.
 */
export async function finishHalfway(st, projectPath, { save, env = process.env } = {}) {
  if (st.keeping) {
    const k = st.keeping, intoNow = await sha(k.dir, k.into, env);
    if (intoNow && intoNow !== k.before && (await isAncestor(k.dir, k.tip, intoNow, env)) && !(await git(k.dir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"], env)).ok) {
      save({ ...st, keeping: undefined, kept: { at: k.at, into: k.into, before: k.before, after: intoNow, tip: k.tip, how: k.how } });
      return "finished";
    }
    const clean = await putBack(k.dir, await touched(k.dir, k.before, k.tip, env), env);
    if ((await git(k.dir, ["branch", "--show-current"], env)).out !== k.from && k.from) await git(k.dir, ["switch", k.from], env);
    if (clean && (await sha(k.dir, k.into, env)) === k.before) { save({ ...st, keeping: undefined }); return "put back"; }
    return null;
  }
  if (st.undoing && st.kept) {
    const k = st.kept, u = st.undoing, dir = keepPlace(st, projectPath).dir, head = await sha(dir, "HEAD", env);
    const done = u.how === "move back" ? head === k.before : head !== u.head && !(await git(dir, ["rev-parse", "-q", "--verify", "REVERT_HEAD"], env)).ok && (await isAncestor(dir, u.head, head, env));
    if (done) { save({ ...st, undoing: undefined, kept: undefined, undone: { at: u.at, how: u.how } }); return "finished"; }
    const clean = await putBack(dir, await touched(dir, k.before, u.head, env), env);
    if (clean && head === u.head) { save({ ...st, undoing: undefined }); return "put back"; }
  }
  return null;
}

const firstLine = (s) => String(s ?? "").split("\n").find((l) => l.trim())?.replace(/^(fatal|error): /, "").trim() || "it gave no reason";
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 72);
/** A file another program holds open (Windows): said plainly, with what to do. */
/**
 * On Windows a file another program holds open can't be read, so git lists it as changed: which one, if any, so the
 * person is told what to close rather than to commit work they never changed.
 */
async function heldFile(dir, env) {
  if (process.platform !== "win32") return null;
  const top = await git(dir, ["rev-parse", "--show-toplevel"], env);
  const st = await git(dir, ["status", "--porcelain=v2", "-z", "--untracked-files=no", "--", ".", ":(exclude).clibaton"], env);
  if (!top.ok || !st.ok) return null;
  const parts = st.out.split("\0");
  for (let i = 0, n = 0; i < parts.length && n < 50; i++, n++) {
    const e = parts[i], f = e.split(" ");
    const path = e[0] === "1" ? f.slice(8).join(" ") : e[0] === "2" ? (i++, f.slice(9).join(" ")) : e[0] === "u" ? f.slice(10).join(" ") : null;
    if (!path) continue;
    try { closeSync(openSync(join(top.out, path), "r")); } catch (x) { if (/^(EBUSY|EPERM|EACCES)$/.test(x?.code ?? "")) return path; }
  }
  return null;
}

function heldWords(err) {
  const m = /(?:unable to unlink|unable to create file|cannot (?:unlink|open)|Permission denied|Invalid argument|Device or resource busy)[^']*'([^']+)'/i.exec(String(err));
  return m ? `Another program has ${m[1]} open, so git couldn't change it. Close it (an editor, a preview or a running app), then try again.` : null;
}

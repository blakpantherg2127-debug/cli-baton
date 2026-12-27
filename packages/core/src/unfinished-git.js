// A project left in the middle of something (D-274): a rebase, merge, cherry-pick, revert or `git am` that git
// stopped. A relay that starts in one, or whose agent leaves one, used to end stuck: commits went onto the
// rebase's detached HEAD, `git switch -c` failed, and "uncommitted changes" asked for a stash that git won't
// do mid-merge. Before the first turn it is found and explained, with the one command that finishes it; one
// the relay's own agent left is put aside without losing a commit or an uncommitted change. One you started
// is never finished or cancelled for you.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runProcess } from "./process.js";

const read = (f) => { try { return readFileSync(f, "utf8").trim(); } catch { return ""; } };

async function git(cwd, args, { signal, env } = {}) {
  const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 120000, signal, ...(env ? { env } : {}) });
  return { ok: r.code === 0, out: `${r.stdout}`.trim(), err: `${r.stderr}`.trim() };
}

/**
 * What git is in the middle of in `cwd`, or null: { kind, conflicts, head, onto, stoppedAt, stoppedMessage,
 * other, branch }. `kind` is rebase, merge, cherry-pick, revert or am; `conflicts` the files still unmerged.
 */
export async function unfinishedOp(cwd, signal) {
  const g = await git(cwd, ["rev-parse", "--absolute-git-dir"], { signal });
  if (!g.ok || !g.out) return null;
  const dir = g.out, at = (f) => join(dir, f);
  let op = null;
  if (existsSync(at("rebase-merge")) || (existsSync(at("rebase-apply")) && !existsSync(at("rebase-apply/applying")))) {
    const r = existsSync(at("rebase-merge")) ? "rebase-merge" : "rebase-apply";
    op = { kind: "rebase", branch: read(at(`${r}/head-name`)).replace(/^refs\/heads\//, "") || null, onto: read(at(`${r}/onto`)) || null, stoppedAt: read(at(`${r}/stopped-sha`)) || null };
  } else if (existsSync(at("rebase-apply"))) op = { kind: "am" };
  else if (existsSync(at("MERGE_HEAD"))) op = { kind: "merge", other: read(at("MERGE_HEAD")).split(/\s+/)[0] || null };
  else if (existsSync(at("CHERRY_PICK_HEAD"))) op = { kind: "cherry-pick", other: read(at("CHERRY_PICK_HEAD")) || null };
  else if (existsSync(at("REVERT_HEAD"))) op = { kind: "revert", other: read(at("REVERT_HEAD")) || null };
  else if (existsSync(at("sequencer/todo"))) op = { kind: /^\s*revert\b/m.test(read(at("sequencer/todo"))) ? "revert" : "cherry-pick" };
  if (!op) return null;
  op.conflicts = (await git(cwd, ["-c", "core.quotepath=false", "diff", "--name-only", "--diff-filter=U"], { signal })).out.split(/\r?\n/).filter(Boolean);
  if (!op.branch && op.kind !== "rebase") op.branch = (await git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], { signal })).out || null;
  const subject = async (sha) => (sha ? (await git(cwd, ["log", "-1", "--format=%h %s", sha], { signal })).out : "");
  if (op.stoppedAt) op.stoppedMessage = await subject(op.stoppedAt);
  if (op.other) op.otherName = (await git(cwd, ["name-rev", "--name-only", "--no-undefined", "--exclude=refs/cli-baton/*", op.other], { signal })).out || (await subject(op.other));
  return op;
}

export const NAMES = { rebase: "a rebase", merge: "a merge", "cherry-pick": "a cherry-pick", revert: "a revert", am: "applying patches (`git am`)" };
const list = (files) => (files.length > 4 ? `${files.slice(0, 4).join(", ")} and ${files.length - 4} more` : files.join(files.length === 2 ? " and " : ", "));

/** What is going on, in plain words, and the one command that finishes it: { what, fix, command }. */
export function opWords(op) {
  const command = `git ${op.kind} --continue`;
  const c = op.conflicts ?? [];
  const of = op.kind === "merge" && op.otherName ? ` of ${op.otherName}` : op.kind !== "rebase" && op.kind !== "am" && op.otherName ? ` of ${op.otherName}` : op.kind === "rebase" && op.branch ? ` of ${op.branch}` : "";
  let what = `This project is in the middle of ${NAMES[op.kind]}${of}, which git stopped`;
  if (c.length) what += ` on ${c.length === 1 ? "a conflict" : "conflicts"} in ${list(c)}`;
  else if (op.kind === "rebase" && op.stoppedMessage) what += ` at commit ${op.stoppedMessage}, for you to change it`;
  else if (op.kind === "merge") what += `: its conflicts are resolved, but it isn't committed yet`;
  what += ".";
  const fix = c.length
    ? `Fix the conflict${c.length === 1 ? "" : "s"} in ${c.length === 1 ? "that file" : "those files"}, then run \`${command}\` and start cli-baton again. cli-baton doesn't finish or cancel something you started.`
    : `Run \`${command}\` when you're done with it, then start cli-baton again. cli-baton doesn't finish or cancel something you started.`;
  return { what, fix, command };
}

/**
 * Puts aside what the relay's own agent left mid-way, losing nothing: first every file as it is now,
 * committed or not, tracked or new, goes into a commit kept at refs/cli-baton/rescued/<n> (on top of where git
 * stopped, so the commits made during the operation are kept too); then the operation is cancelled, which
 * puts the branch back where it was before it started. `exclude(folder)`: pathspecs of build output to leave out.
 * Then what the agent changed while git was stopped goes back on the branch where it can't undo anything else.
 * Returns { ok, rescued, ref, restored, notRestored, error }. When saving fails, nothing is cancelled.
 */
export async function rescueAndAbort(from, op, { exclude = async () => [], signal, now = Date.now } = {}) {
  // The operation is the whole project's, so the whole project is saved, also when the relay works in a subfolder.
  const cwd = (await git(from, ["rev-parse", "--show-toplevel"], { signal })).out || from;
  const index = (await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "cli-baton-rescue.index"], { signal })).out;
  if (!index) return { ok: false, error: "git didn't say where its folder is" };
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    const head = (await git(cwd, ["rev-parse", "--verify", "-q", "HEAD"], { signal })).out;
    if (!head) return { ok: false, error: "there is no commit to keep the files on" };
    // The agent's own edits while git was stopped: what differs from git's index, and new files. What the
    // operation itself put in the index (the other side of a merge, a picked commit) and any file with a conflict
    // are not the agent's edits, and never go back on the branch.
    const z = (out) => out.split("\0").filter(Boolean);
    const edited = new Set([...z((await git(cwd, ["diff", "--name-only", "-z"], { signal })).out), ...z((await git(cwd, ["ls-files", "-o", "--exclude-standard", "-z"], { signal })).out)].filter((f) => !(op.conflicts ?? []).includes(f)));
    // Excluding a folder the project ignores makes `git add` fail, though it staged everything.
    const stateIgnored = (await git(cwd, ["check-ignore", "-q", ".clibaton"], { signal })).ok;
    let s = await git(cwd, ["read-tree", head], { signal, env });
    if (s.ok) s = await git(cwd, ["add", "-A", "--", ".", ...(stateIgnored ? [] : [":(exclude).clibaton", ":(exclude)**/.clibaton"]), ...(await exclude(cwd))], { signal, env });
    const tree = s.ok ? (await git(cwd, ["write-tree"], { signal, env })).out : "";
    if (!tree) return { ok: false, error: `the files couldn't be saved first (${s.err.split("\n")[0] || "git said nothing"})` };
    const id = ["-c", "user.name=cli-baton relay", "-c", "user.email=cli-baton-relay@users.noreply.github.com"];
    const c = await git(cwd, [...id, "commit-tree", tree, "-p", head, "-m", `relay: what the agent left in the middle of ${NAMES[op.kind]}${op.conflicts?.length ? `, with conflicts in ${list(op.conflicts)}` : ""}`], { signal });
    if (!c.ok) return { ok: false, error: `the files couldn't be saved first (${c.err.split("\n")[0]})` };
    const ref = `refs/cli-baton/rescued/${now()}`;
    if (!(await git(cwd, ["update-ref", ref, c.out], { signal })).ok) return { ok: false, error: "the saved files couldn't be kept" };
    const a = await git(cwd, [op.kind, "--abort"], { signal });
    if (!a.ok) return { ok: false, rescued: c.out, ref, error: `\`git ${op.kind} --abort\` failed: ${a.err.split("\n")[0]}` };
    // What the agent changed while git was stopped goes back on the branch, as uncommitted changes, where the
    // file on the branch is still as git had it then: a whole-file copy then can't undo anything else. A file
    // the branch has differently stays only in the saved commit, and is named.
    const tops = async (rev) => new Map((await git(cwd, ["ls-tree", "-r", "-z", "--full-tree", rev], { signal })).out.split("\0").filter(Boolean).map((l) => { const t = l.indexOf("\t"); return [l.slice(t + 1), l.slice(0, t).split(" ")[2]]; }));
    const [was, saved, branch] = [await tops(head), await tops(c.out), await tops("HEAD")];
    const restored = [], notRestored = [];
    for (const f of new Set([...was.keys(), ...saved.keys()])) {
      if (was.get(f) === saved.get(f) || !edited.has(f)) continue;
      if (branch.get(f) !== was.get(f)) { notRestored.push(f); continue; }
      if (saved.has(f) && /^(?:<<<<<<<|>>>>>>>) /m.test((await git(cwd, ["cat-file", "blob", saved.get(f)], { signal })).out)) { notRestored.push(f); continue; }
      if (saved.has(f)) { if ((await git(cwd, ["restore", `--source=${c.out}`, "--worktree", "--", `:(literal)${f}`], { signal })).ok) restored.push(f); else notRestored.push(f); }
      else { rmSync(join(cwd, f), { force: true }); restored.push(f); }
    }
    return { ok: true, rescued: c.out, ref, restored, notRestored };
  } finally { rmSync(index, { force: true }); }
}

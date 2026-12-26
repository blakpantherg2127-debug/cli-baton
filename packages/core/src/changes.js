// `cli-baton changes` and `cli-baton undo` (D-260): what a relay did in a folder without git, and taking it
// back, in words that need no git.
import { basename } from "node:path";
import { changesOf, diffOf, undoPlan, undoJob, jobRoot, projectStateDir } from "./plain-folder.js";
import { listRelays, writeRelay, relayActive } from "./relay.js";
import { pidAlive } from "./supervise.js";
import { GatewayError } from "./errors.js";

const WORD = { A: "added", M: "changed", D: "deleted" };
const count = (n, word = "file") => `${n} ${word}${n === 1 ? "" : "s"}`;
const listed = (paths, max = 30) => [...paths.slice(0, max).map((p) => `  ${p}`), ...(paths.length > max ? [`  … and ${paths.length - max} more`] : [])];

/** The folder with a job for `cwd`, or an error that says where to look instead. */
export function requireJob(cwd) {
  const root = jobRoot(cwd);
  if (!root) throw new GatewayError(`no relay has worked in ${cwd} without git, so there is nothing to show or undo`, { code: "INVALID_REQUEST", hint: "In a git repository a relay's work is on a branch of its own: `cli-baton dashboard` shows it." });
  return root;
}

export async function showChanges(cwd, { diff = false } = {}) {
  const root = requireJob(cwd), c = await changesOf(root);
  return { ...c, ...(diff ? { diff: await diffOf(root) } : {}) };
}

export function renderChanges(c) {
  const name = basename(c.root), when = new Date(c.at).toLocaleString();
  const out = [c.undone ? `You undid the relay's work in ${name}. \`cli-baton undo\` brings it back:` : c.files.length ? `The relay that started ${when} changed ${count(c.files.length)} in ${name}:` : `The relay that started ${when} changed nothing in ${name}.`];
  if (c.files.length) out.push(...listed(c.files.map((f) => `${WORD[c.undone ? { A: "D", D: "A", M: "M" }[f.status] : f.status].padEnd(8)} ${f.path}`), 200));
  if (c.notCovered.length) out.push("", "Also changed since it started, and not something `cli-baton undo` can put back:", ...listed(c.notCovered.map((n) => `${n.path} (${n.why})`)));
  if (c.diff) out.push("", c.diff.trimEnd());
  else if (c.files.length && !c.undone) out.push("", "Every line: cli-baton changes --diff    Take it all back: cli-baton undo");
  return out.join("\n");
}

/** What undo would do, or an error when a relay is still at work there. */
export async function prepareUndo(cwd, { replace = false } = {}) {
  const root = requireJob(cwd);
  if (listRelays({ stateDir: projectStateDir(root) }).some((r) => relayActive(r) || (r.status === "waiting" && r.pid && pidAlive(r.pid, r.writtenAt)))) throw new GatewayError(`a relay is still working in ${basename(root)}`, { code: "INVALID_REQUEST", hint: "Stop it first with `cli-baton pause` (or Ctrl-C in its terminal), or wait until it's done." });
  const p = await undoPlan(root), kept = replace ? [] : p.edited;
  return { root, undone: p.undone, kept, edited: p.edited, files: p.changes.filter((c) => !kept.includes(c.path)) };
}

/** `hint: false`: for the dashboard, which has buttons instead of commands. */
export function renderUndoPlan(p, { hint = true } = {}) {
  const name = basename(p.root), of = (s) => p.files.filter((f) => f.status === s).map((f) => f.path), out = [];
  if (!p.files.length && !p.kept.length) return `Nothing to ${p.undone ? "bring back" : "undo"} in ${name}: every file is already as it was.`;
  if (p.files.length) out.push(p.undone ? `This brings back the relay's work in ${name}:` : `This puts ${name} back as it was when the relay started:`);
  for (const [s, words] of [["M", "changed back"], ["A", p.undone ? "added again" : "brought back"], ["D", "removed"]]) { const f = of(s); if (f.length) out.push(`${count(f.length)} ${words}:`, ...listed(f)); }
  if (p.kept.length) out.push("", `You changed ${p.kept.length === 1 ? "this one" : "these"} since, so ${p.kept.length === 1 ? "it stays" : "they stay"} as ${p.kept.length === 1 ? "it is" : "they are"}${hint ? ` (--replace puts ${p.kept.length === 1 ? "it" : "them"} back too)` : ""}:`, ...listed(p.kept));
  return out.join("\n");
}

export async function runUndo(root, { replace = false } = {}) {
  const r = await undoJob(root, { replace });
  // A relay whose process was killed would be resumed at the next start, on work that is gone.
  const gw = { stateDir: projectStateDir(root) };
  for (const st of listRelays(gw)) if (["running", "waiting"].includes(st.status)) writeRelay(gw, { ...st, status: "paused", endedAt: st.endedAt ?? Date.now() });
  return r;
}

export function renderUndone(r, root, { hint = true } = {}) {
  const name = basename(root), n = r.restored.length + r.removed.length, out = [];
  out.push(r.undone ? `✓ ${name} is back as it was before the relay (${count(n)}).${hint ? " Changed your mind? `cli-baton undo` brings the work back." : ""}` : `✓ The relay's work in ${name} is back (${count(n)}).`);
  if (r.kept.length) out[0] = `✓ ${count(n)} in ${name} put back; ${count(r.kept.length)} you changed since kept: ${r.kept.slice(0, 10).join(", ")}${r.kept.length > 10 ? ", …" : ""}.${hint ? " `cli-baton undo` again takes this back." : ""}`;
  if (r.failed.length) out.push(`! ${count(r.failed.length)} could not be put back (open in a program?): ${r.failed.slice(0, 10).join(", ")}`);
  if (r.notCovered.length) out.push("Not covered by undo, and changed while the relay worked:", ...listed(r.notCovered.map((x) => `${x.path} (${x.why})`)));
  return out.join("\n");
}

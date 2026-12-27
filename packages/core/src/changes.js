// `cli-baton changes` and `cli-baton undo` (D-260): what a relay did in a folder without git, and taking it
// back, in words that need no git.
import { basename } from "node:path";
import { changesOf, diffOf, undoPlan, undoJob, jobRoot, projectStateDir, checkpointPlan, undoToCheckpoint } from "./plain-folder.js";
import { listRelays, writeRelay, relayActive, readRelay, goBackWords } from "./relay.js";
import { pidAlive } from "./supervise.js";
import { GatewayError } from "./errors.js";

const WORD = { A: "added", M: "changed", D: "deleted" };
const count = (n, word = "file") => `${n} ${word}${n === 1 ? "" : "s"}`;
const listed = (paths, max = 30) => [...paths.slice(0, max).map((p) => `  ${p}`), ...(paths.length > max ? [`  … and ${paths.length - max} more`] : [])];

/** The folder with a job for `cwd`, or an error that says where to look instead. */
export function requireJob(cwd) {
  const root = jobRoot(cwd);
  // In a git project the relay's work is on a branch: undo says the lines that go back, yours included (D-293).
  let st = null;
  if (!root) try { st = readRelay({ stateDir: projectStateDir(cwd) }); } catch { /* none here */ }
  if (st?.branch && st.startBranch && !st.plain && !st.worktree) throw new GatewayError(`this is a git project, so the relay's work is on a branch of its own, ${st.branch}`, { code: "INVALID_REQUEST", hint: `${relayActive(st) ? "The relay is still working: stop it first with `cli-baton pause`. " : ""}${goBackWords(st)} To see what changed: \`git diff ${st.startBranch}...${st.branch}\`.` });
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

// Going back to a chosen checkpoint (D-270), not only to the start: every turn of the relay was saved.
const AGENT = { claude: "Claude Code", codex: "Codex", agy: "Antigravity", "gemini-cli": "Gemini CLI", opencode: "OpenCode", pi: "Pi" };
const agentName = (target) => { const t = String(target ?? ""); const k = Object.keys(AGENT).find((a) => t === a || t.startsWith(`${a}-`)); return k ? AGENT[k] : t || "an agent"; };

/** The checkpoints of the last relay here: 0 is before it started, then one after each turn that saved work. */
export function checkpointsOf(cwd) {
  const root = requireJob(cwd);
  const st = listRelays({ stateDir: projectStateDir(root) }).filter((r) => r.plain).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
  const turns = (st?.turns ?? []).filter((t) => t.commit);
  const list = [{ n: 0, label: "before the relay started", commit: null }];
  turns.forEach((t, i) => list.push({ n: i + 1, label: `after turn ${t.n ?? i + 1} by ${agentName(t.target)}${t.at ? `, ${new Date(t.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}${t.tests ? `, tests ${t.tests.failed === 0 && t.tests.passed ? "passing" : t.tests.passed != null ? `${t.tests.passed} passing, ${t.tests.failed} failing` : "not run"}` : ""}${i === turns.length - 1 ? " (where it stopped)" : ""}`, commit: t.commit }));
  return { root, list };
}

export function renderCheckpoints(c) {
  return [`Checkpoints of the last relay in ${basename(c.root)}:`, ...c.list.map((x) => `  ${String(x.n).padStart(2)}  ${x.label}`), "", "Go back to one: cli-baton undo --to <number>    (the last one brings the relay's work back)"].join("\n");
}

/** What going back to checkpoint `n` would do, or an error. */
export async function prepareUndoTo(cwd, n, { replace = false } = {}) {
  const c = checkpointsOf(cwd), cp = c.list.find((x) => String(x.n) === String(n));
  if (!cp) throw new GatewayError(`there is no checkpoint ${n} in ${basename(c.root)}`, { code: "INVALID_REQUEST", hint: "`cli-baton undo --list` shows the ones there are." });
  if (listRelays({ stateDir: projectStateDir(c.root) }).some((r) => relayActive(r) || (r.status === "waiting" && r.pid && pidAlive(r.pid, r.writtenAt)))) throw new GatewayError(`a relay is still working in ${basename(c.root)}`, { code: "INVALID_REQUEST", hint: "Stop it first with `cli-baton pause` (or Ctrl-C in its terminal), or wait until it's done." });
  const p = await checkpointPlan(c.root, { commit: cp.commit }), kept = replace ? [] : p.edited;
  return { root: c.root, checkpoint: cp, kept, files: p.changes.filter((x) => !kept.includes(x.path)) };
}

export function renderUndoToPlan(p, { hint = true } = {}) {
  const name = basename(p.root), of = (s) => p.files.filter((f) => f.status === s).map((f) => f.path), out = [];
  if (!p.files.length && !p.kept.length) return `${name} is already as it was ${p.checkpoint.label}.`;
  if (p.files.length) out.push(`This puts ${name} back as it was ${p.checkpoint.label}:`);
  for (const [s, words] of [["M", "changed back"], ["A", "brought back"], ["D", "removed"]]) { const f = of(s); if (f.length) out.push(`${count(f.length)} ${words}:`, ...listed(f)); }
  if (p.kept.length) out.push("", `You changed ${p.kept.length === 1 ? "this one" : "these"} since, so ${p.kept.length === 1 ? "it stays" : "they stay"} as ${p.kept.length === 1 ? "it is" : "they are"}${hint ? ` (--replace puts ${p.kept.length === 1 ? "it" : "them"} back too)` : ""}:`, ...listed(p.kept));
  return out.join("\n");
}

export async function runUndoTo(p, { replace = false } = {}) {
  return undoToCheckpoint(p.root, { commit: p.checkpoint.commit, replace });
}

export function renderUndoneTo(r, p) {
  const n = r.restored.length + r.removed.length, out = [`✓ ${basename(p.root)} is back as it was ${p.checkpoint.label} (${count(n)}).${r.kept.length ? ` Kept as you changed them: ${r.kept.slice(0, 10).join(", ")}${r.kept.length > 10 ? ", …" : ""}.` : ""} \`cli-baton undo --list\` shows every checkpoint; the last one brings the relay's work back.`];
  if (r.failed.length) out.push(`! ${count(r.failed.length)} could not be put back (open in a program?): ${r.failed.slice(0, 10).join(", ")}`);
  return out.join("\n");
}

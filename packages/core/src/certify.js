// Who may say the relay's work does what was asked, and how what they say is checked (D-142).
//
// A verifier is a separate, read-only context: a fresh session, run without agent mode, so it
// can't edit the repository. It prefers an agent other than the ones that did the work, and may be
// the same tool in a fresh session when no other is ready. A mandatory reviewer (--review) must be
// independent: a different tool from every agent that worked on the change. Each "met" a verifier
// or reviewer gives is checked here (requirements.js): its quotes must be on the lines it names in
// the committed revision, and its behaviour command must exit 0 in the worktree without changing
// a file. A command that does change files has its changes undone.

import { runProcess, findExecutable } from "./process.js";
import { existsSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { runVerify } from "./workspace.js";
import { live, namedIdentifiers, verificationPrompt, judgeVerdicts, VERIFY_SCHEMA, REVIEW_VERIFY_SCHEMA } from "./requirements.js";

/** A review with requirement verification off (--no-verify-requirements): an approval and its issues only. */
const REVIEW_ONLY_SCHEMA = { type: "object", required: ["approve", "issues"], properties: { approve: { type: "boolean" }, issues: { type: "array", maxItems: 10, items: { type: "string" } } } };
import { resolveOn } from "./continue.js";
import { byTier } from "./tiers.js";
import { learnerFor } from "./learn.js";
import { readModelOrder } from "./model-order.js";

const COOLING = new Set(["quota", "transient", "timeout"]);
const DIFF_CHARS = 60000;
const CONTEXT_CHARS = 24000;
const CHECK_TIMEOUT_MS = 120000;

async function git(cwd, args, signal) {
  const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 60000, signal });
  return { ok: r.code === 0, out: `${r.stdout}`.trim(), err: `${r.stderr}`.trim() };
}

/** The tools (adapters) that did the work, from the turns. */
export function implementerAdapters(gw, st, extra) {
  const ids = [...st.turns.map((t) => t.target), extra].filter(Boolean);
  return new Set(ids.map((t) => gw.config.targets[t]?.adapter ?? t));
}

/**
 * Who can check the work now, best first. Review: independent targets only (another tool than any
 * implementer), limited to --review-by when given. Verification: others first, then the same tools
 * in a fresh read-only session. `cooling` lists the independent candidates waiting for a reset.
 */
export function checkers(gw, st, { review, implementer }) {
  const impl = implementerAdapters(gw, st, implementer);
  const status = gw.status().targets;
  const adapter = (id) => gw.config.targets[id]?.adapter ?? id;
  let pool = review && st.review?.by ? resolveOn(gw, st.review.by) : status.map((t) => t.target);
  pool = pool.filter((id) => gw.config.targets[id]);
  const independent = pool.filter((id) => !impl.has(adapter(id)));
  const candidates = review ? independent : [...independent, ...pool.filter((id) => impl.has(adapter(id)))];
  const s = (id) => status.find((t) => t.target === id);
  const implProviders = new Set([...impl].map((a) => Object.values(gw.config.targets).find((t) => t.adapter === a)?.provider).filter(Boolean));
  const ready = candidates.filter((id) => s(id)?.state === "ready");
  // Another vendor first: a second opinion from the same model family adds less. Within each, the
  // balanced model before the biggest (D-171), and a checker that already failed to answer in this
  // relay (a prompt too large, a timeout, a backend down) after the rest: trying it first again
  // only costs time.
  const failed = (id) => Boolean(st.checkerFailed?.[id]);
  // A model the user skipped (`cli-baton models --skip`) doesn't check either (D-182).
  const skipped = new Set(readModelOrder(gw)?.skip ?? []);
  const group = (list) => { const ids = list.filter((id) => !skipped.has(id)); return [...byTier(gw, ids.filter((id) => !failed(id)), "check"), ...ids.filter(failed)]; };
  let ordered = [...group(ready.filter((id) => !implProviders.has(gw.config.targets[id]?.provider))), ...group(ready.filter((id) => implProviders.has(gw.config.targets[id]?.provider)))];
  // A checker that raised false alarms or wrote sentences where commands belong goes later (D-178).
  if (st.learn !== false) ordered = learnerFor(gw).orderCheckers(ordered);
  const cooling = candidates.map(s).filter((t) => t && t.state !== "ready" && t.until && COOLING.has(t.cls)).map((t) => ({ target: t.target, until: t.until }));
  return { ready: ordered, cooling, independent: independent.length, all: candidates.length };
}

/**
 * Checker calibration (D-178). A false alarm: a checker said a requirement wasn't shown, the next
 * turn changed none of the files it is about, and a different checker then found it met with
 * evidence that held. That checker's trust drops, and so does a checker's that writes a sentence
 * where a command belongs (found for real, D-172). A verdict that held raises it.
 */
export async function calibrate(gw, st, o, { id, tree, items, missing, verdicts }) {
  const learner = learnerFor(gw);
  const failed = new Set(missing.map((m) => m.id));
  const log = (st.checkLog ??= []);
  let held = 0;
  for (const it of items) {
    const v = (verdicts ?? []).find((x) => x?.id === it.id);
    if (!v) continue;
    if (v.check && String(v.check).trim() && !isRunnable(v.check, o.cwd, gw.env)) learner.noteChecker(id, "badCommand");
    const met = v.met === true && !failed.has(it.id);
    const files = [...new Set((v.evidence ?? []).map((e) => e?.file).filter(Boolean))];
    if (met) {
      held++;
      for (const e of log) {
        if (e.req !== it.id || e.by === id || e.met || e.counted || e.tree === tree || !files.length) continue;
        const same = await git(o.cwd, ["diff", "--quiet", e.tree, tree, "--", ...files], o.signal);
        if (same.ok) { e.counted = true; learner.noteChecker(e.by, "falseAlarm"); st.falseAlarms = { ...st.falseAlarms, [e.by]: (st.falseAlarms?.[e.by] ?? 0) + 1 }; }
      }
    }
    log.push({ req: it.id, by: id, met, tree });
  }
  if (held) learner.noteChecker(id, "good");
  st.checkLog = log.slice(-200);
}

/** What the checker is shown: the change, the code the requirements name (with line numbers), and the file list. */
export async function material(st, o, items) {
  const range = st.base ? [`${st.base}..HEAD`] : ["HEAD~1..HEAD"];
  const ex = ["--", ".", ":(exclude).clibaton"];
  const diff = (await git(o.cwd, ["diff", ...range, ...ex], o.signal)).out;
  const stat = (await git(o.cwd, ["diff", "--stat", ...range, ...ex], o.signal)).out;
  const files = (await git(o.cwd, ["ls-files"], o.signal)).out.split("\n").filter((f) => f && !f.startsWith(".clibaton/"));
  // The files the requirements name, by identifier or by path, shown whole with line numbers so a
  // quote can cite them; changed files first.
  const changed = new Set((await git(o.cwd, ["diff", "--name-only", ...range, ...ex], o.signal)).out.split("\n").filter(Boolean));
  const texts = [...items.map((i) => i.text), st.goal ?? ""];
  const wanted = new Set([...changed].filter((f) => files.includes(f)));
  for (const f of files) if (texts.some((t) => t.includes(f) || t.includes(f.split("/").pop()))) wanted.add(f);
  for (const id of namedIdentifiers(texts)) {
    const g = await git(o.cwd, ["grep", "-l", "-w", "-F", id, "HEAD", "--", "."], o.signal);
    for (const l of g.out.split("\n").filter(Boolean).slice(0, 4)) wanted.add(l.replace(/^HEAD:/, ""));
  }
  let context = "", budget = CONTEXT_CHARS;
  for (const f of [...wanted].slice(0, 12)) {
    const body = await git(o.cwd, ["show", `HEAD:${f}`], o.signal);
    if (!body.ok || !body.out || body.out.includes("\u0000")) continue;
    const numbered = body.out.split("\n").map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join("\n");
    if (numbered.length > budget) continue;
    context += `\n### ${f}\n${numbered}\n`;
    budget -= numbered.length;
  }
  const shown = diff.length > DIFF_CHARS ? `${diff.slice(0, DIFF_CHARS)}\n… (diff cut at ${DIFF_CHARS} characters; the stat above lists every file)` : diff;
  return { stat, diff: shown, context: context.trim(), files: files.slice(0, 200).join("\n") + (files.length > 200 ? `\n… and ${files.length - 200} more` : "") };
}

/**
 * What the judge needs to check evidence: a file's lines at HEAD, and a way to run a behaviour
 * command in the worktree that reports whether it changed anything (and undoes what it changed).
 */
// Words both shells run themselves, with no program on PATH.
const BUILTINS = new Set(["echo", "cd", "set", "test", "[", "type", "dir", "exit", "true", "false", "export", "if", "for", "call", "cmd", "start", "pushd", "popd", "printf", "env"]);

/**
 * Whether a checker's "command" can run: its first word is a shell builtin, a file, or a program
 * on PATH (with PATHEXT on Windows). A sentence ("weekday returns Mon..Sun by UTC") isn't (D-172).
 */
export function isRunnable(cmd, cwd, env = process.env) {
  const t = String(cmd ?? "").trim();
  const m = /^(?:"([^"]+)"|'([^']+)'|([^\s;&|<>()]+))/.exec(t.replace(/^&\s+/, ""));
  const first = m ? (m[1] ?? m[2] ?? m[3]) : "";
  if (!first) return false;
  if (/^\w+=/.test(first)) return true; // FOO=1 cmd …
  if (BUILTINS.has(first.toLowerCase())) return true;
  if (/[\\/]/.test(first) || isAbsolute(first)) return existsSync(isAbsolute(first) ? first : join(cwd ?? ".", first)) || existsSync(join(cwd ?? ".", first + ".exe")) || existsSync(join(cwd ?? ".", first + ".cmd"));
  return Boolean(findExecutable(first, env));
}

export function evidenceDeps(st, o, gw) {
  const cache = new Map();
  return {
    async read(file) {
      const f = String(file).replace(/^\.?\/+/, "");
      if (!cache.has(f)) { const r = await git(o.cwd, ["show", `HEAD:${f}`], o.signal); cache.set(f, r.ok ? r.out.split("\n") : null); }
      return cache.get(f);
    },
    async run(cmd) {
      // A sentence where a command belongs isn't run (D-172): its first word is no program.
      if (!isRunnable(cmd, o.cwd, gw.env ?? process.env)) return { exitCode: null, changed: false, notACommand: true };
      const before = await snapshot(o);
      let r = null;
      try { r = await runVerify(cmd, o.cwd, { signal: o.signal, env: gw.env, timeoutMs: CHECK_TIMEOUT_MS }); } catch { r = null; }
      const after = await snapshot(o);
      const changed = after.status !== before.status;
      if (changed) await restore(o, before);
      return { exitCode: r?.incomplete ? null : (r?.exitCode ?? null), changed };
    }
  };
}

async function snapshot(o) {
  const s = await git(o.cwd, ["status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude).clibaton"], o.signal);
  return { status: s.out, untracked: new Set(s.out.split("\n").filter((l) => l.startsWith("??")).map((l) => l.slice(3))) };
}

/** Undoes what a check changed: tracked files back to HEAD, and only the untracked files it created removed. */
async function restore(o, before) {
  await git(o.cwd, ["checkout", "--", "."], o.signal);
  const now = await snapshot(o);
  const made = [...now.untracked].filter((f) => !before.untracked.has(f) && !f.startsWith(".clibaton"));
  if (made.length) await git(o.cwd, ["clean", "-f", "-q", "--", ...made], o.signal);
}

/**
 * Asks one checker. Returns { by, approve, issues, missing } on an answer, or { error } when it
 * couldn't answer. `missing` lists requirements whose "met" isn't backed by evidence that holds.
 */
export async function ask(gw, st, o, info, id, { review, strict, noChange, tree, mat, deps, addSpend, at, only }) {
  const L = st.ledger;
  // A reviewer sees every requirement; a requirements check only those still to show (D-155).
  const items = !review && only?.length ? only : live(L);
  const verdicts = !(review && strict === false);
  const prompt = verificationPrompt({ items, review, verdicts, noChange, verify: st.verify, ...mat });
  info(`\n── ${review ? "review" : "requirements check"} by ${id}`);
  let r;
  // In the worktree, so anything it reads is the work; it is read-only, and whatever it changes
  // anyway is undone before its answer is used.
  const before = await snapshot(o);
  try { r = await gw.run(`@${id}`, prompt, { schema: !verdicts ? REVIEW_ONLY_SCHEMA : review ? REVIEW_VERIFY_SCHEMA : VERIFY_SCHEMA, cwd: o.cwd, signal: o.signal }); }
  catch (e) { const code = e.attempts?.find((a) => a.outcome === "error")?.code ?? e.code; info(`  ${id} could not ${review ? "review" : "check"}: ${code}`); st.checkerFailed = { ...st.checkerFailed, [id]: code ?? "error" }; return { error: code ?? "error", by: id }; }
  finally { if ((await snapshot(o)).status !== before.status) { info(`  ${id} changed files while checking; they were put back`); await restore(o, before); } }
  addSpend?.(st, r, "checks");
  const data = r.data ?? {};
  const missing = !verdicts ? [] : await judgeVerdicts(L, data.requirements, { tree, by: id, noChange, deps, at, items });
  if (verdicts && st.learn !== false) await calibrate(gw, st, o, { id, tree, items, missing, verdicts: data.requirements ?? [] }).catch(() => {});
  const issues = (data.issues ?? []).map((x) => String(x).trim()).filter(Boolean).slice(0, 10);
  const approve = review ? data.approve === true && !missing.length : !missing.length;
  if (review) info(`  ${approve ? `✓ approved${issues.length ? ` (notes: ${issues.join("; ")})` : ""}` : `✗ not approved: ${[...issues, ...missing.map((m) => `${m.id} ${m.why}`)].join("; ") || "no reason given"}`}`);
  else info(`  ${approve ? `✓ every requirement shown to hold (${items.length})` : `✗ ${missing.length} of ${items.length} not shown: ${missing.map((m) => `${m.id} ${m.why}`).join("; ")}`}`);
  return { by: id, approve, issues: review && !approve && !issues.length && !missing.length ? ["The reviewer did not approve but gave no reason."] : issues, missing, said: data.approve === true };
}

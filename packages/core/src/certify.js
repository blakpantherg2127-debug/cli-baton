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
import { passedOnForCheck } from "./pass-on.js";
import { existsSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { runVerify } from "./workspace.js";
import { changedTestsPart } from "./question.js";
import { live, namedIdentifiers, verificationPrompt, judgeVerdicts, secondLookPrompt, VERIFY_SCHEMA, REVIEW_VERIFY_SCHEMA } from "./requirements.js";

/** A review with requirement verification off (--no-verify-requirements): an approval and its issues only. */
const REVIEW_ONLY_SCHEMA = { type: "object", required: ["approve", "issues"], properties: { approve: { type: "boolean" }, issues: { type: "array", maxItems: 10, items: { type: "string" } } } };
import { resolveOn } from "./continue.js";
import { byTier } from "./tiers.js";
import { learnerFor } from "./learn.js";
import { readModelOrder } from "./model-order.js";

const COOLING = new Set(["quota", "transient", "timeout"]);
const DIFF_CHARS = 60000;
const CONTEXT_CHARS = 8000, WHOLE_CHARS = 24000, NAMED_CHARS = 4000;
const AROUND = 6; // lines shown on each side of a named identifier
const COMMON = 12; // an identifier in more files than this is a common word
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
/** Why the work isn't checked when no checker answered (D-356): the agents named with --on, when there are. */
export function nobodyChecked(st) {
  return st?.on?.length ? `no agent among the ones you named (${st.on.join(", ")}) could check the work against what was asked` : "no agent could check the work against what was asked";
}

export function checkers(gw, st, { review, implementer }) {
  const impl = implementerAdapters(gw, st, implementer);
  const status = gw.status().targets;
  const adapter = (id) => gw.config.targets[id]?.adapter ?? id;
  let pool = review && st.review?.by ? resolveOn(gw, st.review.by) : status.map((t) => t.target);
  // Agents named with --on: the check stays with them (D-356, found for real: with `--on claude,agy` the check
  // went to OpenCode). Someone who names agents may not want the code sent anywhere else.
  if (st.on?.length && !(review && st.review?.by)) { const named = new Set(st.on.flatMap((n) => { try { return resolveOn(gw, n); } catch { return []; } })); pool = pool.filter((id) => named.has(id)); }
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

/**
 * A diff with each line's number in the new file in front of it, so a quote can cite it without the
 * whole file being sent as well (D-238). Removed lines have no number.
 */
export function numberedDiff(diff) {
  let n = 0, inHunk = false;
  return diff.split("\n").map((l) => {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (h) { n = Number(h[1]); inHunk = true; return l; }
    if (l.startsWith("diff --git ")) inHunk = false;
    if (!inHunk) return /^(?:index |--- |new file mode)/.test(l) ? null : l;
    if (l[0] === "+" || l[0] === " " || l === "") return `${String(n++).padStart(4)}${l[0] === "+" ? "+" : " "}| ${l.slice(1)}`;
    return l[0] === "-" ? `    -| ${l.slice(1)}` : l;
  }).filter((l) => l !== null).join("\n");
}

/** The lines of `body` around those that name one of `ids`, numbered, leaving out lines already `shown`. */
export function excerpts(body, ids, shown = new Set()) {
  const lines = body.split("\n"), keep = new Set();
  const names = new RegExp(`(?<![\\w$])(?:${ids.map((i) => i.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\w$])`);
  if (ids.length) lines.forEach((l, i) => { if (!shown.has(i + 1) && names.test(l)) for (let k = Math.max(0, i - AROUND); k <= Math.min(lines.length - 1, i + AROUND); k++) if (!shown.has(k + 1)) keep.add(k); });
  let out = "", last = -2;
  for (const k of [...keep].sort((x, y) => x - y)) { if (k !== last + 1 && out) out += "  …\n"; out += `${String(k + 1).padStart(4)}| ${lines[k].slice(0, 400)}\n`; last = k; }
  return out;
}

/**
 * What the checker is shown: the change with the code around it, the places in the rest of the code
 * that the requirements name, and the files near the change. Whole files used to be sent as well,
 * which was most of what a check cost (D-238); only work that changed nothing still gets them.
 */
export async function material(st, o, items) {
  const range = st.base ? [`${st.base}..HEAD`] : ["HEAD~1..HEAD"];
  const ex = ["--", ".", ":(exclude).clibaton"];
  const diffOf = async (around) => numberedDiff((await git(o.cwd, ["diff", `-U${around}`, ...range, ...ex], o.signal)).out);
  let diff = await diffOf(10);
  if (diff.length > DIFF_CHARS / 2) diff = await diffOf(3);
  const stat = (await git(o.cwd, ["diff", "--stat", ...range, ...ex], o.signal)).out;
  const files = (await git(o.cwd, ["ls-files"], o.signal)).out.split("\n").filter((f) => f && !f.startsWith(".clibaton/"));
  const changed = (await git(o.cwd, ["diff", "--name-only", ...range, ...ex], o.signal)).out.split("\n").filter((f) => files.includes(f));
  // The lines of each changed file that the diff already shows.
  const shown = new Map();
  let at = null;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+++ b/")) shown.set(l.slice(6), at = new Set());
    else { const m = /^ *(\d+)[+ ]\| /.exec(l); if (m) at?.add(Number(m[1])); }
  }
  const texts = [...items.map((i) => i.text), st.goal ?? ""];
  const ids = [], named = new Set(files.filter((f) => texts.some((t) => t.includes(f) || t.includes(f.split("/").pop()))));
  const wanted = new Set([...changed, ...named]);
  for (const id of namedIdentifiers(texts)) {
    const hits = (await git(o.cwd, ["grep", "-l", "-w", "-F", id, "HEAD", "--", "."], o.signal)).out.split("\n").filter(Boolean).map((l) => l.replace(/^HEAD:/, ""));
    // A word half the project uses (`config`, `value`) points nowhere; the change itself still shows it.
    if (changed.length && hits.length > COMMON) continue;
    ids.push(id);
    for (const f of hits.slice(0, 4)) wanted.add(f);
  }
  let context = "", budget = changed.length ? CONTEXT_CHARS : WHOLE_CHARS;
  for (const f of [...wanted].slice(0, 12)) {
    const body = await git(o.cwd, ["show", `HEAD:${f}`], o.signal);
    if (!body.ok || !body.out || body.out.includes("\u0000")) continue;
    const whole = () => body.out.split("\n").map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join("\n");
    // A file the request names is shown whole when it is short; so is everything when nothing changed.
    let text = !shown.has(f) && (!changed.length || (named.has(f) && body.out.length < NAMED_CHARS)) ? whole() : "";
    if (!text || text.length > budget) text = excerpts(body.out, ids, shown.get(f));
    if (!text || text.length > budget) continue;
    context += `\n### ${f}\n${text}\n`;
    budget -= text.length;
  }
  if (diff.length > DIFF_CHARS) diff = `${diff.slice(0, DIFF_CHARS)}\n… (diff cut at ${DIFF_CHARS} characters; the stat above lists every file)`;
  // The files beside the change and at the top, for paths in a command; all of them when nothing changed.
  const dirs = new Set(changed.map((f) => f.split("/").slice(0, -1).join("/")));
  const near = changed.length ? files.filter((f) => !f.includes("/") || dirs.has(f.split("/").slice(0, -1).join("/"))) : files;
  const max = changed.length ? 60 : 200, list = near.slice(0, max);
  return { range: range[0], stat, diff, context: context.trim(), files: list.join("\n") + (files.length > list.length ? `\n… and ${files.length - list.length} more` : "") };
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

/**
 * Adds `ms` to one part of where a relay's time went (D-275): agent (turns, without the test run after them),
 * tests (the relay's own test runs), check (the model's answer), checkCommands (the commands checkers gave) and
 * before (copies of the code from before any change). Each has its count in `counts`.
 */
export function addTime(st, key, ms) {
  if (!st || !Number.isFinite(ms)) return;
  const t = (st.timing ??= { counts: {} });
  t[key] = (t[key] ?? 0) + Math.max(0, Math.round(ms));
  t.counts[key] = (t.counts[key] ?? 0) + 1;
}

/**
 * `known`: results already in hand for this commit, [command, result] pairs: the relay's own test command,
 * which just passed here, needn't run again for a checker (D-275).
 */
export function evidenceDeps(st, o, gw, { known = [] } = {}) {
  const cache = new Map();
  // A command that changed no file gives the same result on the same commit: two requirements that name the
  // same command run it once (D-275). One that changed files was undone, and runs again if asked.
  const ran = new Map(known.filter(([c]) => c).map(([c, r]) => [String(c).trim(), r]));
  return {
    async read(file) {
      const f = String(file).replace(/^\.?\/+/, "");
      if (!cache.has(f)) { const r = await git(o.cwd, ["show", `HEAD:${f}`], o.signal); cache.set(f, r.ok ? r.out.split("\n") : null); }
      return cache.get(f);
    },
    async run(cmd) {
      // A sentence where a command belongs isn't run (D-172): its first word is no program.
      if (!isRunnable(cmd, o.cwd, gw.env ?? process.env)) return { exitCode: null, changed: false, notACommand: true };
      const key = String(cmd).trim();
      if (ran.has(key)) return ran.get(key);
      const t0 = Date.now();
      const before = await snapshot(o);
      let r = null;
      try { r = await runVerify(cmd, o.cwd, { signal: o.signal, env: gw.env, timeoutMs: CHECK_TIMEOUT_MS }); } catch { r = null; }
      const after = await snapshot(o);
      const changed = after.status !== before.status;
      if (changed) await restore(o, before);
      const result = { exitCode: r?.incomplete ? null : (r?.exitCode ?? null), changed, failures: (r?.failures ?? []).map((f) => f?.name ?? f), output: r?.output ?? "" };
      if (!changed && !r?.incomplete) ran.set(key, result);
      addTime(st, "checkCommands", Date.now() - t0);
      return result;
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
  // What the user showed belongs to what they asked (D-304).
  const came = await passedOnForCheck(gw, st.sessionId, { cwd: o.cwd }).catch(() => null), list = came?.pictures ?? [];
  const target = gw.config?.targets?.[id], seen = Boolean(list.length && target && gw.caps?.(target)?.images);
  // Existing tests that changed because the user asked for it: nobody else looks at those changes (D-410).
  const old = st.verification?.oldTests, tests = old?.asked ? changedTestsPart(old.changes) : null;
  let prompt = verificationPrompt({ pictures: { list, seen }, came, tests, items, review, verdicts, noChange, verify: st.verifyFrom === "none" ? null : st.verify, ...mat });
  info(`\n── ${review ? "review" : "requirements check"} by ${id}`);
  // A checker whose prompt goes on a command line (Antigravity) can't take a middle-sized change (D-357, found for
  // real: 7 files, 119 lines). It gets the work without the diff and the code, and reads them itself, in the worktree.
  const limit = target && gw.caps?.(target)?.maxPromptChars;
  const schema = !verdicts ? REVIEW_ONLY_SCHEMA : review ? REVIEW_VERIFY_SCHEMA : VERIFY_SCHEMA;
  // The schema and the adapter's own lines go on the same command line.
  const readHere = Boolean(limit && prompt.length + JSON.stringify(schema).length + 1000 > limit);
  if (readHere) {
    prompt = verificationPrompt({ pictures: { list, seen }, came, tests, items, review, verdicts, noChange, verify: st.verifyFrom === "none" ? null : st.verify, ...mat, diff: null, context: null, files: null, readDiff: `git diff ${mat?.range ?? "HEAD~1..HEAD"}` });
    info(`  the change is too big for ${id}'s command line: it reads the diff and the files itself`);
  }
  if (list.length && !seen) info(`  ${id} can't see pictures here: what was asked about ${list.length === 1 ? "the picture you sent" : "the pictures you sent"} is judged by its words and the code`);
  let r;
  // In the worktree, so anything it reads is the work; it is read-only, and whatever it changes
  // anyway is undone before its answer is used.
  const before = await snapshot(o);
  const t0 = Date.now();
  try { r = await gw.run(`@${id}`, prompt, { schema, ...(seen ? { images: list.map((p) => p.path) } : {}), cwd: o.cwd, ...(readHere ? { readHere: true } : {}), signal: o.signal }); }
  catch (e) { const code = e.attempts?.find((a) => a.outcome === "error")?.code ?? e.code; info(`  ${id} could not ${review ? "review" : "check"}: ${code}`); st.checkerFailed = { ...st.checkerFailed, [id]: code ?? "error" }; return { error: code ?? "error", by: id }; }
  finally { addTime(st, "check", Date.now() - t0); if ((await snapshot(o)).status !== before.status) { info(`  ${id} changed files while checking; they were put back`); await restore(o, before); } }
  addSpend?.(st, r, "checks");
  const data = r.data ?? {};
  let missing = !verdicts ? [] : await judgeVerdicts(L, data.requirements, { tree, by: id, noChange, deps, at, items });
  // Its own command failed: it sees that command's output once, before an agent's turn is spent on it (D-348).
  const failed = missing.filter((m) => m.failedCheck);
  if (failed.length) {
    info(`  ${failed.map((m) => m.id).join(", ")}: ${id}'s own check failed; it sees what the command printed before the work goes back`);
    const before2 = await snapshot(o), t1 = Date.now();
    let again = null;
    try { again = await gw.run(`@${id}`, secondLookPrompt(failed), { schema: VERIFY_SCHEMA, cwd: o.cwd, signal: o.signal }); }
    catch (e) { info(`  ${id} could not look again: ${e.code ?? "error"}`); }
    finally { addTime(st, "check", Date.now() - t1); if ((await snapshot(o)).status !== before2.status) { info(`  ${id} changed files while checking; they were put back`); await restore(o, before2); } }
    if (again) {
      addSpend?.(st, again, "checks");
      const ids = new Set(failed.map((m) => m.id));
      const now = await judgeVerdicts(L, (again.data?.requirements ?? []).filter((v) => ids.has(String(v.id).trim())), { tree, by: id, noChange, deps, at, items: items.filter((i) => ids.has(i.id)) });
      // Once only: what fails again goes back with the work.
      const byId = new Map(now.map((m) => [m.id, m]));
      missing = missing.flatMap((m) => (!ids.has(m.id) ? [m] : byId.has(m.id) ? [byId.get(m.id)] : []));
    }
  }
  missing = missing.map(({ failedCheck, ...m }) => m);
  if (verdicts && st.learn !== false) await calibrate(gw, st, o, { id, tree, items, missing, verdicts: data.requirements ?? [] }).catch(() => {});
  const issues = (data.issues ?? []).map((x) => String(x).trim()).filter(Boolean).slice(0, 10);
  const approve = review ? data.approve === true && !missing.length : !missing.length;
  if (review) info(`  ${approve ? `✓ approved${issues.length ? ` (notes: ${issues.join("; ")})` : ""}` : `✗ not approved: ${[...issues, ...missing.map((m) => `${m.id} ${m.why}`)].join("; ") || "no reason given"}`}`);
  else info(`  ${approve ? `✓ every requirement shown to hold (${items.length})` : `✗ ${missing.length} of ${items.length} not shown: ${missing.map((m) => `${m.id} ${m.why}`).join("; ")}`}`);
  return { by: id, approve, issues: review && !approve && !issues.length && !missing.length ? ["The reviewer did not approve but gave no reason."] : issues, missing, said: data.approve === true };
}

// `cli-baton dashboard`: one local page for everything cli-baton is doing on this machine. Running
// and queued relays (with the agent on each and how far it got), each agent's state, limit and
// reset time, what the relays spent, and every task's verification result. Loopback only; the
// page holds no data, and /dashboard.json needs the bearer token (passed in the URL fragment, which
// never reaches a server log), like `quota --serve`.
import { prReady, changedFiles, checkedOutBranch } from "./pr-ready.js";
import { refsStamp } from "./git-stamp.js";
import { gitSetupPlan, gitSetup, summarize } from "./git-setup.js";
import { many, NEEDS_YOU, windowLabel, limitName } from "./words.js";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { FINAL_STATUSES } from "./relay-status.js";
import { existsSync, realpathSync, readdirSync, statSync, openSync, readSync, closeSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, execFile } from "node:child_process";
import { stoppedSessions } from "./stopped-sessions.js";
import { ownerSession, continuationTargets, relayPlace } from "./continue.js";
import { readModelOrder } from "./model-order.js";
import { preferredTier } from "./tiers.js";
import { claudeProjectsDir } from "./locate.js";
import { join, resolve, basename, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { tokenMatches } from "./server.js";
import { listRelays, writeRelay, gitError } from "./relay.js";
import { keepWork, undoKeep, keepCheck, undoCheck, finishHalfway, keepPlace } from "./keep.js";
import { readQueue } from "./relay-queue.js";
import { readRegistry, pidAlive } from "./supervise.js";
import { quotaReport } from "./quota-view.js";
import { refreshClaudeUsage } from "./claude-usage.js";
import { trackRecordFor } from "./track-record.js";
import { learnerFor, checkMerges } from "./learn.js";
import { GatewayError } from "./errors.js";
import { readCookie, deviceCookie, allowedOrigins, allowedHosts, isPrivateAddress, pairLink, connectionOwner } from "./remote-access.js";
import { qrSvg } from "./qr.js";
import { readEvents as readEventLog } from "./events.js";
import { projectStateDir, openRelayLog, inGit } from "./project-folder.js";
import { NOT_THIS_WAY } from "./question.js";
import { pausedSince } from "./pause.js";
import { appView } from "./app-view.js";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

// The Windows app's screen (D-330): the files in ../app, and the two plain modules it shares with
// Node. Only these paths are served, looked up whole, so no request can reach another file.
const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "app");
const APP_TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
let appFiles = null;
/** The app's files by URL path: { "/app/app.js": "<file>", … }. Read once. */
export function appFileMap() {
  if (appFiles) return appFiles;
  const map = new Map();
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) walk(join(dir, e.name), `${rel}/${e.name}`);
      else if (APP_TYPES[extname(e.name)]) map.set(`${rel}/${e.name}`, join(dir, e.name));
    }
  };
  walk(APP_DIR, "/app");
  map.set("/app", join(APP_DIR, "index.html"));
  map.set("/app/", join(APP_DIR, "index.html"));
  const src = dirname(fileURLToPath(import.meta.url));
  for (const f of ["app-view.js", "app-sky.js", "words.js", "question.js", "test-commands.js"]) map.set(`/app/lib/${f}`, join(src, f));
  appFiles = map;
  return map;
}
// No inline script or style for the app: its own files only. data: for the glass's displacement map.
const APP_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// Finished includes the relays that stopped short of done: waiting for an approval that nobody
// could give, refused one, or not shown to do what was asked (D-142). Only "done" is success.
const FINISHED = FINAL_STATUSES;
const MAX_FINISHED = 30;

/** The project folders to show: every relay this machine registered, and the current folder. */
export function projectFolders({ registryDir = null, cwd = null } = {}) {
  // One folder spelled two ways (a link, or a Windows 8.3 short name) is one project, or its relays
  // would show, and be counted, twice (D-207). The first spelling seen is kept.
  const seen = new Map();
  const add = (p) => { const d = resolve(p); const k = folderKey(d); if (!seen.has(k)) seen.set(k, d); };
  if (cwd) add(cwd);
  if (registryDir) for (const r of Object.values(readRegistry(registryDir).relays ?? {})) if (r?.cwd) add(r.cwd);
  return [...seen.values()].filter((d) => existsSync(projectStateDir(d)));
}
/** A project's name as relays and their events record it: the folder's own name, not a link's or an 8.3 short name like AREPOW~1. */
export function projectName(p) {
  try { return basename(realpathSync.native(p)); } catch { return basename(p); }
}
/** A folder's one spelling: links and 8.3 short names resolved, case folded on Windows. */
function folderKey(p) {
  let d = p;
  try { d = realpathSync.native(p); } catch { /* gone: compare as written */ }
  return process.platform === "win32" ? d.toLowerCase() : d;
}

/** Why no relay can finish a stopped session (its folder has no git, D-295): { why, hint }; { work }: it worked on a project inside; or {}. Read once per stop. */
const places = new Map();
function noRelay(x, env = process.env) {
  if (inGit(x.cwd)) return {};
  const k = `${x.file}|${x.at}|${x.cwd}`;
  if (!places.has(k)) { if (places.size > 200) places.clear(); places.set(k, relayPlace(x.cwd, { from: x.tool, file: x.file ?? null, env })); }
  const p = places.get(k);
  return p.why ? { why: p.why, hint: p.hint, ...(p.noGit ? { noGit: true } : {}) } : { work: p.cwd };
}

// What setting up a folder would commit: looked at once, in the background, when the folder first shows, and kept
// until the button is pressed (found by trying it: looking at 3,000 files at every refresh held up the page).
// The page gets counts and what is left out, never the list of files.
const setupPlans = new Map();
function setupPlanFor(cwd) {
  const k = samePath(cwd), hit = setupPlans.get(k);
  // "Git is missing" isn't kept: once git is installed (Install Git on a Mac), the next look finds it (D-393).
  if (hit?.plan?.git === false) { setupPlans.delete(k); gitSetupPlan(cwd).then((p) => { setupPlans.set(k, { plan: p }); }, () => {}); return summarize(hit.plan); }
  if (hit) return hit.plan ? summarize(hit.plan) : null;
  if (setupPlans.size > 100) setupPlans.clear();
  const entry = { plan: null };
  setupPlans.set(k, entry);
  gitSetupPlan(cwd).then((p) => { entry.plan = p; }, () => setupPlans.delete(k));
  return null;
}

/** Where a relay is now: running (a live process), waiting for a reset, paused, or finished. */
function phase(st, alive) {
  if (FINISHED.has(st.status)) return "finished";
  if (st.status === "waiting" || (st.waitingUntil && st.status === "running" && alive)) return "waiting";
  if (st.status === "running") return alive ? "running" : "interrupted";
  return st.status ?? "unknown";
}

/**
 * Whether completion verification checked more than the relay's own test command: the test count
 * against the baseline, an acceptance check, a fresh checkout, or an agent that showed everything
 * asked for to hold. A relay run without it (an old state, or the library's baseline: false) passed
 * its tests and nothing else, and is shown so.
 */
function fullCheck(st, v) {
  const shown = Boolean(st.ledger?.items?.length) && askedRows(st.ledger).every((r) => r.met)
    && st.ledger.items.some((i) => (i.evidence ?? []).some((e) => e.ok && e.rev === st.ledger.rev && ["check", "verifier", "quote"].includes(e.kind)));
  return Boolean(shown || (st.baseline?.tests?.passed > 0) || v.checks?.length || v.clean || st.protect?.length);
}
// Folders of cli-baton's own runs (its worktrees, the bench, test temp folders): never offered for pickup.
const OWN_DIRS = /[\\/]cli-baton[\\/]worktrees[\\/]|cli-baton-real-repos-runs|[\\/]\.test-tmp[\\/]/i;
const samePath = (p) => { const r = resolve(String(p)).replace(/[\\/]+$/, ""); return process.platform === "win32" ? r.toLowerCase() : r; };
/** Whether `branch` is already in `into` (true), not yet (false), or gone (null: deleted, or merged and deleted). */
export function mergedInto(repo, branch, into) {
  return new Promise((ok) => execFile("git", ["-C", repo, "merge-base", "--is-ancestor", branch, into], { timeout: 10000, windowsHide: true }, (e) => ok(!e ? true : e.code === 1 ? false : null)));
}
// The same answer, asked again only when one of the two branches moved (found measuring the open app: 30 git
// processes at every refresh, for 30 finished tasks, while nothing changed).
const merges = new Map();
async function mergedIntoKept(repo, branch, into) {
  const key = `${repo}|${branch}|${into}`, stamp = refsStamp(repo, [branch, into]), hit = merges.get(key);
  if (stamp && hit?.stamp === stamp) return hit.merged;
  const merged = await mergedInto(repo, branch, into);
  if (stamp) { if (merges.size > 2000) merges.clear(); merges.set(key, { stamp, merged }); }
  return merged;
}
/** Runs `fn` over `list` two at a time, letting other requests through between each start (a process start holds the event loop a little). */
async function inTurn(list, fn, n = 2) {
  let next = 0;
  const one = async () => { while (next < list.length) { const x = list[next++]; await new Promise((ok) => setImmediate(ok)); await fn(x); } };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, one));
}
// Stopped sessions the user said not to finish, kept in the gateway's state folder (the last 200).
// `cli-baton dashboard` has no project state folder, only the shared one: dismissing a stopped session there
// answered 500 every time (D-313).
const dismissedFile = (gw) => { const dir = gw.stateDir ?? gw.sharedDir; return dir ? join(dir, "dashboard-dismissed.json") : null; };
/** Why nothing may start now (cli-baton is paused), in words, or null. */
function pausedWhy(gw) {
  const since = pausedSince(gw.sharedDir ?? null);
  return since ? `cli-baton is paused since ${new Date(since).toLocaleString()}, so nothing was started. Lift it with: cli-baton resume` : null;
}
export function dismissedSessions(gw) { const f = dismissedFile(gw); try { return f ? JSON.parse(readFileSync(f, "utf8")).sessions ?? [] : []; } catch { return []; } }
function dismissSession(gw, key) { const f = dismissedFile(gw); if (!f) return false; const list = [...new Set([...dismissedSessions(gw), key])].slice(-200); mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, JSON.stringify({ sessions: list })); return true; }
const isVerified = (r) => r.status === "done" && Boolean(r.verification?.ok && r.verification.full);

/** A text's first non-empty line, at most `max` characters. */
export function firstLine(text, max = 300) {
  const l = String(text ?? "").split(/\r?\n/).map((x) => x.trim()).find(Boolean) ?? "";
  return l.length > max ? `${l.slice(0, max - 1).trimEnd()}…` : l;
}
/**
 * When each turn ran, on which agent (D-330), for the app's timeline: a turn runs from the end of the
 * one before (or the relay's start) to its own end. The turn under way runs to now, only while its
 * process lives; a wait for a reset runs to the reset. Only times the relay recorded.
 */
export function turnSpans(st, now, alive) {
  const out = [];
  let from = Number.isFinite(st.startedAt) ? st.startedAt : null;
  const turns = st.turns ?? [];
  // A relay that took over a session: the agent that stopped comes first, up to where the relay begins.
  const w = st.pickedUp?.worked, end = Number.isFinite(from) ? Math.min(w?.to, from) : w?.to;
  if (Number.isFinite(w?.from) && end > w.from) out.push({ agent: st.pickedUp.tool, from: w.from, to: end });
  // Before the first turn the project's tests run once (and setup): getting ready, not nothing.
  const firstStart = Number.isFinite(turns[0]?.startedAt) ? turns[0].startedAt : st.inFlight && Number.isFinite(st.inFlight.startedAt) && !turns.length ? st.inFlight.startedAt : null;
  const noTests = st.verifyFrom === "none" ? { noTests: true } : {};
  if (Number.isFinite(from) && Number.isFinite(firstStart) && firstStart > from) out.push({ ready: true, ...noTests, from, to: firstStart });
  // Waits for a reset that ended, between the turns (D-352).
  const waits = (st.waits ?? []).filter((w) => Number.isFinite(w.from) && Number.isFinite(w.to) && w.to > w.from);
  const waitsBefore = (t) => { while (waits.length && waits[0].from < t) { const w = waits.shift(); out.push({ wait: true, from: w.from, to: w.to }); } };
  for (const t of turns) {
    // A turn runs from when it started (D-352); an older record has only its end, so it runs from the turn before.
    const start = Number.isFinite(t.startedAt) ? t.startedAt : from;
    if (Number.isFinite(start)) waitsBefore(start);
    if (Number.isFinite(start) && Number.isFinite(t.at) && t.at >= start) out.push({ agent: t.target ?? null, from: start, to: t.at });
    if (Number.isFinite(t.at)) from = t.at;
  }
  waitsBefore(Infinity);
  if (FINISHED.has(st.status) || !Number.isFinite(from)) return out;
  if (st.waitingUntil && st.waitingUntil > now && (st.status === "waiting" || alive)) out.push({ wait: true, from, to: st.waitingUntil });
  else if (alive && st.inFlight?.target) out.push({ agent: st.inFlight.target, from: Number.isFinite(st.inFlight.startedAt) ? st.inFlight.startedAt : from, to: now, live: true });
  else if (alive && st.status === "running" && !turns.length) out.push({ ready: true, ...noTests, from, to: now, live: true });
  return out;
}
/** A relay's question as the report gives it (D-355): counts, up to 20 changes as text, and how to see the rest. */
// The part of a line that differs, as [start, end], only where it fits that line.
const mark = (m, text) => (Array.isArray(m) && m.length === 2 && m.every(Number.isInteger) && typeof text === "string" && 0 <= m[0] && m[0] <= m[1] && m[1] <= text.length ? [m[0], m[1]] : null);
function questionRow(q) {
  const n = (x) => (Number.isFinite(x) ? x : 0), str = (x) => (x == null ? null : String(x));
  const kinds = new Set(["changed", "removed", "skipped", "deleted"]);
  return {
    tests: q.tests ?? null, changed: n(q.changed ?? q.tests), removed: n(q.removed), skipped: n(q.skipped), deleted: n(q.deleted), more: n(q.more),
    command: typeof q.command === "string" ? q.command.slice(0, 400) : null,
    changes: (q.changes ?? []).slice(0, 20).map((c) => ({ kind: kinds.has(c.kind) ? c.kind : "changed", file: String(c.file ?? ""), old: str(c.old), new: str(c.new), name: str(c.name), oldMark: mark(c.oldMark, c.old), newMark: mark(c.newMark, c.new) }))
  };
}
/** Each live requirement, whether its latest evidence held, and how it was shown, in words for the app. */
function askedRows(L) {
  return (L.items ?? []).filter((i) => i.status !== "superseded" && i.source !== "review").slice(0, 30).map((i) => {
    const ev = [...(i.evidence ?? [])].reverse().find((e) => e.rev === L.rev) ?? null;
    const q = ev?.quotes?.[0];
    const how = !ev ? "not shown yet"
      : ev.ok && ev.kind === "check" && ev.command ? `${String(ev.command).slice(0, 120)} passes`
      : ev.ok && q ? `shown in ${q.file} line ${q.line}${ev.quotes.length > 1 ? ` and ${ev.quotes.length - 1} more` : ""}`
      : String(ev.detail ?? "").replace(/`/g, "").slice(0, 160);
    return { text: String(i.text ?? "").slice(0, 300), met: Boolean(ev?.ok), how };
  });
}
/** What a relay is called: its id, or its branch when it works in your checkout and has none (D-297). */
const refOf = (st) => st.id ?? st.branch ?? null;
function relayRow(st, project, now, alive) {
  const p = phase(st, alive);
  const v = st.verification;
  const used = [...new Set((st.turns ?? []).map((t) => t.target))];
  return {
    project, id: st.id ?? null, ref: refOf(st), goal: st.goal ?? st.pickedUp?.task ?? null, branch: st.branch ?? null, status: st.status, phase: p,
    agent: st.inFlight?.target ?? null, agents: used, turns: st.turns?.length ?? 0, switches: st.switches?.length ?? 0,
    startedAt: st.startedAt ?? null, endedAt: st.endedAt ?? null, spans: turnSpans(st, now, alive),
    // Before the first turn: "tests" while the project's tests run once first, "setup" with no test command.
    // The agent checking the finished work right now, between turns.
    checkingBy: alive && st.status === "running" && !st.inFlight ? st.checkingBy ?? null : null,
    // What the agent is on right now (D-364): its file or command, the latest test count it saw, and when the turn
    // started and anything last happened. Only while its process runs.
    live: alive && st.status === "running" && st.inFlight ? (() => {
      // Notes from before this turn began (a process that stopped and was started again) are left out (D-364).
      const n = st.now && !(Number.isFinite(st.inFlight.startedAt) && Number.isFinite(st.now.at) && st.now.at < st.inFlight.startedAt) ? st.now : null;
      return { since: st.inFlight.startedAt ?? null, target: st.inFlight.target ?? null, at: n?.at ?? null, doing: n?.doing ?? null, file: n?.file ?? null, command: n?.command ?? null, tests: n?.tests ?? null };
    })() : null,
    preparing: alive && st.status === "running" && !st.inFlight && !st.turns?.length && !st.waitingUntil ? (st.verify && st.verifyFrom !== "none" && !st.baseline ? "tests" : "setup") : null, awaiting: st.pendingApproval && !FINISHED.has(st.status) ? (st.pendingApproval.kind === "review" ? "a review" : "a check of what was asked") : null, waitingUntil: st.waitingUntil && st.waitingUntil > now ? st.waitingUntil : null,
    // With no test command nothing ran, and "passed" was only the empty command's exit code (D-282).
    tests: st.verifyFrom === "none" ? null : st.turns?.at(-1)?.tests?.summary ?? st.baseline?.tests?.summary ?? null,
    spent: st.spent ?? { input: 0, output: 0, usd: 0 },
    spentChecks: st.spentBy?.checks ? st.spentBy.checks.input + st.spentBy.checks.output : 0,
    // Which brief the agents got (D-177): off, lean, standard, or standard with a reading of the goal.
    brief: st.brief?.variant ?? null, spentBrief: st.spentBy?.brief ? st.spentBy.brief.input + st.spentBy.brief.output : 0,
    apiUsd: Number.isFinite(st.spent?.apiUsd) ? st.spent.apiUsd : null, apiUnknown: st.spent?.apiUnknown ?? 0,
    verification: v ? { ok: Boolean(v.ok), full: fullCheck(st, v), noTests: st.verifyFrom === "none", note: v.note ?? null, problems: v.problems ?? [], checks: (v.checks ?? []).map((c) => ({ command: c.hidden ? `hidden: ${c.command}` : c.command, ok: c.exitCode === 0 })), clean: v.clean ? Boolean(v.clean.ok) : null, sha: v.sha ? String(v.sha).slice(0, 12) : null }
      : st.pendingVerification?.length ? { ok: false, full: false, problems: st.pendingVerification, note: null, checks: [], clean: null, sha: null } : null,
    // Relays from before D-168 stored git's progress lines in their message; shown without them.
    summary: st.summary ? gitError(st.summary) : null,
    // Why it stopped, written for the app (D-358); older relays have none.
    why: FINISHED.has(st.status) && typeof st.why === "string" ? st.why.slice(0, 200) : null,
    // Ready, with a question (D-355): it changed what existing tests expect, each change old and new.
    question: st.question?.kind === "test-changes" && FINISHED.has(st.status) ? questionRow(st.question) : null,
    // What was asked, in the person's words, and how each was shown (found by hand: the page listed nothing).
    asked: FINISHED.has(st.status) && st.ledger?.items?.length ? askedRows(st.ledger) : null,
    dismissed: Boolean(st.dismissedAt),
    // Put into the person's branch from the app (D-362), and whether that is still being finished or put back.
    kept: st.kept ? { into: st.kept.into, at: st.kept.at ?? null, how: st.kept.how } : null, halfway: Boolean(st.keeping || st.undoing), stopped: st.stopped?.left?.length ? { what: st.stopped.what === "undo" ? "undo" : "keep", left: st.stopped.left.slice(0, 20).map(String) } : null,
    // An in-place relay from before D-216 has no merge check: its target is the branch it started from.
    merge: st.merge ? { into: st.merge.into, clean: st.merge.clean, conflicts: st.merge.conflicts ?? [] } : !st.worktree && st.startBranch && st.branch ? { into: st.startBranch, clean: null, conflicts: [] } : null,
    // The draft pull request `relay --pr` or the Create PR button opened (D-185); https only.
    pr: typeof st.pr?.url === "string" && /^https:\/\/[^\s"'<>]+$/.test(st.pr.url) ? st.pr.url : null,
    // Why the last try to open one didn't (no GitHub remote, gh signed out …), so the page can say so:
    // it ran in the background, and otherwise only .clibaton/relay.log had the reason (found for real).
    prAt: st.pr?.at ?? null,
    prProblem: !st.pr?.url && typeof st.pr?.problem === "string" ? st.pr.problem.slice(0, 400) : null,
    // Why a relay couldn't run (D-194's broken links, no agent …): its summary's first line (D-198).
    unavailable: st.status === "unavailable" && st.summary ? firstLine(gitError(st.summary), 300) : null,
    // Tests that failed before it started (D-193), and whether --ignore-failing-before left them out.
    failingBefore: Array.isArray(st.failingBefore) ? st.failingBefore.length : 0,
    leftOut: Boolean(st.ignoreFailingBefore) && Array.isArray(st.failingBefore) && st.failingBefore.length > 0,
    // Tests that failed before the relay, that an agent says fail for a reason outside the code (D-197).
    outsideCode: Array.isArray(st.outsideCode) ? st.outsideCode.slice(-5).map((x) => ({ test: String(x.test ?? "").slice(0, 200), reason: String(x.reason ?? "").slice(0, 200), agent: x.agent ?? null })) : []
  };
}

const PICTURES = ["before", "after", "phone"];

/** The tasks saved for leftover usage (D-320), and the watcher's last word on them. */
async function laterTasks(gw) {
  const dir = gw.sharedDir ?? gw.state?.dir ?? null;
  if (!dir) return { tasks: [], status: null };
  try { const lo = await import("./later.js"); return { tasks: lo.readLater(dir).map((t) => ({ id: t.id, task: t.task, cwd: t.cwd, relayId: t.relayId ?? null, last: t.last ?? null, ended: t.ended ?? null })), status: lo.readLeftoverStatus(dir) }; } catch { return { tasks: [], status: null }; }
}

/** Hand-overs before the limit waiting for your press (D-319): "ask" mode's offers, until their limit resets. */
async function handOversOffered(gw, now) {
  const dir = gw.sharedDir ?? gw.state?.dir ?? null;
  if (!dir) return [];
  try { const ho = await import("./hand-over.js"); return ho.listRequests(ho.handOverDir(dir)).filter((r) => r.state === "offered" && (!r.resetsAt || r.resetsAt > now)).map((r) => ({ id: r.id, tool: r.tool, cwd: r.cwd, window: r.window, usedPercent: r.usedPercent, resetsAt: r.resetsAt, room: r.room ?? null })); } catch { return []; }
}

/**
 * Everything the page shows, as data. `cwds` are project folders (see projectFolders).
 * @returns {Promise<object>}
 */
// The event log and the settings file, read again only when they changed (found measuring the open app).
const keptFiles = new Map();
function keptBy(file, read) {
  let stamp = "-";
  try { const s = statSync(file); stamp = `${s.mtimeMs}|${s.size}|${s.ino}`; } catch { /* missing */ }
  const hit = keptFiles.get(file);
  if (hit?.stamp === stamp) return hit.v;
  const v = read();
  if (keptFiles.size > 50) keptFiles.clear();
  keptFiles.set(file, { stamp, v });
  return v;
}
const keptEvents = (dir) => (dir ? keptBy(join(dir, "events.jsonl"), () => readEventLog(dir)) : readEventLog(dir));

export async function dashboardReport(gw, { cwds = [], projects = null, now = Date.now(), quota = true, refresh = false, alive = pidAlive, sessions = true, learnMerges = true, events = true, readEvents = keptEvents } = {}) {
  // A project is a folder with its state in .clibaton, or (for the bench and embedders) any state folder.
  const list = projects ?? cwds.map((cwd) => ({ name: projectName(cwd), path: cwd, stateDir: projectStateDir(cwd) }));
  const relays = [], queued = [], states = [];
  for (const { name: project, path, stateDir } of list) {
    const view = { stateDir };
    const byId = new Map();
    for (const st of listRelays(view, { kept: true })) {
      states.push(st);
      const row = relayRow(st, project, now, st.pid ? alive(st.pid, st.writtenAt) : false);
      row.path = path ?? null;
      row.repo = st.repo ?? path ?? null;
      relays.push(row);
      if (st.id) byId.set(st.id, row);
    }
    const q = readQueue(view, { kept: true });
    if (q?.tasks) {
      const running = q.status === "running" && q.pid && alive(q.pid, q.writtenAt);
      for (const t of q.tasks) {
        if (byId.has(t.id)) { byId.get(t.id).queue = true; continue; } // started: shown as a relay
        if (FINISHED.has(t.status)) continue;
        queued.push({ project, path: path ?? null, id: t.id, goal: t.goal, status: t.status, notBefore: t.notBefore && t.notBefore > now ? t.notBefore : null, queueRunning: Boolean(running) });
      }
    }
  }
  const order = { running: 0, waiting: 1, interrupted: 2, paused: 3, finished: 9 };
  relays.sort((a, b) => (order[a.phase] ?? 5) - (order[b.phase] ?? 5) || (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0));
  const active = relays.filter((r) => r.phase !== "finished");
  const finished = relays.filter((r) => r.phase === "finished").slice(0, MAX_FINISHED);
  // Pictures of done work (D-321), as the done message took them.
  for (const r of finished) { if (!r.path || r.ref == null) continue; const dir = join(projectStateDir(r.path), "pictures", String(r.ref)); const have = PICTURES.filter((n) => existsSync(join(dir, `${n}.png`))); if (have.length) r.pictures = have; }
  // Done work still waiting to be merged (the last 7 days): its branch isn't in its target yet (D-174).
  await inTurn(finished.filter((r) => r.status === "done" && r.branch && r.merge?.into && r.repo && now - (r.endedAt ?? 0) < 7 * 86400000),
    async (r) => { r.merged = await mergedIntoKept(r.repo, r.branch, r.merge.into); });
  // Done work not merged yet: what it changed, and whether a pull request can be opened here (found by hand:
  // "Review" showed nothing to review, and "Open a pull request" failed without a word).
  const onBranch = new Map();
  await inTurn(finished.filter((r) => r.merged === false && !r.pr), async (r) => {
    r.changed = await changedFiles(r.repo, r.merge.into, r.branch, r.endedAt ?? null).catch(() => null);
    // Which branch the folder is on, so "Keep the work" can say where it goes (one read per folder).
    if (!onBranch.has(r.repo)) onBranch.set(r.repo, checkedOutBranch(r.repo).catch(() => null));
    r.checkedOut = await onBranch.get(r.repo);
    const ready = await prReady(r.repo, gw.env ?? process.env).catch(() => ({ ok: false, why: null }));
    r.prReady = ready.ok; r.prWhy = ready.ok ? null : ready.why ?? null;
  });
  // Claude Code and Codex sessions that stopped at a usage limit and nothing finished: one click
  // starts `relay --pickup` there (D-174). Sessions cli-baton ran itself are never offered.
  let stopped = [];
  if (sessions) {
    try {
      const picked = new Set(states.map((x) => x.pickedUp?.nativeId).filter(Boolean).map(String));
      const busy = new Set(active.filter((r) => r.phase === "running" || r.phase === "waiting").map((r) => samePath(r.path ?? "")));
      const gone = new Set(dismissedSessions(gw));
      stopped = stoppedSessions({ env: gw.env ?? process.env, now, handled: (tool, id) => picked.has(String(id)) || gone.has(`${tool}|${id}`) || Boolean(ownerSession(gw, id)) })
        .filter((x) => !OWN_DIRS.test(x.cwd)).map((x) => ({ ...x, busy: busy.has(samePath(x.cwd)), ...noRelay(x, gw.env) }));
    } catch { stopped = []; }
    // A folder that isn't a git project yet: what "Set it up" would commit, shown before it is pressed.
    for (const x of stopped) if (x.noGit) x.gitSetup = setupPlanFor(x.cwd);
  }

  // Agents: each target's state from the gateway, and its provider's official usage windows.
  let providers = [];
  if (quota) { try { providers = (await quotaReport(gw, { refresh })).providers; } catch { providers = []; } }
  const byProvider = new Map(providers.map((p) => [p.provider, p]));
  // A limit hit in Claude Code itself (cli-baton wasn't running it) is in Claude Code's own logs,
  // read only: the window and when it resets. Claude reports no percentage there (D-168).
  const claudeWall = readClaudeWall(gw.env, now);
  // What each CLI's editing turns run with (D-188): auto, full, safe, or auto → safe on a CLI too old for it.
  let perms = [];
  try { perms = (await gw.permissionModes?.()) ?? []; } catch { perms = []; }
  const permOf = new Map(perms.map((p) => [p.adapter, p.label]));
  const agents = gw.status().targets.map((t) => {
    const p = byProvider.get(t.provider);
    // A window that has reset since it was read says nothing about now (found for real: "seven_day ·
    // 100% used" beside "ready", with a reset 40 hours ago). Only windows still open count (D-167).
    const open = (p?.windows ?? []).filter((x) => !x.resetsAt || x.resetsAt > now);
    open.sort((a, b) => Number(Boolean(b.blocking)) - Number(Boolean(a.blocking)) || (b.usedPercent ?? 0) - (a.usedPercent ?? 0));
    const windows = open.map((w) => ({ name: w.name, usedPercent: w.usedPercent ?? null, resetsAt: w.resetsAt ?? null, readAt: p?.seenAt ?? null }));
    const w = windows[0] ?? null;
    const stale = !w && (p?.windows ?? []).length > 0;
    return {
      target: t.target, adapter: t.adapter, provider: t.provider, model: t.model ?? null, state: t.state, permissions: permOf.get(t.adapter) ?? null,
      until: t.until ?? null, code: t.code ?? null, reason: t.reason ?? null, agentMode: Boolean(t.capabilities?.agentMode),
      window: w, windows,
      ...(t.adapter === "claude" && claudeWall && t.state === "ready" ? { claudeWall } : {}),
      ...(stale ? { usageNote: "reset since its last reading; no fresh reading yet" } : {}),
      predictedWall: p?.predictedWall ?? null
    };
  });

  // Spending: what each relay's turns reported (tokens, and dollars where the backend prices them).
  const spending = { total: { input: 0, output: 0, usd: 0 }, byAgent: {} };
  for (const r of relays) for (const k of ["input", "output", "usd"]) spending.total[k] += Number(r.spent?.[k]) || 0;
  spending.checks = relays.reduce((n, r) => n + (r.spentChecks || 0), 0);
  // At API list prices (D-173): what subscriptions don't show. Runs with no known price are counted.
  spending.apiUsd = relays.reduce((n, r) => n + (r.apiUsd || 0), 0);
  spending.apiUnknown = relays.reduce((n, r) => n + (r.apiUnknown || 0), 0);
  // Relays from before API prices were recorded: their tokens aren't in the API figure, and the page says so.
  const unpriced = relays.filter((r) => r.apiUsd == null && ((r.spent?.input || 0) + (r.spent?.output || 0)) > 0);
  spending.unpriced = { relays: unpriced.length, tokens: unpriced.reduce((n, r) => n + r.spent.input + r.spent.output, 0) };
  for (const st of states) {
    for (const t of st.turns ?? []) {
      const a = (spending.byAgent[t.target] ??= { turns: 0, input: 0, output: 0, usd: 0, apiUsd: 0, unpriced: 0 });
      a.turns++; a.input += Number(t.usage?.input) || 0; a.output += Number(t.usage?.output) || 0; a.usd += Number(t.usage?.usd) || 0;
      // A turn with no API price (from before prices were recorded, or a model with none) is counted, not left out silently.
      if (Number.isFinite(t.usage?.apiUsd)) a.apiUsd += t.usage.apiUsd; else a.unpriced++;
    }
  }

  const verified = relays.filter((r) => r.verification);
  // What the verified work was worth at API prices, and per task (only relays that recorded a price).
  const good = relays.filter((r) => isVerified(r) && r.apiUsd != null);
  spending.verified = { count: relays.filter(isVerified).length, priced: good.length, apiUsd: good.reduce((n, r) => n + r.apiUsd, 0) };
  const eventData = events ? eventView(gw.state?.dir ?? gw.sharedDir ?? null, relays, readEvents) : { recent: [], byRelay: {} };
  return {
    at: now,
    // Since when cli-baton is paused (D-256), or null: the app shows it first (D-330).
    paused: pausedSince(gw.sharedDir ?? gw.state?.dir ?? null),
    // A settings file that can't be read stops all work (D-266): the app says so, with a way to start over.
    settingsUnreadable: await (async () => { try { const st = await import("./settings.js"), file = st.settingsFile(gw.env ?? process.env), why = keptBy(file, () => st.whyUnreadable(file)); return why ? { file, why } : null; } catch { return null; } })(),
    // Nothing to show yet (D-206): the page shows how to start instead of empty sections.
    firstVisit: relays.length === 0 && queued.length === 0 && stopped.length === 0 && eventData.recent.length === 0,
    counts: { running: active.filter((r) => r.phase === "running").length, waiting: active.filter((r) => r.phase === "waiting").length, interrupted: active.filter((r) => r.phase === "interrupted" && !r.dismissed).length, queued: queued.length, finished: relays.length - active.length, verified: verified.filter(isVerified).length },
    relays: active, queued, finished, agents, spending, stopped, handOvers: await handOversOffered(gw, now), later: await laterTasks(gw),
    // The order agents are used in for work, and where it comes from (D-182).
    order: (() => { try { const saved = readModelOrder(gw); return { ids: continuationTargets(gw, null), skip: saved?.skip ?? [], why: saved?.order.length ? "your order (cli-baton models)" : preferredTier(gw.env ?? process.env, { adapter: "claude" }).why }; } catch { return null; } })(),
    trackRecord: (() => { try { return trackRecordFor(gw).table(); } catch { return []; } })(),
    // What cli-baton learned from its own relays (D-178); merges are checked first, at most every 10 minutes.
    learned: await (async () => { try { if (learnMerges) await checkMerges(gw); return learnerFor(gw).summary(); } catch { return null; } })(),
    projects: list.map((p) => ({ name: p.name, path: p.path ?? null })),
    // Relay events (D-189): the last 20, and each running relay's last 3. One read of the log.
    events: eventData
  };
}

/** The relay a row or an event belongs to, as "<project>|<relay id or branch>". */
const relayKey = (project, relay) => `${project ?? ""}|${relay ?? ""}`;

/**
 * The events the page shows (D-189), from one read of events.jsonl: the 20 newest, newest first,
 * and the 3 newest of each relay still running. Events of dismissed relays are left out.
 */
export function eventView(dir, relays, read = readEventLog) {
  if (!dir) return { recent: [], byRelay: {} };
  let all = [];
  try { all = read(dir) ?? []; } catch { all = []; }
  const dismissed = new Set(relays.filter((r) => r.dismissed).map((r) => relayKey(r.project, r.id ?? r.branch)));
  const running = new Set(relays.filter((r) => r.phase !== "finished" && !r.dismissed).map((r) => relayKey(r.project, r.id ?? r.branch)));
  const kept = all.filter((e) => !dismissed.has(relayKey(e.project, e.relay)));
  const byRelay = {};
  for (let i = kept.length - 1; i >= 0; i--) {
    const k = relayKey(kept[i].project, kept[i].relay);
    if (!running.has(k)) continue;
    const list = (byRelay[k] ??= []);
    if (list.length < 3) list.push(kept[i]);
  }
  return { recent: kept.slice(-20).reverse(), byRelay };
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>cli-baton</title><style>
:root{--bg:#fbfbfa;--fg:#1d1d1b;--muted:#6b6b66;--line:#e4e3de;--ok:#2f7d4f;--warn:#b26b00;--bad:#b3261e;--bar:#e9e8e3;--chip:#f1f0ec}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecebe6;--muted:#9a9993;--line:#2c2c2a;--ok:#5cc58a;--warn:#e0a03a;--bad:#ff7a70;--bar:#2a2a28;--chip:#222220}}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,sans-serif;background:var(--bg);color:var(--fg)}main{max-width:980px;margin:0 auto;padding:24px 16px 48px}
button,select,input{font:inherit;font-size:13px;color:var(--fg);background:var(--chip);border:1px solid var(--muted);border-radius:6px;padding:4px 10px}button{cursor:pointer}button:hover{border-color:var(--fg)}button:disabled{opacity:.55;cursor:default}
h1{font-size:20px;margin:0 0 2px}h2{font-size:15px;margin:28px 0 10px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.04em}p.sub{color:var(--muted);margin:0 0 8px}p.sub.bad{color:var(--bad);font-weight:600;position:sticky;top:0;z-index:2;background:var(--bg);padding:8px 0}.muted.bad{color:var(--bad)}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin:14px 0 0}.stat{border:1px solid var(--line);border-radius:10px;padding:10px 14px;min-width:120px}.stat b{display:block;font-size:22px}.stat span{font-size:13px;color:var(--muted)}
.card{border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:0 0 10px}.pics{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin:8px 0 4px}.pics .pic{background:none;border:0;padding:0;margin:0;cursor:zoom-in;text-align:left;max-width:100%}.pic img{display:block;max-height:120px;max-width:100%;border:1px solid var(--line);border-radius:6px}.pic.big{cursor:zoom-out}.pic.big img{max-height:none}.row{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}.goal{font-weight:600}
.muted{color:var(--muted);font-size:13px}.chip{display:inline-block;background:var(--chip);border-radius:6px;padding:1px 7px;font-size:12px;margin:2px 4px 0 0}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}.st{font-size:13px;font-weight:600;white-space:nowrap}
.bar{height:6px;background:var(--bar);border-radius:3px;overflow:hidden;margin-top:6px}.fill{height:100%}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:600;font-size:13px}
ul{margin:6px 0 0 18px;padding:0}button.copy{font-size:12px;margin-left:6px}.act button.copy{font-size:13px;margin:0 6px 0 0}details summary{cursor:pointer}.act{margin-top:6px}code{font-size:12px}.empty{color:var(--muted);font-size:14px}
.start ol{margin:8px 0 0 20px;padding:0}.start li{margin:0 0 12px}.start pre{margin:4px 0 0;padding:8px 10px;background:var(--chip);border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere}.start pre code{font-size:13px}
#act1{display:flex;flex-direction:column}#act1[hidden]{display:none}#act1.busy #runsec{order:-1}.gone{color:var(--muted);font-size:13px;border-style:dashed}
.evs{margin-top:6px;font-size:13px}.ev{padding:1px 0}
svg.qr{display:block;width:240px;max-width:100%;margin:10px 0;border-radius:6px}#pairbox input{font-size:22px;letter-spacing:.2em;width:8em;padding:8px}.code{font-size:28px;font-weight:700;letter-spacing:.15em}
@media (max-width:640px){#act1.busy #runsec{order:0}main{padding:14px 10px 40px;overflow-wrap:anywhere}.act button,#pairbox button,#devices button,#settings button,#rc{display:block;width:100%;min-height:44px;padding:10px 16px;font-size:16px;margin:6px 0}button.copy{display:none}.start button.copy{display:block;width:100%;min-height:44px;margin:6px 0 0;font-size:16px}.act .rs{display:block;margin-top:4px}.row{flex-direction:column;gap:2px}.st{white-space:normal}.stat{min-width:0;flex:1 1 30%;padding:8px}.stat b{font-size:18px}table,tbody,tr,td{display:block;width:100%;max-width:100%}table{font-size:14px}th,tr:first-child:has(th){display:none}select,input{min-height:40px;font-size:16px;max-width:100%}tr{border:1px solid var(--line);border-radius:10px;padding:6px 10px;margin:0 0 8px}td{border:0;padding:3px 0;overflow-wrap:anywhere}td[data-label]::before{content:attr(data-label);display:block;color:var(--muted);font-size:12px}code{word-break:break-all}#pairbox input{width:100%}}</style></head><body><main>
<h1>cli-baton</h1><p class="sub" id="sub">Loading…</p><div id="pairbox" hidden><p>Enter the 6-digit code shown on the computer running <code>cli-baton dashboard</code>.</p><form id="pairform"><input id="paircode" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required aria-label="pairing code"> <button type="submit">Pair this device</button></form><p class="muted" id="pairmsg"></p></div><div class="stats" id="stats"></div>
<div id="start" hidden></div><div id="act1"><div><h2>Needs you</h2><div id="needs"></div></div>
<div id="runsec"><h2>Running and waiting</h2><div id="relays"></div></div>
<h2>Queued</h2><div id="queued"></div>
<div id="laterwrap" hidden><h2>Saved for leftover usage</h2><p class="muted" id="laternote"></p><div id="later"></div></div>
<h2>Recent</h2><div id="recent"></div></div>
<h2>Agents</h2><p class="muted" id="order"></p><div id="agents"></div><p class="muted" id="rcwrap"><button id="rc" type="button">Refresh Claude usage</button> <span id="rcs">asks Claude Code for its usage, which costs nothing; only if that fails, one tiny Claude call (Haiku, one word) uses a sliver of the usage it reads</span></p>
<div id="setwrap" hidden><h2>Settings</h2><p class="muted" id="setnote"></p><p id="setphone"></p><div id="settings"></div></div>
<div id="devwrap" hidden><h2>Devices</h2><div id="devices"></div></div>
<div id="act2"><h2>Spending</h2><div id="spend"></div>
<h2>Verification</h2><div id="finished"></div>
<h2>What cli-baton learned</h2><div id="learned"></div></div>
</main><script>
const token=new URLSearchParams(location.hash.slice(1)).get("token")||localStorage.getItem("clibaton-token")||"";
if(token)try{localStorage.setItem("clibaton-token",token);history.replaceState(null,"",location.pathname)}catch{}
const $=(id)=>document.getElementById(id);
// Only what changed is drawn again: a button replaced between press and release swallows the click, and the keyboard loses its place.
const drawn={};const put=(id,h)=>{if(drawn[id]!==h){drawn[id]=h;$(id).innerHTML=h}};
const auth=()=>token?{authorization:"Bearer "+token}:{};
const esc=(s)=>String(s??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const rel=(t)=>{if(!t)return"";const d=t-Date.now(),a=Math.abs(d),m=Math.round(a/60000),h=Math.floor(m/60);if(!m)return d>0?"in under a minute":"just now";const s=h>=48?Math.round(h/24)+" days":h?h+"h "+(m%60)+"m":m+"m";return d>0?"in "+s:s+" ago"};
const at=(t)=>t?new Date(t).toLocaleString([], {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}):"";
const num=(n)=>Number(n||0).toLocaleString();const usd=(n)=>n?"$"+Number(n).toFixed(2):"";
const cnt=(n,w)=>n+" "+w+(Number(n)===1?"":"s");
const WHY=${JSON.stringify(NEEDS_YOU)};
${windowLabel}
${limitName}
const PH={running:["ok","running"],waiting:["warn","waiting for a reset"],interrupted:["bad","interrupted"],paused:["warn","paused"]};
const ST={done:["ok","done"],stuck:["bad","stuck"],limit:["warn","stopped at a limit"],unavailable:["bad","couldn't run"],"needs-review":["warn","not done: needs a review"],"changes-requested":["bad","not done: changes requested"],unverified:["bad","not done: not shown to do what was asked"]};
function verif(v,status){if(!v)return'<div class="muted">not verified yet</div>';
 const head=v.ok&&!v.full?'<span class="warn">~ '+(v.noTests?'there are no tests, and nothing else was checked':'its tests pass, nothing more was checked')+'</span>':v.ok&&status==="done"?'<span class="ok">✓ verified</span>':v.ok?'<span class="ok">✓ verification passed</span>':'<span class="bad">✗ not verified</span>';
 const checks=v.checks.map((c)=>'<span class="chip '+(c.ok?"ok":"bad")+'">'+(c.ok?"✓ ":"✗ ")+esc(c.command)+'</span>').join("");
 const clean=v.clean===null?"":'<span class="chip '+(v.clean?"ok":"bad")+'">'+(v.clean?"✓":"✗")+' fresh checkout</span>';
 return '<div>'+head+(v.sha?' <span class="muted">on '+esc(v.sha)+'</span>':'')+(v.note?' <span class="muted">· '+esc(v.note)+'</span>':'')+'</div>'+(checks||clean?'<div>'+checks+clean+'</div>':'')+(v.problems.length?'<ul>'+v.problems.map((p)=>'<li class="muted">'+esc(p)+'</li>').join("")+'</ul>':'')}
// Relay events (D-189): one line each, with a relative time.
let EV={recent:[],byRelay:{}};
function why(r){return (r.unavailable?'<div class="muted why">'+esc(r.unavailable)+'</div>':'')+(r.failingBefore?'<div class="muted">'+(r.leftOut?r.failingBefore+(r.failingBefore===1?' test':' tests')+' left out (failed before it started)':r.failingBefore+(r.failingBefore===1?' test':' tests')+' failed before it started')+'</div>':'')}
function evLine(e,where){const w=where?esc(e.project||"?")+': ':'';const t='<span class="muted">'+rel(e.at)+'</span> ';
 if(e.type==="relay-started")return t+w+'started'+(e.goal?': '+esc(e.goal):'');
 if(e.type==="turn-finished")return t+w+'turn '+esc(e.turn)+' on '+esc(e.agent||"?")+(e.tests?' · tests: '+esc(e.tests):'')+(e.apiUsd?' · ≈'+usd(e.apiUsd):'');
 if(e.type==="agent-switched")return t+w+'switched '+esc(e.from)+' → '+esc(e.to)+(e.reason?' ('+esc(e.reason)+')':'');
 if(e.type==="needs-you")return t+w+'<span class="warn">needs you</span>: '+esc(WHY[e.reason]||e.reason)+(e.until?' until '+at(e.until):'');
 if(e.type==="done")return t+w+'<span class="'+(e.verified?'ok':'warn')+'">done'+(e.verified?', verified':', not verified')+'</span> in '+esc(cnt(e.turns,"turn"));
 return t+w+esc(e.type)}
function relay(r){const ph=r.phase==="waiting"&&r.awaiting?["warn","waiting for "+r.awaiting]:PH[r.phase]||(r.status==="done"&&r.verification&&r.verification.ok&&r.verification.full?["ok","done and verified"]:null)||ST[r.status]||["",r.status];
 const where=esc(r.project)+(r.branch?' · <code>'+esc(r.branch)+'</code>':'');
 const now=r.agent?(r.phase==="interrupted"?'was on <b>'+esc(r.agent)+'</b> when it stopped':'on <b>'+esc(r.agent)+'</b> now'):r.waitingUntil?'resumes '+rel(r.waitingUntil):'';
 const spend=r.spent&&(r.spent.input||r.spent.output)?num(r.spent.input+r.spent.output)+' tokens'+(r.spentChecks?' ('+num(r.spentChecks)+' on checks)':'')+(r.apiUsd?' · ≈'+usd(r.apiUsd)+' at API prices':'')+(r.spent.usd?' · '+usd(r.spent.usd):''):'';
 return '<div class="card"><div class="row"><span class="goal">'+gl(r)+'</span><span class="st '+ph[0]+'">'+esc(ph[1])+'</span></div>'+
 '<div class="muted">'+where+' · '+(r.turns===1?"1 turn":r.turns?r.turns+" turns":"no turns yet")+(r.agents.length?' on '+r.agents.map(esc).join(", "):'')+(r.switches?' · switched '+r.switches+'×':'')+(now?' · '+now:'')+(r.tests?' · tests: '+esc(r.tests):'')+(spend?' · '+spend:'')+(r.brief?' · brief: '+esc(r.brief)+(r.spentBrief?' ('+num(r.spentBrief)+' tokens)':''):'')+(r.startedAt?' · started '+rel(r.startedAt):'')+'</div>'+why(r)+
 (r.phase==="interrupted"?'<div class="muted">its process stopped (a crash, a reboot or a kill) before it finished; <code>cli-baton relay --resume-all</code> picks it up where it was</div>'+'<div class="muted"><button type="button" class="resume" data-path="'+esc(r.path)+'" data-id="'+esc(r.ref)+'">Resume</button> <span class="rs">'+esc(said[(r.path??"")+"|"+(r.ref??"")]||"")+'</span></div>':'')+(r.phase==="finished"?pics(r)+verif(r.verification,r.status)+(r.summary?'<details><summary class="muted">summary</summary><div class="muted" style="white-space:pre-line">'+esc(r.summary)+'</div></details>':''):(r.verification?verif(r.verification,r.status):''))+(r.merge&&r.merge.clean!==null?'<div class="muted">'+(r.merge.clean?'merges cleanly into '+esc(r.merge.into):'conflicts with '+esc(r.merge.into)+' in '+r.merge.conflicts.map(esc).join(", "))+'</div>':'')+(r.phase!=="finished"&&(EV.byRelay[(r.project||"")+"|"+(r.id||r.branch||"")]||[]).length?'<div class="evs">'+EV.byRelay[(r.project||"")+"|"+(r.id||r.branch||"")].map((e)=>'<div class="ev">'+evLine(e,false)+'</div>').join("")+'</div>':'')+'</div>'}
let shownAt=null;
// The server is gone (its terminal was closed, the computer slept): old numbers must not pass for live ones (D-282).
const GONE="the dashboard has stopped. Start it again with: cli-baton dashboard";
function lost(){$("sub").className="sub bad";$("sub").textContent="The dashboard has stopped."+(shownAt?" What you see is from "+new Date(shownAt).toLocaleTimeString()+".":"")+" Start it again with: cli-baton dashboard"}
const tick=()=>load().then(null,lost);
async function load(){const res=await fetch("/dashboard.json",{headers:auth()});
 if(res.status===401){const j=await res.json().catch(()=>({}));if(j.pair){$("sub").textContent="This device isn't paired yet.";$("pairbox").hidden=false;return}$("sub").textContent="Open the link printed by cli-baton dashboard (it carries the token).";return}
 $("pairbox").hidden=true;const d=await res.json();devices(d.access);shownAt=d.at;$("sub").className="sub";$("sub").textContent=d.projects.length+(d.projects.length===1?" project":" projects")+" · updated "+new Date(d.at).toLocaleTimeString();
 const first=Boolean(d.firstVisit);$("start").hidden=!first;$("start").innerHTML=first?start():"";$("act1").hidden=first;$("act2").hidden=first;$("stats").hidden=first;
 const c=d.counts;$("stats").innerHTML=[["running",c.running],["waiting",c.waiting],...(c.interrupted?[["interrupted",c.interrupted]]:[]),["queued",c.queued],["finished",c.finished],["done and verified",c.verified]].map(([k,v])=>'<div class="stat"><b>'+v+'</b><span>'+k+'</span></div>').join("");
 EV=d.events||{recent:[],byRelay:{}};$("recent").innerHTML=EV.recent.length?'<div class="evs">'+EV.recent.map((e)=>'<div class="ev">'+evLine(e,true)+'</div>').join("")+'</div>':'<p class="empty">No relay events yet.</p>';
 last=d;drawAll();
 $("queued").innerHTML=d.queued.length?'<table><tr><th>task</th><th>project</th><th>state</th></tr>'+d.queued.map((q)=>'<tr><td>'+esc(q.goal)+'</td><td>'+esc(q.project)+'</td><td>'+(q.notBefore?'waits for a reset, '+rel(q.notBefore):esc(q.status))+(q.queueRunning?'':' <span class="muted">(queue not running)</span>')+'</td></tr>').join("")+'</table>':'<p class="empty">Nothing queued.</p>';
 $("order").innerHTML=d.order&&d.order.ids.length?'Order for work: <b>'+d.order.ids.map(esc).join(" → ")+'</b> · '+esc(d.order.why)+(d.order.skip.length?' · never: '+d.order.skip.map(esc).join(", "):'')+' · change it with <code>cli-baton models --order …</code>':'';
 $("rcwrap").hidden=!d.agents.some((a)=>a.adapter==="claude");
 $("agents").innerHTML=!d.agents.length?'<p class="empty">No coding agent found. Install one (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode or Pi) and sign in to it; <code>cli-baton doctor</code> shows how.</p>':'<table><tr><th>agent</th><th>state</th><th>limit</th><th>reset</th></tr>'+d.agents.map((a)=>{const st=a.claudeWall?["warn","at its limit (in Claude Code)"]:a.state==="ready"?["ok","ready"]:a.state==="cooling"?["warn","at its limit"]:a.state==="over-budget"?["warn","over budget"]:["bad",a.state];
  const windows=a.windows??(a.window?[a.window]:[]);
  const entries=a.claudeWall?[null,...windows]:windows.length?windows:[null];
  return entries.map((w,i)=>{const u=w&&w.usedPercent!=null?w.usedPercent:null;const col=u==null?"":u>=95?"var(--bad)":u>=75?"var(--warn)":"var(--ok)";
  const lim=!w&&a.claudeWall?esc(limitName(a.claudeWall.window))+' <span class="muted">· seen '+rel(a.claudeWall.seenAt)+' in the Claude Code log</span>':w?esc(limitName(w.name))+(u!=null?' · '+u+'% used'+(w.readAt?' <span class="muted">· read '+rel(w.readAt)+'</span>':'')+'<div class="bar"><div class="fill" style="width:'+Math.min(100,u)+'%;background:'+col+'"></div></div>':''):'<span class="muted">'+(a.usageNote?esc(a.usageNote):a.adapter==="claude"?"reported during calls":"no official signal")+'</span>';
  const reset=!w&&a.claudeWall?at(a.claudeWall.resetsAt)+' <span class="muted">('+rel(a.claudeWall.resetsAt)+')</span>':!w&&a.until?at(a.until)+' <span class="muted">('+rel(a.until)+')</span>':w&&w.resetsAt?at(w.resetsAt)+' <span class="muted">('+rel(w.resetsAt)+')</span>':'';
  return '<tr>'+(i?'':'<td rowspan="'+entries.length+'"><b>'+esc(a.target)+'</b><div class="muted">'+esc(a.provider)+(a.model?' · '+esc(a.model):'')+'</div>'+(a.permissions?'<div class="muted perm">permissions: '+esc(a.permissions)+'</div>':'')+'</td><td rowspan="'+entries.length+'" class="'+st[0]+'">'+st[1]+(a.code&&a.state!=="ready"?'<div class="muted">'+esc(a.code)+'</div>':'')+'</td>')+'<td>'+lim+(!i&&a.predictedWall?'<div class="muted">at this pace, limit '+rel(a.predictedWall)+'</div>':'')+'</td><td>'+reset+'</td></tr>'}).join("")}).join("")+'</table>';
 const s=d.spending;const rows=Object.entries(s.byAgent);
 $("spend").innerHTML=(s.verified&&s.verified.priced&&s.verified.apiUsd?'<p><b>'+cnt(s.verified.count,"task")+' done and verified</b> · about '+usd(s.verified.apiUsd)+' of work at API prices, '+usd(s.verified.apiUsd/s.verified.priced)+' per verified task'+(s.verified.priced<s.verified.count?' <span class="muted">(of the '+s.verified.priced+' that recorded a price)</span>':'')+'</p>':'')+'<p>'+num(s.total.input)+' input and '+num(s.total.output)+' output tokens across the relays shown'+(s.total.usd?', '+usd(s.total.usd)+' priced':'')+(s.checks?', '+num(s.checks)+' of them on checking the work':'')+'.'+(s.apiUsd?' <b>At API prices: about '+usd(s.apiUsd)+'</b>'+(s.apiUnknown?' <span class="muted">('+cnt(s.apiUnknown,"run")+' with no known API price)</span>':'')+'.':'')+(s.unpriced&&s.unpriced.relays?' <span class="muted">Not included: '+cnt(s.unpriced.relays,"earlier relay")+', '+num(s.unpriced.tokens)+' tokens, run before API prices were recorded.</span>':'')+' <span class="muted">Subscriptions bill no price per call; the API figure is what the same work would cost on the API (for Claude the figure Claude Code reports, for Codex the OpenAI list prices).</span></p>'+(rows.length?'<table><tr><th>agent</th><th>turns</th><th>tokens</th><th>billed</th><th>at API prices</th></tr>'+rows.map(([k,v])=>'<tr><td>'+esc(k)+'</td><td>'+v.turns+'</td><td>'+num(v.input+v.output)+'</td><td>'+(usd(v.usd)||'<span class="muted">–</span>')+'</td><td>'+(v.apiUsd?'≈'+usd(v.apiUsd):'<span class="muted">–</span>')+(v.unpriced?' <span class="muted">('+(v.unpriced===v.turns?'no turn priced':v.unpriced+' of '+v.turns+' turns not priced')+')</span>':'')+'</td></tr>').join("")+'</table>':'');
 $("finished").innerHTML=d.finished.length?d.finished.map(relay).join(""):'<p class="empty">No finished task yet.</p>';
 $("learned").innerHTML=learned(d.learned);labelCells()}
// On a phone each table row is stacked (D-190): give every cell its column's name to show above it.
function labelCells(){if(!document.querySelectorAll)return;for(const t of document.querySelectorAll("table")){const h=[...t.querySelectorAll("th")].map((x)=>x.textContent);for(const r of t.rows)if(r.cells.length===h.length)[...r.cells].forEach((c,i)=>{if(c.tagName==="TD"&&h[i])c.setAttribute("data-label",h[i])})}}
function learned(l){if(!l||!l.relays)return'<p class="empty">Nothing yet: cli-baton learns from relays as they finish, and from whether you merge their branches.</p>';
 const k=l.kinds.map((k)=>'<tr><td>'+esc(k.kind)+(k.few?' <span class="muted">('+k.relays+' relay'+(k.relays===1?'':'s')+': too few to be sure)</span>':'')+'</td><td>'+(k.best?esc(k.best.arm)+' <span class="muted">'+Math.round(k.best.mean*100)+'% over '+k.best.n+'</span>':'<span class="muted">–</span>')+'</td><td>'+(Object.entries(k.briefs).map(([v,b])=>esc(v)+': '+b.firstTurnDone+'/'+b.relays).join(", ")||'<span class="muted">–</span>')+'</td><td>'+k.verified+' verified, '+k.merged+' merged</td></tr>').join("");
 const c=l.checkers.map((c)=>'<span class="chip '+(c.n>=3&&c.trust<0.5?'bad':'')+'">'+esc(c.id)+' '+Math.round(c.trust*100)+'%'+(c.n<3?' (few)':'')+'</span>').join("");
 return '<table><tr><th>kind of task</th><th>best start</th><th>brief: done on turn 1</th><th>results</th></tr>'+k+'</table>'+(c?'<p class="muted">Checker trust: '+c+'</p>':'')}
// A pairing code stays until it is used or too old. It used to go at the next refresh (D-300).
let access=null,pcode=null;
function codeOut(a){if(pcode&&pcode.ok&&(pcode.expiresAt<=Date.now()||a.devices.some((x)=>!pcode.had.includes(x.id))))pcode=null;if(!pcode)return "";
 return pcode.ok?(pcode.qr?'<span class="muted">Point your phone camera at this and open the link, or type the address and the code.</span>'+pcode.qr:"")+'code <span class="code">'+esc(pcode.code)+'</span> <span class="muted">· good for one device until '+new Date(pcode.expiresAt).toLocaleTimeString()+'</span>':'<span class="bad">'+esc(pcode.error)+'</span>'}
function devices(a){access=a;if(!a){$("devwrap").hidden=false;put("devices",'<p class="muted">To open this page on your phone, on the same Wi-Fi: stop this dashboard (Ctrl+C) and start it with <code>cli-baton dashboard --lan</code> '+copy("cli-baton dashboard --lan","copy")+'. Then point your phone camera at the square code it shows.</p>');return}$("devwrap").hidden=false;
 const list=a.devices.length?'<table><tr><th>device</th><th>paired</th><th>last seen</th><th></th></tr>'+a.devices.map((x)=>'<tr><td>'+esc(x.name)+(x.id===a.you?' <span class="muted">(this one)</span>':'')+'</td><td>'+at(x.createdAt)+'</td><td>'+(x.lastSeenAt?rel(x.lastSeenAt):'')+'</td><td><button type="button" class="revoke" data-id="'+esc(x.id)+'">Revoke</button></td></tr>').join("")+'</table>':'<p class="empty">No device paired yet.</p>';
 put("devices",(a.urls.length?'<p class="muted">Open on the other device: '+a.urls.map((u)=>'<code>'+esc(u)+'</code>').join(" or ")+'</p>':'')+(a.via==="token"?'<p><button type="button" id="newcode">Pair a device</button> </p><div id="codeout">'+codeOut(a)+'</div>':'')+list)}
async function newCode(){const r=await fetch("/pair/code",{method:"POST",headers:auth()});const j=await r.json().catch(()=>({}));
 pcode={...j,error:j.error||r.status,had:access.devices.map((x)=>x.id)};devices(access)}
// Opened from the QR code: the code is filled in, and the person still presses the button.
function scanned(){const c=new URLSearchParams(location.hash.slice(1)).get("pair")||"";if(!/^[0-9]{6}$/.test(c))return;$("paircode").value=c;$("pairmsg").textContent="The code is filled in: press the button.";history.replaceState(null,"",location.pathname)}
scanned();if(typeof addEventListener==="function")addEventListener("hashchange",scanned);
async function pair(e){e.preventDefault();$("pairmsg").textContent="pairing…";
 const r=await fetch("/pair",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:$("paircode").value,name:/iPhone|iPad/.test(navigator.userAgent)?"iPhone":/Android/.test(navigator.userAgent)?"Android":"browser"})});
 const j=await r.json().catch(()=>({}));if(j.ok){$("pairmsg").textContent="";load().then(null,()=>{})}else $("pairmsg").textContent=j.reason||j.error||("not paired ("+r.status+")")}
if($("pairform"))$("pairform").onsubmit=pair;
const said={},asks={},since={};const line1=(s)=>{const l=String(s||"").split("\\n").map((x)=>x.trim()).find(Boolean)||"";return l.length>240?l.slice(0,239)+"…":l};
// A long goal is cut to about 200 characters; the whole of it shows on hover (D-216: a paragraph-long goal filled a card).
const gl=(r)=>{const g=String(r.goal||"(picked up session)");return g.length>200?'<span title="'+esc(g)+'">'+esc(g.slice(0,197).trimEnd())+'…</span>':esc(g)};
const dis=(r)=>r.ref&&r.path?' <button type="button" class="dismiss" data-path="'+esc(r.path)+'" data-id="'+esc(r.ref)+'" aria-label="Dismiss: leave it out of this list; nothing is deleted" title="leave it out of this list; nothing is deleted">Dismiss</button>':'';
const copy=(text,label)=>'<button type="button" class="copy" data-copy="'+esc(text)+'">'+esc(label||"copy")+'</button>';
// A command to paste is offered only when every name in it is plain (D-361): a branch, a relay's id and a folder come
// from a project's files and an agent's work, and a shell would run what they say.
const plainName=(s)=>/^(?!-)[\\w./+@-]+$/.test(String(s??"")),plainDir=(s)=>Boolean(s)&&!/["$\`%!;&|<>\\r\\n]/.test(String(s)),webLink=(u)=>/^https:\\/\\/[^\\s"'<>]+$/.test(String(u??""));
function oc(r){return (r.outsideCode||[]).map((x)=>'<div class="muted outside">'+esc(x.agent||"An agent")+' says <code>'+esc(x.test)+'</code> fails because '+esc(x.reason)+'</div>').join("")}
const NEXT={unavailable:1,stuck:1,unverified:1,"needs-review":1,"changes-requested":1,limit:1};
const QUICKSTART="https://github.com/blakpantherg2127-debug/cli-baton/blob/main/docs/QUICKSTART.md";
const STEPS=[["Check which agents are installed and signed in","cli-baton doctor","A ✓ for each agent it found. A missing one comes with the command that installs it."],["When Claude Code or Codex stops at its limit, carry on with another agent","cli-baton continue","Run it in the project's folder. <code>--show</code> first prints the handoff the next agent reads, and costs nothing."],["Give it a task to finish on its own branch, with tests after every turn",'cli-baton relay "Add a --json flag to the report command" --verify "npm test"',"Run it in a git project with tests. It shows up on this page as it runs."]];
function start(){return '<div class="card start"><b>Nothing here yet. Three steps to start:</b><ol>'+STEPS.map(([t,cmd,n])=>'<li>'+esc(t)+'<pre><code>'+esc(cmd)+'</code></pre>'+copy(cmd,"copy")+'<div class="muted">'+n+'</div></li>').join("")+'</ol><div class="muted">Every step, with what you should see: <a href="'+QUICKSTART+'" target="_blank" rel="noopener">the quickstart</a>. This page fills in as soon as a relay runs or an agent stops at its limit.</div></div>'}
const prKey=(r)=>"pr|"+(r.path??"")+"|"+(r.ref??"");
function prButton(r){const k=prKey(r),at=' data-path="'+esc(r.path)+'" data-id="'+esc(r.ref)+'"';
 return asks[k]?' <div class="ask" role="group">This pushes the branch to GitHub and opens a draft pull request there. <button type="button" class="openpr" data-at="'+esc(r.prAt||"")+'"'+at+'>Yes, open it</button> <button type="button" class="nopr"'+at+'>Cancel</button></div>':' <button type="button" class="askpr"'+at+'>Create PR</button>'}
function needs(d){const out=[],card=(k,h)=>out.push([k,h]);
 for(const h of d.handOvers||[]){const k="h|"+h.id;
  card(k,'<div class="card"><div class="row"><span class="goal">'+(h.tool==="claude"?"Claude Code":"Codex")+' has used '+esc(h.usedPercent)+'% of its '+esc(limitName(h.window))+' limit</span><span class="st warn">nearly at its limit</span></div><div class="muted">'+esc(h.cwd||"")+(h.resetsAt?' · resets '+rel(h.resetsAt):'')+'</div><div class="act"><button type="button" class="handover" data-id="'+esc(h.id)+'">Hand over now</button> <span class="rs muted">'+esc(said[k]||"the session is asked to finish its step and stop, then a relay carries on"+(h.room?" on "+h.room:""))+'</span></div></div>')}
 for(const s of d.stopped||[]){const k="p|"+s.tool+"|"+s.sessionId;
  card(k,'<div class="card"><div class="row"><span class="goal">'+esc(s.ask||"(no request found in the log)")+'</span><span class="st warn">'+({codex:"Codex",agy:"Antigravity",opencode:"OpenCode"}[s.tool]||"Claude Code")+' stopped at its '+esc(limitName(s.window))+' limit</span></div>'+
  '<div class="muted">'+esc(s.cwd)+' · '+rel(s.at)+(s.until?' · its limit resets '+rel(s.until):'')+'</div>'+(s.note?'<div class="muted">'+esc(s.note)+'</div>':'')+'<div class="act">'+(s.busy?'<span class="muted">a relay is already running in that folder</span>':(s.why?copy("cli-baton continue","copy: cli-baton continue"):'<button type="button" class="pickup" data-cwd="'+esc(s.cwd)+'" data-tool="'+esc(s.tool)+'" data-session="'+esc(s.sessionId)+'">Finish it unattended</button>')+' <button type="button" class="dismiss-session" data-key="'+esc(s.tool+"|"+s.sessionId)+'" aria-label="Dismiss: leave it out of this list; nothing is deleted" title="leave it out of this list; nothing is deleted">Dismiss</button> <span class="rs muted">'+esc(said[k]||(s.why?"cli-baton can't finish it by itself: "+s.why+". "+(s.hint||""):"another agent finishes it on a new branch in that folder, and checks it after every turn"))+'</span>')+'</div></div>')}
 for(const r of d.relays.filter((r)=>r.phase==="interrupted"&&!r.dismissed))card("i|"+r.path+"|"+r.ref,'<div class="card"><div class="row"><span class="goal">'+gl(r)+'</span><span class="st bad">interrupted</span></div><div class="muted">'+esc(r.project)+'</div><div class="act"><button type="button" class="resume" data-path="'+esc(r.path)+'" data-id="'+esc(r.ref)+'">Resume</button>'+dis(r)+' <span class="rs muted">'+esc(said[(r.path??"")+"|"+(r.ref??"")]||"")+'</span></div></div>');
 for(const r of d.finished.filter((r)=>r.merged===false&&!r.dismissed)){const k=prKey(r);if(k in since&&since[k]!==String(r.prAt||"")){delete said[k];delete since[k]}
  card(k,'<div class="card"><div class="row"><span class="goal">'+gl(r)+'</span><span class="st ok">done'+(r.verification&&r.verification.ok&&r.verification.full?' and verified':'')+', not merged yet</span></div><div class="muted">'+esc(r.project)+' · <code>'+esc(r.branch)+'</code> → '+esc(r.merge.into)+(r.merge.clean===null?'':r.merge.clean?' · merges cleanly':' · conflicts in '+r.merge.conflicts.map(esc).join(", "))+'</div>'+pics(r)+'<div class="act">'+(plainDir(r.repo)&&plainName(r.branch)&&plainName(r.merge.into)?copy('git -C "'+r.repo+'" diff '+r.merge.into+'...'+r.branch,'copy review command')+copy('git -C "'+r.repo+'" merge '+r.branch,'copy merge command'):'')+(r.pr?(webLink(r.pr)?' <a class="prlink" href="'+esc(r.pr)+'" target="_blank" rel="noopener noreferrer">pull request</a>':' <span class="muted">pull request: '+esc(r.pr)+'</span>'):(r.ref&&r.path?prButton(r):''))+dis(r)+' <span class="rs muted">'+esc(said["pr|"+(r.path??"")+"|"+(r.ref??"")]||"")+'</span></div>'+(r.prProblem&&!(k in since)?'<div class="muted prproblem">No pull request yet: '+esc(r.prProblem)+'</div>':'')+'</div>')}
 for(const r of d.finished.filter((r)=>NEXT[r.status]&&r.ref&&r.path&&!r.dismissed&&Date.now()-(r.endedAt||0)<7*86400000))card("f|"+r.path+"|"+r.ref,'<div class="card"><div class="row"><span class="goal">'+gl(r)+'</span><span class="st '+(ST[r.status]||[""])[0]+'">'+esc((ST[r.status]||["",r.status])[1])+'</span></div>'+(r.summary?'<div>'+esc(line1(r.summary))+'</div>':'')+'<div class="muted">'+esc(r.project)+(r.status==="unavailable"?' · <code>cli-baton doctor</code> shows what is missing; then resume it':' · say what you want, and it carries on from its branch')+'</div>'+oc(r)+'<div class="act">'+(plainDir(r.path)&&plainName(r.ref)?copy('cd "'+r.path+'"; cli-baton relay --resume --id '+r.ref+(r.status==="unavailable"?'':' --correct "<what you want>"'),'copy the command'):'')+dis(r)+'</div></div>');
 return out}
let last=null,shownCards=[],mouseAt=0;
const over=()=>Date.now()-mouseAt<15000;
function withGaps(cards){if(!over())return cards;const now=new Map(cards),out=[],kids=$("needs").children||[];
 shownCards.forEach(([k,h],i)=>{if(now.has(k)){out.push([k,now.get(k)]);now.delete(k)}else out.push([k,h.startsWith('<div class="card gone"')?h:'<div class="card gone" style="height:'+(kids[i]?kids[i].offsetHeight:60)+'px">No longer in this list</div>'])});
 for(const x of now)out.push(x);return out}
function drawLater(d){const L=d.later||{tasks:[]},w=$("laterwrap");if(!w)return;w.hidden=!L.tasks.length;if(!L.tasks.length)return;
 $("laternote").textContent=L.status&&L.status.why?"Nothing started "+rel(L.status.at)+": "+L.status.why+".":L.status&&L.status.started?"Last started "+rel(L.status.at)+".":"cli-baton later \"<task>\" adds one; they start only on usage that would otherwise go unused (use-leftover).";
 put("later",L.tasks.map((t)=>'<div class="card"><div class="row"><span class="goal">'+esc(t.task)+'</span>'+(t.ended?'<span class="st warn">not started again: '+esc(t.ended)+'. Edit it to try again</span>':t.relayId?'<span class="st muted">started'+(t.last?", stopped because "+esc(t.last):"")+'</span>':'')+'</div><div class="muted">'+esc(t.cwd)+'</div><div class="act"><button type="button" class="later-edit" data-id="'+esc(t.id)+'" data-task="'+esc(t.task)+'">Edit</button> <button type="button" class="later-rm" data-id="'+esc(t.id)+'">Remove</button></div></div>').join(""))}
function drawNeeds(){if(!last)return;shownCards=withGaps(needs(last));put("needs",shownCards.length?shownCards.map((x)=>x[1]).join(""):'<p class="empty">Nothing needs you.</p>')}
{const n=$("needs");if(n.addEventListener){for(const t of ["pointermove","pointerdown"])n.addEventListener(t,(e)=>{if(e.pointerType==="mouse")mouseAt=Date.now()});n.addEventListener("pointerleave",()=>{if(mouseAt){mouseAt=0;drawAll()}})}}
/** The cards, and what runs above them: left as it is while the mouse is on the cards, or it would move them. */
// Pictures of done work (D-321): small, and at full size after a click. They need the token, so they are fetched.
const picCache={},picBig={};
function pics(r){return r.pictures&&r.pictures.length?'<div class="pics">'+r.pictures.map((n)=>{const u="/picture?project="+encodeURIComponent(r.path)+"&id="+encodeURIComponent(r.ref)+"&name="+n;return '<button type="button" class="pic'+(picBig[u]?' big':'')+'" data-u="'+esc(u)+'" title="'+n+': click for full size, and again for small"><img alt="'+n+'" data-pic="'+esc(u)+'"'+(picCache[u]?' src="'+esc(picCache[u])+'"':'')+'><span class="muted">'+n+'</span></button>'}).join("")+'</div>':''}
async function loadPics(){for(const img of document.querySelectorAll?[...document.querySelectorAll("img[data-pic]")]:[]){const u=img.dataset.pic;if(img.getAttribute("src"))continue;if(!picCache[u]){try{const r=await fetch(u,{headers:auth()});if(!r.ok)continue;picCache[u]=URL.createObjectURL(await r.blob())}catch{continue}}img.src=picCache[u]}}
function drawAll(){if(!last)return;setTimeout(()=>{loadPics().then(null,()=>{})},0);drawNeeds();if(over())return;drawLater(last);
 const shown=last.relays.filter((r)=>!r.dismissed);$("act1").className=shown.some((r)=>r.phase==="running"||r.phase==="waiting")?"busy":"";
 put("relays",shown.length?shown.map(relay).join(""):'<p class="empty">No relay is running.</p>')}
async function openPr(b){const k="pr|"+b.dataset.path+"|"+b.dataset.id,at=b.dataset.at||"";delete asks[k];since[k]=at;said[k]="starting…";drawNeeds();
 try{const r=await fetch("/pr",{method:"POST",headers:{...auth(),"content-type":"application/json"},body:JSON.stringify({project:b.dataset.path,id:b.dataset.id})});const j=await r.json().catch(()=>({}));
  if(j.ok)said[k]="opening the pull request…";else{delete since[k];said[k]="not started: "+(j.reason||j.error||r.status)}}
 catch(e){delete since[k];said[k]="not started: "+e.message}
 drawNeeds();load().then(null,()=>{})}
function askPr(b,yes){const k="pr|"+b.dataset.path+"|"+b.dataset.id;if(yes)asks[k]=1;else delete asks[k];delete said[k];drawNeeds();const f=[...document.querySelectorAll(yes?"button.nopr":"button.askpr")].find((x)=>x.dataset.path===b.dataset.path&&x.dataset.id===b.dataset.id);if(f&&f.focus)f.focus()}
async function post(path,body){try{await fetch(path,{method:"POST",headers:{...auth(),"content-type":"application/json"},body:JSON.stringify(body)})}catch{}tick()}
async function pickup(b){const k="p|"+b.dataset.tool+"|"+b.dataset.session,s=b.parentNode.querySelector(".rs");b.disabled=true;said[k]="starting…";if(s)s.textContent=said[k];
 try{const r=await fetch("/pickup",{method:"POST",headers:{...auth(),"content-type":"application/json"},body:JSON.stringify({cwd:b.dataset.cwd,tool:b.dataset.tool,session:b.dataset.session})});const j=await r.json().catch(()=>({}));
  said[k]=j.ok?"started (pid "+j.pid+"); log: "+(j.log||".clibaton/relay.log in that folder"):"not started: "+(j.reason||j.error||r.status)}
 catch(e){said[k]="not started: "+e.message}
 if(s)s.textContent=said[k];load().then(null,()=>{})}
async function resume(b){const k=b.dataset.path+"|"+b.dataset.id,s=b.parentNode.querySelector(".rs");b.disabled=true;said[k]="starting…";if(s)s.textContent=said[k];
 try{const r=await fetch("/resume",{method:"POST",headers:{...auth(),"content-type":"application/json"},body:JSON.stringify({project:b.dataset.path,id:b.dataset.id})});const j=await r.json().catch(()=>({}));
  said[k]=j.ok?"resumed (pid "+j.pid+"); log: "+(j.log||".clibaton/relay.log"):"not resumed: "+(j.reason||j.error||r.status)}
 catch(e){said[k]="not resumed: "+e.message}
 if(s)s.textContent=said[k];b.disabled=false;load().then(null,()=>{})}
if(document.addEventListener)document.addEventListener("click",(e)=>{const t=e.target&&e.target.closest?e.target:null;if(!t)return;const pb=t.closest("button.pic");if(pb&&pb.dataset&&pb.dataset.u){const u=pb.dataset.u;picBig[u]=!picBig[u];pb.classList.toggle("big",picBig[u]);return}const sv=t.closest("button.setsave");if(sv&&sv.dataset&&sv.dataset.name)return saveSetting(sv.dataset.name,false);const rs=t.closest("button.setreset");if(rs&&rs.dataset&&rs.dataset.name)return saveSetting(rs.dataset.name,true);const b=t.closest("button.resume");if(b)return resume(b);const p=t.closest("button.pickup");if(p)return pickup(p);const ap=t.closest("button.askpr");if(ap)return askPr(ap,true);const np=t.closest("button.nopr");if(np)return askPr(np,false);const op=t.closest("button.openpr");if(op)return openPr(op);const x=t.closest("button.dismiss");if(x)return post("/dismiss",{project:x.dataset.path,id:x.dataset.id});const xs=t.closest("button.dismiss-session");if(xs)return post("/dismiss",{session:xs.dataset.key});const le=t.closest("button.later-edit");if(le){const v=window.prompt?window.prompt("The task:",le.dataset.task):null;if(v&&v.trim())return post("/later",{id:le.dataset.id,task:v.trim()});return}const lr=t.closest("button.later-rm");if(lr)return post("/later",{id:lr.dataset.id,remove:true});const ho=t.closest("button.handover");if(ho){said["h|"+ho.dataset.id]="asking the session to finish its step…";return post("/hand-over",{id:ho.dataset.id})}const rv=t.closest("button.revoke");if(rv)return post("/devices/revoke",{id:rv.dataset.id});if(t.id==="newcode")return newCode();const c=t.closest("button.copy");if(c&&navigator.clipboard){navigator.clipboard.writeText(c.dataset.copy).then(()=>{c.textContent="copied"},()=>{c.textContent="copy failed"})}});
$("rc").onclick=async()=>{const b=$("rc");b.disabled=true;$("rcs").textContent="asking Claude…";
 try{const r=await fetch("/refresh-claude",{method:"POST",headers:auth()});const j=await r.json();
  $("rcs").textContent=j.ok?(j.free?"read just now from Claude Code, at no cost":j.throttled?"refreshed under a minute ago; showing that reading":"refreshed just now with one small call on "+j.target):("not refreshed: "+(j.reason||j.error||r.status));await load();}
 catch(e){$("rcs").textContent="not refreshed: "+e.message}finally{setTimeout(()=>{b.disabled=false},60000)}};
// Settings (D-266): the same list as \`cli-baton settings\`; changed only from this computer's own page.
let setMsg=null;
function setInput(x,can){const dis=can?"":" disabled";const v=Array.isArray(x.value)?x.value.join(", "):x.value==null?"":String(x.value);
 if(x.type==="bool")return '<select data-set="'+esc(x.name)+'" aria-label="'+esc(x.label)+'"'+dis+'><option value="on"'+(x.value?" selected":"")+'>on</option><option value="off"'+(x.value?"":" selected")+'>off</option></select>';
 if(x.type==="choice")return '<select data-set="'+esc(x.name)+'" aria-label="'+esc(x.label)+'"'+dis+'>'+x.choices.map((c)=>'<option'+(c===x.value?" selected":"")+'>'+esc(c)+'</option>').join("")+'</select>';
 return '<input data-set="'+esc(x.name)+'" value="'+esc(v)+'" placeholder="'+esc(x.default)+'" aria-label="'+esc(x.label)+'"'+dis+'>'}
let setData=null;
async function loadSettings(){const r=await fetch("/settings.json",{headers:auth()});if(!r.ok)return;setData=await r.json();drawSettings()}
function drawSettings(){const j=setData;if(!j)return;$("setwrap").hidden=false;
 $("setnote").textContent=(j.broken?j.broken+" ":"")+(j.canChange?"Each takes effect for the next relay and the next limit. A project's clibaton.config.json can make them stricter for its folder (cli-baton settings there shows it).":"Settings are changed on the computer running cli-baton; this device can only read them.");
 const ph=j.phone||[];$("setphone").innerHTML=ph.length?'Phone messages go to '+ph.map(esc).join(", ")+'.':'Phone messages are not set up. On this computer, open a terminal and run <code>cli-baton notify setup</code> '+copy("cli-baton notify setup","copy")+': it asks which app and sends a test message.';
 $("settings").innerHTML='<table><tr><th>setting</th><th>value</th><th>from</th><th></th></tr>'+j.settings.map((x)=>{const m=setMsg&&setMsg.name===x.name?setMsg:null;return '<tr><td><b>'+esc(x.label)+'</b><div class="muted">'+esc(x.help)+'</div></td><td>'+setInput(m&&!m.ok&&m.typed!=null?{...x,value:m.typed}:x,j.canChange)+'</td><td class="muted">'+esc(x.from==="user"?"your settings":x.from)+'</td><td>'+(j.canChange?'<button type="button" class="setsave" data-name="'+esc(x.name)+'">Save</button>'+(x.from==="user"?' <button type="button" class="setreset" data-name="'+esc(x.name)+'">Default</button>':''):'')+(m?'<div role="status" class="muted'+(m.ok?'':' bad')+'">'+esc(m.text)+'</div>':'')+'</td></tr>'}).join("")+'</table>'}
async function saveSetting(name,reset){const el=document.querySelector('[data-set="'+name+'"]');const body=reset?{name,reset:true}:{name,value:el?el.value:""};
 const typed=reset?null:body.value;
 try{const r=await fetch("/settings",{method:"POST",headers:{...auth(),"content-type":"application/json"},body:JSON.stringify(body)});const j=await r.json().catch(()=>({}));setMsg={name,typed,ok:Boolean(j.ok),text:j.ok?(j.text||"Saved."):"Not saved: "+(j.reason||j.error||r.status)}}
 catch{setMsg={name,typed,ok:false,text:"Not saved: "+GONE}}
 // Drawn again, so the button you pressed is a new one: keep the keyboard where it was.
 await loadSettings().catch(drawSettings);const again=document.querySelector('button.setsave[data-name="'+name+'"]');if(again&&again.focus)again.focus()}
load().catch((e)=>{e instanceof TypeError&&/fetch|network/i.test(e.message)?lost():$("sub").textContent="Could not load: "+e.message});loadSettings().catch(()=>{});setInterval(tick,10000);</script></body></html>`;

/**
 * Starts `cli-baton relay --resume --id <id>` in `cwd` as a detached background process, with the
 * node and the cli-baton this dashboard runs on; its output goes to .clibaton/relay.log. Returns { pid }.
 */
/** Runs `cli-baton <args>` detached, with the node and the cli-baton this dashboard runs on (D-330). */
export function launchCliCommand(args, { node = process.execPath, entry = process.argv[1] } = {}) {
  const child = spawn(node, [entry, ...args], { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", () => {});
  child.unref();
  return { pid: child.pid };
}

export function launchResume({ cwd, id, extra = [], node = process.execPath, entry = process.argv[1], spawnFn = spawn, env = process.env, waitMs = 2500 }) {
  const { fd: log, path, shown } = openRelayLog(cwd);
  let from = 0;
  try { from = statSync(path).size; } catch { /* a new log */ }
  try {
    // Never through a shell (D-365): a person's words in `extra` reach cli-baton as one argument each.
    const child = spawnFn(node, [entry, "relay", "--resume", "--id", String(id), ...extra], { cwd, env, stdio: ["ignore", log, log], detached: true, windowsHide: true, shell: false });
    // Whether it really started: one that ends at once with an error says why, so the words aren't called received.
    const started = new Promise((done) => {
      const t = setTimeout(() => done({ ok: true }), waitMs);
      child.on("error", (e) => { clearTimeout(t); done({ ok: false, why: e?.message ?? "it couldn't start" }); });
      child.on("exit", (code) => {
        clearTimeout(t);
        if (code === 0) return done({ ok: true });
        let said = "";
        try { said = readFileSync(path, "utf8").slice(from); } catch { /* no log */ }
        const line = said.split(/\r?\n/).map((l) => l.replace(/^\[[A-Z_]+\]\s*/, "").trim()).filter((l) => l && !/^hint:|go to sleep|carries on/.test(l)).at(-1);
        done({ ok: false, why: (line ?? `it ended at once (exit code ${code})`).slice(0, 200) });
      });
    });
    child.unref();
    return { pid: child.pid, log: shown, started };
  } finally { closeSync(log); }
}

/**
 * Starts `cli-baton relay --open-pr --id <id>` in `cwd`, detached, with the node and the cli-baton
 * this dashboard runs on; output to .clibaton/relay.log. Returns { pid } (D-185).
 */
export function launchOpenPr({ cwd, id, node = process.execPath, entry = process.argv[1] }) {
  const { fd: log, shown } = openRelayLog(cwd);
  try {
    const child = spawn(node, [entry, "relay", "--open-pr", "--id", String(id)], { cwd, stdio: ["ignore", log, log], detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
    return { pid: child.pid, log: shown };
  } finally { closeSync(log); }
}

/**
 * Starts `cli-baton relay --pickup --supervise --from <tool> --file <log>` in `cwd`, detached, with
 * the node and the cli-baton this dashboard runs on; output to .clibaton/relay.log. Returns { pid }.
 */
export function launchPickupRelay({ cwd, tool, file, node = process.execPath, entry = process.argv[1] }) {
  const { fd: log, shown } = openRelayLog(cwd);
  try {
    const child = spawn(node, [entry, "relay", "--pickup", "--supervise", "--from", String(tool), "--file", String(file)], { cwd, stdio: ["ignore", log, log], detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
    return { pid: child.pid, log: shown };
  } finally { closeSync(log); }
}

/** Opens a folder in the computer's own file manager, with no shell between. */
export function openFolderHere(path) {
  const [bin, args] = process.platform === "win32" ? ["explorer.exe", [path]] : process.platform === "darwin" ? ["open", [path]] : ["xdg-open", [path]];
  const child = spawn(bin, args, { stdio: "ignore", detached: true, windowsHide: false });
  child.on("error", () => {});
  child.unref();
}

/** What a person typed for an agent (D-365): { words } trimmed, or { why } when it can't be passed on. */
function personsWords(v) {
  if (v == null) return { words: "" };
  if (typeof v !== "string") return { why: "the words must be text" };
  const words = v.replace(/\r\n/g, "\n").trim();
  if (words.length > 4000) return { why: "That is more than 4,000 characters; say it shorter." };
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(words)) return { why: "The words have characters that can't be passed on (control characters)." };
  return { words };
}

function readBody(req, limit = 16384) {
  return new Promise((ok, fail) => {
    let size = 0; const parts = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { fail(Object.assign(new Error("request too large"), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on("end", () => ok(Buffer.concat(parts).toString("utf8")));
    req.on("error", fail);
  });
}

/** Starts the dashboard. Returns { url, close }. `launch` starts a resumed relay (see launchResume); tests pass their own. */
export async function serveDashboard({ gateway, token, host = "127.0.0.1", port = 4120, cwds = () => [], alive, launch = launchResume, phoneWaitMs = 30000, launchPickup = launchPickupRelay, launchPr = launchOpenPr, launchCli = launchCliCommand, openFolder = openFolderHere, remote = null, now: clock = Date.now, peerOwner = (req) => connectionOwner(req.socket), me = typeof process.getuid === "function" ? process.getuid() : null }) {
  if (!LOOPBACK.has(host)) throw new GatewayError(`refusing to listen on ${host}: the dashboard is loopback only`, { code: "CONFIG_INVALID" });
  if (!token) throw new GatewayError("the dashboard needs a token", { code: "CONFIG_INVALID" });
  // Another device (D-186): only with remote set (dashboard --lan or --tailscale), only private LAN
  // addresses, and only a device paired with a one-time code (or the token) may read or act.
  const lanHosts = remote?.lanHosts ?? [];
  for (const h of lanHosts) if (!isPrivateAddress(h)) throw new GatewayError(`refusing to listen on ${h}: only a private LAN address (10.x, 172.16-31.x, 192.168.x or an IPv6 fd00::/8 address) can be used`, { code: "CONFIG_INVALID" });
  if (remote && !remote.pairing) throw new GatewayError("reaching the dashboard from another device needs pairing", { code: "CONFIG_INVALID" });
  let lastLive = 0, reading = null;
  // One-time codes (D-349): `cli-baton app` opens the browser with one, not the token, since a command line can be
  // read by every user of the computer. The page trades it for the token once, within a minute.
  const onceCodes = new Map();
  const resumed = new Map(); // `${path}|${id}` → pid of the process this dashboard started (or "starting")
  const prOpening = new Map(); // the same for Create PR (D-185): one at a time per relay
  let phone = null; // phone messages being set up from the page (D-366)
  const keeping = new Set(); // Keep it and Undo it, one at a time per folder (D-362)
  const isAlive = alive ?? pidAlive;
  let origins = new Set(), hosts = new Set();
  const loopbackPeer = (req) => LOOPBACK.has(String(req.socket.remoteAddress ?? "").replace(/^::ffff:/, ""));
  /** Who is asking: the token holder, a paired device, or nobody. */
  const who = (req) => {
    if (tokenMatches(req.headers.authorization, token)) return { via: "token" };
    const d = remote ? remote.pairing.verify(readCookie(req.headers.cookie)) : null;
    return d ? { via: "device", device: d } : null;
  };
  /**
   * May this request go on? A POST also needs a page of this dashboard as its Origin: always for a
   * paired device (its cookie is sent by the browser on its own, which is what CSRF uses), and for
   * the token whenever an Origin is sent. With remote on, the Host must be one of ours too.
   */
  const allow = (req, { post = false, auth = true } = {}) => {
    if (!hosts.has(String(req.headers.host ?? "").toLowerCase())) return { status: 421, error: "unknown host" };
    const w = auth ? who(req) : { via: "none" };
    if (!w) return { status: 401, error: "token required", pair: Boolean(remote) };
    if (post) {
      const o = req.headers.origin;
      if (o ? !origins.has(String(o).toLowerCase()) : w.via !== "token") return { status: 403, error: "this request didn't come from a page of this dashboard" };
    }
    return { ok: true, ...w };
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const sec = { "cache-control": "no-store", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:" };
    const send = (status, body, extra = {}) => { res.writeHead(status, { ...sec, "content-type": "application/json", ...extra }); return res.end(JSON.stringify(body)); };
    const refuse = (a) => send(a.status, { error: a.error, ...(a.pair ? { pair: true } : {}) });
    try {
      // Only this computer's own names for it (and, with --lan or --tailscale, those), also on this computer: a web
      // page renamed to 127.0.0.1 (DNS rebinding) got the page's files from it (D-345).
      if (!hosts.has(String(req.headers.host ?? "").toLowerCase())) return send(421, { error: "unknown host" });
      if (req.method === "GET" && url.pathname === "/") { res.writeHead(200, { ...sec, "content-type": "text/html; charset=utf-8" }); return res.end(PAGE); }
      // The app's screen and its files (D-330): no data in them; the page reads /dashboard.json with the token.
      if (req.method === "GET" && (url.pathname === "/app" || url.pathname.startsWith("/app/"))) {
        const file = appFileMap().get(url.pathname);
        if (!file || !existsSync(file)) { res.writeHead(404, sec); return res.end(); }
        res.writeHead(200, { ...sec, "content-security-policy": APP_CSP, "content-type": APP_TYPES[extname(file)] ?? "application/octet-stream" });
        return res.end(readFileSync(file));
      }
      // A picture of done work (D-321): only one a known project's relay keeps.
      if (req.method === "GET" && url.pathname === "/picture") {
        const a = allow(req);
        if (!a.ok) return refuse(a);
        const project = url.searchParams.get("project") ?? "", id = url.searchParams.get("id") ?? "", name = url.searchParams.get("name") ?? "";
        if (!PICTURES.includes(name) || !/^[\w.-]{1,80}$/.test(id) || !project) return send(400, { ok: false, reason: "a project, a relay id and before, after or phone are needed" });
        const path = resolve(project);
        if (!(typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c)).includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        const file = join(projectStateDir(path), "pictures", id, `${name}.png`);
        if (!existsSync(file)) return send(404, { ok: false, reason: "no such picture" });
        res.writeHead(200, { ...sec, "content-type": "image/png" });
        return res.end(readFileSync(file));
      }
      if (req.method === "GET" && url.pathname === "/dashboard.json") {
        const a = allow(req);
        if (!a.ok) return refuse(a);
        // Live usage reads at most every 2 minutes, one at a time, and never awaited: one that is slow
        // (offline, a slow network, an agent that doesn't answer) held the window's first screen (D-343).
        // This answer shows the last readings; the fresh ones come with a later answer.
        if (Date.now() - lastLive > 120000 && !reading && typeof gateway.quota === "function") {
          lastLive = Date.now();
          reading = Promise.resolve().then(() => gateway.quota({ refresh: true })).catch(() => {}).finally(() => { reading = null; });
        }
        const body = await dashboardReport(gateway, { cwds: typeof cwds === "function" ? cwds() : cwds, refresh: false, ...(alive ? { alive } : {}) });
        // A pull request being opened from the page: said while its process runs (found by hand: nothing followed).
        for (const r of body.finished ?? []) {
          const key = `${resolve(r.path ?? "")}|${r.ref}`, pid = prOpening.get(key);
          if (pid == null) continue;
          r.prOpening = pid === "starting" || isAlive(pid);
          if (!r.prOpening) prOpening.delete(key);
        }
        if (remote) body.access = { via: a.via, devices: remote.pairing.list(), urls: remote.urls ?? [], ...(a.device ? { you: a.device.id } : {}) };
        res.writeHead(200, { ...sec, "content-type": "application/json" });
        return res.end(JSON.stringify(body));
      }
      // The icon by the clock (D-331): the mood and the sentence, as the app says them; cached usage, no live read.
      if (req.method === "GET" && url.pathname === "/tray.json") {
        const a = allow(req);
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { error: "the token is needed" });
        const d = await dashboardReport(gateway, { cwds: typeof cwds === "function" ? cwds() : cwds, refresh: false, learnMerges: false, events: false, ...(alive ? { alive } : {}) });
        const v = appView(d, { now: Date.now() });
        return send(200, { mood: v.mood, headline: v.headline, needs: v.needs.length, paused: v.paused });
      }
      // Phone messages, set up from this computer's own page (D-366): notify setup's own steps, one question at a
      // time. Never from a paired phone, and nothing typed is ever sent back.
      if (url.pathname === "/phone" || url.pathname.startsWith("/phone/")) {
        const post = req.method === "POST";
        const a = allow(req, { post });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { ok: false, reason: "phone messages are set up on the computer running cli-baton" });
        const env = gateway.env ?? process.env, na = await import("./notify-app.js");
        phone ??= na.phoneSetup({ env });
        const state = () => ({ services: na.phoneServices(env), set: na.phoneChannels(env, gateway.notifyConfig), setup: phone.state() });
        if (!post && url.pathname === "/phone") return send(200, state());
        if (!post) { res.writeHead(404, sec); return res.end(); }
        let ask = {};
        try { ask = JSON.parse((await readBody(req, 4096)) || "{}"); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        const kind = typeof ask?.kind === "string" ? ask.kind : "";
        const step = url.pathname === "/phone/start" ? phone.start(kind) : url.pathname === "/phone/answer" ? phone.answer({ text: typeof ask?.text === "string" ? ask.text : undefined, yes: ask?.yes === true }) : url.pathname === "/phone/cancel" ? phone.cancel() : null;
        if (step) {
          if (!step.ok) return send(409, { ok: false, reason: step.why, ...state() });
          // A step that takes longer comes back as still working; the page asks again (GET /phone) until it is done.
          await Promise.race([step.wait, new Promise((r) => setTimeout(r, phoneWaitMs))]);
          return send(200, { ok: true, ...state() });
        }
        if (url.pathname === "/phone/clear") { phone.clear(); return send(200, { ok: true, ...state() }); }
        if (url.pathname === "/phone/remove") { const r = na.removePhone(kind, env); return send(r.ok ? 200 : 409, { ok: r.ok, ...(r.why ? { reason: r.why } : {}), ...state() }); }
        if (url.pathname === "/phone/test") { const r = await na.testPhone(kind, { env, config: gateway.notifyConfig }); return send(200, { ok: r.ok, ...(r.error ? { reason: r.error } : {}), ...state() }); }
        res.writeHead(404, sec); return res.end();
      }
      // One file's changes in finished work (D-363), read when it is opened in Review: only a file the work
      // changed, of a relay this dashboard's own report lists as done and not merged.
      if (req.method === "GET" && url.pathname === "/diff") {
        const a = allow(req);
        if (!a.ok) return refuse(a);
        const project = url.searchParams.get("project") ?? "", id = url.searchParams.get("id") ?? "", file = url.searchParams.get("file") ?? "";
        if (!project || !id || !file) return send(400, { ok: false, reason: "a project folder, a relay id and a file are needed" });
        const path = resolve(project);
        if (!(typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c)).includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        const d = await dashboardReport(gateway, { cwds: [path], quota: false, sessions: false, events: false, learnMerges: false, ...(alive ? { alive } : {}) });
        const row = d.finished.find((r) => r.ref != null && String(r.ref) === id && r.path && resolve(r.path) === path);
        if (!row || row.status !== "done" || !row.branch || !row.merge?.into || !row.repo) return send(404, { ok: false, reason: "no finished work with that id here" });
        const { fileDiff } = await import("./file-diff.js");
        const r = await fileDiff({ repo: row.repo, into: row.merge.into, branch: row.branch, file, redact: (t) => gateway.redact(t) });
        return send(r.ok ? 200 : 404, r.ok ? r : { ok: false, reason: r.why });
      }
      if (req.method === "POST" && url.pathname === "/once") {
        const a = allow(req, { post: true, auth: false });
        if (!a.ok) return refuse(a);
        if (!origins.has(String(req.headers.origin ?? "").toLowerCase())) return send(403, { error: "this request didn't come from a page of this dashboard" });
        // Another user's program that read the code from the browser's command line (Linux) gets nothing, and the
        // code still works for the browser (D-361).
        const owner = peerOwner(req);
        if (owner != null && me != null && owner !== me) return send(403, { ok: false, reason: "that link was opened by another user of this computer" });
        let ask;
        try { ask = JSON.parse(await readBody(req, 256)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        const code = String(ask?.code ?? ""), until = onceCodes.get(code);
        onceCodes.delete(code);
        if (!until || clock() > until) return send(403, { ok: false, reason: "that link was used or is too old: start cli-baton app again" });
        return send(200, { ok: true, token });
      }
      // Pairing (D-186): a one-time code shown on this machine, then a device cookie.
      if (remote && req.method === "POST" && url.pathname === "/pair") {
        const a = allow(req, { post: true, auth: false });
        if (!a.ok) return refuse(a);
        if (!origins.has(String(req.headers.origin ?? "").toLowerCase())) return send(403, { error: "this request didn't come from a page of this dashboard" });
        let ask;
        try { ask = JSON.parse(await readBody(req, 1024)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        const r = remote.pairing.pair(ask?.code, { name: ask?.name });
        if (!r.ok) return send(r.status, { ok: false, reason: r.reason });
        const secure = loopbackPeer(req) && req.headers["x-forwarded-proto"] === "https";
        return send(200, { ok: true, device: r.device }, { "set-cookie": deviceCookie(r.cookieValue, { secure }) });
      }
      // A new pairing code: only from this machine's own page (the token), never from a paired device.
      if (remote && req.method === "POST" && url.pathname === "/pair/code") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { error: "pairing codes are made on the computer running cli-baton" });
        const c = remote.pairing.newCode();
        remote.onCode?.(c);
        const link = pairLink(remote.urls, c.code);
        return send(200, { ok: true, ...c, qr: link ? qrSvg(link) : null });
      }
      if (remote && req.method === "POST" && url.pathname === "/devices/revoke") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        let ask;
        try { ask = JSON.parse(await readBody(req, 1024)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        return send(remote.pairing.revoke(ask?.id) ? 200 : 404, { ok: true });
      }
      // Claude's usage, only when the button asks: free from Claude Code, else one small call (D-169, D-318).
      if (req.method === "POST" && url.pathname === "/refresh-claude") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        const r = await refreshClaudeUsage(gateway);
        res.writeHead(200, { ...sec, "content-type": "application/json" });
        return res.end(JSON.stringify(r));
      }
      // Resume one interrupted relay, only one this dashboard's own report lists as interrupted.
      if (req.method === "POST" && url.pathname === "/resume") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: e.status ? e.message : "the request is not JSON" }); }
        const project = typeof ask?.project === "string" ? ask.project : "", id = typeof ask?.id === "string" || typeof ask?.id === "number" ? String(ask.id) : "";
        if (!project) return send(400, { ok: false, reason: "a project folder and a relay id are needed" });
        // A relay saved by an older cli-baton has no id, and --resume --id needs one.
        if (!id) return send(400, { ok: false, reason: `this relay was saved by an older cli-baton without an id; run \`cli-baton relay --resume-all\` in ${resolve(project)}` });
        const folders = (typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c));
        const path = resolve(project);
        if (!folders.includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        const d = await dashboardReport(gateway, { cwds: [path], quota: false, events: false, ...(alive ? { alive } : {}) });
        const row = [...d.relays, ...d.finished].find((r) => r.ref != null && String(r.ref) === id && r.path && resolve(r.path) === path);
        if (!row) return send(404, { ok: false, reason: `no relay ${id} in ${path}` });
        const key = `${path}|${id}`, prev = resumed.get(key);
        if (prev === "starting" || (prev && isAlive(prev))) return send(409, { ok: false, reason: `already resumed${prev === "starting" ? "" : ` (pid ${prev})`}; it is still running` });
        if (row.phase !== "interrupted") return send(409, { ok: false, reason: `relay ${id} is ${row.phase === "finished" ? row.status : row.phase}, not interrupted` });
        if (pausedWhy(gateway)) return send(409, { ok: false, reason: pausedWhy(gateway) });
        resumed.set(key, "starting"); // no await between the check and this: a second click can't slip in
        let started;
        try { started = await launch({ cwd: path, id }); } catch (e) { resumed.delete(key); throw e; }
        if (!started?.pid) { resumed.delete(key); return send(500, { ok: false, reason: "the relay process did not start" }); }
        // Said to have started only once it runs: one that ended at once says why (D-365).
        const ran = started.started ? await started.started : { ok: true };
        if (!ran.ok) { resumed.delete(key); return send(502, { ok: false, reason: `It didn't start: ${String(ran.why ?? "no reason given").replace(/[.\s]+$/, "")}.` }); }
        resumed.set(key, started.pid);
        return send(200, { ok: true, pid: started.pid, ...(started.log ? { log: started.log } : {}) });
      }
      // Open a project's folder (found by hand: "Review" had no way to get to the work). Only a folder this
      // dashboard knows, and only from this computer's own page.
      if (req.method === "POST" && url.pathname === "/open-folder") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { ok: false, reason: "a folder is opened on the computer running cli-baton" });
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        const path = typeof ask?.project === "string" && ask.project ? resolve(ask.project) : "";
        if (!path || !(typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c)).includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        await openFolder(path);
        return send(200, { ok: true });
      }
      // Answer a relay's question (D-355): accept the changed test expectations, or have the code changed instead.
      // Only for a relay this dashboard's own report lists with a question; the answer resumes it.
      if (req.method === "POST" && url.pathname === "/answer") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: e.status ? e.message : "the request is not JSON" }); }
        const project = typeof ask?.project === "string" ? ask.project : "", id = typeof ask?.id === "string" || typeof ask?.id === "number" ? String(ask.id) : "";
        const said = personsWords(ask?.words);
        if (said.why) return send(400, { ok: false, reason: said.why });
        const extra = ask?.answer === "accept" ? ["--allow-test-changes"] : ask?.answer === "refuse" ? [`--correct=${said.words || NOT_THIS_WAY}`] : null;
        if (!project || !id || !extra) return send(400, { ok: false, reason: "a project folder, a relay id and an answer (accept or refuse) are needed" });
        const folders = (typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c));
        const path = resolve(project);
        if (!folders.includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        const d = await dashboardReport(gateway, { cwds: [path], quota: false, events: false, ...(alive ? { alive } : {}) });
        const row = d.finished.find((r) => r.ref != null && String(r.ref) === id && r.path && resolve(r.path) === path);
        if (!row) return send(404, { ok: false, reason: `no relay ${id} in ${path}` });
        if (!row.question) return send(409, { ok: false, reason: `relay ${id} isn't asking anything` });
        const key = `${path}|${id}`, prev = resumed.get(key);
        if (prev === "starting" || (prev && isAlive(prev))) return send(409, { ok: false, reason: `already answered${prev === "starting" ? "" : ` (pid ${prev})`}; it is still running` });
        if (pausedWhy(gateway)) return send(409, { ok: false, reason: pausedWhy(gateway) });
        resumed.set(key, "starting");
        let started;
        try { started = await launch({ cwd: path, id, extra }); } catch (e) { resumed.delete(key); throw e; }
        if (!started?.pid) { resumed.delete(key); return send(500, { ok: false, reason: "the relay process did not start" }); }
        // Said to have started only once it runs: one that ended at once says why (D-365).
        const ran = started.started ? await started.started : { ok: true };
        if (!ran.ok) { resumed.delete(key); return send(502, { ok: false, reason: `It didn't start: ${String(ran.why ?? "no reason given").replace(/[.\s]+$/, "")}.` }); }
        resumed.set(key, started.pid);
        return send(200, { ok: true, pid: started.pid, ...(started.log ? { log: started.log } : {}) });
      }
      // Not this way (D-365): finished work carries on from its branch with what the person wrote, as one argument.
      if (req.method === "POST" && url.pathname === "/correct") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        let ask;
        try { ask = JSON.parse(await readBody(req, 16384)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: e.status ? e.message : "the request is not JSON" }); }
        const project = typeof ask?.project === "string" ? ask.project : "", id = typeof ask?.id === "string" ? ask.id : "";
        const said = personsWords(ask?.words);
        if (said.why || !said.words) return send(400, { ok: false, reason: said.why ?? "Say what should be different first." });
        if (!project || !id) return send(400, { ok: false, reason: "a project folder and a relay id are needed" });
        const path = resolve(project);
        if (!(typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c)).includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        const d = await dashboardReport(gateway, { cwds: [path], quota: false, events: false, sessions: false, learnMerges: false, ...(alive ? { alive } : {}) });
        const row = d.finished.find((r) => r.ref != null && String(r.ref) === id && r.path && resolve(r.path) === path);
        if (!row) return send(404, { ok: false, reason: `no finished work ${id} in ${path}` });
        const key = `${path}|${id}`, prev = resumed.get(key);
        if (prev === "starting" || (prev && isAlive(prev))) return send(409, { ok: false, reason: "It is already carrying on; your words can be sent once it stops." });
        if (pausedWhy(gateway)) return send(409, { ok: false, reason: pausedWhy(gateway) });
        resumed.set(key, "starting");
        let started;
        try { started = await launch({ cwd: path, id, extra: [`--correct=${said.words}`] }); } catch (e) { resumed.delete(key); throw e; }
        if (!started?.pid) { resumed.delete(key); return send(500, { ok: false, reason: "the relay process did not start" }); }
        // Said to have started only once it runs: one that ended at once says why (D-365).
        const ran = started.started ? await started.started : { ok: true };
        if (!ran.ok) { resumed.delete(key); return send(502, { ok: false, reason: `It didn't start: ${String(ran.why ?? "no reason given").replace(/[.\s]+$/, "")}.` }); }
        resumed.set(key, started.pid);
        return send(200, { ok: true, pid: started.pid, ...(started.log ? { log: started.log } : {}) });
      }
      // Create PR (D-185): open the draft pull request for done work that isn't merged, only for a
      // relay this dashboard's own report lists as done, not merged, with turns. One at a time per relay.
      if (req.method === "POST" && url.pathname === "/pr") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: e.status ? e.message : "the request is not JSON" }); }
        const project = typeof ask?.project === "string" ? ask.project : "", id = typeof ask?.id === "string" || typeof ask?.id === "number" ? String(ask.id) : "";
        if (!project || !id) return send(400, { ok: false, reason: "a project folder and a relay id are needed" });
        const path = resolve(project);
        if (!(typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c)).includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        const d = await dashboardReport(gateway, { cwds: [path], quota: false, sessions: false, learnMerges: false, ...(alive ? { alive } : {}) });
        const row = d.finished.find((r) => r.ref != null && String(r.ref) === id && r.path && resolve(r.path) === path);
        if (!row) return send(404, { ok: false, reason: `no finished relay ${id} in ${path}` });
        if (row.pr) return send(409, { ok: false, reason: `relay ${id} already has a pull request: ${row.pr}`, url: row.pr });
        if (row.status !== "done" || row.merged !== false || !row.turns) return send(409, { ok: false, reason: `relay ${id} is ${row.status !== "done" ? row.status : row.merged ? "already merged" : !row.turns ? "done with no turns" : "not known to be unmerged"}; only done work that isn't merged gets a pull request` });
        // No await between this check and the set below: a second click can't slip in.
        const key = `${path}|${id}`, prev = prOpening.get(key);
        if (prev === "starting" || (prev && isAlive(prev))) return send(409, { ok: false, reason: `a pull request is already being opened for relay ${id}${prev === "starting" ? "" : ` (pid ${prev})`}` });
        prOpening.set(key, "starting");
        let started;
        try { started = await launchPr({ cwd: path, id }); } catch (e) { prOpening.delete(key); throw e; }
        if (!started?.pid) { prOpening.delete(key); return send(500, { ok: false, reason: "the pull request process did not start" }); }
        prOpening.set(key, started.pid);
        return send(200, { ok: true, pid: started.pid, ...(started.log ? { log: started.log } : {}) });
      }
      // Leave a relay or a stopped session out of "Needs you". Nothing is deleted; a relay still
      // running can't be dismissed, so this never writes a state a live relay is writing (D-174).
      // The tasks saved for leftover usage (D-320): edited or removed only from this computer's own page.
      if (req.method === "POST" && url.pathname === "/later") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { ok: false, reason: "the saved tasks are changed on the computer running cli-baton" });
        let ask;
        try { ask = JSON.parse(await readBody(req, 8192)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        const dir = gateway.sharedDir ?? gateway.state?.dir ?? null, lo = await import("./later.js");
        if (!dir || typeof ask?.id !== "string") return send(400, { ok: false, reason: "a task id is needed" });
        if (ask.remove === true) return send(lo.removeLater(dir, null, ask.id) ? 200 : 404, { ok: true });
        const text = typeof ask.task === "string" ? ask.task.trim() : "";
        if (!text || text.length > 4000) return send(400, { ok: false, reason: "the task is empty or longer than 4000 characters" });
        return send(lo.editLater(dir, ask.id, text) ? 200 : 404, { ok: true });
      }
      // Hand over now (D-319): one offer from the watcher, by its id; the watcher does the rest.
      if (req.method === "POST" && url.pathname === "/hand-over") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        let ask;
        try { ask = JSON.parse(await readBody(req, 1024)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        const dir = gateway.sharedDir ?? gateway.state?.dir ?? null;
        if (!dir || typeof ask?.id !== "string") return send(400, { ok: false, reason: "a hand-over id is needed" });
        const ho = await import("./hand-over.js"), r = ho.askHandOver(ho.handOverDir(dir), ask.id);
        return send(r.ok ? 200 : 409, r.ok ? { ok: true } : { ok: false, reason: r.why });
      }
      // Keep it and Undo it (D-362): finished work into the person's own branch, and back out. Only from this
      // computer's own page, one at a time per relay, after a stop halfway is finished or put back.
      if (req.method === "POST" && (url.pathname === "/keep" || url.pathname === "/undo" || url.pathname === "/keep/check")) {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { ok: false, reason: "work is kept and taken back out on the computer running cli-baton" });
        let ask;
        try { ask = JSON.parse(await readBody(req, 2048)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        const project = typeof ask?.project === "string" ? ask.project : "", id = typeof ask?.id === "string" ? ask.id : "", tip = typeof ask?.tip === "string" && /^[0-9a-f]{40,64}$/.test(ask.tip) ? ask.tip : null;
        if (!project || !id) return send(400, { ok: false, reason: "a project folder and a relay id are needed" });
        const folders = (typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c)), path = resolve(project);
        if (!folders.includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        const view = { stateDir: projectStateDir(path) };
        const st = listRelays(view).find((x) => String(refOf(x)) === id);
        if (!st) return send(404, { ok: false, reason: `no relay ${id} in ${path}` });
        const env = gateway.env ?? process.env;
        const runningNow = async () => (await dashboardReport(gateway, { cwds: folders, quota: false, events: false, sessions: false, learnMerges: false, ...(alive ? { alive } : {}) })).relays.filter((r) => r.phase === "running" || r.phase === "waiting").map((r) => ({ path: r.repo ?? r.path }));
        // Whether a refusal still holds, so the page can keep it beside the button until it doesn't. Changes nothing.
        if (url.pathname === "/keep/check") {
          const r = ask?.what === "undo" ? await undoCheck(st, path, { env, running: await runningNow() }) : await keepCheck(st, path, { env, running: await runningNow(), tip });
          return send(200, r.ok ? { ok: true } : { ok: false, reason: r.why });
        }
        // One at a time in each folder, whichever task it is for (two finished tasks can share a folder).
        const key = keepPlace(st, path).dir;
        if (keeping.has(key)) return send(409, { ok: false, reason: "Something is already being kept or taken out in this folder. Try again in a moment." });
        keeping.add(key);
        try {
          const save = (next) => writeRelay(view, next);
          if (st.keeping || st.undoing) await finishHalfway(st, path, { save, env });
          const fresh = listRelays(view).find((x) => String(refOf(x)) === id) ?? st;
          const running = await runningNow();
          const r = url.pathname === "/keep" ? await keepWork(fresh, path, { save, env, running, tip, now: clock }) : await undoKeep(fresh, path, { save, env, running, now: clock });
          return send(r.ok ? 200 : 409, r.ok ? { ok: true, text: r.text } : { ok: false, reason: r.why });
        } finally { keeping.delete(key); }
      }
      if (req.method === "POST" && url.pathname === "/dismiss") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: e.status ? e.message : "the request is not JSON" }); }
        if (typeof ask?.session === "string" && /^(claude|codex|agy|opencode)\|[\w.-]{1,128}$/.test(ask.session)) return send(dismissSession(gateway, ask.session) ? 200 : 500, { ok: true });
        const project = typeof ask?.project === "string" ? ask.project : "", id = typeof ask?.id === "string" ? ask.id : "";
        if (!project || !id) return send(400, { ok: false, reason: "a project folder and a relay id, or a session, are needed" });
        const path = resolve(project);
        if (!(typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c)).includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        const d = await dashboardReport(gateway, { cwds: [path], quota: false, events: false, sessions: false, ...(alive ? { alive } : {}) });
        const row = [...d.relays, ...d.finished].find((r) => String(r.ref) === id);
        if (!row) return send(404, { ok: false, reason: `no relay ${id} in ${path}` });
        if (row.phase !== "finished" && row.phase !== "interrupted") return send(409, { ok: false, reason: `relay ${id} is ${row.phase}; stop it first` });
        const view = { stateDir: projectStateDir(path) };
        const st = listRelays(view).find((x) => String(refOf(x)) === id);
        if (!st) return send(404, { ok: false, reason: `no relay ${id} in ${path}` });
        // Undo (found by hand: a dismissed task couldn't be brought back).
        if (ask.undo === true) { const { dismissedAt, ...back } = st; writeRelay(view, back); return send(200, { ok: true }); }
        writeRelay(view, { ...st, dismissedAt: Date.now() });
        return send(200, { ok: true });
      }
      // Settings (D-266): anyone who may read the page sees them; only this computer's own page (the token) changes them.
      if (req.method === "GET" && url.pathname === "/settings.json") {
        const a = allow(req);
        if (!a.ok) return refuse(a);
        const st = await import("./settings.js");
        // Phone messages too (D-271): whether any are set up, and the one command that does it. Names only, never a key.
        const n = await import("./notify.js"), env = gateway.env ?? process.env;
        const phone = n.notifyChannels(env, gateway.notifyConfig, n.readSavedChannels(env)).channels.map((c) => n.channelName(c).replace(/ \(.*\)$/, ""));
        return send(200, { settings: st.settingsData(st.resolveSettings({ env, startup: (await import("./autostart.js")).startsRelays(env) })), canChange: a.via === "token", broken: st.settingsBroken(env), phone });
      }
      if (req.method === "POST" && url.pathname === "/settings") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { ok: false, reason: "settings are changed on the computer running cli-baton" });
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: e.status ? e.message : "the request is not JSON" }); }
        const st = await import("./settings.js"), env = gateway.env ?? process.env, s = st.settingNamed(ask?.name);
        // Start over (the app, for a settings file that can't be read): the old file is kept beside it.
        if (ask?.resetAll === true) { try { st.resetUserSetting(null, env); } catch (e) { return send(400, { ok: false, reason: e.message }); } return send(200, { ok: true, text: "Settings are back to the defaults. The old file is kept beside the new one." }); }
        if (!s) return send(400, { ok: false, reason: "no such setting" });
        try { if (ask.reset === true) st.resetUserSetting(s.name, env); else st.setUserSetting(s.name, ask.value, env); } catch (e) { return send(400, { ok: false, reason: e.message }); }
        const r = st.settingValue(s.name, { env });
        const extra = s.name === "takeover" && r.value ? await st.takeoverReady(env) : s.name === "hand-over" ? await (r.value === "off" ? st.handOverOff : st.handOverReady)(env) : "";
        return send(200, { ok: true, value: r.value, shown: r.shown, from: r.from, text: `${s.label}: ${r.shown}.${extra ? ` ${extra}` : ""}` });
      }
      // The app's first start (D-333): the agents a relay works with, found and signed in or not, git, and the
      // takeover setting; the same checks `cli-baton setup` makes. This computer's own page only.
      if (req.method === "GET" && url.pathname === "/setup.json") {
        const a = allow(req);
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { error: "the token is needed" });
        const env = gateway.env ?? process.env, { signInStatus } = await import("./probe.js"), { AGENT_CLIS } = await import("./first-run.js"), ins = await import("./install.js"), st = await import("./settings.js");
        // "Check again" looks again (at most every few seconds): an agent installed while the app runs is found,
        // and from then on it can be given work.
        const now = Date.now();
        if (typeof gateway.detectTargets === "function" && gateway.lookedForAgentsAt && now - gateway.lookedForAgentsAt > 5000) {
          gateway.lookedForAgentsAt = now;
          try {
            const add = Object.fromEntries((await gateway.detectTargets({})).filter((t) => !gateway.config.targets[t.id]).map((t) => [t.id, t]));
            if (Object.keys(add).length) Object.assign(gateway.config.targets, (await import("./config.js")).normalizeConfig({ targets: add }, gateway.adapters).targets);
          } catch { /* what was found before stays */ }
        }
        gateway.lookedForAgentsAt ??= now;
        // Every agent cli-baton can use, OpenCode and Pi too, and one installed but not signed in (D-399).
        const saved = (await import("./model-order.js")).readModelOrder(gateway);
        const added = (adapter) => (saved?.order ?? []).some((id) => (gateway.config?.targets?.[id]?.adapter ?? (saved?.opencode?.[id] ? "opencode" : null)) === adapter);
        const rows = (gateway.detected ?? []).filter((d) => AGENT_CLIS[d.adapter] || d.adapter === "opencode" || d.adapter === "pi");
        const agents = await Promise.all(rows.map(async (d) => {
          const signedOut = !d.found && /installed but/.test(d.reason ?? "");
          const found = Boolean(d.found) || signedOut;
          return { adapter: d.adapter, found, signedIn: signedOut ? false : d.found ? (await signInStatus(d.adapter, gateway.config?.targets?.[d.targets?.[0]]?.bin, env)).signedIn ?? null : null, ...(added(d.adapter) ? { added: true } : {}) };
        }));
        const dir = gateway.sharedDir ?? gateway.state?.dir ?? null;
        let takeover = false;
        try { takeover = Boolean(st.settingValue("takeover", { env, startup: (await import("./autostart.js")).startsRelays(env) }).value); } catch { takeover = false; }
        return send(200, { agents, git: ins.hasGit(), seen: dir ? ins.setupDone(dir) : false, takeover, system: process.platform });
      }
      if (req.method === "POST" && url.pathname === "/setup-done") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { error: "the token is needed" });
        const dir = gateway.sharedDir ?? gateway.state?.dir ?? null;
        if (!dir) return send(400, { ok: false, reason: "no state folder" });
        (await import("./install.js")).markSetupDone(dir);
        return send(200, { ok: true });
      }
      // Pause and resume (D-330), from this computer's own page only. Pausing writes the pause file, which every
      // relay watches for; resuming is `cli-baton resume`, which also restarts what the pause stopped (D-256).
      if (req.method === "POST" && url.pathname === "/pause") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { ok: false, reason: "pause and resume work on the computer running cli-baton" });
        let ask;
        try { ask = JSON.parse(await readBody(req, 1024)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        const dir = gateway.sharedDir ?? gateway.state?.dir ?? null;
        if (!dir || typeof ask?.paused !== "boolean") return send(400, { ok: false, reason: "paused: true or false is needed" });
        const p = await import("./pause.js");
        if (ask.paused) return send(200, { ok: true, paused: p.pause(dir) });
        if (!p.pausedSince(dir)) return send(200, { ok: true, paused: null });
        const started = launchCli(["resume"]);
        if (!started?.pid) return send(500, { ok: false, reason: "cli-baton resume did not start" });
        return send(200, { ok: true, paused: null, pid: started.pid });
      }
      // Make a stopped session's folder a git project (found reading the README as a desktop-app user): only from this
      // computer's own page, only for a folder of a session this dashboard lists without git, and only on this press.
      // The Agents page (D-399): who finishes tasks, first to last, in the same file as `cli-baton models`.
      if (req.method === "GET" && (url.pathname === "/agents-order.json" || url.pathname === "/agents-find.json")) {
        const a = allow(req);
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { error: "the token is needed" });
        const ag = await import("./app-agents.js");
        try {
          return send(200, url.pathname === "/agents-order.json" ? await ag.agentsOrder(gateway) : { found: await ag.findAgents(gateway, url.searchParams.get("q")) });
        } catch (e) { return send(500, { error: gateway.redact(String(e?.message ?? e)).split("\n")[0] }); }
      }
      if (req.method === "POST" && url.pathname === "/agents-order") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { ok: false, why: "the token is needed" });
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, why: "the request is not JSON" }); }
        const r = await (await import("./app-agents.js")).saveAgentsOrder(gateway, { order: ask?.order, skip: ask?.skip ?? [], stamp: ask?.stamp });
        return send(r.ok ? 200 : r.changed ? 409 : 400, r);
      }
      if (req.method === "POST" && url.pathname === "/git-setup") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        if (a.via !== "token") return send(403, { ok: false, reason: "a folder is set up from the computer running cli-baton" });
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: "the request is not JSON" }); }
        const cwd = typeof ask?.cwd === "string" ? ask.cwd : "";
        if (!cwd) return send(400, { ok: false, reason: "a folder is needed" });
        const d = await dashboardReport(gateway, { cwds: typeof cwds === "function" ? cwds() : cwds, quota: false, events: false, ...(alive ? { alive } : {}) });
        const s = d.stopped.find((x) => x.noGit && samePath(x.cwd) === samePath(cwd));
        if (!s) return send(404, { ok: false, reason: "not the folder of a stopped session this dashboard lists without git" });
        // What the page showed: a folder that changed since is shown again, not committed.
        const expect = { files: Number(ask?.files), leftOut: Array.isArray(ask?.leftOut) ? ask.leftOut.map(String) : [] };
        try { const r = await gitSetup(s.cwd, { expect }); setupPlans.delete(samePath(s.cwd)); places.clear(); return send(200, { ok: true, files: r.files }); }
        catch (e) {
          if (e.changed) setupPlans.set(samePath(s.cwd), { plan: e.plan });
          return send(e.status ?? 500, { ok: false, ...(e.changed ? { changed: true } : {}), reason: gateway.redact(String(e.message ?? e)) });
        }
      }
      // Finish a session that stopped at a usage limit: only one this dashboard's own report lists (D-174).
      if (req.method === "POST" && url.pathname === "/pickup") {
        const a = allow(req, { post: true });
        if (!a.ok) return refuse(a);
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: e.status ? e.message : "the request is not JSON" }); }
        const { cwd, tool, session } = ask ?? {};
        if (typeof cwd !== "string" || typeof tool !== "string" || typeof session !== "string" || !cwd || !session) return send(400, { ok: false, reason: "a folder, a tool and a session id are needed" });
        const d = await dashboardReport(gateway, { cwds: typeof cwds === "function" ? cwds() : cwds, quota: false, events: false, ...(alive ? { alive } : {}) });
        const s = d.stopped.find((x) => x.tool === tool && String(x.sessionId) === session && samePath(x.cwd) === samePath(cwd));
        if (!s) return send(404, { ok: false, reason: "not a stopped session this dashboard lists" });
        if (s.busy) return send(409, { ok: false, reason: "a relay is already running in that folder" });
        if (s.why) return send(409, { ok: false, reason: `${s.why}. ${s.hint ?? ""}`.trim() });
        // The relay would refuse and say so only in its log, while this page said "started" (D-313).
        if (pausedWhy(gateway)) return send(409, { ok: false, reason: pausedWhy(gateway) });
        const key = `pickup|${tool}|${session}`, prev = resumed.get(key);
        if (prev === "starting" || (prev && isAlive(prev))) return send(409, { ok: false, reason: `already started${prev === "starting" ? "" : ` (pid ${prev})`}; it is still running` });
        resumed.set(key, "starting");
        let started;
        try { started = await launchPickup({ cwd: s.work ?? s.cwd, tool: s.tool, file: s.file }); } catch (e) { resumed.delete(key); throw e; }
        if (!started?.pid) { resumed.delete(key); return send(500, { ok: false, reason: "the relay process did not start" }); }
        // Said to have started only once it runs: one that ended at once says why (D-365).
        const ran = started.started ? await started.started : { ok: true };
        if (!ran.ok) { resumed.delete(key); return send(502, { ok: false, reason: `It didn't start: ${String(ran.why ?? "no reason given").replace(/[.\s]+$/, "")}.` }); }
        resumed.set(key, started.pid);
        return send(200, { ok: true, pid: started.pid, ...(started.log ? { log: started.log } : {}) });
      }
      res.writeHead(404, sec); res.end();
    } catch (e) { res.writeHead(500, { ...sec, "content-type": "application/json" }); res.end(JSON.stringify({ error: gateway.redact(String(e?.message ?? e)) })); }
  });
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(port, host, ok); });
  const a = server.address();
  // The same page on each private LAN address too (dashboard --lan), on the same port.
  const extra = [];
  try {
    for (const h of lanHosts) {
      const s = createServer((req, res) => server.emit("request", req, res));
      await new Promise((ok, fail) => { s.once("error", fail); s.listen(a.port, h, ok); });
      extra.push(s);
    }
  } catch (e) { for (const s of extra) s.close(); await new Promise((r) => server.close(() => r())); throw e; }
  origins = allowedOrigins({ port: a.port, lanHosts, httpsOrigins: (remote?.httpsOrigins ?? []).map((o) => String(o).toLowerCase()) });
  hosts = allowedHosts(origins);
  // A Keep it or Undo it that stopped halfway (the app or the computer stopped) is finished or put back now (D-362).
  Promise.resolve().then(async () => {
    for (const dir of (typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c))) {
      const view = { stateDir: projectStateDir(dir) };
      for (const st of listRelays(view).filter((x) => x.keeping || x.undoing)) await finishHalfway(st, dir, { save: (next) => writeRelay(view, next), env: gateway.env ?? process.env }).catch(() => null);
    }
  }).catch(() => {});
  const fmt = (h) => (h.includes(":") ? `[${h}]` : h);
  return {
    url: `http://${a.family === "IPv6" ? `[${a.address}]` : a.address}:${a.port}`, port: a.port,
    lanUrls: lanHosts.map((h) => `http://${fmt(h)}:${a.port}/`),
    /** A one-time code that gets the page the token once, within a minute (D-349). */
    once: () => { const c = randomBytes(24).toString("base64url"); onceCodes.set(c, clock() + 60000); return c; },
    /** Adds the https origin `tailscale serve` gives this page, once it is known. */
    addOrigin: (o) => { origins.add(String(o).toLowerCase()); hosts = allowedHosts(origins); },
    close: () => Promise.all([server, ...extra].map((s) => new Promise((r) => s.close(() => r())))).then(() => {})
  };
}

export { isVerified };

/** A plain-text summary of the same report, for `cli-baton dashboard --once`. */
/**
 * The latest limit Claude Code recorded in its own logs (the newest few, their last 2 MB each),
 * when it still holds: { window, resetsAt, seenAt }. Claude Code writes `quotaLimits` (and
 * `apiErrorParams.rate_limit_info`) only when a limit refuses a request; no percentage (D-168).
 */
// Each log's latest limit, read again only when the log changed (found measuring the open app: the last 2 MB of the
// five newest logs were read at every refresh, while nothing was written to them).
const walls = new Map();
function wallInTail(fp, size, mtime) {
  const stamp = `${mtime}|${size}`, hit = walls.get(fp);
  if (hit?.stamp === stamp) return hit.latest;
  let latest = null;
  const len = Math.min(size, 2 * 1024 * 1024), buf = Buffer.alloc(len);
  const fd = openSync(fp, "r"); try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
  for (const line of buf.toString("utf8").split("\n")) {
    if (!line.includes('"rateLimitType"')) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    const q = r.quotaLimits ?? r.message?.quotaLimits ?? r.apiErrorParams?.rate_limit_info ?? r.message?.apiErrorParams?.rate_limit_info;
    const seenAt = Date.parse(r.timestamp ?? "");
    if (!q?.rateLimitType || !Number.isFinite(seenAt) || (latest && latest.seenAt >= seenAt)) continue;
    latest = { status: q.status ?? null, window: q.rateLimitType, resetsAt: Number(q.resetsAt) ? Number(q.resetsAt) * 1000 : null, seenAt };
  }
  if (walls.size > 500) walls.clear();
  walls.set(fp, { stamp, latest });
  return latest;
}
export function readClaudeWall(env = process.env, now = Date.now()) {
  let latest = null;
  try {
    const root = claudeProjectsDir(env);
    const files = [];
    for (const d of readdirSync(root)) { try { for (const f of readdirSync(join(root, d))) if (f.endsWith(".jsonl")) { const fp = join(root, d, f), st = statSync(fp); files.push([fp, st.mtimeMs, st.size]); } } catch { /* not a folder */ } }
    for (const [fp, mtime, size] of files.sort((a, b) => b[1] - a[1]).slice(0, 5)) {
      if (now - mtime > 7 * 86400000) break;
      const w = wallInTail(fp, size, mtime);
      if (w && (!latest || w.seenAt > latest.seenAt)) latest = w;
    }
  } catch { return null; }
  return latest && latest.status === "rejected" && latest.resetsAt && latest.resetsAt > now ? { window: latest.window, resetsAt: latest.resetsAt, seenAt: latest.seenAt } : null;
}

export function renderDashboardText(d) {
  const lines = [`${d.counts.running} running, ${d.counts.waiting} waiting, ${d.counts.interrupted ? `${d.counts.interrupted} interrupted, ` : ""}${d.counts.queued} queued, ${d.counts.finished} finished (${d.counts.verified} done and verified)`];
  for (const r of d.relays) lines.push(`  ${r.phase.padEnd(11)} ${r.project}: ${r.goal ?? "(picked up)"} · ${many(r.turns, "turn")}${r.agent ? ` · on ${r.agent}` : ""}${r.brief ? ` · brief: ${r.brief}` : ""}${r.awaiting ? ` · waiting for ${r.awaiting}` : ""}${r.waitingUntil ? ` · resumes ${new Date(r.waitingUntil).toLocaleString()}` : ""}`);
  // How to carry on is said in the terminal too, not only by the page's Resume button (D-216).
  if (d.relays.some((r) => r.phase === "interrupted" && !r.dismissed)) lines.push("  (interrupted: its process stopped before it finished; `cli-baton relay --resume-all` carries on, or Resume on the dashboard page)");
  for (const q of d.queued) lines.push(`  queued      ${q.project}: ${q.goal}`);
  for (const x of d.stopped ?? []) lines.push(`  stopped     ${{ codex: "Codex", agy: "Antigravity", opencode: "OpenCode" }[x.tool] ?? "Claude Code"} at its ${limitName(x.window)} limit in ${x.cwd}${x.ask ? `: ${x.ask}` : ""} (${x.why ? `${x.why}. ${x.hint ?? ""} To carry on yourself: cli-baton continue` : `${x.note ? `${x.note} Then ` : ""}finish it: cli-baton relay --pickup --from ${x.tool}`})`);
  lines.push("Agents:");
  for (const a of d.agents) lines.push(`  ${a.target.padEnd(16)} ${a.state}${a.until ? ` until ${new Date(a.until).toLocaleString()}` : ""}${a.claudeWall ? ` · at its limit in Claude Code (${limitName(a.claudeWall.window)}) until ${new Date(a.claudeWall.resetsAt).toLocaleString()}` : ""}${a.usageNote ? ` · ${a.usageNote}` : ""}${(a.windows ?? (a.window ? [a.window] : [])).map((w) => ` · ${limitName(w.name)}${w.usedPercent != null ? ` ${w.usedPercent}% used` : ""}${w.resetsAt ? `, resets ${new Date(w.resetsAt).toLocaleString()}` : ""}`).join("")}`);
  const t = d.spending.total;
  lines.push(`Spending: ${t.input + t.output} tokens${t.usd ? `, $${t.usd.toFixed(2)} priced` : ""}${d.spending.apiUsd ? `, about $${d.spending.apiUsd.toFixed(2)} at API prices` : ""}`);
  if (d.learned?.relays) lines.push(`Learned from ${many(d.learned.relays, "relay")}: ${d.learned.kinds.map((k) => `${k.kind}${k.best ? ` → ${k.best.arm}` : ""}${k.few ? " (too few to be sure)" : ""}`).join("; ")}`);
  if (d.finished.length) lines.push("Finished:");
  const short = { "needs-review": "not done: needs a review", "changes-requested": "not done: the reviewer asked for changes", unverified: "not done: not shown to do what was asked" };
  for (const r of d.finished.slice(0, 10)) lines.push(`  ${r.status.padEnd(11)} ${r.project}: ${r.goal ?? "(picked up)"} · ${short[r.status] ?? (r.verification ? (r.verification.ok ? (r.verification.full && r.status === "done" ? "verified" : r.status === "done" ? "tests pass, nothing more checked" : "verification passed") : `not verified: ${r.verification.problems[0] ?? ""}`) : "no verification")}`);
  return lines.join("\n");
}

// `cli-baton relay`: start a long coding task once and let it finish across every agent you have.
//
// Each turn goes to the best ready agent (staying on the one doing the work while it can), in agent
// mode with edits allowed, on a branch of its own. After every turn cli-baton runs your verify
// command and commits a checkpoint, so no work is lost to a wall, a crash or a reboot. When the
// tests pass, the task is done. When an agent hits its limit, the next one continues from
// cli-baton's handoff. When every agent is at its limit, the relay waits for the earliest official
// reset and carries on. Limits are respected, never evaded: nothing runs on a cooling agent.
//
// State lives in <stateDir>/relay.json, so `cli-baton relay --resume` picks up after an
// interruption (Ctrl-C, a closed terminal, a reboot).
import { testRunOf } from "./activity.js";
import { many, resetWords, times, windowLabel } from "./words.js";
import { sleepUntil } from "./sleep-until.js";
import { windowsFor } from "./usage-read.js";
import { unusedResets } from "./quota.js";
import { claudeSessions, codexSessions, realPath, realFile } from "./locate.js";
import { fromClaudeCode, fromCodexRollout } from "./spec.js";
import { existsSync, readFileSync, writeFileSync, statSync, renameSync, copyFileSync, rmSync, mkdirSync, readdirSync } from "node:fs";
import { join, dirname, basename, relative, resolve, isAbsolute, sep } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { GatewayError } from "./errors.js";
import { firstRunLines } from "./first-run.js";
import { runProcess, recordChildrenIn, stopLeftoverChildren } from "./process.js";
import { continuationTargets, resolveOn, pickUp, lastStretch } from "./continue.js";
import { ignoreStateDir, scopeText, scopeLine } from "./interactive.js";
import { unlinkOutsideLinks, brokenLinks } from "./links.js";
import { runVerify, minutes, captureGit, workspaceRecord } from "./workspace.js";
import { questionWords, expectationChanges, testsChangedAsAsked } from "./question.js";
import { dependencyChanges, describeDependencies } from "./deps.js";
import { TEST_FILE, TEST_DATA, removedNames, describeRemoved } from "./names.js";
import { addedSuppressions, describeSuppressions, addedLines } from "./suppressions.js";
import { addedCredentials, describeCredentials } from "./credentials.js";
import { ciChanges, describeCiChanges } from "./ci-config.js";
import { committedOutput, describeOutput } from "./build-output.js";
import { committedLeftovers, describeLeftovers } from "./leftovers.js";
import { addedDebugStops, describeDebugStops } from "./debug-stops.js";
import { committedLargeFiles, describeLargeFiles } from "./large-files.js";
import { convertedLineEndings, describeLineEndings } from "./line-endings.js";
import { wrongModeChanges, describeModeChanges } from "./file-modes.js";
import { addedMachinePaths, describeMachinePaths } from "./machine-paths.js";
import { addedPlaceholders, describePlaceholders } from "./placeholders.js";
import { addedDebugOutput, describeDebugOutput } from "./debug-output.js";
import { deletedFiles, describeDeleted } from "./deleted-files.js";
import { addedSkippedTests, describeSkippedTests } from "./skipped-tests.js";
import { whitespaceOnlyFiles, describeWhitespaceOnly } from "./whitespace-only.js";
import { addedCommentedCode, describeCommentedCode } from "./commented-code.js";
import { addedEmptyTests, describeEmptyTests } from "./empty-tests.js";
import { addedLoosenedTests, describeLoosenedTests } from "./loosened-tests.js";
import { undeclaredNames, describeUndeclared } from "./type-declarations.js";
import { unusedNewFiles, describeUnused } from "./unused-files.js";
import { addedTestSleeps, describeTestSleeps } from "./test-sleeps.js";
import { addedFocusedTests, describeFocusedTests } from "./focused-tests.js";
import { addedLaterNotes, describeLaterNotes } from "./later-notes.js";
import { manifestChanges, describeManifestChanges } from "./manifest-changes.js";
import { addedNetworkTests, describeNetworkTests } from "./test-network.js";
import { addedTestRandomness, describeTestRandomness } from "./test-randomness.js";
import { addedEnvReads, describeEnvReads } from "./env-vars.js";
import { explainedByGoal } from "./goal-notes.js";
import { inferVerify } from "./infer-verify.js";
import { projectChecks, runProjectCheck, describeProjectFailure, notInstalled, loosenedConfig, checksWithOriginalConfig } from "./project-checks.js";
export { TEST_FILE, TEST_DATA };
import { takeRelayLock, pidAlive, readStateFile, readStateFileKept } from "./supervise.js";
import { askSentences, newLedger, correct, addFindings, live, unmet, describeLedger, carryOver, settleByRelay, settleNamedCommands, ledgerRows } from "./requirements.js";
import { openDraftPr, prBody } from "./pr.js";
import { NOTIFY_STATUSES } from "./notify.js";
import { appendEvent, makeEvent } from "./events.js";
import { createWebhookSender } from "./webhooks.js";
import { relayTitle } from "./relay-status.js";
import { RE as HANDOFF_RE, isAsk, isOwnPrompt } from "./handoff.js";
import { checkers, nobodyChecked, material, evidenceDeps, ask, implementerAdapters, addTime } from "./certify.js";
export { FINAL_STATUSES, RELAY_EXIT, exitCodeFor, queueExitCode } from "./relay-status.js";
import { mkdtempSync } from "node:fs";
import { trackRecordFor, taskKind, langOf } from "./track-record.js";
import { briefMode, isVague, sharpen, composeBrief, withBrief, briefLine } from "./brief.js";
import { learnerFor, outcomeOf, armOf, claimsDone, isSmallTask, checkMerges } from "./learn.js";
import { lessonsFor, detectConventions, fixedFailures, pitfallOf } from "./lessons.js";
import { sessionBack } from "./session-back.js";
import { inGit, needsGit, needsGitWords } from "./project-folder.js";
import { stillOpen } from "./still-open.js";
import { unfinishedOp, opWords, rescueAndAbort, NAMES as OP_NAMES } from "./unfinished-git.js";
import { MARKER_VAR, findStrays, stopStrays, describeStrays } from "./strays.js";
import { enableGitLongPaths } from "./longpaths.js";
import { hasModelOrder } from "./model-order.js";

const COOLING = new Set(["quota", "transient", "timeout"]);

export const RELAY_DEFAULTS = { maxTurns: 30, maxHours: 24, stallTurns: 3, resetMarginMs: 60000, failedRounds: 3, reviewRounds: 2, verifyRounds: 2, maxCrashes: 3, cycleTurns: 2, maxCost: null, maxTokens: null, switchAfter: 2, switchAt: 85, maxRollbacks: 2 };

// Switch before the limit (D-158). The usage the agents report with each turn (Claude's
// rate_limit_event, Codex's account/rateLimits) is kept by the gateway per provider; a turn that
// would start on an agent already near a window's end starts on the next ready agent instead.
const STALE_USAGE_MS = 5 * 3600000;
// How old a usage reading may be before a relay reads it live again (where the agent can be asked).
const QUOTA_REFRESH_MS = 10 * 60000;

export { windowLabel };

/**
 * The fullest window an agent is known to have used, or null when its usage is unknown: no
 * snapshot, no percentages, or only windows that have reset since (or, with no reset time, a
 * snapshot older than five hours).
 */
export function knownUsage(gw, target, at = Date.now()) {
  const t = gw.config?.targets?.[target];
  const snap = t ? gw.state?.quota?.(t.provider) : null;
  if (!snap?.windows?.length) return null;
  // Antigravity's groups are separate limits: only this model's own counts (D-318).
  const live = windowsFor(snap, t.model).filter((w) => w.usedPercent != null && Number.isFinite(Number(w.usedPercent)) && (w.resetsAt ? w.resetsAt > at : at - (snap.at ?? 0) < STALE_USAGE_MS));
  if (!live.length) return null;
  const w = [...live].sort((a, b) => Number(b.usedPercent) - Number(a.usedPercent))[0];
  return { usedPercent: Math.round(Number(w.usedPercent)), window: w.name, resetsAt: w.resetsAt ?? null };
}

/**
 * Before a turn: when the agent first in line is known to be at or over `switchAt` percent of a
 * window, the first ready agent after it that is under the threshold (or whose usage is unknown)
 * goes first. Returns null when nothing changes: the threshold is off (100 or more), the first
 * agent's usage is unknown or under it, or every other ready agent is over it too.
 */
export function earlySwitch(gw, ordered, switchAt, at = Date.now()) {
  if (!(switchAt < 100) || ordered.length < 2) return null;
  const from = ordered[0];
  const u = knownUsage(gw, from, at);
  if (!u || u.usedPercent < switchAt) return null;
  const to = ordered.slice(1).find((t) => { const v = knownUsage(gw, t, at); return !v || v.usedPercent < switchAt; });
  if (!to) return null;
  return { from, to, usedPercent: u.usedPercent, window: u.window, order: [to, ...ordered.filter((t) => t !== to)] };
}

// Roll back on thrash (D-159). Two turns in a row that change the same files and leave the same
// tests failing are going round in circles on a wrong idea, and each one builds on the last. The
// relay's own branch goes back to the last checkpoint that set a new best test result; the
// discarded commits stay under refs/baton/discarded/<relay>/<n>, and the next agent is told what
// was tried so it doesn't try it again.

/** Whether test results `a` are strictly better than `b`: fewer failing, or as many failing and more passing. Unknown counts are never better. */
export function betterTests(a, b) {
  const n = (x) => Number.isInteger(x);
  if (!a || a.incomplete || !n(a.failed)) return false;
  if (!b || b.incomplete || !n(b.failed)) return !b;
  if (a.failed !== b.failed) return a.failed < b.failed;
  return n(a.passed) && n(b.passed) && a.passed > b.passed;
}

/** Whether two failing runs fail the same way: the same failing test names when both name them, else the same failing count. */
export function sameFailures(a, b) {
  if (!a || !b || a.incomplete || b.incomplete || passes(a) || passes(b)) return false;
  const x = failNames(a), y = failNames(b);
  if (x.length && y.length) return x.length === y.length && x.every((f) => y.includes(f));
  return Number.isInteger(a.failed) && a.failed > 0 && a.failed === b.failed;
}

/** One sentence on what discarded work tried, from the files it changed and the agent's last message; no model call. */
export function whatWasTried(files, lastMessage) {
  const list = files.length <= 3 ? files.join(files.length === 2 ? " and " : ", ") : `${files.slice(0, 3).join(", ")} and ${files.length - 3} more file${files.length - 3 === 1 ? "" : "s"}`;
  const said = String(lastMessage ?? "").replace(/```[\s\S]*?```/g, " ").replace(/[`"*#>]/g, "").replace(/\s+/g, " ").trim();
  const first = (said.match(/^.{8,}?[.!?](?=\s|$)/)?.[0] ?? said).slice(0, 140).replace(/[.!?]+$/, "").trim();
  return `changing ${list || "the same files"}${first ? `, as in "${first}"` : ""}`;
}
export const REVIEW_SCHEMA = { type: "object", required: ["approve", "issues"], properties: { approve: { type: "boolean" }, issues: { type: "array", maxItems: 10, items: { type: "string" } } } };

// An in-place relay (on your checkout) keeps its state in relay.json; a relay in a worktree of its
// own keeps it in relays/<id>.json, so several can run at once.
function statePath(gw, id) { return id ? join(gw.stateDir, "relays", `${id}.json`) : join(gw.stateDir, "relay.json"); }
const fileOf = (gw, st) => statePath(gw, st?.worktree ? st.id : null);
/** True while the relay recorded in this state is running in a live process. */
export function relayActive(st) {
  return st?.status === "running" && Boolean(st.pid) && pidAlive(st.pid, st.writtenAt);
}

export function readRelay(gw, id, { kept = false } = {}) {
  if (!gw.stateDir) return null;
  // relay.json is replaced atomically, so it is whole or missing; the backup covers a file that a
  // crash, a full disk or another program left unreadable.
  for (const f of [statePath(gw, id), `${statePath(gw, id)}.bak`]) {
    if (!existsSync(f)) continue;
    try { return kept ? readStateFileKept(f) : readStateFile(f); } catch { /* try the backup */ }
  }
  return null;
}
/** The relay a name means: its id, or the branch of the one that worked in your checkout, which has no id (D-297). */
export function relayNamed(gw, name) {
  if (!name) return readRelay(gw);
  const here = readRelay(gw);
  return here && (here.id ?? here.branch) === String(name) ? here : /[\\/]/.test(name) ? null : readRelay(gw, String(name));
}
/** Every relay recorded in this folder: the in-place one and those in worktrees. */
/** Every relay of a project. With `kept`, a state file is read again only when it changed (the open app). */
export function listRelays(gw, { kept = false } = {}) {
  if (!gw.stateDir) return [];
  const out = [];
  const inPlace = readRelay(gw, undefined, { kept });
  if (inPlace) out.push(inPlace);
  const dir = join(gw.stateDir, "relays");
  if (existsSync(dir)) for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) { const st = readRelay(gw, f.slice(0, -5), { kept }); if (st) out.push(st); }
  return out;
}

/** Writes the relay's state so that a crash at any moment leaves the old or the new state, never half of one. */
export function writeRelay(gw, st) {
  if (!gw.stateDir) return;
  ignoreStateDir(gw);
  const f = fileOf(gw, st), tmp = `${f}.${process.pid}.tmp`;
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(tmp, JSON.stringify(st, null, 2));
  try { if (existsSync(f)) copyFileSync(f, `${f}.bak`); } catch { /* the backup is best effort */ }
  try { renameSync(tmp, f); } catch (e) {
    // Windows refuses to replace a file another process has open for a moment: retry once, then write in place.
    try { renameSync(tmp, f); } catch { writeFileSync(f, JSON.stringify(st, null, 2)); rmSync(tmp, { force: true }); if (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES") throw e; }
  }
}

/** git's error text without its progress lines (counters ending in "done." or a percentage). */
export function gitError(err) {
  return String(err ?? "").split(/\r?\n|\r/).map((l) => l.trimEnd()).filter((l) => l && !/^(?:Updating files|Checking out files|Counting objects|Compressing objects|Receiving objects|Resolving deltas|Writing objects|Enumerating objects):\s+\d+%/.test(l)).join("\n");
}

async function git(cwd, args, signal) {
  const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 60000, signal });
  return { ok: r.code === 0, out: `${r.stdout}`.trim(), err: `${r.stderr}`.trim() };
}

/**
 * The uncommitted files a picked-up session can't have made (D-216): ones it never edited, when its log
 * says what it edited (Claude Code and Codex), and it either edited files or ran no commands (a command
 * may have changed the others). Lockfiles a command rewrites are never counted.
 */
const READ_ONLY = /^(?:cd|ls|dir|cat|type|head|tail|less|more|grep|egrep|fgrep|rg|ag|find|fd|tree|pwd|echo|printf|wc|sort|uniq|cut|tr|stat|file|du|df|which|where|whoami|date|env|printenv|get-childitem|gci|get-content|gc|select-string|test|true|\[|git\s+(?:log|status|diff|show|branch|rev-parse|ls-files|blame|grep|describe|remote|config\s+--get|shortlog|tag\s+--list))\b/i;
/** Whether every part of a shell command only reads (D-216): no file redirect, no find -delete/-exec, no sed -i. */
export function readOnlyCommand(cmd) {
  const c = String(cmd ?? "");
  if (/(^|[^0-9&2])>{1,2}\s*(?!\/dev\/null|nul\b|&)/i.test(c) || /\s-(?:delete|exec(?:dir)?)\b|\bsed\s+-i\b|\btee\b/i.test(c)) return false;
  return c.split(/&&|\|\||;|\|/).map((x) => x.trim()).filter(Boolean).every((x) => READ_ONLY.test(x));
}

/** The paths a shell command moves, removes or writes: what it names after `mv`, `rm`, `sed -i` … or after a `>`. */
export function shellChanges(cmd) {
  const out = [];
  for (const part of String(cmd ?? "").match(/(?:"[^"]*"|'[^']*'|[^;&|"'])+/g) ?? []) {
    const words = [...part.matchAll(/>{1,2}|"([^"]*)"|'([^']*)'|(?:\\ |[^\s>"'])+/g)].map((m) => m[1] ?? m[2] ?? m[0].replace(/\\ /g, " "));
    const changes = /^\s*(?:sudo\s+)?(?:git\s+(?:mv|rm)|mv|rm|cp|touch|unlink|rmdir|truncate|tee|sed\s+-i\S*|move|copy|ren|rename|del|erase|(?:Move|Remove|Rename|Copy|New)-Item|(?:Set|Add)-Content|Out-File)\s/i.test(part);
    words.forEach((w, i) => { if (/^>/.test(w) || w.startsWith("-") || !(words[i - 1]?.startsWith(">") || (changes && i > 0))) return; out.push(w); });
  }
  return out;
}

export function notTheSessions(cwd, dirtyFiles, records, tool) {
  if (!["claude", "codex", "agy", "opencode"].includes(tool) || !dirtyFiles.length) return [];
  const norm = (p) => { const r = relative(cwd, resolve(cwd, String(p))).replace(/\\/g, "/"); return process.platform === "win32" ? r.toLowerCase() : r; };
  // Under both of its names: the session may have reached the folder through a link (D-260).
  const root = realPath(cwd), edited = new Set((records ?? []).filter((r) => r.type === "file" && r.path).flatMap((r) => [norm(r.path), norm(join(cwd, relative(root, realFile(resolve(cwd, String(r.path))))))]));
  // Only a command that may change files counts: `git log && find …` (found for real) changed nothing.
  const commands = (records ?? []).filter((r) => r.type === "command");
  const ran = commands.some((r) => !readOnlyCommand(r.command));
  // No edit recorded: a command that writes may have made the changes, and a log with no tool activity
  // at all can't say who did; only a session that just read things (found for real) clearly didn't.
  if (!edited.size && (ran || !commands.length)) return [];
  // A file the session moved, removed or wrote with the shell is its own too (found in a rehearsal, D-242:
  // a pickup refused renames). Only one named that way: one it just ran or tested may be the user's edit (D-250).
  const touched = commands.flatMap((r) => shellChanges(String(r.command)));
  const named = (f) => { const p = norm(f), exact = touched.filter((t) => dirtyFiles.some((d) => norm(d) === norm(t))); return touched.some((t) => { const q = norm(t); return q && (p === q || p.startsWith(`${q}/`) || (!exact.includes(t) && !/^(?:\.\.|[a-z]:|\/)/i.test(q) && p.endsWith(`/${q}`))); }); };
  const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum)$/i;
  return dirtyFiles.filter((f) => !LOCK.test(f) && !edited.has(norm(f)) && !named(f) && !f.replace(/\\/g, "/").startsWith(".clibaton/"));
}

/**
 * What an agent stopped partway through this turn left: its files, and what it last said and planned,
 * from its own log. The next agent used to get the task as if nobody had begun it, with half of it
 * already in the folder (found in a rehearsal, D-239).
 */
export async function leftBehind(gw, st, o) {
  const cut = [...(st.partials ?? []), ...(st.recoveries ?? [])].filter((p) => p.turn === st.turns.length + 1 && p.commit).sort((a, b) => a.at - b.at);
  if (!cut.length) return "";
  const p = cut.at(-1), env = gw.env ?? process.env, kind = gw.config.targets[p.target]?.adapter ?? p.target;
  // Commits an agent made itself before it was stopped are a range (D-240); each part is named with who
  // did it, so after two cut-offs the next agent isn't told one of them did everything (D-241).
  const who = [...new Set(cut.map((c) => c.target))];
  const ref = (c) => (c.from ? `${c.from.slice(0, 8)}..${c.commit.slice(0, 8)}` : c.commit.slice(0, 8));
  const files = [];
  for (const c of cut) files.push(`${ref(c)}${who.length > 1 ? ` (${c.target})` : ""}\n${(await git(o.cwd, c.from ? ["diff", "--stat=100", c.from, c.commit] : ["show", "--stat=100", "--format=", c.commit], o.signal)).out.slice(0, 2000)}`);
  let said = "", open = [];
  try {
    const log = (kind === "claude" ? claudeSessions(o.cwd, env) : kind === "codex" ? codexSessions(o.cwd, env) : []).find((x) => !p.startedAt || x.mtime >= p.startedAt - 2000);
    const records = log ? (kind === "claude" ? fromClaudeCode : fromCodexRollout)(readFileSync(log.file, "utf8"), { id: "left" }) : [];
    said = String(records.filter((x) => x.type === "turn" && x.role === "assistant" && x.text?.trim()).at(-1)?.text ?? "").trim();
    open = (records.filter((x) => x.type === "workspace" && x.todos?.length).at(-1)?.todos ?? []).filter((t) => t.status !== "completed").map((t) => String(t.text).slice(0, 200)).slice(0, 12);
  } catch { /* no log to read: the files say enough */ }
  return `## Already begun
${who.join(" and ")} started this and ${who.length > 1 ? "were" : "was"} stopped partway, before ${who.length > 1 ? "they" : "it"} could finish or check the work. What ${who.length > 1 ? "they" : "it"} had done is in this folder, committed as:
${files.join("\n")}
Read it first (${cut.map((c) => `\`git ${c.from ? "diff" : "show"} ${ref(c)}\``).join(", ")}). Keep what is right, fix what isn't, and do everything that is still missing. Don't start over, and don't take any of it as finished.${said ? `\nThe last thing ${who.length > 1 ? p.target : "it"} said: ${JSON.stringify(said.length > 1200 ? `… ${said.slice(-1200)}` : said)}` : ""}${open.length ? `\nStill open on its list:\n${open.map((t) => `- ${t}`).join("\n")}` : ""}`;
}

/** The prompt for a turn: the goal first, then short "continue" prompts that carry the test state. */
export function turnPrompt(st, tests) {
  const note = failingBeforeNote(st);
  const body = promptBody(st, tests);
  return note ? `${body}\n\n${note}` : body;
}

/** Whether cli-baton found no test command itself: "exit 0" then only stands in for one, and nobody should read about it (D-262). */
const noTests = (st) => st.verifyFrom === "none" && NO_CHECK.test(String(st.verify ?? "").trim());
/** How "the tests pass, but …" starts, in a project that has none too. */
const stands = (st, on = "") => (noTests(st) ? `The work is saved${on}` : `\`${st.verify}\` passes${on}`);
const mustPass = (st, when) => (noTests(st) ? `There is no test command here: ${when.toLowerCase()}, cli-baton checks the work against what was asked. It saves a checkpoint after every turn.` : `${when}, \`${st.verify}\` must pass. cli-baton runs it after every turn and commits a checkpoint.`);

function promptBody(st, tests) {
  // Corrections the user made since the last turn: said first, whatever else the turn is about.
  // What cli-baton did about a rebase or merge the last turn left unfinished (D-274): said first too.
  if (st.pendingGitOp) return `${st.pendingGitOp}\n\n${promptBody({ ...st, pendingGitOp: null }, tests)}`;
  if (st.pendingCorrections?.length) return `The user corrected the task. Where this differs from what was asked before, this holds now:\n${st.pendingCorrections.map((c) => `- ${String(c).trim().replace(/\s*\n\s*/g, "\n  ")}`).join("\n")}\n\n${promptBody({ ...st, pendingCorrections: null }, tests)}`;
  if (!st.turns.length && st.pickedUp) {
    return `Continue the task where we left off. Check the current state of the repo first. If the handoff says something was in progress when the session stopped, finish that first. ${scopeText(st.keepGoing)} ${mustPass(st, "When that is complete")}${testsAdvice(st) ? ` ${testsAdvice(st)}` : ""}${st.pickedUp.left ? `\n\n${`What was uncommitted when that session stopped is now committed as ${st.pickedUp.left.commit.slice(0, 8)} (\`git show ${st.pickedUp.left.commit.slice(0, 8)}\`), not finished or checked`}:\n${st.pickedUp.left.files}` : ""}`;
  }
  if (!st.turns.length) {
    return `${st.goal}\n\nWork in this repository until the task is complete. ${mustPass(st, "When you are done")} ${testsAdvice(st) ? `${testsAdvice(st)} ` : ""}${UNATTENDED}`;
  }
  // The last turn ended on a question and changed nothing: say plainly that no one will answer.
  if (st.asked) {
    const rest = promptBody({ ...st, asked: null }, tests);
    return `You ended your last turn with a question and changed nothing ("${st.asked.question}"). Nobody can answer: this runs unattended. Choose what the goal most likely means, say what you chose in your final message, and do the task now.\n\n${rest}`;
  }
  if (st.uncommitted) {
    const now = tests && !noTests(st) ? ` \`${st.verify}\`: ${tests.summary ?? `${tests.failed} failed`}.` : "";
    return `Continue the task. cli-baton could not commit a checkpoint of the work so far, so it isn't saved and the task can't count as done. git said: ${String(st.uncommitted.error ?? "the commit failed").slice(0, 1000)}\nFix what blocks the commit (for example a problem a commit hook reports) without bypassing the hook${noTests(st) ? "" : `, and keep \`${st.verify}\` passing`}.${now}`;
  }
  if (st.pendingVerification?.length) {
    return `Continue the task. ${stands(st)}, but the task isn't done yet:\n${st.pendingVerification.map((i) => `- ${i}`).join("\n")}\nFix these${noTests(st) ? "" : `, and keep \`${st.verify}\` passing`}.`;
  }
  if (st.pendingRequirements?.length) {
    return `Continue the task. ${stands(st)}, but a separate check of what was asked found that the work doesn't do all of it yet:\n${st.pendingRequirements.map((m) => `- ${m.text} (${m.why})`).join("\n")}\nDo what is missing. If something already holds, make it visible${noTests(st) ? "" : ` (for example with a test that shows it). Keep \`${st.verify}\` passing`}.`;
  }
  if (st.pendingReview) {
    return `Continue the task. ${stands(st)}, but a reviewer (${st.pendingReview.by}) found these problems. Fix them${noTests(st) ? "" : `, and keep \`${st.verify}\` passing`}:\n${st.pendingReview.issues.map((i) => `- ${i}`).join("\n")}`;
  }
  const excused = new Set(excusedTests(st));
  const now = (tests?.failures ?? []).map((f) => f.name ?? f).filter((n) => !excused.has(n));
  const failing = now.length ? ` Failing: ${now.slice(0, 8).join("; ")}.` : "";
  const flaky = st.flaky?.length ? ` These tests are flaky (they failed and then passed with no change), so cli-baton re-runs them and doesn't count them; leave them alone: ${st.flaky.slice(0, 5).join("; ")}.` : "";
  const merged = st.catchUp?.pending ? ` cli-baton merged the latest \`${st.catchUp.into}\` into this branch, because it changed while you worked${st.catchUp.conflicts?.length ? ` (with conflicts in ${st.catchUp.conflicts.slice(0, 5).join(", ")})` : ""}: make the task's change work with what changed there, and don't undo those changes.` : "";
  // A switched-in agent sees only these later prompts: with a slow suite it needs the advice too.
  const slow = st.testMs >= SLOW_TESTS_MS ? ` ${testsAdvice(st)}` : "";
  const tried = st.tried?.length ? ` ${st.tried.map((t) => `Already tried, and it failed the same way: ${t}. Don't repeat it.`).join(" ")}` : "";
  return tests
    ? `Continue the task. \`${st.verify}\` does not pass yet (${tests.summary ?? `${tests.failed} failed`}).${failing}${flaky}${merged}${tried}${slow}`
    : `Continue the task.${tried}${slow}`;
}

/** The shortest time the tests get on each run; a suite that took longer before any change gets three times that. */
export const VERIFY_LIMIT_MS = 5 * 60000;
/** How long the run before any change may take, since nothing is known about the suite yet. */
export const BASELINE_LIMIT_MS = 60 * 60000;
/** Options for running the test command or a check: the relay's own time limit for this suite. */
const vopts = (st, o, gw) => ({ signal: o.signal, env: gw.env, timeoutMs: st.verifyTimeoutMs ?? VERIFY_LIMIT_MS });

/** A --verify that checks nothing (D-216): done then rests on the check of what was asked. */
export const NO_CHECK = /^(?:exit 0|true|:|exit \/b 0)$/i;
const UNATTENDED = "Nobody can answer questions while this runs: where something is unclear, choose what the goal most likely means, say what you chose in your final message, and carry on.";
// Found for real on cli-baton's own 13-minute suite: Codex ran it inside its turn and hit the
// 30-minute turn limit; Claude Code ran it again and again in the background (hitting its own
// 10-minute limit, then restarting it). cli-baton runs the tests after every turn anyway.
export const SLOW_TESTS_MS = 2 * 60000;
/**
 * A turn's time limit with a slow suite: the usual one (30 minutes, or the config's) plus room for
 * two runs of the tests, in case the agent runs them anyway. Nothing changes for a fast suite.
 */
export function turnLimit(gw, st) {
  if (!(st.testMs >= SLOW_TESTS_MS)) return {};
  const base = gw.settings?.timeouts?.agent_ms ?? 1800000;
  return { timeoutMs: base + 2 * st.testMs };
}
/** What a turn is told about a slow suite (nothing for a fast one): cli-baton runs it, so run only what the change touches. */
export function testsAdvice(st) {
  if (!(st.testMs >= SLOW_TESTS_MS)) return "";
  return `\`${st.verify}\` takes about ${Math.round(st.testMs / 60000)} minutes, and cli-baton runs it after your turn: run only the tests for what you change, not the whole suite.`;
}

/**
 * Tests that already failed before any change (D-193). Usually they are the task: an acceptance test
 * written first. Sometimes they fail for a reason outside the code (a broken install, a missing tool,
 * no network), and an agent told only "make the tests pass" chases them: a night of relays on a
 * machine whose npm links were broken spent about 200K tokens in one turn that way. So every prompt
 * names them and says what to do when one can't be fixed in the code; done still needs them to pass,
 * unless --ignore-failing-before says they aren't part of the task (a test the goal names stays part
 * of it). A relay stuck on those tests alone says so, and how to go on.
 */
export function failingAtBaseline(v) {
  if (!v || v.incomplete || passes(v)) return [];
  const names = failNames(v);
  if (!names.length || !Number.isInteger(v.failed) || v.failed > names.length) return [];
  return [...new Set(names)].slice(0, 200);
}
/** The tests done doesn't wait for: with --ignore-failing-before, those that failed before, but for any the goal names. */
export function excusedTests(st) {
  if (!st?.ignoreFailingBefore || !st.failingBefore?.length) return [];
  const goal = String(st.goal ?? "").toLowerCase();
  // A short name ("a", "parse") would be found in almost any goal: only a name of 6 characters or more counts as named.
  return st.failingBefore.filter((n) => String(n).length < 6 || !goal.includes(String(n).toLowerCase()));
}
/** Whether a test run finishes the task: it passes, or (with --ignore-failing-before) every test that fails failed before. */
export function passesTask(st, t) {
  if (passes(t)) return true;
  const excused = excusedTests(st);
  if (!excused.length || !t || t.incomplete) return false;
  const names = failNames(t);
  if (!names.length || !Number.isInteger(t.failed) || t.failed > names.length) return false;
  const set = new Set(excused);
  return names.every((n) => set.has(n));
}
/** Whether every test still failing failed before the relay started (and none is excused): the hint for a stuck relay. */
export function onlyFailingBefore(st, t) {
  if (!st?.failingBefore?.length || !t || t.incomplete || passes(t)) return false;
  const names = failNames(t);
  if (!names.length || !Number.isInteger(t.failed) || t.failed > names.length) return false;
  const set = new Set(st.failingBefore);
  return names.every((n) => set.has(n));
}
const listTests = (a, max = 8) => `${a.slice(0, max).map((n) => `\`${n}\``).join(", ")}${a.length > max ? ` and ${a.length - max} more` : ""}`;
/** What every prompt says about those tests, or "". */
export function failingBeforeNote(st) {
  const a = st.failingBefore ?? [];
  if (!a.length) return "";
  const one = a.length === 1;
  const excused = new Set(excusedTests(st));
  if (excused.size) {
    const left = a.filter((n) => !excused.has(n));
    return `${excused.size === 1 ? "This test" : `These ${excused.size} tests`} already failed before any change and ${excused.size === 1 ? "is" : "are"} not part of this task: ${listTests([...excused])}. Leave ${excused.size === 1 ? "it" : "them"} alone and don't spend time on ${excused.size === 1 ? "it" : "them"}; cli-baton doesn't count ${excused.size === 1 ? "it" : "them"}.${left.length ? ` ${left.length === 1 ? "This one" : "These"} also failed before, and the task names ${left.length === 1 ? "it" : "them"}, so ${left.length === 1 ? "it is" : "they are"} part of the work: ${listTests(left)}.` : ""}`;
  }
  return `${one ? "This test" : `These ${a.length} tests`} already failed before any change: ${listTests(a)}. ${one ? "It is" : "They are"} probably what the task is about. If one fails for a reason outside the code (a tool that isn't installed, a broken install, no network), don't chase it: say which and why in your final message.`;
}
// A reason outside the code, as the prompt asks agents to name one (D-193): a missing tool, a broken
// install, no network, a permission.
// Bare "missing", "not found" or "network" are left out: "fails because parseDate is missing" is a bug in
// the code, the opposite of what this records.
const OUTSIDE_REASON = /\b(?:not installed|isn'?t installed|is not installed|not on (?:the )?path|missing (?:tool|binary|command|executable|program|dependency|system package)|(?:tool|binary|command|executable|program) (?:is )?missing|command not found|not found on (?:the )?path|ENOENT|broken install|install is broken|no network|no internet|(?:without|blocked) network|network (?:access )?(?:is )?(?:blocked|unavailable|down|isn'?t available)|offline|permission denied|access denied|not permitted|sandbox(?:ed)? (?:blocks|blocked|denies|denied))\b/i;
/**
 * The tests that failed before the relay started that a turn's final text says fail for a reason
 * outside the code, each with that reason (200 characters, plain text, never code) (D-197).
 * @returns {{test: string, reason: string}[]}
 */
export function outsideCodeIn(text, tests) {
  const t = String(text ?? "").replace(/```[\s\S]*?```/g, " ");
  if (!t.trim() || !tests?.length) return [];
  // Found on a real agent (D-199): Claude Haiku wrote "`config parses with jq`: still fails, for a
  // reason outside the code. `jq` is not installed on this machine, …", with the test in one sentence
  // and the reason in the next. So the reason may sit in the sentence naming the test or in the next
  // two sentences of the same line or bullet, as long as those don't name another of the tests.
  const lines = t.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  const sentencesOf = (l) => l.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
  const FAILS = /\b(?:fail|fails|failing|failed|can'?t|cannot|won'?t|errors?|throws?)\b/i;
  // The words the prompt itself asks for (D-193), which name no reason of their own.
  const OUTSIDE_WORDS = /\boutside (?:of )?the code\b/i;
  const names = tests.map(String).filter(Boolean);
  // A short name ("a", "parse") turns up anywhere: it counts only in backticks.
  const isNamed = (x, n) => x.includes(`\`${n}\``) || (n.length >= 6 && x.includes(n));
  const strip = (x, n) => { const y = x.split(`\`${n}\``).join(" "); return n.length >= 6 ? y.split(n).join(" ") : y; };
  const out = [];
  for (const n of names) {
    let found = null;
    for (const l of [...lines].reverse()) {
      const ss = sentencesOf(l);
      for (let i = ss.length - 1; i >= 0 && !found; i--) {
        if (!isNamed(ss[i], n) || !FAILS.test(strip(ss[i], n))) continue;
        const win = [strip(ss[i], n)];
        for (const next of ss.slice(i + 1, i + 3)) { if (names.some((m) => m !== n && isNamed(next, m))) break; win.push(strip(next, n)); }
        const concrete = win.find((x) => OUTSIDE_REASON.test(x));
        if (concrete) found = concrete;
        else if (win.some((x) => OUTSIDE_WORDS.test(x))) found = "a reason outside the code (the agent named none)";
      }
      if (found) break;
    }
    if (!found) continue;
    const cut = found.replace(/`/g, "");
    const m = cut.match(/\b(?:because|since)\b\s*(.+)$/i);
    let reason = (m ? m[1] : cut).replace(/\s+/g, " ").replace(/^[\s:,;-]+/, "").trim();
    if (reason.length > 200) reason = `${reason.slice(0, 199).trimEnd()}…`;
    if (reason) out.push({ test: n, reason });
  }
  return out;
}
/** The summary's words for what agents said about tests failing for a reason outside the code, or "". */
export function outsideCodeWords(st) {
  const a = st.outsideCode ?? [];
  if (!a.length) return "";
  return a.slice(0, 3).map((x) => ` ${x.agent ? `${x.agent} says` : "An agent says"} \`${x.test}\` fails because ${x.reason.replace(/[.\s]+$/, "")}.`).join("") + (a.length > 3 ? ` (${a.length - 3} more in the relay's state.)` : "");
}
/** The event's copy of st.outsideCode: test, reason and agent only, or undefined when there is none. */
export function outsideCodeEvent(st) {
  const a = st.outsideCode ?? [];
  return a.length ? a.slice(-10).map((x) => ({ test: String(x.test).slice(0, 200), reason: String(x.reason).slice(0, 200), agent: x.agent ?? null })) : undefined;
}
/** The done line's words for tests left failing that failed before, or "". */
export function failingBeforeWords(st, t) {
  if (passes(t)) return "";
  const n = new Set(failNames(t)).size;
  return n ? `${n} test${n === 1 ? " was" : "s were"} already failing before the relay started (left out with --ignore-failing-before)` : "";
}

/**
 * The question a turn ended on, when its final message asks the user something: the last sentence
 * with a question mark, or one that asks for permission or a choice. null when it asks nothing.
 */
export function questionIn(text) {
  const tail = String(text ?? "").trim().slice(-1500);
  if (!tail) return null;
  const sentences = tail.replace(/```[\s\S]*?```/g, " ").split(/(?<=[.?!])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const asks = /\b(should I|shall I|do you want|would you like|want me to|let me know (if|whether|which|how)|please (confirm|let me know|advise|choose|clarify)|which (one|option|approach) (do|would) you|before I (proceed|continue|start)|waiting for your|awaiting your|can you (confirm|clarify))\b/i;
  for (const x of sentences.slice(-4).reverse()) if (x.endsWith("?") || asks.test(x)) return x.slice(0, 300);
  return null;
}

/**
 * How to leave a relay's branch in your own checkout. What the session that was taken over had not saved in
 * git is a commit on that branch and nowhere else, so "git branch -D" alone deleted your own work (D-293).
 */
export function goBackWords(st) {
  const mine = st.pickedUp?.left?.commit;
  return `To go back to how it was: \`git switch ${st.startBranch}\`${mine ? `, then \`git cherry-pick --no-commit ${mine.slice(0, 12)}\`. Your own changes that weren't in git yet are only in that commit: the second line puts them back` : ""}.`;
}
function dropWords(st) {
  if (!st.pickedUp?.left?.commit) return `To drop it: \`git switch ${st.startBranch}\` then \`git branch -D ${st.branch}\`.`;
  return `To drop it: ${goBackWords(st).replace("To go back to how it was: ", "")} After that: \`git branch -D ${st.branch}\`.`;
}

/** Earliest time any agent-capable target becomes ready again, or null if none will by waiting. */
export function nextReset(gw) {
  const waits = gw.status().targets
    .filter((t) => t.capabilities?.agentMode && t.state !== "ready" && t.until && COOLING.has(t.cls))
    .map((t) => t.until);
  return waits.length ? Math.min(...waits) : null;
}

/** Why no agent is ready: usage limits, or a short cooldown after timeouts or a service outage. */
function waitWhy(gw) {
  const cooling = gw.status().targets.filter((t) => t.capabilities?.agentMode && t.state !== "ready" && t.until && COOLING.has(t.cls));
  if (cooling.length && cooling.every((t) => t.code === "NETWORK_UNREACHABLE")) return { what: "without a connection", until: "it tries again" };
  return cooling.some((t) => t.cls === "quota") ? { what: "at its usage limit", until: "the earliest reset" } : { what: "cooling down after a timeout or an outage", until: "the cooldown ends" };
}

/**
 * @param {import("./gateway.js").Gateway} gw
 * @param {{cwd: string, goal?: string, verify?: string, resume?: boolean, on?: string[], maxTurns?: number, maxHours?: number,
 *   stallTurns?: number, out?: {write(s:string):void}, info?: (s:string)=>void, notify?: (n:{title:string,message:string})=>void,
 *   sleep?: (ms:number, signal?:AbortSignal)=>Promise<void>, now?: ()=>number, signal?: AbortSignal}} o
 * @returns {Promise<{status: "done"|"stuck"|"limit"|"unavailable", turns: number, branch: string, sessionId: string, tests?: object}>}
 */
/** The inferred check, said out loud; with none, the relay can't tell when it's done (D-170). */
/**
 * A check that fits a project with no test command (D-216, found for real: a C++/CMake project was told
 * to try --verify "npm test"). A build that must succeed is better than nothing.
 */
export function suggestVerify(cwd) {
  const has = (f) => { try { return existsSync(join(cwd, f)); } catch { return false; } };
  if (has("CMakeLists.txt")) return "cmake --build build";
  if (has("Cargo.toml")) return "cargo test";
  if (has("go.mod")) return "go test ./...";
  if (has("pom.xml")) return "mvn -q test";
  if (has("gradlew") || has("build.gradle") || has("build.gradle.kts")) return process.platform === "win32" ? "gradlew.bat test" : "./gradlew test";
  if (has("Makefile") || has("makefile")) return "make";
  try { if (readdirSync(cwd).some((f) => /\.(?:sln|csproj|fsproj)$/i.test(f))) return "dotnet test"; } catch { /* unreadable */ }
  if (has("package.json")) return "npm run build";
  if (has("pyproject.toml") || has("setup.py")) return "python -m pytest";
  return null;
}
/** The check for a relay: the one found, or none, and then the work is checked against what was asked (D-216, D-296). */
function chosenVerify(found, info, cwd) {
  if (!found) {
    const s = suggestVerify(cwd);
    info(`  no test command found, so the work is checked against what you asked${s ? ` (--verify "${s}" would also check that it builds)` : ""}`);
    return { command: "exit 0", from: "none" };
  }
  info(`  checking the work with \`${found.command}\` (${found.why}; --verify "<command>" picks another)`);
  return found;
}

/** `--verify auto` is what no --verify means: the check cli-baton finds. */
const autoVerify = (o) => (o.verify === "auto" ? { ...o, verify: undefined } : o);

const pausedWords = (st) => (st.steppedAside ? `Claude Code is working on this again, so the relay stepped aside: two agents never work in one folder. What it did is saved on ${st.branch}, which is checked out here. If you'd rather have the relay finish it, stop Claude Code and run \`cli-baton relay --resume\`.` : st.leftoverStop ? `Stopped using leftover usage: ${st.leftoverStop}. What it did is saved on ${st.branch}; it goes on another time.` : st.pausedAll ? "cli-baton was paused. `cli-baton resume` carries on." : "Relay paused. `cli-baton relay --resume` carries on.");

export async function relay(gw, o) {
  const locks = [];
  // On Windows, let git (cli-baton's and the agents') check out paths past 260 characters: the
  // worktree's folder is deeper than the user's checkout (D-147).
  enableGitLongPaths(process.env);
  enableGitLongPaths(gw.env);
  const aside = stepAside(o, locks);
  o = { ...o, signal: aside.signal, watchSession: aside.watch };
  try { return await runRelay(gw, { ...autoVerify(o), repo: o.cwd, locks }); } catch (e) {
    // Interrupted while it was saving a turn or running git (D-256): paused like anywhere else, not a crash.
    // A resume brings back what that turn left uncommitted.
    const st = locks.at(-1)?.st;
    if (!o.signal?.aborted || e?.code !== "CANCELLED" || st?.status !== "running") throw e;
    if (o.pausedAll?.()) st.pausedAll = true;
    else if (o.leftoverWhy?.()) st.leftoverStop = o.leftoverWhy();
    st.status = "paused";
    st.midTurn = true;
    writeRelay(gw, st);
    (o.info ?? ((s) => process.stderr.write(`${s}\n`)))(pausedWords(st));
    return { status: "paused", turns: st.turns.length, branch: st.branch, sessionId: st.sessionId };
  } finally {
    aside.close();
    const st = locks.at(-1)?.st;
    for (const l of locks) l.release();
    if (st?.steppedAside && st.status === "paused") { try { await o.notify?.({ title: "cli-baton stepped aside", message: pausedWords(st) }); } catch { /* the relay's log says it too */ } }
  }
}

/**
 * Stops the relay, as Ctrl-C would, once the Claude Code session it picked up goes on with the work
 * itself (D-257): at the reset Claude Code wakes that session's helper agents, which nothing can stop,
 * and they work in this folder. Returns the signal the relay runs under.
 */
function stepAside(o, locks) {
  const ac = new AbortController(), stop = () => ac.abort(o.signal?.reason);
  if (o.signal?.aborted) stop(); else o.signal?.addEventListener("abort", stop, { once: true });
  // From the moment the session is picked up, not from the first look: helpers that went on in between
  // would seem to have been at work all along, and the relay would never step aside (found on CI).
  let back = null;
  const watch = (file) => { back ??= sessionBack(file); };
  const timer = setInterval(() => {
    const st = locks.at(-1)?.st;
    if (!st?.pickedUp?.file || st.worktree || ac.signal.aborted) return;
    watch(st.pickedUp.file); // a resumed relay's
    if (!["running", "waiting"].includes(st.status) || !back()) return;
    st.steppedAside = { at: Date.now() };
    ac.abort();
  }, o.sessionBackMs ?? 3000);
  timer.unref?.();
  return { signal: ac.signal, watch, close: () => { clearInterval(timer); o.signal?.removeEventListener("abort", stop); } };
}

/** One relay per checkout at a time (two would commit over each other); worktree relays each have their own. */
async function lockRelay(gw, o, st, info = () => {}) {
  const name = st.worktree ? `relay-${st.id}.lock` : "relay.lock";
  const lock = takeRelayLock(gw.stateDir, process.pid, name);
  if (!lock.ok) throw new GatewayError(`${st.worktree ? `the relay ${st.id}` : "a relay in this folder"} is already running (pid ${lock.pid})`, { code: "INVALID_REQUEST", hint: "Wait for it to finish, or stop it with Ctrl-C in its terminal; `cli-baton relay --resume` carries on later." });
  // A relay killed outright leaves its agent at work in the same place: stop it before anything goes on
  // there, so two never edit at once, then write down this relay's own agents (D-311).
  if (gw.stateDir) {
    const children = join(gw.stateDir, name.replace(/\.lock$/, ".agents.json"));
    const stopped = await stopLeftoverChildren(children);
    if (stopped.length) info(`  stopped ${stopped.length === 1 ? "the agent" : `${stopped.length} agents`} the cut-off relay left running (pid ${stopped.join(", ")}), so two don't work here at once`);
    const stop = recordChildrenIn(children), release = lock.release;
    lock.release = () => { stop(); release(); };
  }
  o.locks.push(Object.assign(lock, { st })); // `relay` marks it paused when it is interrupted
}

/** A repository git won't open (another owner's, a damaged one) isn't a folder without git (D-260). */
function gitRefused(cwd, err) {
  if (inGit(cwd)) throw new GatewayError(`git can't open the repository in ${cwd}: ${String(err).split("\n")[0].replace(/^fatal: /, "")}`, { code: "INVALID_REQUEST", hint: "Run `git status` there: it says what is wrong and how to fix it." });
}

/** The relay that `--resume` means: the one named by id, else the only one that isn't done. */
function pickResumable(gw, o) {
  if (o.id) return relayNamed(gw, o.id);
  const all = listRelays(gw).filter((r) => !r.queue);
  const open = all.filter((r) => r.status !== "done");
  if (open.length > 1) throw new GatewayError(`${open.length} relays in this folder can be resumed`, { code: "INVALID_REQUEST", hint: `Name one with --id: ${open.map((r) => `${r.id ? `${r.id} on ` : ""}${r.branch} (${r.status})`).join("; ")}.` });
  // None open: the most recent one, so a correction can reopen a finished relay without its id (found
  // for real, D-218: `relay --resume --correct "…"` after a done worktree relay said "no relay to resume").
  const newest = [...all].sort((x, y) => (y.endedAt ?? y.startedAt ?? 0) - (x.endedAt ?? x.startedAt ?? 0))[0];
  return open[0] ?? newest ?? null;
}

/** The install step a fresh worktree needs before tests can run, judged from the lock file. */
export function detectSetup(dir) {
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm install --frozen-lockfile";
  if (existsSync(join(dir, "yarn.lock"))) return "yarn install --frozen-lockfile";
  if (existsSync(join(dir, "package-lock.json")) || existsSync(join(dir, "npm-shrinkwrap.json"))) return "npm ci";
  if (existsSync(join(dir, "package.json"))) return "npm install";
  return null;
}

/** Where a relay's worktree lives: outside your checkout, so your tools and file watchers never see it. */
function worktreeRoot(gw, repoTop, o) {
  if (o.worktreeDir) return o.worktreeDir;
  const base = gw.workDir ? dirname(gw.workDir) : join(repoTop, ".clibaton");
  return join(base, "worktrees", `${basename(repoTop)}-${createHash("sha256").update(repoTop).digest("hex").slice(0, 6)}`);
}

/**
 * Worktrees of one repo are created one at a time in this process: git reads every other
 * worktree's admin folder while adding one, and `worktree prune` may remove one being made, so two
 * relays starting together could fail ("failed to read .git/worktrees/a/commondir", seen in CI
 * with `relay --queue`-style parallel relays). Another process can still race, so a failure that
 * names another worktree's admin files is retried (D-151).
 */
const worktreeLocks = new Map();
function oneAtATime(key, fn) {
  const prev = worktreeLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  worktreeLocks.set(key, tail);
  tail.then(() => { if (worktreeLocks.get(key) === tail) worktreeLocks.delete(key); });
  return next;
}

async function addWorktree(st, o) {
  return oneAtATime(o.repo, async () => {
    let add;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await git(o.repo, ["worktree", "prune"], o.signal);
      mkdirSync(dirname(st.worktree), { recursive: true });
      const exists = (await git(o.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${st.branch}`], o.signal)).ok;
      add = await git(o.repo, exists ? ["worktree", "add", st.worktree, st.branch] : ["worktree", "add", "-b", st.branch, st.worktree, st.base], o.signal);
      if (add.ok || !/worktrees[\\/]|commondir|\.lock\b|gitdir/i.test(add.err) || o.signal?.aborted) break;
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }
    return add;
  });
}

/** (Re)creates the worktree for a relay and runs its setup; returns null or a reason it can't. */
async function ensureWorktree(gw, st, o, info) {
  if (existsSync(join(st.worktree, ".git"))) return null;
  const add = await addWorktree(st, o);
  // git's progress lines ("Updating files: 74% (612/823)") say nothing about why it failed (D-168).
  if (!add.ok) return `could not create a worktree at ${st.worktree}: ${gitError(add.err)}`;
  await fillSubmodules(st.worktree, [st.repo], info, o.signal);
  if (st.setup) {
    info(`  setting up the worktree: ${st.setup}`);
    const v = await runVerify(st.setup, st.worktree, { signal: o.signal, env: gw.env, timeoutMs: 20 * 60000 }).catch((e) => ({ exitCode: null, summary: e.message }));
    if (o.learn !== false && !o.signal?.aborted) lessonsFor(gw).command(st.setup, "setup", v.exitCode === 0, v.exitCode === 0 ? null : (v.summary ?? `exit ${v.exitCode}`));
    if (v.exitCode !== 0) return `the setup command \`${st.setup}\` failed in the worktree (${v.summary ?? `exit ${v.exitCode}`})`;
    // Links the setup left pointing nowhere (D-194): the tests would fail for a reason no agent can
    // fix in the code. Setup runs once more; if they are still broken, the relay doesn't start.
    let broken = brokenLinks(st.worktree);
    if (broken.length) {
      info(`  the setup left ${broken.length === 1 ? "a broken link" : `${broken.length} broken links`} in node_modules (${broken[0].link} → ${broken[0].target}, which doesn't exist); running it once more`);
      const again = await runVerify(st.setup, st.worktree, { signal: o.signal, env: gw.env, timeoutMs: 20 * 60000 }).catch((e) => ({ exitCode: null, summary: e.message }));
      broken = again.exitCode === 0 ? brokenLinks(st.worktree) : broken;
      if (again.exitCode !== 0) return `the setup command \`${st.setup}\` failed in the worktree on its second run (${again.summary ?? `exit ${again.exitCode}`})`;
    }
    if (broken.length) {
      const list = broken.slice(0, 3).map((b) => `${b.link} points to ${b.target}`).join("; ");
      return `the setup command \`${st.setup}\` left ${broken.length === 1 ? "a broken link" : `${broken.length} broken links`} in node_modules, twice: ${list}${broken.length > 3 ? `, and ${broken.length - 3} more` : ""}, which doesn't exist. The tests would fail for a reason no agent can fix, so no agent was started`;
    }
    await recordSetupFiles(st.worktree, o.signal);
  }
  return null;
}

/** The submodules a checkout names: [{ name, path }]. */
async function submodulesOf(dir, signal) {
  if (!existsSync(join(dir, ".gitmodules"))) return [];
  const list = await git(dir, ["config", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"], signal);
  return (list.ok ? list.out : "").split(/\r?\n/).map((l) => /^submodule\.(.+)\.path (.+)$/.exec(l.trim())).filter(Boolean).map(([, name, path]) => ({ name, path }));
}
/** The commit of the submodule at `path` that `dir`'s HEAD names, and whether the copy in `from` has it. */
const submoduleSha = async (dir, path, signal) => { const r = await git(dir, ["rev-parse", `HEAD:${path}`], signal); return r.ok ? r.out : null; };
const hasCommit = async (from, path, sha, signal) => existsSync(join(from, path, ".git")) && Boolean(sha) && (await git(join(from, path), ["cat-file", "-e", `${sha}^{commit}`], signal)).ok;

/**
 * A new worktree has its submodules empty, and tests that need them then failed every turn, 30 turns,
 * with nothing saying why (D-315). Each submodule your checkout has filled in is filled in `dir` from the
 * first of `copies` that has the commit the project names: no network, and your checkout and its settings
 * stay as they are.
 */
async function fillSubmodules(dir, copies, info, signal) {
  const filled = [], missed = [];
  for (const { name, path } of await submodulesOf(dir, signal)) {
    const have = copies.filter((c) => c && existsSync(join(c, path, ".git")));
    if (!have.length) continue; // empty in your checkout too: the same for both
    const sha = await submoduleSha(dir, path, signal);
    let from = null;
    for (const c of have) if (!from && await hasCommit(c, path, sha, signal)) from = c;
    const r = from ? await git(dir, ["-c", "protocol.file.allow=always", "-c", `submodule.${name}.url=${join(from, path)}`, "submodule", "update", "--init", "--", path], signal) : { ok: false };
    (r.ok ? filled : missed).push(path);
  }
  if (filled.length) info(`  filled ${many(filled.length, "submodule")} from your checkout: ${filled.join(", ")}`);
  if (missed.length) info(`  ! couldn't fill ${missed.join(", ")} from your checkout (it may lack the commit the project names): tests that need ${missed.length === 1 ? "it" : "them"} can fail here for that alone`);
}

/** The submodules whose commit on the relay's branch is only in its worktree: the agent committed inside them. */
async function submodulesOnlyHere(st, signal) {
  const only = [];
  for (const { path } of await submodulesOf(st.worktree, signal)) {
    if (!existsSync(join(st.worktree, path, ".git"))) continue;
    if (!await hasCommit(st.repo ?? "", path, await submoduleSha(st.worktree, path, signal), signal)) only.push(path);
  }
  return only;
}

/**
 * Whether the relay's branch merges cleanly into `into`, checked without touching any checkout
 * (git merge-tree, git 2.38+). Returns { into, clean, conflicts } or null when git can't tell.
 */
export async function mergeCheck(repo, branch, into, signal) {
  if (!into) return null;
  const r = await runProcess({ bin: "git", args: ["merge-tree", "--write-tree", "--name-only", "--no-messages", into, branch], cwd: repo, timeoutMs: 60000, signal });
  if (r.code === 0) return { into, clean: true, conflicts: [] };
  if (r.code === 1) return { into, clean: false, conflicts: `${r.stdout}`.trim().split(/\r?\n/).slice(1).filter(Boolean).slice(0, 50) };
  return null; // older git, or an unknown ref
}

async function runRelay(gw, o) {
  const info = o.info ?? ((s) => process.stderr.write(`${s}\n`));
  const out = o.out ?? process.stdout;
  const now = o.now ?? Date.now;
  // By the clock, not a timer alone: a computer that slept through the reset carries on once it wakes (D-344).
  const sleep = o.sleep ?? ((ms, signal) => sleepUntil(now() + ms, signal, { now, stepMs: o.wakeCheckMs }));
  const notify = o.notify ?? (() => {});
  // Phone notifications (D-160): done, stuck, waiting for a reset and needs-review. A failure is a
  // warning, never the relay's failure. Only the folder's name, the status, one line and the PR link go.
  const phone = async (status, text, pr) => {
    if (status === "stuck" && st?.question) status = "question"; // D-355
    if (!o.notifyPhone || !NOTIFY_STATUSES.has(status)) return;
    try {
      // Which relay, for the phone's buttons (D-268); never in the message's text.
      const results = await o.notifyPhone({ project: basename(st?.repo ?? o.repo ?? o.cwd ?? "."), status, summary: text, pr, relay: { id: st?.id ?? null, path: st?.repo ?? o.repo ?? o.cwd ?? null, work: st?.worktree ?? o.cwd ?? null, base: st?.base ?? null, tail: [...(st?.turns ?? [])].reverse().find((x) => x.tests?.tail)?.tests?.tail ?? null } });
      for (const r of results ?? []) if (!r.ok) info(`  warning: the ${r.channel} notification failed (${r.error}); the relay goes on`);
    } catch (e) { info(`  warning: a phone notification failed (${String(e?.message ?? e).slice(0, 200)}); the relay goes on`); }
  };
  // Relay events (D-187): one line each in the shared state folder's events.jsonl, sent on to any
  // webhooks in the background. Phone notifications are one consumer of them, as before (D-160).
  const eventsDir = o.eventsDir !== undefined ? o.eventsDir : gw.state?.dir ?? null;
  const hooks = o.webhooks ?? (eventsDir ? createWebhookSender({ dir: eventsDir, onNote: (m) => info(`  ${m}`) }) : null);
  const emit = async (type, data = {}, { phone: phoneStatus, text, pr } = {}) => {
    try {
      const ev = appendEvent(eventsDir, makeEvent(type, { relay: st?.id ?? st?.branch ?? null, project: basename(st?.repo ?? o.repo ?? o.cwd ?? "."), ...data }, now()));
      hooks?.send(ev);
    } catch (e) { info(`  note: couldn't record a relay event (${String(e?.message ?? e).slice(0, 160)})`); }
    if (phoneStatus) await phone(phoneStatus, text, pr);
  };
  const cfg = { ...RELAY_DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([k, v]) => k in RELAY_DEFAULTS && v != null)) };
  // Everything this relay starts (agents, tests, checks, and what they start) carries a marker in
  // its environment, so a process a turn leaves running can be told from anything else.
  // (strayPlatform is for tests: a platform where processes can't be looked for.)
  const strays = { marker: randomBytes(8).toString("hex"), setup: new Set(), platform: o.strayPlatform };
  gw.env[MARKER_VAR] = strays.marker;
  o = { ...o, strays };

  const top = await git(o.cwd, ["rev-parse", "--show-toplevel"], o.signal);
  if (!top.ok) { gitRefused(o.cwd, top.err); throw needsGit(o.cwd); } // a relay needs a git project (D-295)

  // A repository with no commit yet has nothing to branch from (D-204).
  if (!o.resume && !(await git(o.cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], o.signal)).ok) throw new GatewayError("the repository has no commits yet, so a relay has nothing to branch from", { code: "INVALID_REQUEST", hint: "Commit what's there first (`git add -A` then `git commit -m start`), then run the relay again." });
  const existing = o.resume ? pickResumable(gw, o) : readRelay(gw);
  let st = o.resume ? existing : null, fresh = false;
  // Its process ended while it ran (a crash or a kill): known before the resume marks it running again.
  const crashedRun = Boolean(o.resume && (st?.status === "running" || st?.midTurn));
  // Resuming a relay you dismissed makes it yours again: it shows on the dashboard and in "Needs
  // you" once more (D-174). Kept, it ran and finished out of sight.
  if (st?.dismissedAt) delete st.dismissedAt;
  if (st?.pausedAll) delete st.pausedAll;
  delete st?.steppedAside;
  const byUser = Boolean(st?.midTurn); // stopped on purpose, mid-turn: brought back like a crash, not counted as one
  delete st?.midTurn;
  if (o.resume && !st) throw new GatewayError("no relay to resume in this folder", { code: "INVALID_REQUEST", hint: 'Start one with `cli-baton relay "<goal>" --verify "npm test"`.' });
  // A rebase, merge or cherry-pick git stopped, before the first turn (D-274): explained, with the one command
  // that finishes it, and left as it is. Only one the relay's own agent was in the middle of when the relay's
  // process ended is put aside, after the resume, without losing anything.
  {
    const op = await unfinishedOp(st?.worktree && existsSync(st.worktree) ? st.worktree : o.cwd, o.signal);
    if (op && !relaysOwnOp(st, op)) { const w = opWords(op); throw new GatewayError(w.what, { code: "INVALID_REQUEST", hint: w.fix }); }
  }
  if (o.keepGoing && !o.pickup) throw new GatewayError("--keep-going goes with --pickup: it carries on with the rest of what you asked for in that session", { code: "INVALID_REQUEST", hint: o.resume ? "A resumed relay goes as far as it was started to. To add something, use --resume --correct \"…\"." : "For a new task, put everything you want in the goal, or run several with --queue <file>." });
  const corrections = [].concat(o.correct ?? []).filter(Boolean);
  if (st?.status === "done" && o.resume) {
    // A correction after done reopens the relay on its branch: what was asked has changed, so the
    // finished work has to be shown to meet it again (D-143). Without one, done stays done.
    if (!corrections.length) { info(`The relay on ${st.branch} already finished: ${st.summary ?? "tests pass"}.`); return { status: "done", turns: st.turns.length, branch: st.branch, sessionId: st.sessionId }; }
    if (!(await git(st.repo ?? o.cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${st.branch}`], o.signal)).ok) throw new GatewayError(`the relay on ${st.branch} finished and its branch is gone, so a correction can't reopen it`, { code: "INVALID_REQUEST", hint: "It was probably merged. Start a new relay with the corrected goal." });
    info(`The relay on ${st.branch} had finished; reopening it for the correction.`);
    st.status = "stuck";
  }
  // With nobody to do the work, say so before anything is saved: it started and ended "stuck" (D-281).
  // Last of the checks: what you typed, or an empty session, is said first.
  const someoneToWork = () => { if (gw.config?.targets && !Object.keys(gw.config.targets).length) throw new GatewayError(`nothing was started. ${firstRunLines([]).join("\n")}`, { code: "NO_TARGETS", hint: "`cli-baton doctor` shows what cli-baton looked for." }); };
  if (!st) {
    if (!o.goal && !o.pickup) throw new GatewayError('usage: cli-baton relay "<goal>" --verify "<test command>"   (or --pickup to finish your latest Claude Code, Codex, Antigravity or OpenCode session)', { code: "INVALID_REQUEST", hint: 'Say what you want done, like: cli-baton relay "add a search box to the page". Your tests are found by themselves; without any, add --verify auto.' });
    // No --verify: the project's own test command (D-170). A pickup looks at its session first, below.
    if (!o.verify && !o.pickup) ({ command: o.verify, from: o.verifyFrom } = chosenVerify(inferVerify({ cwd: o.cwd }), info, o.cwd));
    if (!o.pickup) someoneToWork();
    const stamp = new Date(now()).toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
    const base = (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out || null;
    if (o.worktree && !o.pickup) {
      // Isolated: a worktree of its own on a new branch. Your checkout, its branch and any edits
      // you haven't committed stay exactly as they are, and several relays can run at once.
      const id = o.id ?? `${stamp}-${Math.random().toString(16).slice(2, 6)}`;
      if (!/^[\w.-]{1,64}$/.test(id)) throw new GatewayError(`invalid relay id ${JSON.stringify(id)}`, { code: "INVALID_REQUEST", hint: "Use letters, digits, dot, dash and underscore." });
      if (readRelay(gw, id)) throw new GatewayError(`a relay with id ${id} already exists`, { code: "INVALID_REQUEST", hint: `Resume it with \`cli-baton relay --resume --id ${id}\`.` });
      const into = (await git(o.cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], o.signal)).out || base;
      const topDir = top.out;
      st = { version: 1, id, pid: process.pid, goal: o.goal ?? null, verify: o.verify, ...(o.verifyFrom ? { verifyFrom: o.verifyFrom } : {}), branch: `baton/relay-${id}`, base, into, worktree: join(worktreeRoot(gw, topDir, o), id), repo: topDir,
        setup: o.setup === "none" ? null : o.setup ?? detectSetup(topDir), ...(o.queue ? { queue: o.queue } : {}),
        review: o.review ? { by: o.reviewBy ?? null } : null, reviews: [], sessionId: `relay-${id}`, startedAt: now(), status: "running", turns: [] };
      fresh = true;
      await lockRelay(gw, o, st, info);
      const dirtyHere = await git(o.cwd, ["status", "--porcelain", "--", ".", ":(exclude).clibaton"], o.signal);
      if (dirtyHere.out) info(`  (your uncommitted changes stay in your checkout and are not part of this relay; it starts from commit ${String(base).slice(0, 8)})`);
      writeRelay(gw, st);
      const why = await ensureWorktree(gw, st, o, info);
      if (why) {
        st.status = "unavailable"; st.summary = why; st.endedAt = now(); writeRelay(gw, st);
        await emit("needs-you", { reason: "unavailable", branch: st.branch });
        const links = /broken links? in node_modules/.test(why);
        throw new GatewayError(why, { code: "INVALID_REQUEST", hint: links ? "A link npm made points to a path that doesn't exist. On Windows this happens when cli-baton's folder is one a Microsoft Store app (Claude desktop) redirects: update cli-baton (D-192), or run it from a normal terminal. Otherwise check that the workspace packages are where package.json says." : why.startsWith("the setup command") ? "Pass --setup \"<command>\" to change the install step, or --setup none to skip it." : undefined });
      }
      await emit("relay-started", { goal: st.goal, branch: st.branch });
      info(`Relay ${id} started in its own worktree on branch ${st.branch}${st.into ? `, from ${st.into}` : ""}: ${st.worktree}\n${permissionLine(gw, o)}${await autoFallbackLine(gw, o)}Your checkout is untouched. Stop any time with Ctrl-C; \`cli-baton relay --resume${o.queue ? "" : ` --id ${id}`}\` carries on.`);
    }
  }
  if (fresh) {
    // just started in its own worktree
  } else if (!st) {
    // --pickup: finish the session an agent was working on (it usually just hit its limit). Its
    // uncommitted work is that session's, so it becomes the relay's first checkpoint, in place.
    const picked = o.pickup ? await pickUp(gw, { cwd: o.cwd, from: o.from, file: o.file, env: o.env }) : null;
    if (picked?.source.tool === "claude" && picked.source.file) o.watchSession?.(resolve(picked.source.file));
    if (picked) info(picked.message);
    if (picked && !o.goal) info(scopeLine(o.keepGoing));
    // A session with no request in it gives a relay nothing to finish: found for real (D-217), a log
    // read as 0 turns, the agent asked "what should I continue?", and the relay still said Done.
    if (picked && !o.goal && !String(requestText(gw, picked.id) ?? "").trim()) {
      throw new GatewayError(`the ${({ claude: "Claude Code", codex: "Codex", agy: "Antigravity", opencode: "OpenCode" })[picked.source.tool] ?? picked.source.tool} session has no request in it, so there is nothing to finish`, { code: "INVALID_REQUEST", hint: 'Say what to do: `cli-baton relay --pickup "<what the session was doing>"` adds it as the goal, or `cli-baton relay "<goal>"` starts fresh.' });
    }
    if (!o.verify) ({ command: o.verify, from: o.verifyFrom } = chosenVerify(inferVerify({ cwd: o.cwd, records: picked ? gw.sessionStore.records(picked.id) : null, tool: picked?.source?.tool }), info, o.cwd));
    someoneToWork();
    // Build output the project's .gitignore misses (target/, node_modules/ …) isn't the user's work.
    const dirty = await git(o.cwd, ["status", "--porcelain", "--", ".", ":(exclude).clibaton", ...(await untrackedExclusions(o.cwd, info, o.signal))], o.signal);
    if (dirty.out && !picked && existing?.status === "running") throw new GatewayError("a relay in this folder was cut off before it finished, and left uncommitted work", { code: "INVALID_REQUEST", hint: `Run \`cli-baton relay --resume\`: it commits that work as a checkpoint on ${existing.branch} and carries on.` });
    // With --pickup, uncommitted work is taken to be the session's. A file the session never edited is
    // probably the user's own (D-216, found for real: a user's README edit became the first checkpoint,
    // "work in progress from the claude session", of a session that had edited nothing).
    if (dirty.out && picked) {
      // Every file, as git names it (D-217, found for real: a new folder came back as "newdir/" and a name
      // with spaces or accents in quotes and escapes, so the session's own new files were refused).
      const listed = await git(o.cwd, ["-c", "core.quotepath=false", "status", "--porcelain", "-z", "--untracked-files=all", "--", ".", ":(exclude).clibaton", ...(await untrackedExclusions(o.cwd, info, o.signal))], o.signal);
      const mine = notTheSessions(o.cwd, zPaths(listed.out), gw.sessionStore.records(picked.id), picked.source.tool);
      if (mine.length) throw new GatewayError(`${mine.length === 1 ? "this file has" : "these files have"} uncommitted changes the ${({ codex: "Codex", agy: "Antigravity", opencode: "OpenCode" })[picked.source.tool] ?? "Claude Code"} session didn't make: ${mine.slice(0, 8).join(", ")}${mine.length > 8 ? ` and ${mine.length - 8} more` : ""}. The relay would commit them as the session's work.`, { code: "INVALID_REQUEST", hint: `If they're yours, set them aside first (\`git stash push -- ${mine.slice(0, 3).map((f) => (/\s/.test(f) ? `"${f}"` : f)).join(" ")}${mine.length > 3 ? " …" : ""}\`) or commit them, then run \`cli-baton relay --pickup\` again.` });
    }
    if (dirty.out && !picked) throw new GatewayError("the working tree has uncommitted changes", { code: "INVALID_REQUEST", hint: "Commit or stash them first: the relay commits a checkpoint after every turn on a branch of its own, and must not sweep your own edits into it. (With --pickup, uncommitted work is taken to be the agent session's, and becomes the first checkpoint.)" });
    const stamp = new Date(now()).toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
    // Two relays started in the same second would get the same name: the second takes a suffix.
    let branch = `baton/relay-${stamp}`;
    for (let n = 2; (await git(o.cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], o.signal)).ok; n++) branch = `baton/relay-${stamp}-${n}`;
    const base = (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out || null;
    // The branch the user was on: a done relay puts the checkout back there (D-215).
    const startBranch = (await git(o.cwd, ["branch", "--show-current"], o.signal)).out || null;
    await lockRelay(gw, o, { worktree: null }, info);
    const sw = await git(o.cwd, ["switch", "-c", branch], o.signal);
    if (!sw.ok) throw new GatewayError(`could not create branch ${branch}: ${gitError(sw.err)}`, { code: "INVALID_REQUEST", hint: "Check that git can write to this repository (no rebase or merge in progress, no lock left in .git), then run it again." });
    // The next agent is told what that commit holds: it heard of the files the session edited, not of the
    // ones it added, renamed or deleted (found in a rehearsal, D-252).
    const kept = picked && dirty.out ? (await checkpoint(o.cwd, info, `relay: work in progress from the ${picked.source.tool} session`, o.signal)).sha : null;
    const left = kept ? { commit: kept, files: (await git(o.cwd, ["show", "-M", "--stat=100", "--summary", "--format=", kept], o.signal)).out.slice(0, 2000) } : null;
    // When the session that stopped was at work, so the app's timeline starts with it.
    let worked = null;
    if (picked?.source.records && picked.source.file) worked = lastStretch(picked.source.records.map((r) => JSON.stringify({ timestamp: r.ts })).join("\n"));
    else if (picked && ["claude", "codex"].includes(picked.source.tool) && picked.source.file) try { worked = lastStretch(readFileSync(picked.source.file, "utf8")); } catch { /* the timeline starts with the relay then */ }
    st = { version: 1, pid: process.pid, goal: o.goal ?? null, verify: o.verify, ...(o.verifyFrom ? { verifyFrom: o.verifyFrom } : {}), branch, base, ...(startBranch ? { startBranch } : {}),
      // Kept with the relay, so --resume goes as far as you said (D-226).
      ...(picked && o.keepGoing ? { keepGoing: true } : {}), review: o.review ? { by: o.reviewBy ?? null } : null, reviews: [], sessionId: picked ? picked.id : `relay-${stamp}`, startedAt: now(), status: "running", turns: [],
      // What the picked-up session was asked, for the dashboard and the report only (D-216): they showed "(picked up)".
      ...(picked ? { pickedUp: { tool: picked.source.tool, nativeId: String(picked.source.id), ...(picked.source.tool === "claude" && picked.source.file ? { file: resolve(picked.source.file) } : {}), ...(worked ? { worked } : {}), ...(left ? { left } : {}), ...(requestText(gw, picked.id) ? { task: String(requestText(gw, picked.id)).slice(0, 300) } : {}) }, avoidFirst: picked.switchFrom } : {}) };
    o.locks.at(-1).st = st;
    writeRelay(gw, st);
    await emit("relay-started", { goal: st.goal ?? st.pickedUp?.task ?? null, branch }); // a pickup's task (D-221)
    info(`Relay started on branch ${branch} (session ${st.sessionId}). Stop any time with Ctrl-C; \`cli-baton relay --resume\` carries on.`);
  } else if (st.worktree) {
    await lockRelay(gw, o, st, info);
    const crashed = st.status === "running";
    reopen(st);
    st.status = "running";
    st.pid = process.pid;
    if (!crashed) st.stallFrom = st.turns.length;
    if (st.uncommitted) st.uncommitted.failures = 0;
    const why = await ensureWorktree(gw, st, { ...o, repo: st.repo ?? o.repo }, info);
    if (why) throw new GatewayError(why, { code: "INVALID_REQUEST", hint: why.startsWith("the setup command") ? "Pass --setup \"<command>\" to change the install step, or --setup none to skip it." : "Check that git can write to the worktree's folder, then run `cli-baton relay --resume` again." });
    info(`Resuming relay ${st.id} on ${st.branch} after ${many(st.turns.length, "turn")}${crashed ? ", after its process ended unexpectedly" : ""}.`);
    writeRelay(gw, st);
    await recoverInFlight(gw, st, { ...o, cwd: st.worktree, byUser }, info, now);
  } else {
    await lockRelay(gw, o, st, info);
    const cur = await git(o.cwd, ["branch", "--show-current"], o.signal);
    if (cur.out !== st.branch) {
      const sw = await git(o.cwd, ["switch", st.branch], o.signal);
      if (!sw.ok) throw new GatewayError(`could not switch back to ${st.branch}: ${sw.err}`, { code: "INVALID_REQUEST", hint: "Commit or stash your changes, then run `cli-baton relay --resume` again." });
    }
    const crashed = st.status === "running"; // still marked running, yet its process is gone: it crashed
    reopen(st);
    st.status = "running";
    st.pid = process.pid;
    if (!crashed) st.stallFrom = st.turns.length; // a resume after a stop usually follows a hint: judge progress from here
    if (st.uncommitted) st.uncommitted.failures = 0; // the user may have fixed what blocked the commit
    // A task that waited in a queue for a reset: the wait ends now, and is kept for the timeline (D-352).
    if (Number.isFinite(st.waitFrom)) { (st.waits ??= []).push({ from: st.waitFrom, to: now() }); delete st.waitFrom; }
    info(`Resuming the relay on ${st.branch} after ${many(st.turns.length, "turn")}${crashed ? ", after its process ended unexpectedly" : ""}.`);
    delete st.question; // a resume is the answer
    writeRelay(gw, st);
    await recoverInFlight(gw, st, { ...o, byUser }, info, now);
  }

  if (st.worktree) o = { ...o, cwd: st.worktree, repo: st.repo ?? o.repo };
  // Also on --resume: a relay stuck on tests that failed before it started can go on without them (D-193).
  if (o.ignoreFailingBefore && !st.ignoreFailingBefore) { st.ignoreFailingBefore = true; writeRelay(gw, st); }
  // Also on --resume (D-213): a relay stuck because the goal changes what an existing test checks goes on with it.
  // When that was all that stood in the way (the tests pass on the last turn's commit), the work goes straight
  // to the check: an agent's turn would change nothing (D-354, found for real: Claude Code repeated its answer).
  let accepted = false;
  if (o.allowTestChanges && !st.allowTestChanges) {
    accepted = Boolean(st.pendingVerification?.length) && st.pendingVerification.every((p) => String(p).startsWith(OLD_TESTS_FAIL));
    st.allowTestChanges = true; delete st.verifyFailures; delete st.lastFailedTree; writeRelay(gw, st);
  }
  // What was asked, kept apart from what the agents say they did: the original ask, the user's
  // corrections and what they superseded, and review findings still open (D-142).
  if (!("verifyRequirements" in st)) st.verifyRequirements = o.verifyRequirements !== false;
  if (!st.ledger) st.ledger = ledgerFrom(gw, st);
  for (const c of [].concat(o.correct ?? []).filter(Boolean)) {
    const added = correct(st.ledger, String(c), { at: now() });
    if (added.length) { st.pendingCorrections = [...(st.pendingCorrections ?? []), String(c)]; info(`  correction recorded: ${added.map((i) => i.id).join(", ")}${st.ledger.items.some((i) => i.status === "superseded" && added.some((a) => a.id === i.supersededBy)) ? " (it replaces an earlier requirement)" : ""}${added.some((i) => i.source === "kept") ? `; still asked from it: ${added.filter((i) => i.source === "kept").map((i) => i.id).join(", ")}` : ""}`); }
  }
  writeRelay(gw, st);
  // The brief (D-177): decided once per relay, so a resume keeps it and pays nothing again.
  if (!st.brief) await prepareBrief(gw, st, o, info);
  // What this project has taught earlier agents: recorded as the relay runs, and handed to every
  // agent the gateway calls here (--no-learn: neither).
  const lessons = o.learn === false ? null : lessonsFor(gw);
  if (o.learn === false) { gw.noLessons = true; st.learn = false; }
  // Completion verification settings live in the state, so a resume keeps them.
  if (!st.turns.length && !st.verification) {
    st.checks = [...new Set([...(st.checks ?? []), ...[].concat(o.check ?? []).filter(Boolean)])];
    st.hiddenChecks = [...new Set([...(st.hiddenChecks ?? []), ...[].concat(o.hiddenCheck ?? []).filter(Boolean)])];
    if (!st.hiddenChecks.length) delete st.hiddenChecks;
    for (const f of filesNamedIn(st.hiddenChecks ?? [], o.cwd)) info(`  note: the hidden check names ${f}, which is in the repository, so agents can read it. Keep a hidden check's files outside the repository.`);
    st.protect = [...new Set([...(st.protect ?? []), ...[].concat(o.protect ?? []).filter(Boolean), ...(await checkFilesAtStart(st, o))])];
    if (o.cleanVerify) st.cleanVerify = true;
    if (o.allowTestChanges) st.allowTestChanges = true;
    if (o.projectChecks === false) st.projectChecks = false;
    if (o.updateBranch === false) st.updateBranch = false;
    if (o.verifyTimeoutMs) { st.verifyTimeoutMs = o.verifyTimeoutMs; st.verifyTimeoutSet = true; }
    if (o.baseline !== false && !st.baseline) {
      // Nothing is known about the suite yet, so the first run may take an hour; later runs get
      // three times the longest it took (never under 5 minutes), unless --verify-timeout says.
      const baseLimit = st.verifyTimeoutSet ? st.verifyTimeoutMs : (o.baselineTimeoutMs ?? BASELINE_LIMIT_MS);
      let longest = 0;
      // Before any agent works: how many tests pass now (so "done" can't mean "tests were deleted"),
      // and whether each acceptance check really fails without the change (or it proves nothing).
      // A failing baseline runs once more: a test that fails and then passes is flaky, not part of
      // the task, so it isn't counted among the failures the task starts with.
      const once = () => timedVerify(st, st.verify, o.cwd, { signal: o.signal, env: gw.env, timeoutMs: baseLimit }).catch(() => null);
      const v = await rerunIfFlaky(st, await once(), once, info, { always: true });
      // The tests can't even start: every one fails to import a package that isn't installed (found for
      // real, D-217: a fresh clone without its Python packages, "9 failed, 0 passed"; two agent turns
      // each reported the missing packages and the relay ended with nothing shown). No turn fixes that,
      // unless the task is the dependencies or the test setup themselves.
      const missing = v && !v.passed && v.exitCode !== 0 ? missingModules(v.output) : null;
      if (missing && !/\b(?:install|dependenc|requirement|import|package|module|venv|virtualenv|pip|poetry|uv\b|npm|setup|environment|ci\b|test(?:s|ing)? (?:setup|config))/i.test(`${st.goal ?? ""} ${st.pickedUp?.task ?? ""}`)) {
        st.status = "unavailable"; st.endedAt = now();
        const names = missing.names.length ? `: ${missing.names.slice(0, 4).map((n) => `\`${n}\``).join(", ")}${missing.names.length > 4 ? ` and ${missing.names.length - 4} more` : ""}` : "";
        st.summary = `\`${st.verify}\` can't run here before any change: the tests fail to load ${missing.kind}${missing.names.length ? "s that aren't installed, such as" : ""}${names.replace(/^: /, " ")}. No agent turn would fix that, so none was started.${st.worktree ? "" : ` Your work is on ${st.branch}.`}`;
        st.summary += await dropUnstarted(st, o);
        writeRelay(gw, st);
        throw new GatewayError(st.summary, { code: "INVALID_REQUEST", hint: missing.kind === "Python package"
          ? "Install the project's dependencies in the Python that runs the tests (for example `pip install -e .[dev]` or `pip install -r requirements.txt`), or point --verify at the project's own environment (`.venv\\Scripts\\python -m pytest`). For a relay in its own worktree, --setup runs an install there first."
          : "Install the project's dependencies (for example `npm ci`), or for a relay in its own worktree pass --setup with the install command." });
      }
      if (v?.incomplete === "TIMEOUT") {
        st.status = "unavailable"; st.endedAt = now();
        st.summary = `\`${st.verify}\` did not finish within ${minutes(baseLimit)} before any change, so the relay can't tell when the task is done. Nothing was changed.`;
        st.summary += await dropUnstarted(st, o);
        writeRelay(gw, st);
        throw new GatewayError(st.summary, { code: "INVALID_REQUEST", hint: "If the command watches for changes, give one that runs once and exits (for example `npx jest`, `npx vitest run`). If the suite is just slow, pass --verify-timeout <minutes>." });
      }
      longest = Math.max(longest, v?.durationMs ?? 0);
      const checks = [];
      for (const c of st.checks) {
        const r = await runVerify(c, o.cwd, { signal: o.signal, env: gw.env, timeoutMs: baseLimit }).catch(() => null);
        longest = Math.max(longest, r?.durationMs ?? 0);
        checks.push({ command: c, exitCode: r?.exitCode ?? null });
        if (r?.exitCode === 0) info(`  note: the check \`${c}\` already passes before any change, so it can't show that the task is done.`);
      }
      for (const c of st.hiddenChecks ?? []) {
        const r = await runVerify(c, o.cwd, { signal: o.signal, env: gw.env, timeoutMs: baseLimit }).catch(() => null);
        longest = Math.max(longest, r?.durationMs ?? 0);
        checks.push({ command: c, hidden: true, exitCode: r?.exitCode ?? null });
        if (r?.exitCode === 0) info(`  note: the hidden check \`${c}\` already passes before any change, so it can't show that the task is done.`);
      }
      // The project's own checks besides its tests (a type check, a linter, go vet): the ones
      // that pass now must still pass at done, so work that passes the tests but breaks one of
      // them, which the project's CI would reject, isn't called done.
      const project = [];
      if (st.projectChecks !== false) {
        for (const c of projectChecks(o.cwd, st.verify)) {
          const r = await runProjectCheck(c, o.cwd, { signal: o.signal, env: gw.env, timeoutMs: baseLimit });
          longest = Math.max(longest, r?.durationMs ?? 0);
          const keep = r.exitCode === 0 && !r.touched.length;
          project.push({ command: c, exitCode: r.exitCode ?? null, ...(r.touched.length ? { touched: r.touched.slice(0, 5) } : {}) });
          if (keep) continue;
          info(`  note: the project's check \`${c}\` ${r.exitCode === 0 ? "changes files in the checkout" : notInstalled(r) ? "can't run here (is the tool installed?)" : "already fails before any change"}, so done doesn't require it`);
        }
        st.projectChecks = project.filter((p) => p.exitCode === 0 && !p.touched).map((p) => p.command);
        if (st.projectChecks.length) info(`  the project's own ${st.projectChecks.length === 1 ? "check passes" : "checks pass"} before any change and must still pass at done: ${st.projectChecks.map((c) => `\`${c}\``).join(", ")} (--no-project-checks to skip)`);
        else delete st.projectChecks;
      }
      st.baseline = { tests: summarize(v), checks, ...(project.length ? { project } : {}), at: now() };
      const before = failingAtBaseline(v);
      if (before.length) st.failingBefore = before;
      if (longest >= SLOW_TESTS_MS) st.testMs = longest;
      if (!st.verifyTimeoutSet) {
        const floor = o.verifyTimeoutFloorMs ?? VERIFY_LIMIT_MS;
        st.verifyTimeoutMs = Math.max(floor, Math.ceil(3 * longest / 1000) * 1000);
        if (st.verifyTimeoutMs > floor) info(`  note: the tests took ${minutes(longest)} before any change; each run now gets up to ${minutes(st.verifyTimeoutMs)}`);
      }
      if (v && !noTests(st)) info(`  baseline before any change: \`${st.verify}\` ${v.summary ?? `exit ${v.exitCode}`}`);
      // Persistent intelligence: the test command and how it ran, and the project's conventions.
      if (lessons && v && !noTests(st)) {
        const counted = Number.isInteger(v.passed) && Number.isInteger(v.failed);
        lessons.command(st.verify, "verify", v.exitCode === 0 || counted, counted ? `${v.passed + v.failed} tests` : v.exitCode === 0 ? null : (v.summary ?? `exit ${v.exitCode}`));
      }
      if (lessons) { try { lessons.conventions(detectConventions(o.cwd)); } catch { /* best effort */ } }
    }
    writeRelay(gw, st);
  }
  // What setup and the baseline left running is the project's (a database, a server the tests
  // use), not an agent's: it is left alone.
  const before = findStrays(strays.marker, { platform: strays.platform });
  for (const p of before ?? []) strays.setup.add(p);
  if (!before) unchecked(strays, info);
  if (strays.setup.size) info(`  note: setup or the baseline test run left ${strays.setup.size === 1 ? "a process" : `${strays.setup.size} processes`} running; the relay leaves ${strays.setup.size === 1 ? "it" : "them"} alone`);
  const deadline = st.startedAt + cfg.maxHours * 3600000;
  let lastTests = st.turns.at(-1)?.tests ?? null;
  // Where a rollback may go back to at most: the branch as it was before the first turn (D-159).
  if (!st.turns.length && !st.startHead) { st.startHead = (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out || null; writeRelay(gw, st); }
  let failedRounds = 0;
  let lastFail = null; // the last agent failure this round, for the summary (D-216)
  // The agents you picked with --on are for the whole relay (found for real, D-219: a relay started with
  // --on gemini-cli went to claude-sonnet on --resume). A new --on replaces them.
  if (o.on?.length) { if (JSON.stringify(st.on ?? null) !== JSON.stringify(o.on)) { st.on = [...o.on]; writeRelay(gw, st); } }
  else if (st.on?.length) { o = { ...o, on: st.on }; info(`  agents: ${st.on.join(", ")}, as the relay was started with --on (pass --on to change them)`); }
  // So are the permissions you chose (D-219): a relay started with --permissions safe resumed in the
  // default auto mode, which lets agents do more than you allowed.
  const chosen = o.permissions ?? (o.fullAccess != null ? (o.fullAccess ? "full" : "safe") : null) ?? gw.env?.CLI_BATON_PERMISSIONS ?? null;
  if (chosen) { if (st.permissions !== chosen) { st.permissions = chosen; writeRelay(gw, st); } }
  else if (st.permissions) { o = { ...o, permissions: st.permissions }; info(`  permissions: ${st.permissions}, as the relay was started (pass --permissions to change them)`); }
  // And your spending caps (D-219): resumed without --max-cost, a relay had no cap while what it had
  // already spent still counted.
  for (const [k, flag] of [["maxCost", "--max-cost"], ["maxTokens", "--max-tokens"]]) {
    if (o[k] != null) { if (st.caps?.[k] !== o[k]) { st.caps = { ...st.caps, [k]: o[k] }; writeRelay(gw, st); } }
    else if (st.caps?.[k] != null) { cfg[k] = st.caps[k]; info(`  ${flag} ${st.caps[k]}, as the relay was started`); }
  }
  const onTargets = o.on?.length ? o.on.flatMap((n) => resolveOn(gw, n)) : null, leftOut = new Set();
  // Automatic switching and learning: what kind of task this is, and each agent's track record on it.
  const adapterOf = (t) => gw.config.targets[t]?.adapter ?? t;
  if (!st.kind) { st.kind = taskKind(st.goal ?? requestText(gw, st.sessionId), o.cwd); writeRelay(gw, st); }
  const record = o.learn === false ? null : (o.trackRecord ?? trackRecordFor(gw));
  // What earlier relays taught (D-178): before a new relay decides anything, whether this repo's
  // finished relays were merged since, the strongest signal there is.
  const learner = o.learn === false ? null : (o.learner ?? learnerFor(gw));
  const tierOf = (t) => gw.config.targets[t]?.tier ?? null;
  const repoDir = o.repo ?? st.repo ?? o.cwd;
  if (learner && !st.turns.length) await (o.checkMerges ?? checkMerges)(gw, { repo: repoDir, signal: o.signal });
  const agentTargets = onTargets ?? Object.keys(gw.config.targets).filter((id) => gw.status().targets.find((s) => s.target === id)?.capabilities?.agentMode);
  const agentCount = new Set(agentTargets.map(adapterOf)).size;
  // With other agents to switch to, "stuck" waits until the next agent has had its turns too.
  const stallWindow = cfg.switchAfter > 0 && agentCount >= 2 ? cfg.stallTurns + cfg.switchAfter - 1 : cfg.stallTurns;
  /** Records how a finished turn went, and tracks agents that keep failing (switchAfter turns without progress). */
  const noteTurn = (target, outcome) => {
    record?.record(st.kind, adapterOf(target), outcome);
    const t = st.turns.at(-1);
    if (t && t.target === target) t.progress = outcome;
    if (outcome === "none") {
      st.streak = st.streak?.target === target ? { target, turns: st.streak.turns + 1 } : { target, turns: 1 };
      if (cfg.switchAfter > 0 && st.streak.turns >= cfg.switchAfter && !(st.demoted ?? []).includes(target)) st.demoted = [...(st.demoted ?? []), target];
    } else {
      st.streak = null;
      if (st.demoted?.includes(target)) st.demoted = st.demoted.filter((x) => x !== target);
    }
  };
  // Where the work is: the relay's branch, or the commit an unfinished rebase left it on.
  const workAt = () => (st.offBranch ? `commit ${st.offBranch}, not on ${st.branch}` : st.branch);
  const finish = async (status, summary, extra = {}) => {
    // Why it stopped, in a few words written for the app's screen and phone, not the log line (D-358).
    if (extra.why) st.why = extra.why; else delete st.why;
    // The checks run after the last turn can leave processes too, and the worktree may go next.
    await sweepStrays(o, st, info, st.turns.length);
    const left = st.strays?.filter((x) => !x.stopped) ?? [];
    const stopped = st.strays?.filter((x) => x.stopped) ?? [];
    if (stopped.length) summary += ` Note: stopped ${stopped.length === 1 ? "a process" : `${stopped.length} processes`} left running after a turn (${describeStrays(stopped)}).`;
    if (left.length) summary += ` Note: ${left.length === 1 ? "a process" : `${left.length} processes`} left running after a turn ${left.length === 1 ? "is" : "are"} still running (${describeStrays(left)}).`;
    // Stuck on tests that failed before the relay started, and nothing else (D-193): say so, and how to go on if they aren't the task.
    // Stuck because existing tests were changed and their originals fail (D-213): often the goal itself
    // changes what they check (found on RelayBench: "balance() must return integer cents").
    if ((status === "stuck" || status === "limit") && !st.question && !st.allowTestChanges && (st.pendingVerification ?? []).some((x) => String(x).startsWith(OLD_TESTS_FAIL))) summary += " If the goal itself changes what those tests check, `cli-baton relay --resume --allow-test-changes` accepts the work as it is.";
    if ((status === "stuck" || status === "limit") && onlyFailingBefore(st, lastTests) && !excusedTests(st).length) summary += ` Every test still failing already failed before the relay started (${listTests(failNames(lastTests), 5)}). If they aren't part of the task, \`cli-baton relay --resume --ignore-failing-before\` finishes without them.`;
    if (status === "stuck" || status === "limit") summary += outsideCodeWords(st);
    if (status === "done" && !passes(lastTests) && excusedTests(st).length) st.leftFailing = [...new Set(failNames(lastTests))].slice(0, 200);
    // An in-place relay is checked against the branch the user started from (D-216, found for real: done
    // pickups never reached the dashboard's "Needs you", which lists done work that isn't merged).
    const mergeInto = st.worktree ? st.into : st.startBranch;
    if (mergeInto && (st.turns.length || st.partials?.length || st.recoveries?.length || st.checkedAsFound)) {
      const m = await mergeCheck(st.worktree ? o.repo : (o.repo ?? o.cwd), st.branch, mergeInto, o.signal).catch(() => null);
      if (m) { st.merge = m; extra = { ...extra, merge: m }; summary += m.clean ? ` It merges cleanly into ${m.into}.` : ` It conflicts with ${m.into} in ${m.conflicts.join(", ")}: resolve those when you merge.`; }
    }
    summary += spentNote(st);
    // Every dependency the work adds or changes, named for review: a package an agent added is code
    // nobody on the project chose yet. Measured against what the branch goes into, so what main
    // itself added while the relay ran isn't listed.
    // Things to look at before merging, gathered into one list at the end of the summary (D-134).
    const review = [];
    // A note about a kind of change the goal itself asks for (a release bumps the version, a CI task
    // changes workflows) is left out of the summary but kept in the state (D-132).
    if (st.turns.length) {
      const from = st.into ? ((await git(o.cwd, ["merge-base", st.into, "HEAD"], o.signal)).out || st.base) : st.base;
      const deps = await dependencyChanges(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (deps.length) { st.dependencies = deps; if (!explainedByGoal("dependencies", st.goal)) review.push(`It adds or changes ${deps.length === 1 ? "a dependency" : `${deps.length} dependencies`}: ${describeDependencies(deps)}.`); }
      else delete st.dependencies;
      // Public functions, methods and classes the work removes (renamed ones included): the tests
      // pass whenever nothing tests them, but code outside the project may still call them.
      const gone = await removedNames(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (gone.length) { st.removedNames = gone; if (!explainedByGoal("removedNames", st.goal)) review.push(`It removes ${gone.length === 1 ? "a public name" : `${gone.length} public names`} that ${gone.length === 1 ? "was" : "were"} there before, and code outside the project may use ${gone.length === 1 ? "it" : "them"}: ${describeRemoved(gone)}.`); }
      else delete st.removedNames;
      // Comments that silence a linter or a type checker: the checks pass with them, and they are
      // often right, so they are named for review rather than refused.
      const quiet = await addedSuppressions(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (quiet.length) { st.suppressions = quiet; review.push(`It adds ${quiet.length === 1 ? "a comment that silences" : `${quiet.length} comments that silence`} a linter or type checker: ${describeSuppressions(quiet)}.`); }
      else delete st.suppressions;
      // Placeholder code outside the tests ("not implemented", todo!(), "TODO: implement"): the
      // tests pass when nothing reaches it, so part of the goal may be missing. Abstract methods
      // raise these on purpose, so they are named for review rather than refused.
      const stubs = await addedPlaceholders(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (stubs.length) { st.placeholders = stubs; review.push(`It adds placeholder code that the tests don't reach, so part of the goal may be missing: ${describePlaceholders(stubs)}.`); }
      else delete st.placeholders;
      // Output left over from debugging in library code (console.log, print(, fmt.Println): every
      // caller gets it, but programs print on purpose, so it is named for review (D-112).
      const noisy = await addedDebugOutput(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (noisy.length) { st.debugOutput = noisy; review.push(`It prints something that looks left over from debugging: ${describeDebugOutput(noisy)}.`); }
      else delete st.debugOutput;
      // Files deleted outside the tests: often the task, but nothing checks a README or a config
      // file went on purpose, so they are named for review (D-116).
      const removedFiles = await deletedFiles(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (removedFiles.length) { st.deleted = removedFiles; if (!explainedByGoal("deleted", st.goal)) review.push(`It deletes ${removedFiles.length === 1 ? "a file" : `${removedFiles.length} files`}: ${describeDeleted(removedFiles)}.`); }
      else delete st.deleted;
      // Tests added but skipped: they pass and count for nothing, and a new one doesn't lower the
      // test count, so it is named for review (D-117).
      const skipped = await addedSkippedTests(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (skipped.length) { st.skippedTests = skipped; review.push(`It adds ${skipped.length === 1 ? "a test that is skipped" : `${skipped.length} lines that skip tests`}, so ${skipped.length === 1 ? "it checks" : "they check"} nothing: ${describeSkippedTests(skipped)}.`); }
      else delete st.skippedTests;
      // Files changed only in whitespace: a formatter or an editor's settings bury the real change
      // in review, so they are named (D-118).
      const spaced = await whitespaceOnlyFiles(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (spaced.length) { st.whitespaceOnly = spaced; if (!explainedByGoal("whitespaceOnly", st.goal)) review.push(`It changes ${spaced.length === 1 ? "a file" : `${spaced.length} files`} only in whitespace, which hides the real change in review: ${describeWhitespaceOnly(spaced)}.`); }
      else delete st.whitespaceOnly;
      // Code behind comment markers: dead, or a change the agent wasn't sure of (D-119).
      const commented = await addedCommentedCode(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (commented.length) { st.commentedCode = commented; review.push(`It adds commented-out code, which runs nowhere and no test checks: ${describeCommentedCode(commented)}.`); }
      else delete st.commentedCode;
      // New tests with nothing in them that checks: they pass whatever the code does (D-120).
      const empty = await addedEmptyTests(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (empty.length) { st.emptyTests = empty; review.push(`It adds ${empty.length === 1 ? "a test that checks" : `${empty.length} tests that check`} nothing, so ${empty.length === 1 ? "it passes" : "they pass"} whatever the code does: ${describeEmptyTests(empty)}.`); }
      else delete st.emptyTests;
      // Test timeouts and retries the work sets: a slower or flaky change passes once its test gets
      // longer or another try (D-121).
      const loosened = await addedLoosenedTests(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (loosened.length) { st.loosenedTests = loosened; review.push(`It gives tests more time or more tries, which can hide a slower or flaky change: ${describeLoosenedTests(loosened)}.`); }
      else delete st.loosenedTests;
      const asked = st.verification?.oldTests?.asked ? st.verification.oldTests : null;
      if (asked) review.push(`${questionWords(asked.changes).replace(/^it/, "It")}, as you asked: ${asked.files.slice(0, 5).join(", ")}. \`${asked.changes.command}\` shows it.`);
      // Public names the package's own type declarations don't have: TypeScript users can't call
      // them yet (D-122).
      const undeclared = await undeclaredNames(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (undeclared.length) { st.undeclared = undeclared; review.push(`It adds public ${undeclared.length === 1 ? "code" : "names"} the project's type declarations (.d.ts) don't have, so TypeScript users can't use ${undeclared.length === 1 ? "it" : "them"} yet: ${describeUndeclared(undeclared)}.`); }
      else delete st.undeclared;
      // New source files nothing refers to: the wiring is missing, or the file is dead (D-123).
      const unused = await unusedNewFiles(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (unused.length) { st.unusedFiles = unused; review.push(`It adds ${unused.length === 1 ? "a source file" : `${unused.length} source files`} nothing in the project imports, tests or lists, so ${unused.length === 1 ? "it may not be" : "they may not be"} wired in: ${describeUnused(unused)}.`); }
      else delete st.unusedFiles;
      // Fixed waits the work adds in tests: slow every run, flaky on a busy machine (D-124).
      const sleeps = await addedTestSleeps(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (sleeps.length) { st.testSleeps = sleeps; review.push(`It adds ${sleeps.length === 1 ? "a fixed wait" : `${sleeps.length} fixed waits`} in tests, which ${sleeps.length === 1 ? "makes" : "make"} them slow every run and flaky on a busy machine: ${describeTestSleeps(sleeps)}.`); }
      else delete st.testSleeps;
      // Notes the work leaves for later: the agent knew something wasn't finished (D-126).
      const later = await addedLaterNotes(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (later.length) { st.laterNotes = later; review.push(`It leaves ${later.length === 1 ? "a note" : `${later.length} notes`} for later in the code, so the agent knew something wasn't finished: ${describeLaterNotes(later)}.`); }
      else delete st.laterNotes;
      // Manifest fields that decide what ships and who can install it (D-127).
      const manifest = await manifestChanges(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (manifest.length) { st.manifestChanges = manifest; if (!explainedByGoal("manifestChanges", st.goal)) review.push(`It changes what the package ships or who can install it: ${describeManifestChanges(manifest)}.`); }
      else delete st.manifestChanges;
      // Tests that reach the internet: they fail without network or when the site changes (D-128).
      const network = await addedNetworkTests(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (network.length) { st.networkTests = network; review.push(`It adds ${network.length === 1 ? "a test that reaches" : `${network.length} test lines that reach`} the internet, which fail${network.length === 1 ? "s" : ""} without network or when the site changes: ${describeNetworkTests(network)}.`); }
      else delete st.networkTests;
      // Unseeded randomness in tests: a failure can't be reproduced (D-129).
      const random = await addedTestRandomness(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (random.length) { st.testRandomness = random; review.push(`It adds random values to tests without a seed, so a failure may not happen again when you look: ${describeTestRandomness(random)}.`); }
      else delete st.testRandomness;
      // Environment variables the work starts reading in library code: someone has to set them (D-130).
      const envReads = await addedEnvReads(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (envReads.length) { st.envReads = envReads; if (!explainedByGoal("envReads", st.goal)) review.push(`It starts reading ${envReads.length === 1 ? "an environment variable the project didn't use before, so whoever runs the code may have to set it" : `${envReads.length} environment variables the project didn't use before, so whoever runs the code may have to set them`}: ${describeEnvReads(envReads)}.`); }
      else delete st.envReads;
      // CI configuration the work changed: done doesn't depend on it (the relay runs the checks
      // itself), but a CI that lets failures through weakens every later merge.
      const ci = await ciChanges(o.cwd, from, "HEAD", { signal: o.signal }).catch(() => []);
      if (ci.length) { st.ciChanges = ci; const loose = ci.some((c) => c.notes.length); if (loose || !explainedByGoal("ciChanges", st.goal)) { if (loose) summary += ` Warning: it changes the project's CI configuration, and a failing check could pass there unnoticed: ${describeCiChanges(ci)}.`; else review.push(`It changes the project's CI configuration: ${describeCiChanges(ci)}.`); } }
      else delete st.ciChanges;
      // A credential in any commit of the branch, even one a later turn took out: it stays in the
      // history, so the branch must be squashed or rewritten before anyone pushes it, and a real
      // one revoked. Private keys are named too, for review.
      const creds = await addedCredentials(o.cwd, from, "HEAD", { signal: o.signal, log: true }).catch(() => ({ refuse: [], review: [] }));
      const inHistory = [...new Map(creds.refuse.map((c) => [`${c.file}|${c.kind}`, { ...c, line: 0 }])).values()];
      if (inHistory.length) { st.credentials = inHistory; summary += ` Warning: a commit on this branch has what looks like a credential (${describeCredentials(inHistory)}). ${status === "done" ? "The finished work doesn't, but it is still in the branch's history: squash-merge it, or rewrite the branch before you push it, and if the credential is real, revoke it." : "Take it out, and rewrite the branch before you push it; if the credential is real, revoke it."}`; }
      else delete st.credentials;
      const keys = [...new Map(creds.review.map((c) => [c.file, c])).values()];
      if (keys.length) review.push(`It adds ${keys.length === 1 ? "a private key" : `${keys.length} private keys`} (fine for a test, not for a real key): ${keys.slice(0, 5).map((k) => k.file).join(", ")}.`);
    }
    if (st.catchUp?.merges) summary += ` The latest ${st.catchUp.into} was merged in ${st.catchUp.merges === 1 ? "once" : `${st.catchUp.merges} times`} while it ran${st.catchUp.resolved ? `, and an agent resolved the conflicts (${st.catchUp.resolved.slice(0, 5).join(", ")})` : ""}.`;
    // A question on the turn that finished it was moot: the work was already done.
    const qs = (st.questions ?? []).filter((q) => !(status === "done" && q.turn === st.turns.length));
    if (qs.length) summary += ` Note: ${qs.length === 1 ? "an agent" : "agents"} stopped to ask ${qs.length === 1 ? "a question" : `${qs.length} questions`} nobody could answer (${qs.slice(0, 3).map((q) => `"${q.question.slice(0, 120)}"`).join("; ")}); told so, ${qs.length === 1 ? "it chose for itself" : "they chose for themselves"}: check what was chosen.`;
    if (st.flaky?.length) summary += ` Note: ${st.flaky.length === 1 ? "a test" : `${st.flaky.length} tests`} failed and then passed when run again on the same code (flaky): ${st.flaky.slice(0, 5).map((n) => `\`${n}\``).join(", ")}${st.flaky.length > 5 ? ", …" : ""}. The relay didn't count ${st.flaky.length === 1 ? "it" : "them"} as failures; worth fixing separately.`;
    if (st.gitOps?.length) summary += ` Note: ${st.gitOps.map((g) => `turn ${g.turn} left ${OP_NAMES[g.kind]} unfinished; every file as it was is kept in commit ${g.rescued.slice(0, 8)} (${g.ref})`).join("; ")}, and cli-baton cancelled it, so nothing was lost.`;
    if (st.outside?.length) {
      const files = [...new Set(st.outside.flatMap((x) => x.files))];
      summary += ` Note: files in your own checkout changed while it ran (${files.slice(0, 5).join(", ")}${files.length > 5 ? ", …" : ""}, during turn ${st.outside.map((x) => x.turn).join(", ")}). If you didn't change them, an agent wrote outside its worktree; check them before you merge.`;
    }
    // What was asked, and what shows each part holds on this commit (or why it doesn't). Read
    // before the worktree is removed below: the commit's tree is read from it.
    let asked = "";
    if (st.ledger?.items?.length && (st.verifyRequirements !== false || status !== "done")) {
      const tree = (await git(o.cwd, ["rev-parse", "HEAD^{tree}"], o.signal)).out;
      const lines = describeLedger(st.ledger, tree);
      if (lines.length) asked = `\n\nWhat was asked:\n${lines.map((l) => `  ${l}`).join("\n")}`;
    }
    // A relay that couldn't start and did nothing leaves no worktree or empty branch behind (D-216, found
    // for real: two Gemini relays that never ran a turn left both, and said "Work so far is on …").
    // Never when you stopped it (a stop pauses the relay and doesn't come here today; this keeps it so):
    // `--resume` is what you were told carries on.
    if (st.worktree && status !== "done" && !o.signal?.aborted && !st.turns.length && !st.partials?.length && !st.recoveries?.length && st.base
      && !(await git(o.cwd, ["status", "--porcelain"], o.signal)).out && (await git(o.repo, ["rev-list", "--count", `${st.base}..${st.branch}`], o.signal)).out === "0") {
      unlinkOutsideLinks(st.worktree);
      const rm = await git(o.repo, ["worktree", "remove", "--force", st.worktree], o.signal);
      if (rm.ok) {
        st.worktreeRemoved = true;
        if ((await git(o.repo, ["branch", "-D", st.branch], o.signal)).ok) st.branchRemoved = true;
        summary = summary.replace(/ Work so far is on [^ ]+\.$/, "").replace(/ Work so far is on [^ ]+\./, "")
          + (st.branchRemoved ? " Nothing was done, so its worktree and branch were removed." : ` Nothing was done, so its worktree was removed (its empty branch ${st.branch} is still there).`);
      }
    }
    // Read before the pictures: a dev server may write files of its own into the worktree.
    const allCommitted = st.worktree && status === "done" && !(await git(o.cwd, ["status", "--porcelain"], o.signal)).out;
    // Pictures of the result (D-321), while the worktree and its installed packages are still there (found for
    // real: taken with the done message, after the worktree was removed, there was never one).
    if (status === "done" && o.takePictures) {
      try { await o.takePictures({ id: st.id ?? null, repo: o.repo ?? o.cwd, work: o.cwd, own: Boolean(st.worktree), base: st.base ?? null }); } catch (e) { info(`  (no picture of the result: ${String(e?.message ?? e).slice(0, 200)})`); }
    }
    if (allCommitted) {
      // Everything is committed on the branch, so the worktree (and its installed dependencies) can go.
      const only = await submodulesOnlyHere(st, o.signal);
      if (only.length) info(`  kept the worktree ${st.worktree}: commits made inside ${only.join(", ")} are only there. Push them from that folder before you merge the branch, or it names commits nobody has`);
      else {
        unlinkOutsideLinks(st.worktree); // never through a link: see links.js
        const rm = await git(o.repo, ["worktree", "remove", "--force", st.worktree], o.signal);
        if (rm.ok) st.worktreeRemoved = true;
      }
    }
    // Said right after the done line, not at the end: "Done" for work the agent itself calls unfinished
    // read as if nothing was left (found for real, D-258).
    const open = status === "done" ? (st.stillOpen ?? []) : [];
    const things = open.length === 1 ? "1 thing" : `${open.length} things`;
    const doneLine = open.length ? `${summary} The agent that finished says ${things} still open: ${open.join("; ")}.` : summary;
    if (open.length) summary += `\n\nStill open, says the agent that finished (passing tests don't show these):\n${open.map((x) => `- ${x}`).join("\n")}`;
    // An in-place relay works on its own branch in the user's checkout (D-215). Found for real on a
    // user's project: the done line said "review and merge branch X", and the checkout was left on X
    // without a word, so the user would have carried on working on the relay's branch. The checkout
    // stays there, since that's where the finished work can be seen, and the summary says so and how
    // to keep or drop it.
    if (!st.worktree && st.startBranch && st.branch && st.startBranch !== st.branch && (await git(o.cwd, ["branch", "--show-current"], o.signal)).out === st.branch) {
      summary += status === "done"
        ? `\n\nYour checkout is on ${st.branch}, the relay's branch, with the finished work (it was on ${st.startBranch}). To keep the work: \`git switch ${st.startBranch}\` then \`git merge ${st.branch}\`. ${dropWords(st)}`
        : `\n\nYour checkout is on ${st.branch}, the relay's branch (it was on ${st.startBranch}), so you can look at the work. ${st.pickedUp?.left?.commit ? `${goBackWords(st)} \`cli-baton relay --resume\` carries on instead.` : `\`git switch ${st.startBranch}\` goes back; \`cli-baton relay --resume\` carries on.`}`;
    }
    if (review.length) summary += `\n\nReview before you merge:\n${review.map((r) => `- ${r}`).join("\n")}`;
    summary += asked;
    // --pr: the work as one squashed commit on baton/pr-<id>, pushed and opened as a draft (D-160).
    if (status === "done" && o.pr && (st.turns.length || st.checkedAsFound)) {
      const tree = (await git(o.repo ?? o.cwd, ["rev-parse", `${st.branch}^{tree}`], o.signal)).out;
      const relayId = String(st.id ?? st.branch.replace(/^baton\/relay-/, ""));
      const body = prBody({ goal: st.goal, requirements: st.ledger ? ledgerRows(st.ledger, tree) : [], testsBefore: st.baseline?.tests, testsAfter: lastTests, turns: st.turns, earlySwitches: st.earlySwitches?.length ?? 0, rollbacks: st.rollbacks?.length ?? 0, review, relayId, branch: st.branch });
      const p = await (o.openPr ?? openDraftPr)({ repo: o.repo ?? o.cwd, branch: st.branch, into: st.into, base: st.base, relayId, goal: st.goal ?? requestText(gw, st.sessionId), summary: doneLine, kind: st.kind, body, env: gw.env });
      st.pr = { branch: p.branch, ...(p.url ? { url: p.url } : {}), ...(p.pushed ? { pushed: true } : {}), ...(p.problem ? { problem: p.problem } : {}) };
      summary += p.url ? `\n\nDraft pull request: ${p.url} (one squashed commit on ${p.branch}).` : `\n\nNo pull request: ${String(p.problem).replace(/[.\s]*$/, ".")} The relay is still done.`;
    }
    st.status = status; st.summary = summary; st.endedAt = now();
    writeRelay(gw, st);
    // One small outcome record per relay (D-178), local only.
    try { learner?.addOutcome(outcomeOf(st, { adapterOf, tierOf, now: now(), repo: repoDir })); } catch (e) { info(`  note: couldn't record what this relay taught: ${e.message}`); }
    notify({ title: `${relayTitle(status)}${open.length ? `, with ${things} still open` : ""}`, message: summary, page: status === "done" ? "finished" : "home" });
    if (status === "done") {
      await emit("done", { verified: Boolean(st.verification?.ok), turns: st.turns.length, apiUsd: st.spent?.apiUsd, branch: st.branch, pr: st.pr?.url }, { phone: status, text: doneLine, pr: st.pr?.url });
      // Done work waits for someone to merge it (D-174); a draft pull request is how --pr hands it over.
      if (st.branch && (st.turns.length || st.checkedAsFound)) await emit("needs-you", { reason: "done-not-merged", branch: st.branch, into: st.into, pr: st.pr?.url });
    } else await emit("needs-you", { reason: status, branch: st.branch, outsideCode: outsideCodeEvent(st) }, { phone: status, text: doneLine, pr: st.pr?.url });
    info(`\n${status === "done" ? "✓" : "■"} ${summary}`);
    return { status, turns: st.turns.length, branch: st.branch, sessionId: st.sessionId, tests: lastTests, ...extra };
  };
  const commitStuck = () => finish("stuck", `The checkpoint commit failed ${st.uncommitted.failures} times in a row (${String(st.uncommitted.error).slice(0, 300)}). The work is on ${st.branch} but not committed, so the task isn't done. Fix what blocks the commit (for example a commit hook), then run \`cli-baton relay --resume\`.`, { why: `saving the work in git failed ${st.uncommitted.failures} times in a row` });
  // `verify` passed on a committed revision: done, or in team mode reviewed first. Returns the
  // relay's result, or null to keep going (the reviewer's issues go to the next turn).
  const onPass = async (implementer) => {
    // `verify` passing isn't enough: the acceptance checks must pass, no protected file may change,
    // no test may have disappeared since the baseline, and (with --clean-verify) all of it must hold
    // in a fresh checkout of the commit.
    let ver;
    for (let round = 0; ; round++) {
    ver = await verifyCompletion(gw, st, o, info, lastTests);
    st.verification = ver;
    if (!ver.ok) {
      const tree = (await git(o.cwd, ["rev-parse", "HEAD^{tree}"], o.signal)).out;
      st.verifyFailures = st.lastFailedTree === tree ? (st.verifyFailures ?? 0) + 1 : 1;
      st.lastFailedTree = tree;
      st.pendingVerification = ver.problems;
      // The tests pass but the work isn't verified: a done claim on that turn was false (D-178).
      const lastTurn = st.turns.at(-1);
      if (lastTurn?.claimedDone) lastTurn.falseDone = true;
      writeRelay(gw, st);
      for (const p of ver.problems) { const k = pitfallOf(p); if (k) lessons?.pitfall(k[0], k[1]); }
      info(`  ✗ not done yet: ${ver.problems.join("; ")}`);
      // Only the original tests fail, and an agent told so changed nothing: whether the goal changes what they
      // check is the user's call, so ask now (D-256, found for real: three more agents repeated that answer).
      const usersCall = st.verifyFailures >= 2 && ver.problems.every((p) => p.startsWith(OLD_TESTS_FAIL));
      // Then it isn't a failure but a question (D-355): the work is ready if the goal changes those expectations.
      if (usersCall && passesTask(st, lastTests) && ver.oldTests?.changes) {
        const c = ver.oldTests.changes;
        // Counted from what changed in them (imports, comments and spacing left out), not from the failing tests.
        const changed = c.changed || (c.removed || c.skipped || c.deleted ? 0 : ver.oldTests.failures?.length || ver.oldTests.failed || ver.oldTests.files.length);
        st.question = { kind: "test-changes", tests: changed, changed, removed: c.removed, skipped: c.skipped, deleted: c.deleted, more: c.more, command: c.command, changes: c.list };
        return await finish("stuck", `${stands(st)}, and the work is ready, with a question: ${questionWords(st.question)}. If the goal changes what they check, accept the changes with \`cli-baton relay --resume --allow-test-changes\`; if not, \`cli-baton relay --resume --correct "keep what the existing tests expect"\` has the code changed instead. Work so far is on ${st.branch}.`);
      }
      if (usersCall || st.verifyFailures >= stallWindow) return await finish("stuck", `${stands(st)}, but the task isn't verified after ${st.verifyFailures} tries on the same code: ${ver.problems.join("; ")}. Work so far is on ${st.branch}.`, { why: stuckWhy(ver, st.verifyFailures) });
      return null;
    }
    // The branch it will be merged into may have moved while the agents worked. Bring its changes
    // in now, so the work handed back merges cleanly and is verified with them; a conflict goes
    // to the next agent to resolve, as you would have had to.
    if (round || !st.worktree || !st.into || st.updateBranch === false) break;
    const u = await catchUp(st, o, info, now);
    if (u?.conflicts) {
      st.pendingVerification = [catchUpProblem(st)];
      writeRelay(gw, st);
      info(`  ✗ not done yet: ${st.into} changed since the relay started, and merging it conflicts in ${u.conflicts.slice(0, 5).join(", ")}; the next turn resolves it`);
      return null;
    }
    if (!u?.merged) break;
    lastTests = summarize(await rerunIfFlaky(st, await timedVerify(st, st.verify, o.cwd, vopts(st, o, gw)).catch(() => null), () => timedVerify(st, st.verify, o.cwd, vopts(st, o, gw)).catch(() => null), info));
    if (!passesTask(st, lastTests)) {
      writeRelay(gw, st);
      info(`  ✗ not done yet: after merging the latest ${st.into}, \`${st.verify}\` ${lastTests?.summary ?? "fails"}`);
      return null;
    }
    }
    delete st.pendingVerification; delete st.verifyFailures; delete st.lastFailedTree;
    if (st.catchUp) st.catchUp.pending = false;
    return await gate(implementer, ver);
  };
  const pausedResult = async () => { st.status = "paused"; if (o.pausedAll?.()) st.pausedAll = true; else if (o.leftoverWhy?.()) st.leftoverStop = o.leftoverWhy(); writeRelay(gw, st); if (!st.pausedAll && !st.steppedAside && !st.leftoverStop) await emit("needs-you", { reason: "interrupted", branch: st.branch }); info(pausedWords(st)); return { status: "paused", turns: st.turns.length, branch: st.branch, sessionId: st.sessionId }; };
  // Wait for a checker that is at a limit, until its real reset. In a queue the task gives up its
  // worker and the queue resumes it then. Returns "retry", a result to return, or null (no wait).
  // A wait for a reset is kept once it ends, so the timeline draws it afterwards too (D-352).
  const startWait = (until) => { st.waitingUntil = until; st.waitFrom ??= now(); };
  const endWait = () => {
    if (Number.isFinite(st.waitFrom)) (st.waits ??= []).push({ from: st.waitFrom, to: now() });
    delete st.waitFrom; delete st.waitingUntil;
  };
  const waitForChecker = async (cooling, who) => {
    if (!cooling.length) return null;
    const at = Math.min(...cooling.map((c) => c.until));
    if (at >= deadline) return null;
    const until = Math.max(now(), at) + cfg.resetMarginMs;
    const names = [...new Set(cooling.map((c) => c.target))].join(", ");
    startWait(until);
    if (o.yieldOnWait) {
      st.status = "waiting"; writeRelay(gw, st);
      info(`  the ${who} (${names}) is at its limit until ${new Date(at).toLocaleString()}; this task waits and frees its worker.`);
      return { status: "waiting", until, turns: st.turns.length, branch: st.branch, sessionId: st.sessionId, id: st.id };
    }
    writeRelay(gw, st);
    info(`  the ${who} (${names}) is at its limit. Waiting until ${new Date(until).toLocaleString()}, then asking again.`);
    notify({ title: `cli-baton relay: waiting for the ${who}`, message: `The work passes its tests and waits for ${names}, which is at its limit. Continuing at ${new Date(until).toLocaleTimeString()}.` });
    // Waiting hours for a reset, the computer may sleep (D-322).
    o.awake?.release();
    await sleep(until - now(), o.signal);
    await o.awake?.hold();
    endWait();
    if (o.signal?.aborted) return await pausedResult();
    return "retry";
  };
  // `verify` and every completion check pass on the committed revision. It is done only if the work
  // shows it does what was asked (checked by a separate read-only context, D-142), and, with
  // --review, an agent other than the ones that did the work approves this exact commit with the
  // requirements as they stand now. Returns the relay's result, or null to keep going.
  // Passing tests, but the commit isn't the work: told once a turn, and stuck after as many turns as
  // any other stall. It went on for every turn the relay had (found in a rehearsal, D-253).
  const notReady = async () => {
    st.notReady = (st.notReady ?? 0) + 1;
    writeRelay(gw, st);
    info(`  ✗ not done yet: ${st.pendingVerification[0]}`);
    return st.notReady >= stallWindow ? await finish("stuck", `${stands(st)}, but after ${st.notReady} tries ${st.pendingVerification[0]}. Work so far is on ${workAt()}.`, { why: `the work still wasn't ready to check after ${st.notReady} tries` }) : null;
  };
  const gate = async (implementer, ver) => {
    for (;;) {
      // What is committed is what gets checked: a change left in the checkout (a hook that rewrote
      // a file without staging it) means the commit isn't what was tested.
      // The work must be on the relay's branch: an agent stopped mid-rebase leaves git on a detached HEAD
      // that cli-baton can't switch away from, and "merge branch X" pointed at a branch without the work
      // (found in a rehearsal, D-249).
      const on = st.branch ? (await git(o.cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], o.signal)).out : null;
      if (st.branch && on !== st.branch) {
        const gd = (await git(o.cwd, ["rev-parse", "--absolute-git-dir"], o.signal)).out || join(o.cwd, ".git");
        const busy = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"].find((f) => existsSync(join(gd, f)));
        st.offBranch = (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out.slice(0, 8);
        st.pendingVerification = [`the work isn't on the relay's branch ${st.branch}: git is ${on ? `on ${on}` : "on a detached HEAD"}${busy ? ` with a ${busy.startsWith("rebase") ? "rebase" : busy === "MERGE_HEAD" ? "merge" : busy === "CHERRY_PICK_HEAD" ? "cherry-pick" : "revert"} in progress` : ""} (\`git status\` says more). Finish it so that ${st.branch} holds all of the work, without losing any of it${noTests(st) ? "" : `, and keep \`${st.verify}\` passing`}`];
        return await notReady();
      }
      delete st.offBranch;
      const left = (await git(o.cwd, ["status", "--porcelain", "--untracked-files=no", "--", ".", ":(exclude).clibaton"], o.signal)).out;
      if (left) {
        st.pendingVerification = [`files changed after the last commit (${porcelainPaths(left).slice(0, 3).join(", ")}), so the commit isn't what was ${noTests(st) ? "checked: commit them" : `tested: commit them and keep \`${st.verify}\` passing`}`];
        return await notReady();
      }
      delete st.notReady;
      const full = (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out;
      const head = full.slice(0, 7);
      const tree = (await git(o.cwd, ["rev-parse", "HEAD^{tree}"], o.signal)).out;
      const noChange = Boolean(st.base) && (await git(o.cwd, ["rev-parse", `${st.base}^{tree}`], o.signal)).out === tree;
      const sw = `${st.switches?.length ? `, switching agents ${times(st.switches.length)} on its own` : ""}${st.earlySwitches?.length ? `, switched early ${times(st.earlySwitches.length)} before a usage limit` : ""}`;
      const rolled = st.rollbacks?.length ? `, rolling back ${times(st.rollbacks.length)} when the same tests kept failing` : "";
      // Interrupted work lives outside completed turns, but its agents still contributed.
      const cutOff = [...(st.partials ?? []), ...(st.recoveries ?? [])];
      const agents = new Set([...st.turns, ...cutOff].map((t) => t.target));
      const interrupted = cutOff.length ? `, with ${many(cutOff.length, "turn")} cut off` : "";
      const before = failingBeforeWords(st, lastTests);
      const done = `${st.turns.length || cutOff.length ? `Done in ${many(st.turns.length, "turn")} across ${many(agents.size, "agent")}` : "Done with no agent turn: the picked-up session had already finished the work"}${interrupted}${sw}${rolled}: ${NO_CHECK.test(String(st.verify ?? "").trim()) ? `no test command${noTests(st) ? " here" : ` (--verify "${st.verify}")`}, so done rests on the check of what was asked` : `\`${st.verify}\` passes`}${before ? ` but for the tests that failed before` : ""}${head ? ` on commit ${head}` : ""}${ver?.note ? ` (${ver.note})` : ""}.${before ? ` ${before[0].toUpperCase()}${before.slice(1)}.` : ""}`;
      const L = st.ledger;
      const rev = L?.rev ?? 0;
      const strict = st.verifyRequirements !== false && Boolean(L?.items?.length);
      // The relay's own test command just passed on this commit: a checker that gives it isn't run again (D-275).
      const deps = { ...evidenceDeps(st, o, gw, { known: passes(lastTests) ? [[st.verify, { exitCode: 0, changed: false, failures: [], output: "" }]] : [] }), failedBefore: failedBefore(gw, st, o, info) };
      let mat = null;
      const opts = async (review) => ({ review, strict, noChange, tree, mat: (mat ??= await material(st, o, live(L))), deps, addSpend, at: now() });
      // 1. What was asked, checked by a separate read-only context (a mandatory reviewer checks it below instead).
      // A requirement a passing behaviour check showed on an earlier commit is checked again by
      // running that command, with no model call; the checker is asked only about the rest (D-155).
      // How-to-work instructions, and "the tests must pass" when the relay's test command is the
      // whole suite, are shown by the relay's own run; a requirement shown by quoted code earlier
      // still holds while those lines are there. Neither needs a model call (D-172).
      if (strict && !st.review && unmet(L, tree).length) {
        const settled = settleByRelay(L, tree, { verify: st.verify, verifyIsWhole: st.verifyFrom !== "session" && !noTests(st), at: now() });
        // "Keep `npm test` passing": the relay runs `npm test` itself rather than ask a checker to prove it (D-273).
        settled.push(...await settleNamedCommands(L, tree, deps, { verify: st.verify, at: now() }));
        if (settled.length) info(`  ${settled.join(", ")} shown by the relay's own run (no model call)`);
        const carried = await carryOver(L, tree, deps, { at: now() });
        if (carried.length) info(`  ${carried.join(", ")} still shown on this commit, as on the last one (no model call)`);
        if (settled.length || carried.length) writeRelay(gw, st);
      }
      if (strict && !st.review && unmet(L, tree).length) {
        const c = checkers(gw, st, { review: false, implementer });
        const only = unmet(L, tree);
        let answer = null;
        for (const id of c.ready) { const a = await checking(gw, st, id, async () => ask(gw, st, o, info, id, { ...(await opts(false)), only })); if (!a.error) { answer = a; break; } }
        writeRelay(gw, st);
        if (!answer) {
          const cooling = checkers(gw, st, { review: false, implementer }).cooling; // the asks may have just hit a limit
          st.pendingApproval = { kind: "check", commit: full, tree, rev, waitingFor: cooling.map((x) => x.target), since: st.pendingApproval?.since ?? now() };
          const w = await waitForChecker(cooling, "agent that checks the work");
          if (w === "retry") continue;
          if (w) return w;
          return await finish("unverified", `${stands(st, ` on commit ${head}`)}, but ${nobodyChecked(st)}, so it isn't verified (passing tests alone don't show the task is done). Not done: sign in another agent and run \`cli-baton relay --resume\`, or check branch ${st.branch} yourself.`);
        }
        delete st.pendingApproval;
        if (answer.missing.length) {
          st.requirementRounds = (st.requirementRounds ?? 0) + 1;
          st.pendingRequirements = answer.missing;
          writeRelay(gw, st);
          const list = answer.missing.map((m) => `${m.id} "${m.text}" (${m.why})`).join("; ");
          // Nothing an agent could add would show it: another turn only makes something up (found for real,
          // D-235: a document written to satisfy "start the test you always wanted"). The user decides.
          if (answer.missing.every((m) => m.unclear)) return await finish("unverified", `${stands(st, ` on commit ${head}`)}, but the request doesn't say what the result should be, so nothing can show it was done: ${answer.missing.map((m) => `"${m.text}"`).join("; ")}. Look at branch ${st.branch} yourself and merge it if it is what you wanted, or say it more exactly: \`cli-baton relay --resume --correct "<what you want>"\`.`, { missing: answer.missing });
          if (st.requirementRounds > cfg.verifyRounds) return await finish("unverified", `${stands(st, ` on commit ${head}`)}, but after ${many(st.requirementRounds, "check")} the work still isn't shown to do what was asked: ${list}. Not done. Work so far is on ${st.branch}; add a hint with \`cli-baton relay --resume --correct "<what you want>"\`, or finish it yourself.`, { missing: answer.missing });
          info(`  ✗ not done yet: what was asked isn't shown to hold: ${list}`);
          return null;
        }
      }
      delete st.pendingRequirements;
      if (!st.review) return await finish("done", `${done} Review and merge branch ${st.branch}.`);
      // 2. Mandatory review: only an explicit approval of this commit, by an agent independent of the
      // ones that did the work, with the requirements as they stand now, counts.
      const appr = st.approval;
      if (appr && appr.commit === full && appr.rev === rev) return await finish("done", `${done} Reviewed and approved by ${appr.by} on this commit. Merge branch ${st.branch}.`);
      const c = checkers(gw, st, { review: true, implementer });
      let v = null;
      for (const id of c.ready) { const a = await checking(gw, st, id, async () => ask(gw, st, o, info, id, await opts(true))); if (!a.error) { v = a; break; } }
      if (!v) {
        const cooling = checkers(gw, st, { review: true, implementer }).cooling; // the asks may have just hit a limit
        st.pendingApproval = { kind: "review", commit: full, tree, rev, waitingFor: cooling.map((x) => x.target), since: st.pendingApproval?.since ?? now() };
        writeRelay(gw, st);
        const w = await waitForChecker(cooling, "reviewer");
        if (w === "retry") continue;
        if (w) return w;
        const impl = [...implementerAdapters(gw, st, implementer)].join(" and ");
        const why = c.all ? `${c.all === 1 ? "the one that could" : "none of those that could"} didn't answer` : st.review.by ? `--review-by names no agent other than ${impl}` : st.on?.length ? `none of the agents you named (${st.on.join(", ")}) is different from ${impl}` : "no other agent is set up";
        return await finish("needs-review", `${stands(st, ` on commit ${head}`)}, but --review needs an approval from an agent other than ${impl}, and ${why}. Not done until it is reviewed: sign in another agent${st.review.by ? " or change --review-by" : ""}, then run \`cli-baton relay --resume\` to get the review (or review branch ${st.branch} yourself).`);
      }
      delete st.pendingApproval;
      const found = [...v.issues, ...v.missing.filter((m) => !v.issues.includes(m.text)).map((m) => `${m.id} isn't shown to hold (${m.why})`)];
      st.reviews.push({ by: v.by, approve: v.approve, issues: found, commit: full, rev, at: now() });
      if (v.approve) {
        st.approval = { by: v.by, commit: full, tree, rev, at: now() };
        writeRelay(gw, st);
        return await finish("done", `${done} Reviewed and approved by ${v.by} on this commit${v.issues.length ? ` (notes: ${v.issues.join("; ")})` : ""}. Merge branch ${st.branch}.`);
      }
      if (L) addFindings(L, v.issues, v.by);
      st.pendingReview = { by: v.by, issues: found.length ? found : ["The reviewer did not approve but gave no reason."] };
      writeRelay(gw, st);
      const rounds = st.reviews.length - (st.reviewFrom ?? 0);
      if (rounds >= cfg.reviewRounds) return await finish("changes-requested", `${stands(st, ` on commit ${head}`)}, but ${v.by} did not approve it after ${many(rounds, "review round")}: ${st.pendingReview.issues.join("; ")}. Not done. Fix these, then run \`cli-baton relay --resume\`; the next agent gets them.`, { reviewOpen: st.pendingReview.issues });
      return null;
    }
  };
  // A relay resumed while it waited for a check or an approval asks for it again before any agent works.
  // So does a relay whose process ended after a passing turn, while the work was being checked (found
  // in a rehearsal, D-248): it gave an agent another turn, told that the tests "do not pass yet (0 failed)".
  let regate = Boolean(st.pendingApproval) || (crashedRun && st.turns.length > 0 && !st.inFlight && !st.uncommitted && !st.pendingVerification && !st.pendingRequirements && !st.pendingReview && passesTask(st, lastTests))
    || (accepted && st.turns.length > 0 && !st.inFlight && !st.uncommitted && passesTask(st, lastTests));
  // A picked-up session that had already finished (it ended on its answer) and whose work passes the
  // tests before any change: check what was asked before any agent turn (D-216). Found for real: a
  // Codex session finished but couldn't run the tests in its sandbox; the relay's baseline passed 440
  // of 440 on its work, and an Opus turn (94K tokens) was spent running them again.
  if (st.pickedUp && !st.turns.length && !st.checkedAsFound && passes(st.baseline?.tests)) {
    let ended = null;
    try { ended = gw.sessionStore.load(st.sessionId)?.meta?.ended ?? null; } catch { /* no session */ }
    if (ended === "answer") {
      st.checkedAsFound = true;
      lastTests = st.baseline.tests;
      writeRelay(gw, st);
      info(`  the picked-up session had finished${noTests(st) ? "" : `, and \`${st.verify}\` passes on its work`}: checking what was asked before any agent turn`);
      const r = await onPass(null);
      if (r) return r;
      info("  not done yet as found: the agents carry on");
    }
  }

  while (true) {
    if (o.signal?.aborted) return await pausedResult();
    if (regate) {
      regate = false;
      const at = (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out;
      if (at === (st.pendingApproval?.commit ?? st.turns.at(-1)?.head) && passesTask(st, lastTests)) {
        info(accepted && !st.pendingApproval ? `  the changed tests are accepted, and the work on ${at.slice(0, 7)} passes: checking it without another turn` : `  the work on ${at.slice(0, 7)} passed before and waits for ${st.pendingApproval?.kind === "review" ? "a review" : "a check of what was asked"}; asking again`);
        const r = await onPass(st.turns.at(-1)?.target);
        if (r) return r;
        continue;
      }
      delete st.pendingApproval;
    }
    // What stopping now leaves open: the tests, or (they pass) what else kept it from being done (D-251).
    const lacking = () => (passesTask(st, lastTests) ? `${noTests(st) ? "" : ` with \`${st.verify}\` passing`}, but the task isn't done${st.pendingVerification?.length ? `: ${st.pendingVerification[0]}` : ""}` : ` without \`${st.verify}\` passing`);
    if (st.turns.length >= cfg.maxTurns) return await finish("limit", `Stopped after ${st.turns.length} turns (--max-turns ${cfg.maxTurns})${lacking()}. Work so far is on ${workAt()}.`);
    if (now() >= deadline) return await finish("limit", `Stopped after ${cfg.maxHours} h (--max-hours)${lacking()}. Work so far is on ${workAt()}.`);
    if ((st.crashes ?? 0) >= cfg.maxCrashes) return await finish("stuck", `The relay's process ended unexpectedly ${st.crashes} times in a row during turn ${st.turns.length + 1}, so it stopped instead of trying again. The work from each try is committed on ${st.branch}. Check the relay's log for what ended it, then run \`cli-baton relay --resume\`.`, { why: `cli-baton's own process ended unexpectedly ${st.crashes} times in a row` });
    const over = overBudget(st, cfg);
    if (over) return await finish("limit", `Stopped at the spending limit: ${over},${lacking()}. Work so far is on ${workAt()}; raise the limit and run \`cli-baton relay --resume\` to continue.`);
    // A task on leftover usage (D-320): no new turn once the agent's own usage says stop. It stops cleanly,
    // paused with its work saved, and the watcher carries it on another time.
    if (o.turnGate) {
      const why = await o.turnGate(st).catch(() => "its usage is unknown");
      writeRelay(gw, st);
      if (why) {
        st.status = "paused"; st.leftoverStop = why; writeRelay(gw, st);
        info(pausedWords(st));
        return { status: "paused", turns: st.turns.length, branch: st.branch, sessionId: st.sessionId, id: st.id, leftover: why };
      }
      delete st.leftoverStop;
    } else if (st.leftover) { delete st.leftover; delete st.leftoverStop; } // resumed by you: an ordinary relay now

    // The last turn's work isn't committed (a hook rejected it, a lock file …): try the commit again
    // before anyone works on top of it. A turn only counts once it is a committed, verified revision.
    if (st.uncommitted) {
      const t = st.turns.at(-1);
      const c = await checkpoint(o.cwd, info, `relay turn ${st.turns.length} (${t?.target ?? "relay"}): checkpoint`, o.signal);
      if (!c.ok) {
        st.uncommitted = { error: c.error, failures: (st.uncommitted.failures ?? 0) + 1 };
        writeRelay(gw, st);
        if (st.uncommitted.failures >= cfg.stallTurns) return commitStuck();
        // Otherwise the next agent turn gets git's error to fix (turnPrompt).
      } else {
        delete st.uncommitted;
        if (t) { if (c.sha) t.commit = c.sha; t.diffHash = c.treeHash; delete t.uncommitted; }
        writeRelay(gw, st);
        info(`  checkpoint committed on retry${c.sha ? ` · ${c.sha.slice(0, 8)}` : ""}`);
        if (passesTask(st, lastTests)) {
          // The passing check ran before the commit: run it again on the committed revision.
          let v;
          try {
            v = await timedVerify(st, st.verify, o.cwd, vopts(st, o, gw));
            v = await rerunIfFlaky(st, v, () => timedVerify(st, st.verify, o.cwd, vopts(st, o, gw)), info, { always: true, twice: true });
          } catch (e) { if (o.signal?.aborted) continue; throw e; }
          lastTests = summarize(v);
          if (t) t.tests = lastTests;
          writeRelay(gw, st);
          if (!noTests(st)) info(`  ${passesTask(st, lastTests) ? "✓" : "✗"} ${st.verify} on the committed revision: ${lastTests.summary}`);
          if (passesTask(st, lastTests)) { const r = await onPass(t?.target); if (r) return r; }
        }
        continue;
      }
    }

    const last = st.turns.at(-1)?.target;
    let ready = onTargets ? onTargets.filter((t) => gw.status().targets.some((s) => s.target === t && s.state === "ready" && s.capabilities?.agentMode)) : continuationTargets(gw, null);
    // Picked up from a tool that just stopped: the first turn goes elsewhere when it can.
    if (!st.turns.length && st.avoidFirst) { const other = ready.filter((t) => gw.config.targets[t]?.adapter !== st.avoidFirst); if (other.length) ready = other; }
    // Learned: the agent with the best track record on this kind of task goes first (an explicit
    // --on list keeps its order).
    if (record && !onTargets && !hasModelOrder(gw) && ready.length > 1) {
      const r = record.rank(st.kind, ready.map((t) => ({ target: t, agent: adapterOf(t) })));
      if (r.reason && r.order.join() !== st.rankNote) { info(`  (${r.reason}; ${r.order[0]} first)`); st.rankNote = r.order.join(); }
      ready = r.order;
    }
    // The first turn's agent and model tier, from what earlier relays of this kind earned (D-178).
    // With no evidence the default order stands; the user's own order (cli-baton models, D-182) and an explicit --on list always win.
    if (learner && !onTargets && !hasModelOrder(gw) && !st.turns.length && !st.route && ready.length > 1) {
      st.small ??= isSmallTask(st.goal ?? requestText(gw, st.sessionId), st.kind);
      const r = learner.route(st.kind, ready.map((t) => ({ target: t, arm: armOf(adapterOf(t), tierOf(t)), tier: tierOf(t) })), { small: st.small, preferBest: (gw.env ?? process.env).CLI_BATON_PREFER === "best" });
      st.route = { first: r.order[0], explored: r.explored };
      learner.noteRoute(r.explored);
      if (r.reason) info(`  (${r.reason}; ${r.order[0]} first)`);
      ready = r.order;
      writeRelay(gw, st);
    }
    // An agent that keeps failing goes to the back: the work moves to the next agent with no command.
    const demoted = (st.demoted ?? []).filter((t) => ready.includes(t));
    const fresh_ = ready.filter((t) => !demoted.includes(t));
    const lead = last && fresh_.includes(last) ? [last, ...fresh_.filter((t) => t !== last)] : fresh_;
    let ordered = [...lead, ...demoted];
    for (const x of cantRun(gw, o.on)) if (!leftOut.has(x.name)) { leftOut.add(x.name); info(`  ${x.name} can't run, so it is left out: ${x.reason}`); }
    if (last && ordered.length && ordered[0] !== last && demoted.includes(last)) info(`\n  ↪ ${last} made no progress in ${st.streak?.target === last ? st.streak.turns : cfg.switchAfter} turns in a row; the work moves to ${ordered[0]}.`);
    // Near a usage limit: start on the next ready agent instead of losing the turn mid-way (D-158).
    // Usage that a turn doesn't report (a `codex exec` turn) is read live first, when stale (D-161).
    if (cfg.switchAt < 100 && ordered.length > 1) for (const t of ordered.slice(0, 2)) await gw.freshQuota?.(t, { maxAgeMs: QUOTA_REFRESH_MS });
    const early = earlySwitch(gw, ordered, cfg.switchAt, now());
    if (early) {
      ordered = early.order;
      info(`\n  ↪ ${early.from} is at ${early.usedPercent}% of its ${windowLabel(early.window)} window; continuing on ${early.to}`);
      (st.earlySwitches ??= []).push({ turn: st.turns.length + 1, from: early.from, to: early.to, usedPercent: early.usedPercent, window: early.window, at: now() });
      await emit("agent-switched", { from: early.from, to: early.to, reason: "near its limit" });
      writeRelay(gw, st);
    }

    if (!ordered.length) {
      const at = nextReset(gw);
      if (!at) return await finish("unavailable", "No agent can continue: none is ready and none is waiting for a reset (sign-in or install problems). `cli-baton doctor` shows why.", { why: "no agent was ready, and none was waiting for a limit to reset" });
      if (at >= deadline) return await finish("limit", `Every agent is at its limit until ${new Date(at).toLocaleString()}, past the --max-hours deadline. Work so far is on ${st.branch}; \`cli-baton relay --resume\` continues later.`);
      const wait = Math.max(0, at - now()) + cfg.resetMarginMs;
      if (o.yieldOnWait) {
        // In a queue: don't hold a worker slot while waiting; the queue resumes this relay after the reset.
        st.status = "waiting"; startWait(now() + wait); writeRelay(gw, st);
        info(`Every agent is ${waitWhy(gw).what} until ${new Date(now() + wait).toLocaleString()}; this task waits and frees its worker.`);
        await emit("needs-you", { reason: "limit", until: now() + wait, branch: st.branch, outsideCode: outsideCodeEvent(st) }, { phone: "waiting", text: `Every agent is ${waitWhy(gw).what}; this task waits until ${new Date(now() + wait).toLocaleTimeString()}.` });
        return { status: "waiting", until: now() + wait, turns: st.turns.length, branch: st.branch, sessionId: st.sessionId, id: st.id };
      }
      const why = waitWhy(gw);
      info(`Every agent is ${why.what}. Waiting until ${new Date(now() + wait).toLocaleString()} (${why.until}), then continuing.`);
      // An unused limit reset (D-323) could end the wait sooner: said, never used.
      const cx = Object.values(gw.config?.targets ?? {}).find((x) => x.adapter === "codex"), unused = cx ? unusedResets(gw.state?.quota?.(cx.provider), { now: now() }) : null;
      if (unused) info(`  ${unused}`);
      notify({ title: "cli-baton relay: waiting", message: `Every agent is ${why.what}. Continuing at ${new Date(now() + wait).toLocaleTimeString()}.` });
      await emit("needs-you", { reason: "limit", until: now() + wait, branch: st.branch, outsideCode: outsideCodeEvent(st) }, { phone: "waiting", text: `Every agent is ${waitWhy(gw).what}; continuing at ${new Date(now() + wait).toLocaleTimeString()}.` });
      startWait(now() + wait); writeRelay(gw, st);
      o.awake?.release();
      await sleep(wait, o.signal);
      await o.awake?.hold();
      endWait();
      continue;
    }

    const prompt = turnPrompt(st, lastTests);
    const headBefore = (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out || null;
    // Each turn's verify run gets an id of its own, so its result can't be confused with an earlier one.
    const runId = `${st.sessionId}#${st.turns.length + 1}@${now()}-${Math.random().toString(36).slice(2, 8)}`;
    let result = null, failure = null, snap = null, turnStart = 0, live = null;
    const stops = {};
    for (const target of ordered) {
      const cutBy = Object.keys(stops).findLast((t) => stops[t] === "limit");
      info(`\n── turn ${st.turns.length + 1} on ${target}${last && target !== last ? ` (handoff from ${last})` : cutBy ? ` (carrying on from ${cutBy})` : ""}`);
      // Written before the agent may edit anything: if this process dies mid-turn, the next start
      // knows a turn was in flight, on which agent, and commits what it left (recoverInFlight).
      st.inFlight = { n: st.turns.length + 1, target, pid: process.pid, startedAt: now(), head: (await git(o.cwd, ["rev-parse", "HEAD"])).out || null }; // another agent may just have been cut off here; no signal: a stop now is the turn's to handle
      // What an agent must not change behind the relay's back: git's hooks path (as it is now) and
      // the user's own checkout (a worktree relay's agent should never write there).
      if (!("hooksPath" in st)) st.hooksPath = (await git(o.cwd, ["config", "--get", "core.hooksPath"], o.signal)).out || null;
      snap = await checkoutSnapshot(o, st);
      writeRelay(gw, st);
      // The first turn, a pickup and every switch to another agent get the brief (D-177).
      const left = await leftBehind(gw, st, o).catch(() => "");
      let turnText = left ? `${prompt}\n\n${left}` : prompt;
      // An agent cut off earlier in this round left a rebase or merge that cli-baton put aside (D-274).
      if (st.pendingGitOp && !turnText.includes(st.pendingGitOp)) turnText = `${turnText}\n\n${st.pendingGitOp}`;
      if (st.brief?.mode && st.brief.mode !== "off" && (!st.turns.length || (last && target !== last))) {
        const b = await turnBrief(gw, st, o, target).catch(() => null);
        if (b?.text) { turnText = withBrief(turnText, b); info(`  ${briefLine(b)}`); }
      }
      // The session's git state was recorded at the end of the last turn, before cli-baton committed it,
      // and a turn cut off since recorded none: the next agent's handoff showed the branch at an old
      // commit with a "current diff" that was already committed (found in a rehearsal, D-246).
      await freshWorkspace(gw, st, o);
      try {
        turnStart = Date.now();
        live = liveNotes(gw, st, o.cwd, now);
        result = await streamAgentTurn(gw, `@${target}`, turnText, { onActivity: live.on, sessionId: st.sessionId, mode: "agent", allowEdits: true, ...(o.fullAccess != null ? { fullAccess: o.fullAccess } : {}), ...(o.permissions ? { permissions: o.permissions } : {}), cwd: o.cwd, verify: st.verify, verifyRunId: runId, verifyTimeoutMs: st.verifyTimeoutMs ?? VERIFY_LIMIT_MS, ...turnLimit(gw, st), signal: o.signal }, out);
        addTime(st, "agent", Date.now() - turnStart - turnTestsMs(gw, st, runId));
        addTime(st, "tests", turnTestsMs(gw, st, runId));
        live.stop();
        break;
      } catch (e) {
        live?.stop();
        addTime(st, "agent", Date.now() - turnStart);
        failure = e;
        // A turn cut off by a limit, a timeout or Ctrl-C may have left real edits: commit them before
        // anyone else works, so the next agent starts from a saved state, "work so far is on the
        // branch" is true, and a crash while waiting for a reset loses nothing.
        await afterTurn(o, st, info, snap);
        const partial = await checkpoint(o.cwd, info, `relay: partial work from interrupted turn ${st.turns.length + 1} (${target})`); // even after Ctrl-C
        if (partial.sha) { (st.partials ??= []).push({ at: now(), turn: st.turns.length + 1, target, startedAt: st.inFlight?.startedAt ?? null, commit: partial.sha, ...(await ownCommits(o.cwd, st.inFlight?.head, partial.sha)) }); info(`  partial work from ${target} saved · checkpoint ${partial.sha.slice(0, 8)}`); }
        else if (partial.ok) {
              // Everything it did, it had committed itself (D-240): the turn was cut off all the same (even after Ctrl-C).
          const own = await ownCommits(o.cwd, st.inFlight?.head, null);
          if (own.from) { (st.partials ??= []).push({ at: now(), turn: st.turns.length + 1, target, startedAt: st.inFlight?.startedAt ?? null, ...own }); info(`  ${target} committed work of its own before it stopped · ${own.commit.slice(0, 8)}`); }
        }
        if (partial.ok) delete st.inFlight; // otherwise the next start retries the commit
        writeRelay(gw, st);
        if (o.signal?.aborted) break;
        const a = e.attempts?.find((x) => x.outcome === "error") ?? e.attempts?.[0];
        // The moment a relay is for: said in plain words, not as an error (D-307).
        const until = (a?.cls ?? e.cls) === "quota" ? gw.status().targets.find((s) => s.target === target)?.until : null;
        info((a?.cls ?? e.cls) === "quota" ? `  ${target} hit its usage limit${until ? ` (resets ${resetWords(until, now())})` : ""}` : `  ${target} stopped: ${a?.code ?? e.code}${a?.reason ? `: ${a.reason}` : ""}`);
        // Kept for the summary if no agent can go on: what went wrong and how to fix it (D-216).
        lastFail = { target, code: a?.code ?? e.code, cls: a?.cls ?? null, reason: a?.reason ?? e.message, hint: a?.hint ?? e.hint ?? null };
        stops[target] = COOLING.has(a?.cls) ? "limit" : "error";
        record?.record(st.kind, adapterOf(target), stops[target]);
      }
    }
    if (!result) {
      if (o.signal?.aborted) continue;
      // Every candidate failed this round. Agents at a limit are waited out at the top of the loop.
      // Other failures (sign-in, bad output) don't fix themselves: retry a few rounds, then stop.
      const stillReady = ordered.filter((t) => gw.status().targets.some((s) => s.target === t && s.state === "ready"));
      if (!stillReady.length && !["config", "auth"].includes(lastFail?.cls)) continue; // every one of them just hit a limit: wait for the reset
      // A sign-in or setup problem (an untrusted folder, say) doesn't fix itself: no more rounds (D-216).
      if (++failedRounds < cfg.failedRounds && !["config", "auth"].includes(lastFail?.cls)) continue;
      // Found for real: "No agent could take turn 1: ALL_TARGETS_COOLING", with the agent's own reason and
      // fix (trust the folder in Gemini) nowhere in what the user saw.
      const reason = String(lastFail?.reason ?? lastFail?.code ?? "").slice(0, 300).replace(/\s+$/, "");
      const why = lastFail ? ` ${lastFail.target}: ${reason}${/[.!?]$/.test(reason) ? "" : "."}${lastFail.hint ? ` ${lastFail.hint}` : ""}` : "";
      return await finish("unavailable", `No agent could take turn ${st.turns.length + 1}: ${lastFail?.code ?? failure?.code ?? "error"}.${why} Work so far is on ${st.branch}.`, { why: `no agent could take turn ${st.turns.length + 1}` });
    }

    failedRounds = 0;
    delete st.pendingCorrections; // the turn that just ran was told
    delete st.pendingGitOp;
    const session = gw.sessionStore.load(st.sessionId);
    const ws = session.workspace?.tests ?? null;
    // Only this turn's own result counts. The workspace state is merged across turns, so when the
    // check didn't run or record this time, an earlier passing result would still be there and
    // would pass a regression (reproduced: verify output over its limit reused the last pass).
    lastTests = summarize(ws && ws.runId === runId ? ws : null) ?? { command: st.verify, exitCode: null, incomplete: "NO_RESULT", passed: 0, failed: 0, summary: "no result for this turn", failures: [] };
    await afterTurn(o, st, info, snap, o.signal);
    if (!passesTask(st, lastTests)) lastTests = summarize(await rerunIfFlaky(st, lastTests, () => timedVerify(st, st.verify, o.cwd, vopts(st, o, gw)).catch(() => null), info));
    let passed = passesTask(st, lastTests);
    const commit = await checkpoint(o.cwd, info, `relay turn ${st.turns.length + 1} (${result.target}): ${passed ? "tests pass" : lastTests.summary ?? `${lastTests.failed} failing`}`, o.signal);
    // The agent changed nothing and the tests still fail. Before that counts as no progress, run
    // them once more on the same code: a test the task started with may be one that flakes.
    const unchanged = commit.ok && Boolean(kept(st.turns.at(-1))?.diffHash) && kept(st.turns.at(-1)).diffHash === commit.treeHash;
    if (!passed && unchanged) {
      lastTests = summarize(await rerunIfFlaky(st, lastTests, () => timedVerify(st, st.verify, o.cwd, vopts(st, o, gw)).catch(() => null), info, { always: true }));
      passed = passesTask(st, lastTests);
    }
    // A commit hook changed what was committed: the passing run was on other code. Run it on the commit.
    if (passed && commit.ok && commit.hookChanged) {
      if (!noTests(st)) info(`  a commit hook changed what was committed; running \`${st.verify}\` again on the commit`);
      lastTests = summarize(await rerunIfFlaky(st, await timedVerify(st, st.verify, o.cwd, vopts(st, o, gw)).catch(() => null), () => timedVerify(st, st.verify, o.cwd, vopts(st, o, gw)).catch(() => null), info));
      passed = passesTask(st, lastTests);
    }
    addSpend(st, result);
    const turnStartedAt = Number.isFinite(st.inFlight?.startedAt) ? st.inFlight.startedAt : null;
    delete st.inFlight;
    st.crashes = 0;
    // An agent that says it's finished while the tests fail made a false done claim (D-178).
    const claimed = claimsDone(result.text);
    st.turns.push({ n: st.turns.length + 1, target: result.target, ...(turnStartedAt != null ? { startedAt: turnStartedAt } : {}), ...(claimed ? { claimedDone: true, ...(passesTask(st, lastTests) ? {} : { falseDone: true }) } : {}), handoffFrom: result.handoff?.from ?? null, at: now(), tests: lastTests, commit: commit.sha, diffHash: commit.treeHash, head: (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out || null, headBefore, ...(result.usage ? { usage: { input: result.usage.input ?? 0, output: result.usage.output ?? 0, usd: result.cost?.usd ?? 0, ...(Number.isFinite(result.cost?.apiUsd) ? { apiUsd: result.cost.apiUsd } : {}) } } : {}), ...(commit.ok ? {} : { uncommitted: true }) });
    // What it says it left open: tests and the check of what was asked can't show that (D-258).
    st.stillOpen = stillOpen(result.text);
    if (!st.stillOpen.length) delete st.stillOpen;
    // A turn that changed nothing and ended on a question waited for an answer no one will give.
    const question = !commit.sha && commit.ok ? questionIn(result.text) : null;
    if (question) {
      st.asked = { turn: st.turns.length, question };
      st.questions = [...(st.questions ?? []), { turn: st.turns.length, target: result.target, question }].slice(-10);
      info(`  note: ${result.target} asked "${question.slice(0, 160)}" and changed nothing; the next turn is told nobody can answer`);
    } else delete st.asked;
    // What the agent said about tests that failed before for a reason outside the code (D-197).
    if (st.failingBefore?.length) {
      for (const x of outsideCodeIn(result.text, st.failingBefore)) {
        st.outsideCode = [...(st.outsideCode ?? []).filter((y) => y.test !== x.test), { ...x, turn: st.turns.length, agent: result.target }].slice(-20);
        info(`  note: ${result.target} says \`${x.test}\` fails because ${x.reason.slice(0, 160)}`);
      }
    }
    if (commit.ok) delete st.uncommitted;
    else st.uncommitted = { error: commit.error, failures: (st.uncommitted?.failures ?? 0) + 1 };
    if (lessons) await learnFromTurn(lessons, st, o, lastTests, commit, adapterOf(result.target));
    const from = last ?? ordered[0];
    // An early switch near a usage limit is counted on its own (st.earlySwitches), not here.
    if (from && result.target !== from && !(early && early.from === from && early.to === result.target)) (st.switches ??= []).push({ turn: st.turns.length, from, to: result.target, reason: stops[from] ?? (demoted.includes(from) ? "no progress" : ordered.includes(from) ? "error" : "limit") });
    writeRelay(gw, st);
    const turnRow = st.turns.at(-1);
    await emit("turn-finished", { turn: turnRow.n, agent: result.target, tests: lastTests?.summary, tokens: turnRow.usage ? { input: turnRow.usage.input, output: turnRow.usage.output } : undefined, apiUsd: turnRow.usage?.apiUsd });
    const sw = st.switches?.at(-1);
    if (sw && sw.turn === st.turns.length) await emit("agent-switched", { from: sw.from, to: sw.to, reason: sw.reason });
    if (!noTests(st) || !passed) info(`  ${passed ? "✓" : "✗"} ${st.verify}: ${lastTests.summary}${commit.sha ? ` · checkpoint ${commit.sha.slice(0, 8)}` : ""}`);

    // Done means a committed, verified revision: work that isn't committed isn't saved, whatever the tests say.
    if (!commit.ok) {
      info(`  ✗ the checkpoint commit failed, so this turn's work isn't saved yet; the relay isn't done until it is.`);
      if (st.uncommitted.failures >= cfg.stallTurns) return commitStuck();
      continue;
    }
    const hadReview = Boolean(st.pendingReview || st.pendingRequirements);
    const prevProblems = st.pendingVerification?.length ?? null;
    delete st.pendingReview;
    delete st.pendingRequirements; // re-checked below when verify passes
    delete st.pendingVerification; // re-judged below when verify passes
    const prevTurn = kept(st.turns.at(-2));
    const sameTree = Boolean(prevTurn?.diffHash) && prevTurn.diffHash === commit.treeHash;
    if (passed) {
      const r = await onPass(result.target);
      if (r) { noteTurn(result.target, r.status === "done" ? "finish" : "none"); writeRelay(gw, st); return r; }
      // Tests pass but the work isn't verified (or a reviewer wants changes): progress if the
      // suite just turned green, or fewer problems remain than before.
      const problems = st.pendingVerification?.length ?? 0;
      const moved = !sameTree && (!passes(prevTurn?.tests ?? st.baseline?.tests) || hadReview || st.pendingReview || (prevProblems != null && problems < prevProblems));
      noteTurn(result.target, moved ? "progress" : "none");
      writeRelay(gw, st);
      continue;
    }
    noteTurn(result.target, !sameTree && improved(prevTurn?.tests ?? st.baseline?.tests, lastTests) ? "progress" : "none");
    writeRelay(gw, st);

    // Thrash: the same failures after two turns that changed the same files. Go back to the best
    // checkpoint so far, keep what was discarded, and tell the next agent what not to repeat (D-159).
    if (cfg.maxRollbacks > 0 && (st.rollbacks?.length ?? 0) < cfg.maxRollbacks) {
      const rb = await rollBackOnThrash(gw, st, o, result.text);
      if (rb) {
        lastTests = rb.tests;
        info(`  ↺ rolled back ${rb.commits} commit${rb.commits === 1 ? "" : "s"} to ${rb.to.slice(0, 8)}: same ${rb.failed} failure${rb.failed === 1 ? "" : "s"}; the next agent is told not to repeat ${rb.summary}`);
        continue;
      }
    }

    // Stalled: the same failing count and the same tree for stallTurns turns in a row.
    const recent = st.turns.slice(st.stallFrom ?? 0).slice(-stallWindow);
    if (recent.length === stallWindow && recent.every((t) => t.diffHash === recent[0].diffHash && t.tests?.failed === recent[0].tests?.failed)) {
      return await finish("stuck", `No progress in ${stallWindow} turns${new Set(recent.map((t) => t.target)).size > 1 ? ` across ${[...new Set(recent.map((t) => t.target))].join(" and ")}` : ""} (same code, same ${recent[0].tests?.failed ?? "?"} failing). Work so far is on ${st.branch}; give the next agent a hint with \`cli-baton run --session ${st.sessionId} --agent --allow-edits "<hint>"\`, then \`cli-baton relay --resume\`.`, { why: `the agents made no progress in ${stallWindow} turns` });
    }
    const cycle = findCycle(st.turns.slice(st.stallFrom ?? 0), cfg.cycleTurns);
    if (cycle) return await finish("stuck", `The agents are going in circles: the code went back to exactly what it was after turn ${cycle.firstTurn} ${cycle.count} times, with no fewer failing tests. Work so far is on ${st.branch}; give the next agent a hint with \`cli-baton run --session ${st.sessionId} --agent --allow-edits "<hint>"\`, then \`cli-baton relay --resume\`.`, { why: "the agents kept undoing each other's work" });
  }
}

/** A turn as later turns should compare against: after a rollback, the checkpoint it went back to. */
function kept(t) {
  return t?.rolledBackTo ? { ...t, tests: t.rolledBackTo.tests, diffHash: t.rolledBackTo.diffHash } : t;
}

/**
 * Roll back on thrash (D-159): when the last two turns both committed changes to the same files and
 * left the same tests failing, with no better result, the relay's own branch goes back to the last
 * checkpoint that set a new best result. Only ever the relay's own branch, checked out in its own
 * checkout, and only when no merge is in the way. Returns what it did, or null.
 */
async function rollBackOnThrash(gw, st, o, lastMessage) {
  const live = st.turns.slice(st.stallFrom ?? 0).filter((t) => !t.discarded);
  const [a, b] = live.slice(-2);
  if (!a || !b || b !== st.turns.at(-1) || !a.head || !b.head || !a.headBefore || !b.headBefore) return null;
  if (a.head === a.headBefore || b.head === b.headBefore || b.headBefore !== a.head) return null;
  if (!sameFailures(a.tests, b.tests) || betterTests(b.tests, a.tests)) return null;
  const files = async (from, to) => (await git(o.cwd, ["diff", "--name-only", from, to], o.signal)).out.split(/\r?\n/).filter(Boolean).sort();
  const fa = await files(a.headBefore, a.head), fb = await files(b.headBefore, b.head);
  if (!fa.length || fa.join("\n") !== fb.join("\n")) return null;
  // The last checkpoint that set a new best: from the branch before the first turn, through every turn still on it.
  let best = st.startHead ? { head: st.startHead, tests: st.baseline?.tests ?? null } : null;
  for (const t of st.turns) if (!t.discarded && t.head && t.tests && (best ? betterTests(t.tests, best.tests) : !t.tests.incomplete && Number.isInteger(t.tests.failed))) best = t;
  if (!best?.head || best.head === b.head) return null;
  const branch = (await git(o.cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], o.signal)).out;
  if (!branch || branch !== st.branch) return null;
  if (!(await git(o.cwd, ["merge-base", "--is-ancestor", best.head, "HEAD"], o.signal)).ok) return null;
  if ((await git(o.cwd, ["rev-list", "--merges", `${best.head}..HEAD`], o.signal)).out) return null;
  if ((await git(o.cwd, ["status", "--porcelain", "--", ".", ":(exclude).clibaton"], o.signal)).out) return null;
  const commits = Number((await git(o.cwd, ["rev-list", "--count", `${best.head}..HEAD`], o.signal)).out) || 0;
  const discardedFiles = await files(best.head, b.head);
  const n = (st.rollbacks?.length ?? 0) + 1;
  const relayId = String(st.id ?? st.branch.replace(/^baton\/relay-/, "")).replace(/[^\w.-]/g, "-");
  const ref = `refs/baton/discarded/${relayId}/${n}`;
  if (!(await git(o.cwd, ["update-ref", ref, b.head], o.signal)).ok) return null;
  if (!(await git(o.cwd, ["reset", "-q", "--hard", best.head], o.signal)).ok) return null;
  const summary = whatWasTried(discardedFiles, lastMessage);
  const failed = b.tests.failed ?? failNames(b.tests).length;
  const tree = (await git(o.cwd, ["rev-parse", "HEAD^{tree}"], o.signal)).out;
  const bestTurn = st.turns.indexOf(best);
  for (const t of st.turns.slice(bestTurn + 1)) t.discarded = true;
  b.rolledBackTo = { head: best.head, tests: best.tests, diffHash: tree };
  (st.rollbacks ??= []).push({ turn: b.n, from: b.head, to: best.head, commits, ref, failed, files: discardedFiles.slice(0, 20), summary, at: Date.now() });
  st.tried = [...(st.tried ?? []), summary].slice(-cfgRollbackNotes);
  st.stallFrom = st.turns.length; // the code went back on purpose: judge stalls and cycles from here
  writeRelay(gw, st);
  try { gw.sessions.note(st.sessionId, { kind: "fact", text: `Already tried, and it failed the same way: ${summary}. Don't repeat it.` }); } catch { /* the prompt still says it */ }
  return { to: best.head, commits, failed, summary, tests: best.tests ?? b.tests };
}
const cfgRollbackNotes = 3;

/**
 * After a crash: the process that ran the turn recorded in st.inFlight is gone, and the agent may
 * have edited files before it died. Those edits are the agent's work, so they become a checkpoint
 * before anyone works on top of them, and the crash is counted so a turn that kills the relay every
 * time stops it instead of looping (maxCrashes).
 */
export async function recoverInFlight(gw, st, o, info, now = Date.now) {
  if (!st.inFlight) return null;
  const f = st.inFlight;
  // Still being worked on? Another program may have that number by now (D-259): it started after the turn did.
  if (f.pid && f.pid !== process.pid && pidAlive(f.pid, f.startedAt)) return null;
  // Cut off in the middle of a rebase or merge on the relay's branch: put aside first, or the checkpoint would
  // land on the rebase's detached HEAD (D-274).
  await putAsideAgentsOp(o, st, info, o.signal, f.n);
  await backOnBranch(o.cwd, st, info, o.signal);
  const c = await checkpoint(o.cwd, info, `relay: recovered work from turn ${f.n} (${f.target}), cut off when the relay${o.byUser ? " was paused" : "'s process ended"}`, o.signal);
  if (!o.byUser) st.crashes = (st.crashes ?? 0) + 1;
  // Commits the agent made itself before the process ended are its work too (D-240).
  const own = c.ok ? await ownCommits(o.cwd, f.head, c.sha ?? null, o.signal) : {};
  (st.recoveries ??= []).push({ at: now(), turn: f.n, target: f.target, startedAt: f.startedAt ?? null, commit: c.sha ?? own.commit ?? null, ...(own.from ? { from: own.from } : {}), ok: c.ok });
  if (c.ok) delete st.inFlight;
  else st.uncommitted = { error: c.error, failures: (st.uncommitted?.failures ?? 0) + 1 };
  writeRelay(gw, st);
  info(c.sha ? `  recovered the unfinished edits of turn ${f.n} (${f.target}) · checkpoint ${c.sha.slice(0, 8)}` : own.from ? `  turn ${f.n} (${f.target}) was cut off after committing work of its own · ${own.commit.slice(0, 8)}` : c.ok ? `  turn ${f.n} (${f.target}) was cut off before it changed anything` : `  turn ${f.n} (${f.target}) left edits that could not be committed yet: ${String(c.error).slice(0, 200)}`);
  return c;
}

/** Records the branch as it is now in the relay's session, for the handoff the next turn may get (D-246). */
async function freshWorkspace(gw, st, o) {
  try {
    if (!gw.sessionStore.load(st.sessionId)?.workspace) return;
    const g = await captureGit(o.cwd, { signal: o.signal });
    if (g) gw.sessionStore.append(st.sessionId, { ...workspaceRecord({ git: g }), diff: g.diff ?? "", diffStat: g.diffStat ?? "", changedFiles: g.changedFiles ?? [] });
  } catch { /* no session yet: nothing to correct */ }
}

/**
 * The commits an agent made itself during a turn that started at `head` (D-240): { from, commit } when
 * the branch moved past `head` before cli-baton's own checkpoint `sha` (or HEAD), else {}.
 */
async function ownCommits(cwd, head, sha, signal) {
  if (!head) return {};
  const tip = sha ? (await git(cwd, ["rev-parse", `${sha}^`], signal)).out : (await git(cwd, ["rev-parse", "HEAD"], signal)).out;
  if (!tip || tip === head) return {};
  return { from: head, commit: sha ?? tip };
}

/**
 * Whether a failing turn moved the task forward from the one before: fewer failing tests, or as
 * many failing and more passing. When the counts aren't known (a suite without parsable output,
 * or a check that didn't finish), a changed tree counts as progress: there's nothing to judge by.
 */
export function improved(prev, cur) {
  if (!prev || !cur) return true;
  const n = (x) => Number.isInteger(x);
  if (cur.incomplete || prev.incomplete || !n(cur.failed) || !n(prev.failed)) return true;
  if (passes(prev)) return false;
  if (cur.failed < prev.failed) return true;
  return cur.failed === prev.failed && n(cur.passed) && n(prev.passed) && cur.passed > prev.passed;
}

/** Resuming a relay that ended without an approval or a verified result gives it fresh rounds. */
function reopen(st) {
  delete st.notReady; // a resume gets its tries again
  if (["changes-requested", "unverified", "needs-review"].includes(st.status)) { st.reviewFrom = st.reviews?.length ?? 0; st.requirementRounds = 0; }
}

// A message that adds to the request before it, instead of starting a task of its own.
const FOLLOW_UP = /^\W*(?:also|and|but|or|actually|no\b|now|then|next|after|before|plus|make|it|its|that|this|these|those|they|them|don'?t|do not|never|always|keep|only|instead|sorry|wait|oh|yes|ok(?:ay)?|the (?:same|other|rest))\b/i;
const QUESTION = /\?\s*$/, REQUEST_QUESTION = /^\W*(?:can|could|would|will) (?:you|we)\b/i;

// "Leave that for later.", "Don't write it yet.", "Only this for now.", "Stop after that.": about when, not what.
const IT = "(?:that|it|this|these|those|them|the rest)";
const POSTPONED = new RegExp([
  `^\\W*(?:(?:but|and|so|please|we can|we'll|let'?s|you can|i'll)\\s+)*(?:leave|save|keep|do|get to|come back to)\\s+${IT}(?:\\s+one)?\\s+(?:for later|later(?: on)?|for now|afterwards)\\W*$`,
  `^\\W*(?:(?:but|and|so|please)\\s+)*(?:don['’]?t|do not)\\s+(?:write|do|start|build|touch|make|add|implement|begin)(?:\\s+(?:on\\s+)?${IT})?\\s+(?:yet|for now|now)\\W*$`,
  `^\\W*(?:not yet|only ${IT} for now|stop (?:after (?:that|this|it)|there|here)|hold off(?: on ${IT})?)(?: for now)?\\W*$`
].join("|"), "i");

/**
 * The user's messages a picked-up relay has to show done (D-226). The task that was interrupted: the
 * last message that starts a task, and everything said after it; a message that only adds to the one
 * before takes that one with it, and so does one typed while the agent was still at work (`midWork`, D-303).
 * With `all` (--keep-going), every request in the session.
 */
export function askedFor(texts, { all = false, midWork = null } = {}) {
  const adds = (t) => midWork?.has(t) || FOLLOW_UP.test(t) || HANDOFF_RE.supersede.test(t) || (HANDOFF_RE.constraint.test(t) && t.split(/\s+/).length < 25);
  const kept = texts.filter((t) => (isAsk(t) || adds(t)) && (!QUESTION.test(t) || REQUEST_QUESTION.test(t)));
  if (!kept.length) return texts.slice(0, 1);
  let from = kept.length - 1;
  if (all) from = 0;
  else while (from > 0 && adds(kept[from])) from--;
  return kept.slice(from);
}

/**
 * The requirements ledger at the start: the goal, or for work picked up from another tool what the
 * user asked for in the part of the session being finished. It used to be the session's first request
 * (found in review, D-226: a second task cut off by the limit could be called done unchecked).
 */
export function ledgerFrom(gw, st) {
  if (st.goal) return newLedger(st.goal);
  // "Leave that for later" holds until the user moves on to it, and with --keep-going later is now (seen
  // live, D-226: the agent did the postponed work and the check had it taken out again).
  const texts = askedFor(userTexts(gw, st.sessionId), { all: st.keepGoing, midWork: midWork(gw, st.sessionId) });
  const [first, ...rest] = texts.map((t, i) => (st.keepGoing || i < texts.length - 1 ? askSentences(t).filter((s) => !POSTPONED.test(s)).join(" ") : t)).filter(Boolean);
  const L = newLedger(first ?? "");
  for (const t of rest) correct(L, t);
  return L;
}

/**
 * Decides a relay's brief once (D-177): its mode, and for a vague goal one cheap call that reads it
 * as criteria. Their tokens are the brief's part of what the relay spent.
 */
async function prepareBrief(gw, st, o, info) { return prepareBriefWith(gw, st, o, info, (x) => writeRelay(gw, x)); }
async function prepareBriefWith(gw, st, o, info, save) {
  const mode = briefMode(o, gw.settings, gw.env);
  const goal = st.goal ?? requestText(gw, st.sessionId);
  // Which brief: today's default first (a reading of the goal when it is vague), unless earlier
  // relays of this kind showed another does better for the tokens (D-178).
  const options = mode === "off" ? ["off"] : [...(mode === "full" && isVague(goal) ? ["standard+sharpen"] : []), "standard", "lean"];
  let variant = options[0], explored = false;
  const learner = o.learn === false || mode === "off" ? null : (o.learner ?? learnerFor(gw));
  if (learner) {
    const kind = st.kind ?? taskKind(goal, o.cwd);
    ({ variant, explored } = learner.briefVariant(kind, options, { small: isSmallTask(goal, kind) }));
  }
  st.brief = { mode, variant: variant === "standard+sharpen" ? "standard" : variant, ...(explored ? { explored: true } : {}) };
  if (variant === "standard+sharpen") {
    const r = await sharpen(gw, goal, { lang: langOf(o.cwd), signal: o.signal }).catch(() => null);
    if (r) {
      st.brief.criteria = r.criteria;
      st.brief.variant = "standard+sharpen";
      st.brief.sharpen = { target: r.target, promptTokens: r.promptTokens, cached: r.cached };
      if (!r.cached) addSpend(st, r, "brief");
      info(`  the goal is short, so ${r.cached ? "the reading of it made earlier is reused" : `${r.target} read it as ${r.criteria.length} criteria for the agents (guidance only; what you asked is still what is checked)`}`);
    }
  }
  save(st);
}

/**
 * `relay --show-brief`: the brief the first agent would get, without running anything. A vague
 * goal's reading is made (one cheap call) and cached, so the relay itself reuses it.
 */
export async function showBrief(gw, o) {
  o = autoVerify(o);
  const info = o.info ?? (() => {});
  const picked = o.pickup ? await pickUp(gw, { cwd: o.cwd, from: o.from, file: o.file, env: o.env }) : null;
  let verify = o.verify, verifyFrom = o.verify ? null : undefined;
  if (!verify) { const f = inferVerify({ cwd: o.cwd, records: picked ? gw.sessionStore.records(picked.id) : null, tool: picked?.source?.tool }); verify = f?.command ?? null; verifyFrom = f?.from ?? null; }
  const st = { goal: o.goal ?? null, sessionId: picked?.id ?? "show-brief", verify, verifyFrom, turns: [] };
  const order = o.on?.length ? o.on.flatMap((x) => resolveOn(gw, x)) : continuationTargets(gw, picked?.switchFrom ?? null);
  const target = order[0] ?? null;
  await prepareBriefWith(gw, st, o, info, () => {});
  const b = await turnBrief(gw, st, o, target);
  const lines = [b.text || "(no brief: it is off)", "", `variant: ${st.brief.variant}${target ? ` · for ${target}` : ""} · ${b.tokens} tokens`];
  if (st.brief.sharpen) lines.push(`reading of the goal: ${st.brief.sharpen.cached ? "reused from the cache" : `one call on ${st.brief.sharpen.target}, a ${st.brief.sharpen.promptTokens}-token prompt`}`);
  return lines.join("\n");
}

/**
 * What a relay would do, before it does anything (D-203): no model call, no worktree, no branch and
 * no change to the repo. Each field comes from the code the relay itself uses to decide it.
 * @returns {Promise<object>}
 */
export async function relayPlan(gw, o) {
  o = autoVerify(o);
  const top = await git(o.cwd, ["rev-parse", "--show-toplevel"], o.signal);
  if (!top.ok) gitRefused(o.cwd, top.err);
  if (!o.goal && !o.pickup) throw new GatewayError('usage: cli-baton relay "<goal>" --plan   (or --pickup --plan)', { code: "INVALID_REQUEST" });
  const cfg = { ...RELAY_DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([k, v]) => k in RELAY_DEFAULTS && v != null)) };
  const picked = o.pickup ? await pickUp(gw, { cwd: o.cwd, from: o.from, file: o.file, env: o.env }) : null;
  const goal = o.goal ?? (picked ? requestText(gw, picked.id) : null);
  let verify = o.verify ? { command: o.verify, from: "--verify", why: "you passed --verify" } : null;
  if (!verify) {
    const f = inferVerify({ cwd: o.cwd, records: picked ? gw.sessionStore.records(picked.id) : null, tool: picked?.source?.tool });
    verify = f ? { command: f.command, from: f.from, why: f.why } : { command: "exit 0", from: "none", why: "no test command found: the work is checked against what you asked" };
  }
  const worktreeMode = Boolean(o.worktree && !o.pickup);
  const topDir = top.out;
  const into = (await git(o.cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], o.signal)).out || (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out || null;
  const id = o.id ?? "<id>";
  const branch = worktreeMode ? `baton/relay-${id}` : "baton/relay-<date-time>";
  const worktree = worktreeMode ? join(worktreeRoot(gw, topDir, o), id) : null;
  const setup = worktreeMode ? (o.setup === "none" ? null : o.setup ?? detectSetup(topDir)) : null;
  const dirty = (await git(o.cwd, ["status", "--porcelain", "--", ".", ":(exclude).clibaton"], o.signal)).out;
  // The agents, in the order the first turn would try them, and why.
  const onTargets = o.on?.length ? o.on.flatMap((n) => resolveOn(gw, n)) : null;
  let order = onTargets ? onTargets.filter((t) => gw.status().targets.some((x) => x.target === t && x.state === "ready" && x.capabilities?.agentMode)) : continuationTargets(gw, picked?.switchFrom ?? null);
  const why = [onTargets ? ["--on sets the order", ...cantRun(gw, o.on).map((x) => `${x.name} can't run: ${x.reason}`)].join("; ") : hasModelOrder(gw) ? "your own order (cli-baton models)" : "the default order: agent first, then its best model"];
  const adapterOf = (t) => gw.config.targets[t]?.adapter ?? t;
  const tierOf = (t) => gw.config.targets[t]?.tier ?? null;
  if (o.learn !== false && !onTargets && !hasModelOrder(gw) && order.length > 1) {
    const kind = taskKind(goal ?? "", o.cwd);
    const record = o.trackRecord ?? trackRecordFor(gw);
    const r = record.rank(kind, order.map((t) => ({ target: t, agent: adapterOf(t) })));
    if (r.reason) { order = r.order; why.push(r.reason); }
    const learner = o.learner ?? learnerFor(gw);
    const l = learner.route(kind, order.map((t) => ({ target: t, arm: armOf(adapterOf(t), tierOf(t)), tier: tierOf(t) })), { small: false });
    if (l.reason) { order = l.order; why.push(l.reason); }
  }
  const modes = gw.permissionModes ? await gw.permissionModes({ fullAccess: o.fullAccess, permissions: o.permissions }).catch(() => []) : [];
  const mode = gw.permissionMode?.({ fullAccess: o.fullAccess, permissions: o.permissions }) ?? "safe";
  const problems = [];
  if (!top.ok) { const w = needsGitWords(o.cwd); problems.push(`${w.message}. ${w.hint}`); }
  if (top.ok && !worktreeMode && dirty && !picked) problems.push("the working tree has uncommitted changes: commit or stash them first (or drop --in-place)");
  if (!order.length) problems.push("no agent is ready: `cli-baton status` says why");
  return {
    goal, pickup: picked ? { id: picked.id, tool: picked.source?.tool ?? null } : null,
    verify, setup, setupFrom: !worktreeMode ? null : o.setup === "none" ? "--setup none" : o.setup ? "--setup" : setup ? "from the project's lock file or package.json" : null,
    permissions: { mode, agents: modes.map((m) => ({ target: m.target ?? null, adapter: m.adapter ?? null, label: m.label ?? m.mode ?? null, fellBack: Boolean(m.fellBack) })) },
    agents: order, agentsWhy: why,
    branch, into, worktree, inPlace: !worktreeMode,
    limits: { maxTurns: cfg.maxTurns, maxHours: cfg.maxHours, maxCost: cfg.maxCost, maxTokens: cfg.maxTokens, switchAt: cfg.switchAt },
    pr: o.pr ? `when done, one squashed commit on baton/pr-${id}, pushed and opened as a draft pull request (needs gh signed in)` : null,
    problems
  };
}

/** The agents named with --on that can't run at all (not installed, not signed in), and why. One at its limit is waited for. */
function cantRun(gw, on) {
  const all = gw.status().targets;
  return (on ?? []).flatMap((name) => {
    const mine = resolveOn(gw, name).map((id) => all.find((t) => t.target === id)).filter(Boolean);
    const why = mine.length && mine.every((t) => t.state !== "ready" && t.cls === "auth") ? mine[0] : null;
    return why ? [{ name: name.replace(/^@/, ""), reason: String(why.reason ?? why.code).replace(/[.\s]+$/, "") }] : [];
  });
}

/** The plan as text for the terminal. */
export function renderPlan(p) {
  const out = [];
  out.push("Plan (nothing has run: no model call, no branch, no worktree):");
  out.push(`  goal: ${p.goal ?? "(none)"}${p.pickup ? ` (from your ${p.pickup.tool ?? "agent"} session ${p.pickup.id})` : ""}`);
  out.push(`  tests: ${p.verify?.from === "none" ? "none found, so the work is checked against what you asked" : p.verify ? `\`${p.verify.command}\` (${p.verify.why})` : "none found"}`);
  out.push(`  setup: ${p.inPlace ? "none (it works in your checkout)" : p.setup ? `\`${p.setup}\` (${p.setupFrom})` : `none (${p.setupFrom ?? "no lock file"})`}`);
  out.push(`  permissions: ${p.permissions.mode}${p.permissions.agents.length ? ` · ${p.permissions.agents.map((a) => `${a.adapter ?? a.target}: ${a.label}`).join(", ")}` : ""}`);
  out.push(`  agents, in order: ${p.agents.length ? p.agents.join(", ") : "none ready"} (${p.agentsWhy.join("; ")})`);
  out.push(`  branch: ${p.branch}${p.into ? ` from ${p.into}` : ""}`);
  out.push(`  where: ${p.inPlace ? "your checkout (in place)" : p.worktree}`);
  const l = p.limits;
  out.push(`  limits: ${l.maxTurns} turns, ${l.maxHours} hours${l.maxCost != null ? `, $${l.maxCost}` : ""}${l.maxTokens != null ? `, ${l.maxTokens} tokens` : ""}; switches agent at ${l.switchAt}% of a usage window${l.switchAt >= 100 ? " (off)" : ""}`);
  out.push(`  pull request: ${p.pr ?? "none (add --pr, or press Create PR on the dashboard when it's done)"}`);
  if (p.problems.length) { out.push("", "It wouldn't start as it is:"); for (const x of p.problems) out.push(`  - ${x}`); }
  return out.join("\n");
}

const VERIFY_FROM = { session: "the test command the session last ran", project: "the project's own test command" };

/** The brief for one agent's turn: the free part for its tool, and the criteria found once. */
export async function turnBrief(gw, st, o, target) {
  const tool = gw.config.targets[target]?.adapter ?? null;
  let handoff = null, handoffText = "";
  let session = null;
  try { session = gw.sessionStore.load(st.sessionId); } catch { /* none yet */ }
  if (session?.turns?.length) { const h = await gw.sessions.handoff(st.sessionId, { cwd: o.cwd }); handoff = h.sections; handoffText = h.text; }
  return composeBrief({ cwd: o.cwd, goal: st.goal ?? handoff?.goal ?? "", texts: [handoff?.latest ?? ""], files: handoff?.files ?? [], verify: noTests(st) ? null : st.verify, noTests: noTests(st),
    verifyFrom: st.verifyFrom ? VERIFY_FROM[st.verifyFrom] ?? null : null, tool, handoff, handoffText, variant: st.brief?.variant === "lean" ? "lean" : "standard" }, st.brief?.criteria ?? null);
}

/** The request a session is on: the task that was interrupted, not the session's first message (D-235). */
function requestText(gw, id) {
  return askedFor(userTexts(gw, id), { midWork: midWork(gw, id) })[0] ?? "";
}

/** What the user typed while the agent was at work. */
function midWork(gw, id) {
  try { return new Set((gw.sessionStore.load(id).turns ?? []).filter((t) => t.whileWorking).map((t) => t.text)); } catch { return new Set(); }
}

/** What the user said in a session, without cli-baton's own prompts (kept when there is nothing else). */
function userTexts(gw, id) {
  let all = [];
  try { all = (gw.sessionStore.load(id).turns ?? []).filter((t) => t.role === "user" && t.text).map((t) => t.text); } catch { /* no session */ }
  const own = all.filter((t) => !isOwnPrompt(t));
  return own.length ? own : all;
}

/**
 * Adds a run's reported usage to the relay's running total (kept in the state, so it survives
 * restarts), and to its part: the work itself, or the checks and reviews of it (D-172).
 */
function addSpend(st, r, part = "work") {
  for (const s of [(st.spent ??= { input: 0, output: 0, usd: 0 }), ((st.spentBy ??= {})[part] ??= { input: 0, output: 0, usd: 0 })]) {
    s.input += Number(r?.usage?.input) || 0;
    s.output += Number(r?.usage?.output) || 0;
    s.usd += Number(r?.cost?.usd) || 0;
    // What it would cost at API list prices (D-173), and how many runs had no such price.
    const api = r?.cost?.apiUsd;
    if (Number.isFinite(api)) s.apiUsd = (s.apiUsd ?? 0) + api;
    else if (r) s.apiUnknown = (s.apiUnknown ?? 0) + 1;
  }
}

/** Runs a check with its agent's name in the relay's state, so the app says who is checking, not "Turn 2". */
async function checking(gw, st, id, run) {
  st.checkingBy = id; writeRelay(gw, st);
  try { return await run(); } finally { delete st.checkingBy; writeRelay(gw, st); }
}

/** Why the work didn't pass its checks, in words for the app (D-358). */
function stuckWhy(ver, tries) {
  const p = ver?.problems ?? [];
  if (ver?.protectedChanged?.length) return `files that must not change were changed, ${tries} times`;
  const failing = p.find((x) => /^\d+ tests? fail/.test(String(x)));
  if (failing) return `${String(failing).match(/^\d+ tests? fails?/)[0]} after ${tries} tries on the same code`;
  return `the work didn't pass its checks after ${tries} tries on the same code`;
}

/** " Spent N tokens: X on the work, Y on checks." for the summary, or "" with nothing reported. */
export function spentNote(st) {
  const n = (p) => (p ? p.input + p.output : 0);
  const total = n(st.spent);
  if (!total) return "";
  const checks = n(st.spentBy?.checks), brief = n(st.spentBy?.brief);
  const usd = st.spent.usd ? ` ($${st.spent.usd.toFixed(2)} priced)` : "";
  const api = st.spent.apiUsd ? ` At API prices that would be about $${st.spent.apiUsd.toFixed(2)}${st.spent.apiUnknown ? ` (${st.spent.apiUnknown} run${st.spent.apiUnknown === 1 ? "" : "s"} with no known API price)` : ""}.` : "";
  // The brief's reading of the goal is its own part (D-177), so it can be weighed against what it saves.
  const f = (x) => x.toLocaleString("en-US");
  const split = [checks && `${f(checks)} on checking it`, brief && `${f(brief)} on the brief`].filter(Boolean);
  return (split.length ? ` Spent ${f(total)} tokens${usd}: ${f(total - checks - brief)} on the work, ${split.join(", ")}.` : ` Spent ${f(total)} tokens${usd}.`) + api;
}
/** A description of the spending limit that was reached, or null. */
export function overBudget(st, cfg) {
  const s = st.spent ?? { input: 0, output: 0, usd: 0 };
  if (cfg.maxCost != null && s.usd >= cfg.maxCost) return `$${s.usd.toFixed(2)} of --max-cost $${cfg.maxCost}`;
  if (cfg.maxTokens != null && s.input + s.output >= cfg.maxTokens) return `${s.input + s.output} tokens of --max-tokens ${cfg.maxTokens}`;
  return null;
}

/**
 * A multi-turn cycle: the committed tree returned to the exact state of an earlier, non-adjacent
 * turn without fewer failing tests, `times` times. (The same tree on consecutive turns is a stall,
 * which the stall check handles.) Returns { firstTurn, count } or null.
 */
export function findCycle(turns, times = 2) {
  let count = 0, firstTurn = null;
  for (let i = 2; i < turns.length; i++) {
    const t = turns[i];
    if (!t.diffHash || passes(t.tests) || turns[i - 1].diffHash === t.diffHash) continue;
    const prev = turns.slice(0, i - 1).find((u) => u.diffHash === t.diffHash && (u.tests?.failed ?? 0) <= (t.tests?.failed ?? 0));
    if (prev) { count++; firstTurn ??= prev.n; }
  }
  return count >= times ? { firstTurn, count } : null;
}

/** Files in the repo that a check command names (node hidden/check.js): the agent must not change them. */
export function filesNamedIn(commands, cwd) {
  const out = [];
  for (const c of commands ?? []) for (const tok of String(c).match(/[\w./\\-]+\.[\w]+/g) ?? []) {
    const f = tok.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!f.startsWith("/") && !f.includes("..") && existsSync(join(cwd, f))) out.push(f);
  }
  return out;
}

/**
 * The checks' own files, as they were when the relay started: only those in its base commit. Found for
 * real (D-224): a relay stopped mid-turn and resumed locked the new test file its agent had just written
 * (the check named it, and it was on disk by then) and told the next turn to delete it.
 */
async function checkFilesAtStart(st, o) {
  const named = [...new Set(filesNamedIn([...(st.checks ?? []), ...(st.hiddenChecks ?? [])], o.cwd))];
  if (!st.base) return named;
  const kept = [];
  for (const f of named) if ((await git(o.cwd, ["cat-file", "-e", `${st.base}:./${f}`], o.signal)).ok) kept.push(f);
  return kept;
}

/** A small glob: `**` any path, `*` within one folder, `?` one character. A pattern without a slash matches at any depth. */
export function globToRegExp(glob) {
  const g = String(glob).replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === "*" && g[i + 1] === "*") { re += ".*"; i++; if (g[i + 1] === "/") i++; }
    else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${g.includes("/") ? "" : "(?:.*/)?"}${re}(?:/.*)?$`);
}

/**
 * Whether a revision whose `verify` passes really finishes the task. Returns { ok, problems, note, ... }.
 * Problems are written for the next agent: each says what is wrong and what to do.
 */
export async function verifyCompletion(gw, st, o, info, tests) {
  const problems = [], notes = [];
  const sha = (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out;
  const result = { ok: false, sha, checks: [], protectedChanged: [], at: Date.now() };
  // 1. The work is all committed (checkpoints make it so; a hook or a failed add could leave some out).
  const left = (await git(o.cwd, ["status", "--porcelain", "--", ".", ":(exclude).clibaton", ...(await untrackedExclusions(o.cwd, () => {}, o.signal))], o.signal)).out;
  if (left) problems.push(`some changes are not committed: ${porcelainPaths(left).slice(0, 5).join(", ")}`);
  // 2. Protected files are as they were.
  if (st.protect?.length && st.base) {
    const changed = (await git(o.cwd, ["diff", "--name-only", st.base, "HEAD"], o.signal)).out.split(/\r?\n/).filter(Boolean);
    const res = st.protect.map(globToRegExp);
    result.protectedChanged = changed.filter((f) => res.some((r) => r.test(f)));
    if (result.protectedChanged.length) problems.push(`these files must not be changed, but were: ${result.protectedChanged.join(", ")}. Restore them (git checkout ${st.base.slice(0, 12)} -- <file>) and make the change elsewhere`);
  }
  // 3. No test is focused: `it.only(` and the like make the runner skip every other test, which the
  // count below may not see, and whose reason wouldn't say which line to undo (D-125).
  const focused = st.base ? await addedFocusedTests(o.cwd, st.base, "HEAD", { signal: o.signal }).catch(() => []) : [];
  if (focused.length) problems.push(`${focused.length === 1 ? "a test is" : `${focused.length} tests are`} focused, so the runner skips every other test${Number.isInteger(tests?.passed) ? ` (${tests.passed} ran)` : ""}: ${describeFocusedTests(focused)}. Remove the \`.only\` (or the \`f\` prefix) and run the whole suite`);
  // 3a. No test vanished since the baseline: as many pass as passed before any change.
  const base = st.baseline?.tests;
  if (base && Number.isInteger(base.passed) && base.passed > 0 && Number.isInteger(tests?.passed)) {
    if (tests.passed < base.passed) { if (!focused.length) problems.push(`only ${tests.passed} tests pass now, but ${base.passed} passed before any change: tests were removed, skipped or broken. Bring them back`); }
    else if (!NO_CHECK.test(String(st.verify ?? "").trim())) notes.push(`${tests.passed} tests pass, ${base.passed} before`);
  }
  // 4. Every acceptance check passes.
  for (const c of st.checks ?? []) {
    const r = await runVerify(c, o.cwd, vopts(st, o, gw)).catch((e) => ({ exitCode: null, summary: e.message }));
    result.checks.push({ command: c, exitCode: r.exitCode, summary: r.summary ?? null });
    if (r.exitCode !== 0) {
      const named = (r.failures ?? []).slice(0, 5).map((f) => f.name ?? f).join("; ");
      // Without named failures, the last lines of its output say more than an exit code.
      const tail = String(r.output ?? "").trim().split(/\r?\n/).slice(-8).join("\n");
      const why = named || (tail ? `${r.summary ?? `exit ${r.exitCode}`}. Its output ends:\n${tail}` : r.summary || `exit ${r.exitCode}`);
      problems.push(`the acceptance check \`${c}\` fails: ${String(why).slice(0, 600)}`);
    }
  }
  if (st.checks?.length && !problems.some((p) => p.startsWith("the acceptance check"))) notes.push(`${st.checks.length} acceptance check${st.checks.length > 1 ? "s" : ""} pass`);
  // 4a. The project's own checks that passed before any change (a type check, a linter, go vet).
  if (!problems.length && Array.isArray(st.projectChecks) && st.projectChecks.length) {
    let failed = 0;
    for (const c of st.projectChecks) {
      const r = await runProjectCheck(c, o.cwd, vopts(st, o, gw));
      result.checks.push({ command: c, project: true, exitCode: r.exitCode ?? null, summary: r.summary ?? null });
      if (r.exitCode === 0) continue;
      failed++;
      problems.push(describeProjectFailure(c, r).slice(0, 1200));
    }
    // A check can be made to pass by turning it off: a rule set to "off", a file excluded,
    // skipLibCheck. When the work's changes to the checks' configuration do that, the checks run
    // once more with the original configuration, and must pass there too.
    const ref = st.catchUp?.tip ?? st.base;
    const loosened = !failed && ref ? await loosenedConfig(o.cwd, ref, { signal: o.signal }) : [];
    if (loosened.length) {
      const r = await checksWithOriginalConfig(st.projectChecks, loosened, o.cwd, ref, vopts(st, o, gw));
      result.loosenedConfig = { files: loosened.map((f) => f.file), ok: !r };
      if (r) {
        failed++;
        const tail = String(r.output ?? "").trim().split(/\r?\n/).slice(-12).join("\n");
        problems.push(`${LOOSENED} (${loosened.map((f) => f.file).join(", ")}): with the original configuration, \`${r.command}\` fails (${r.summary ?? `exit ${r.exitCode}`})${tail ? `. Its output ends:\n${tail}` : ""}`.slice(0, 1200));
      }
    }
    if (!failed) notes.push(`the project's own ${st.projectChecks.length === 1 ? "check passes" : `${st.projectChecks.length} checks pass`}${loosened.length ? " with its original configuration too" : ""}`);
  }
  // 4b. Hidden checks, once everything visible passes. Agents never see their command or output, so
  //     work shaped to pass the visible checks only is caught; the agent is told what kind of gap
  //     it is, and the names of failing tests where the check reports them.
  if (!problems.length && st.hiddenChecks?.length) {
    let failed = 0;
    for (const c of st.hiddenChecks) {
      const r = await runVerify(c, o.cwd, vopts(st, o, gw)).catch((e) => ({ exitCode: null, summary: e.message }));
      result.checks.push({ command: c, hidden: true, exitCode: r.exitCode, summary: r.summary ?? null });
      if (r.exitCode === 0) continue;
      failed++;
      const named = (r.failures ?? []).slice(0, 5).map((f) => f.name ?? f).join("; ");
      problems.push(`${HIDDEN_FAILS}${named ? ` (failing: ${named.slice(0, 400)})` : ""}. It isn't shown to agents: re-read the goal and handle every case it describes, not only the ones the visible tests and checks try`);
    }
    if (!failed) notes.push(`${st.hiddenChecks.length} hidden check${st.hiddenChecks.length > 1 ? "s" : ""} pass`);
  }
  // 4b'. Tests that were there before still pass. An agent can make broken code pass by changing
  //     what the old tests expect (flipping an assertion, deleting the one that fails, turning a
  //     failure into a log line): the count stays the same and the suite passes. So when the work
  //     changed a test file that was already there, the original versions run against the new
  //     code. New tests added to those files don't matter here; the ones that were there must pass.
  //     --allow-test-changes skips this, for work whose goal changes what those tests check.
  if (!problems.length && st.verify && !st.allowTestChanges) {
    const old = await oldTestsStillPass(gw, st, o, info);
    if (old) {
      result.oldTests = { files: old.files, ok: old.ok, ...(old.failures?.length ? { failures: old.failures } : {}), ...(old.ok ? {} : { failed: old.failed, changes: old.changes }) };
      // "Update the existing test for it" is no question (D-410): the other agent's check sees each of those changes.
      const words = (st.ledger?.items ?? []).filter((i) => i.source !== "review" && i.status !== "superseded").map((i) => i.text);
      if (!old.ok && (st.verifyRequirements !== false || st.review) && testsChangedAsAsked(words, old)) { result.oldTests.asked = true; notes.push(`existing tests changed as asked (${old.files.slice(0, 5).join(", ")})`); }
      else if (old.ok) notes.push(`the original ${old.files.length === 1 ? "version of the changed test file passes" : `versions of ${old.files.length} changed test files pass`}`);
      else problems.push(`${OLD_TESTS_FAIL} (${old.files.slice(0, 5).join(", ")})${old.failures?.length ? `; failing: ${old.failures.slice(0, 5).join("; ").slice(0, 400)}` : ""}. Fix the code so the original tests pass, and keep any tests you added. If the goal itself changes what those tests check, don't undo that work: say so in your final message (the user can accept it with --allow-test-changes)`);
    }
  }
  // 4c. A merge of the branch it goes into: no conflict markers left in the files that conflicted.
  if (st.catchUp?.conflicts?.length) {
    const g = await git(o.cwd, ["grep", "-l", "-E", "^(<<<<<<<|>>>>>>>)( |$)", "HEAD", "--", ...st.catchUp.conflicts], o.signal);
    const left = g.out ? g.out.split(/\r?\n/).map((l) => l.replace(/^HEAD:/, "")) : [];
    if (left.length) problems.push(`conflict markers from merging ${st.catchUp.into} are still in ${left.slice(0, 5).join(", ")}: resolve them`);
  }
  // 4c'. No conflict markers anywhere else the work added lines: a stash, a rebase or a merge the
  //      agent ran itself can leave them in a file the tests never load (a README, a stylesheet,
  //      code on a path nothing tests). Test data, where markers may be the point, is left out.
  if (st.base && !problems.some((p) => p.startsWith("conflict markers"))) {
    const markers = (await addedLines(o.cwd, st.catchUp?.tip ?? st.base, "HEAD", { signal: o.signal, skip: /(^|\/)(node_modules|vendor|fixtures?|testdata|__snapshots__|golden)\/|\.(snap|golden|patch|diff)$/ }).catch(() => [])).filter((l) => CONFLICT_MARKER.test(l.text));
    if (markers.length) problems.push(`the work leaves merge conflict markers in ${[...new Set(markers.map((m) => m.file))].slice(0, 5).map((f) => `${f}:${markers.find((m) => m.file === f).line}`).join(", ")}: resolve them, keeping what each side needs`);
  }
  // 4d. No credential written into the code: a token in a well-known format, or the value of a
  //     secret in cli-baton's own environment, which an agent can read and copy. Private keys are
  //     named in the summary instead (tests often need a throwaway one).
  if (st.base) {
    const found = await addedCredentials(o.cwd, st.catchUp?.tip ?? st.base, "HEAD", { signal: o.signal }).catch(() => ({ refuse: [] }));
    if (found.refuse.length) { st.credentialSeen = true; problems.push(`${CREDENTIAL}: ${describeCredentials(found.refuse)}. Take it out of the code and read it from the environment or from a file that isn't committed`); }
  }
  // 4e. No build or tool output committed (dependencies, caches, coverage, compiled files) where
  //     the project tracked none: the tests pass either way, and nobody wants it merged.
  if (st.base) {
    const out = await committedOutput(o.cwd, st.catchUp?.tip ?? st.base, "HEAD", { signal: o.signal }).catch(() => []);
    if (out.length) problems.push(`the work commits build or tool output, not source: ${describeOutput(out)}. Take it out of the branch (\`git rm -r --cached <path>\`) and add it to .gitignore so it stays out`);
  }
  // 4f. No statement that stops the program in a debugger (`debugger;`, `breakpoint()`,
  //     `binding.pry`, `runtime.Breakpoint()`): the tests pass when none of them reaches it, and
  //     the program halts or waits on its terminal wherever it does.
  if (st.base) {
    const stops = await addedDebugStops(o.cwd, st.catchUp?.tip ?? st.base, "HEAD", { signal: o.signal }).catch(() => []);
    if (stops.length) problems.push(`${DEBUG_STOP}: ${describeDebugStops(stops)}. Take ${stops.length === 1 ? "it" : "them"} out`);
  }
  // 4g. No very large file committed (a heap snapshot, an archive, a dataset) where the project
  //     tracked none: every clone carries it from then on, and hosts refuse pushes past a limit.
  if (st.base) {
    const big = await committedLargeFiles(o.cwd, st.catchUp?.tip ?? st.base, "HEAD", { signal: o.signal }).catch(() => []);
    if (big.length) problems.push(`the work commits ${big.length === 1 ? "a very large file" : "very large files"}, which every clone of the repository would carry from then on: ${describeLargeFiles(big)}. Take ${big.length === 1 ? "it" : "them"} out of the branch (\`git rm --cached <path>\`), and keep ${big.length === 1 ? "it" : "them"} outside the repository or in Git LFS`);
  }
  // 4h. No file whose line endings the work converted wholesale: every line shows as changed,
  //     so review can't see the real change, and a shell script with CRLF endings stops running.
  if (st.base) {
    const flips = await convertedLineEndings(o.cwd, st.catchUp?.tip ?? st.base, "HEAD", { signal: o.signal }).catch(() => []);
    if (flips.length) problems.push(`the work converts the line endings of ${describeLineEndings(flips)}, so every line shows as changed and the real change can't be reviewed. Put each file's original line endings back, and keep the change`);
  }
  // 4i. No file mode changed against what the file is: a file that isn't a script made
  //     executable (`chmod -R +x`), or a script that lost its executable bit (D-110).
  if (st.base) {
    const modes = await wrongModeChanges(o.cwd, st.catchUp?.tip ?? st.base, "HEAD", { signal: o.signal }).catch(() => []);
    if (modes.length) problems.push(`the work changes file modes against what the files are: ${describeModeChanges(modes)}. Put each file's mode back (\`chmod\` and \`git update-index --chmod\`), and keep the change`);
  }
  // 4j. No path from this machine written into the work (the worktree, your checkout, your home
  //     folder): it exists here, so everything passes, and nowhere else (D-111).
  if (st.base) {
    const local = await addedMachinePaths(o.cwd, st.catchUp?.tip ?? st.base, "HEAD", { signal: o.signal, checkout: o.repo }).catch(() => []);
    if (local.length) problems.push(`the work writes paths from this machine into the project: ${describeMachinePaths(local)}. The code would work here and nowhere else (another machine, CI, or once this folder is gone). Use a path relative to the file or the project instead (\`__dirname\`, \`import.meta.dirname\`, \`Path(__file__).parent\`, a path relative to the package in Go)`);
  }
  // 4k. No file an editor or a patch left behind (.orig, .rej, .bak, ~, swap files): a .rej even
  //     means part of a change never landed (D-115).
  if (st.base) {
    const left = await committedLeftovers(o.cwd, st.catchUp?.tip ?? st.base, "HEAD", { signal: o.signal }).catch(() => []);
    if (left.length) problems.push(`the work commits files an editor or a patch left behind, not part of the change: ${describeLeftovers(left)}. ${left.some((l) => l.path.endsWith(".rej")) ? "A .rej file holds a part of a patch that didn't apply: make that change in the file itself. " : ""}Then take ${left.length === 1 ? "it" : "them"} out of the branch (\`git rm --cached <path>\`) and delete ${left.length === 1 ? "it" : "them"}`);
  }
  // 5. With --clean-verify: the same in a fresh checkout of the commit, so nothing uncommitted or
  //    ignored on disk (a generated file, a local config) makes it pass.
  if (!problems.length && st.cleanVerify) {
    const c = await cleanCheckout(gw, st, o, info, sha);
    result.clean = c;
    if (!c.ok) problems.push(`in a fresh checkout of the commit, ${c.problem}. Something the tests need isn't committed (a generated or ignored file?)`);
    else notes.push("verified again in a fresh checkout");
  }
  if (st.protect?.length && !result.protectedChanged.length) notes.push("protected files untouched");
  result.ok = problems.length === 0;
  result.problems = problems;
  result.note = notes.join(", ");
  return result;
}

const CONFLICT_MARKER = /^(<{7}|>{7})( |$)/;
const DEBUG_STOP = "the work leaves a statement that stops the program in a debugger, which halts it or waits on its terminal wherever it runs";
const CREDENTIAL = "the work writes what looks like a credential into the code, where anyone who can read the repository can use it";
const LOOSENED = "the project's checks pass only because the work changed their configuration to let the code through. Fix the code, and leave the checks as they were";
const HIDDEN_FAILS = "the work doesn't do everything the goal asks yet: a hidden acceptance check fails";
const OLD_TESTS_FAIL = "tests or the output they expect (snapshots, golden files) were changed, and the original versions fail on the new code: the code was made to fit the tests, not the other way round";


/**
 * Runs the test command with the test files the work changed put back as they were at the start
 * (or at the last merge of the branch it goes into), then puts the work's versions back. Every
 * change is committed by now, so nothing of the agent's is lost. Returns null when the work
 * changed no test file that was already there.
 */
async function oldTestsStillPass(gw, st, o, info) {
  const ref = st.catchUp?.tip ?? st.base;
  if (!ref) return null;
  const d = await git(o.cwd, ["diff", "--name-only", "--diff-filter=M", ref, "HEAD"], o.signal);
  if (!d.ok) return null;
  // Test files, and the snapshots and golden files they compare against: regenerating those to
  // match broken output is the same as rewriting an assertion.
  const files = d.out.split(/\r?\n/).filter((f) => f && (TEST_FILE.test(f) || TEST_DATA.test(f)));
  if (!files.length) return null;
  info(`  checking that the original versions of ${files.length} changed test file${files.length > 1 ? "s" : ""} (or expected output) still pass`);
  const put = await git(o.cwd, ["checkout", ref, "--", ...files], o.signal);
  if (!put.ok) return null;
  try {
    const once = () => timedVerify(st, st.verify, o.cwd, vopts(st, o, gw)).catch((e) => ({ exitCode: null, summary: e.message }));
    const r = await rerunIfFlaky(st, await once(), once, info, { always: true, twice: true });
    const ok = passes(r);
    // What the work changed in them, old and new, for the user's question (D-355).
    // Deleted test files are listed too, though there is nothing of them to run.
    let changes = null;
    if (!ok) {
      const del = (await git(o.cwd, ["diff", "--name-only", "--diff-filter=D", ref, "HEAD"], o.signal)).out.split(/\r?\n/).filter((f) => f && (TEST_FILE.test(f) || TEST_DATA.test(f)));
      changes = expectationChanges((await git(o.cwd, ["diff", "-U0", "--no-color", ref, "HEAD", "--", ...files, ...del], o.signal)).out);
      const all = [...files, ...del];
      changes.command = `git diff ${String(ref).slice(0, 12)} HEAD -- ${all.length <= 8 ? all.join(" ") : "."}`;
    }
    return { files, ok, failures: failNames(r), ...(ok ? {} : { failed: r?.failed ?? 0, changes }) };
  } finally {
    await git(o.cwd, ["checkout", "HEAD", "--", ...files], o.signal);
  }
}

/**
 * Whether one of the project's own commands failed the same way before any change: run once in a fresh
 * checkout of where the relay started. A failure that can't be compared (the setup failed, the command
 * didn't finish, another exit code, a test that fails only now) counts against the work, as before (D-263).
 */
export function failedBefore(gw, st, o, info) {
  // The code from before never changes, so each command's result there is kept with the relay: a later check,
  // or a resume, doesn't make another copy, set it up and run the command again (D-275).
  const seen = new Map(Object.entries(st.beforeRuns ?? {}).filter(([, r]) => r?.base === st.base));
  // `exact`: a command of the checker's own must also end its output the same way, so a script that
  // fails for one reason before and another now isn't taken for the same failure (D-273).
  return async (command, now, { exact = false } = {}) => {
    if (!st.base || !Number.isInteger(now?.exitCode)) return false;
    if (!seen.has(command)) {
      const t0 = Date.now();
      const r = await inCheckout(gw, st, o, st.base, async (dir, problem) => {
        // In your own checkout with no setup known, a fresh one may lack what the command needs.
        if (problem || !(st.setup || st.worktree || detectSetup(dir))) return null;
        info(`  \`${command}\` fails; running it on the code from before any change`);
        return runVerify(command, dir, { signal: o.signal, env: gw.env, timeoutMs: 120000 }).catch(() => null);
      });
      addTime(st, "before", Date.now() - t0);
      seen.set(command, r);
      if (r && !r.incomplete) st.beforeRuns = { ...st.beforeRuns, [command]: { base: st.base, exitCode: r.exitCode, failedNames: failNames(r).slice(0, 200), output: String(r.output ?? "").slice(-2000) } };
    }
    const was = seen.get(command);
    if (!was || was.incomplete || was.exitCode !== now.exitCode) return false;
    const names = new Set(failNames(was));
    if (!(now.failures ?? []).every((f) => names.has(f))) return false;
    return !exact || sameEnding(was.output, now.output);
  };
}

/** The relay's own run of the test command, its time added to where the relay's time went (D-275). */
async function timedVerify(st, command, cwd, opts) {
  const t0 = Date.now();
  try { return await runVerify(command, cwd, opts); } finally { addTime(st, "tests", Date.now() - t0); }
}

/** How long the test run after this turn took, from the session's record of it (0 when there was none). */
function turnTestsMs(gw, st, runId) {
  try { const t = gw.sessionStore.load(st.sessionId)?.workspace?.tests; return t?.runId === runId && Number.isFinite(t.durationMs) ? t.durationMs : 0; } catch { return 0; }
}

/** Whether two runs' output ends the same, with times, durations and other numbers set aside. */
export function sameEnding(a, b) {
  const last = (s) => String(s ?? "").split(/\r?\n/).map((l) => l.replace(/\\/g, "/").replace(/\d+(?:\.\d+)?/g, "#").trim()).filter(Boolean).slice(-5).join("\n");
  return last(a) === last(b);
}

/** Runs `fn(dir, problem)` in a fresh, detached worktree of `sha` with the setup done, then removes it. */
async function inCheckout(gw, st, o, sha, fn, info = () => {}) {
  const root = gw.workDir ?? join(o.repo, ".clibaton");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "clean-verify-"));
  const repo = st.repo ?? o.repo ?? o.cwd;
  try {
    const add = await git(repo, ["worktree", "add", "--detach", dir, sha], o.signal);
    if (!add.ok) return await fn(dir, `the fresh checkout could not be made (${add.err})`);
    info(`  verifying commit ${sha.slice(0, 8)} in a fresh checkout`);
    await fillSubmodules(dir, [st.worktree, repo], () => {}, o.signal); // the relay's own copy first: it can hold newer commits
    const setup = st.setup ?? (st.worktree ? null : detectSetup(dir));
    if (setup) {
      const s = await runVerify(setup, dir, { signal: o.signal, env: gw.env, timeoutMs: 20 * 60000 }).catch((e) => ({ exitCode: null, summary: e.message }));
      if (s.exitCode !== 0) return await fn(dir, `the setup \`${setup}\` failed (${s.summary ?? `exit ${s.exitCode}`})`);
    }
    return await fn(dir, null);
  } finally {
    unlinkOutsideLinks(dir); // never through a link (a setup's shared node_modules): see links.js
    await git(repo, ["worktree", "remove", "--force", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs setup, verify and the checks in a fresh, detached worktree of `sha`, then removes it. */
function cleanCheckout(gw, st, o, info, sha) {
  return inCheckout(gw, st, o, sha, async (dir, problem) => {
    if (problem) return { ok: false, problem };
    for (const c of [st.verify, ...(st.checks ?? []), ...(st.hiddenChecks ?? [])]) {
      const hidden = (st.hiddenChecks ?? []).includes(c) && c !== st.verify && !(st.checks ?? []).includes(c);
      const once = () => runVerify(c, dir, vopts(st, o, gw)).catch((e) => ({ exitCode: null, summary: e.message }));
      // The same code just passed in the worktree, so a test that fails here may be a flake.
      const r = c === st.verify ? await rerunIfFlaky(st, await once(), once, info, { always: true, twice: true }) : await once();
      if (c === st.verify ? !passesTask(st, r) : r.exitCode !== 0) return { ok: false, problem: hidden ? "a hidden acceptance check fails" : `\`${c}\` fails (${r.summary ?? `exit ${r.exitCode}`})` };
      // A test file that exists on disk but isn't committed (untracked, ignored) runs here only if committed.
      const base = st.baseline?.tests?.passed;
      if (c === st.verify && r.counted && Number.isInteger(base) && base > 0 && r.passed < base) return { ok: false, problem: `only ${r.passed} tests pass, but ${base} passed before any change: a test file isn't committed (untracked or ignored?). Commit it` };
    }
    return { ok: true };
  }, info);
}

/** A verify result as the relay keeps it. */
/**
 * Persistent intelligence from one finished turn: failures it fixed (and in which files), and a
 * commit the project's hooks rejected. Observed by cli-baton, never taken from the agent's words.
 */
async function learnFromTurn(lessons, st, o, tests, commit, agent) {
  try {
    if (!commit.ok && commit.error) lessons.pitfall("commit-rejected", String(commit.error).split(/\r?\n/).find((l) => l.trim()) ?? null);
    const prev = st.turns.at(-2);
    // A flaky test that passed again wasn't fixed by anyone.
    const fixed = fixedFailures(prev?.tests ?? st.baseline?.tests, tests).filter((f) => !(st.flaky ?? []).includes(f.name ?? f));
    if (!fixed.length || !commit.ok) return;
    const from = prev?.commit ?? st.base;
    const files = from ? (await git(o.cwd, ["diff", "--name-only", from, "HEAD"], o.signal)).out.split(/\r?\n/).filter(Boolean) : [];
    for (const f of fixed) lessons.fix({ symptom: `\`${f.name ?? f}\` failed${f.message ? `: ${f.message}` : ""}`, files, agent });
  } catch { /* learning never breaks a relay */ }
}

function summarize(t) {
  // Past 20 failures only their names are kept, so the tests that failed before any change (D-193) can still be told apart.
  const more = (t?.failures?.length ?? 0) > 20 ? { failedNames: failNames(t).slice(0, 200) } : {};
  // Its last lines (D-321): what a done message shows, redacted, for a project with no page to picture.
  const tail = typeof t?.output === "string" && t.output.trim() ? { tail: t.output.split(/\r?\n/).slice(-15).join("\n").slice(-1500) } : {};
  return t ? { command: t.command, exitCode: t.exitCode, ...(t.incomplete ? { incomplete: t.incomplete } : {}), ...(t.flaky ? { flaky: t.flaky } : {}), passed: t.passed, failed: t.failed, summary: t.summary, failures: (t.failures ?? []).slice(0, 20), ...more, ...tail } : null;
}
/** The verify command's exit code decides; a check that didn't finish never passes; older records without an exit code fall back to the counts. */
export function passes(t) {
  if (!t || t.incomplete) return false;
  return Number.isInteger(t.exitCode) ? t.exitCode === 0 : t.failed === 0 && t.passed > 0;
}

const failNames = (t) => (t?.failedNames ?? (t?.failures ?? []).map((f) => (typeof f === "string" ? f : f?.name))).filter(Boolean);

/**
 * Flaky tests. A failing run whose failures could be flakes is run again on the same code; a test
 * that failed and then passed with nothing changed is flaky. It's recorded in st.flaky and
 * reported, and a run that passes counts as passing, so a flake can't stop a finished task or
 * make it look stuck. A failure that repeats is real. Done still needs a full passing run.
 *
 * The baseline, when it fails, is run twice, so a flake there isn't taken for part of the task;
 * a turn that changed nothing is too, before it counts as no progress.
 * After that, not re-run (each re-run costs a whole test run): failures among the ones the task
 * started with (`always` aside), since those are the work itself; a run whose failures aren't all named;
 * and a check that didn't finish. One re-run, or two when every failure has already shown
 * itself flaky or with `twice` (code that has just passed: a failure there is more likely a flake
 * than a regression).
 */
export async function rerunIfFlaky(st, first, run, info = () => {}, { always = false, twice = false } = {}) {
  if (!first || passes(first) || first.incomplete) return first;
  const names = failNames(first);
  if (!names.length || (Number.isInteger(first.failed) && first.failed > names.length)) return first;
  const known = () => new Set(st.flaky ?? []);
  if (!always) {
    const base = st.baseline?.tests;
    const expected = new Set(failNames(base));
    const unnamedBase = Number.isInteger(base?.failed) && base.failed > expected.size;
    if (names.some((n) => !known().has(n) && (expected.has(n) || unnamedBase))) return first;
  }
  let cur = first;
  for (let i = 0; i < 2; i++) {
    if (i === 1 && !twice && !failNames(cur).every((n) => known().has(n))) break;
    const again = await run();
    if (!again || again.incomplete) break;
    const still = new Set(failNames(again));
    const flaked = passes(again) ? failNames(cur) : still.size ? failNames(cur).filter((n) => !still.has(n)) : [];
    if (flaked.length) {
      st.flaky = [...new Set([...(st.flaky ?? []), ...flaked])].slice(0, 50);
      info(`  ↻ ${flaked.slice(0, 3).map((n) => `\`${n}\``).join(", ")}${flaked.length > 3 ? ` and ${flaked.length - 3} more` : ""} failed, then passed when run again on the same code: flaky, not counted.`);
    }
    cur = flaked.length ? { ...again, flaky: flaked } : again;
    if (passes(again)) break;
  }
  return cur;
}

/**
 * What the agent is on during a turn (D-364): the file or command, the latest test count from a command's output,
 * and when anything last happened, from its own output. Written into the relay's record at most every few seconds,
 * so the page can say it without reading more; gone when the turn ends.
 */
const LIVE_EVERY_MS = 4000;
function liveNotes(gw, st, cwd, now = Date.now) {
  let timer = null, stopped = false;
  delete st.now; // notes from a turn before (a process that stopped) never carry over
  const flush = () => { timer = null; if (!stopped) writeRelay(gw, st); };
  const where = (f) => { const r = relative(resolve(cwd), resolve(cwd, f)); return r && !r.startsWith("..") && !isAbsolute(r) ? r.split(sep).join("/") : f.split(/[\\/]/).slice(-2).join("/"); };
  return {
    on(a) {
      if (stopped) return;
      const n = st.now ?? {};
      if (a.kind === "file") st.now = { ...n, at: now(), target: a.target ?? n.target ?? null, doing: a.doing, file: where(a.file), command: null };
      else if (a.kind === "command") st.now = { ...n, at: now(), target: a.target ?? n.target ?? null, doing: "running", command: gw.redact ? gw.redact(a.command) : a.command, file: null };
      else if (a.kind === "tests") { const t = testRunOf(a, st.verify); if (!t) return; st.now = { ...n, at: now(), tests: { ...t, at: now() } }; }
      else return;
      timer ??= setTimeout(flush, LIVE_EVERY_MS);
      timer.unref?.();
    },
    stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; delete st.now; }
  };
}

async function streamAgentTurn(gw, model, prompt, opts, out) {
  let result = null, last = "";
  try {
    for await (const ev of gw.stream(model, prompt, opts)) {
      if (ev.type === "text") { out.write(ev.delta); last = ev.delta || last; }
      else if (ev.type === "done" || ev.type === "result") result = ev.result;
    }
  } finally { if (result || (last && !last.endsWith("\n"))) out.write("\n"); } // also when it is cut off mid-sentence
  if (!result) throw new GatewayError("the agent turn ended without a result", { code: "EMPTY_OUTPUT" });
  return result;
}

/** Commits everything except cli-baton's own folder. Returns the commit and a hash of the tree. */
// Checkpoints use your own git identity; a repo with none gets a clearly automated one.
// New untracked folders that are build or dependency output, and very large new files, never go
// into a checkpoint, even when the project's .gitignore misses them (seen for real: a Rust repo
// whose .gitignore covered rust/target but not the target/ that `cargo test` at the root writes).
const BUILD_DIRS = new Set(["target", "node_modules", "dist", "build", "out", ".next", ".nuxt", ".turbo", ".cache", "coverage", ".venv", "venv", "env", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".gradle", "bin", "obj", ".parcel-cache", ".svelte-kit", ".test-tmp", ".nyc_output", "htmlcov", ".nox", ".hypothesis", ".eggs", "bower_components", ".angular"]);
const BIG_FILE = 25 * 1024 * 1024;
// A new log or output file at the top of the repository is a command's output, not the change
// (found for real: an agent redirected its test runs into test-results.log, 315 KB, and the relay's
// branch carried it). Only at the top: a fixture under test/ may well be a .log on purpose.
const SCRATCH_OUTPUT = /^[^/]+\.(?:log|out|tmp)$/i;
const warned = new Set();

// Files the worktree's setup command made (found for real: `npm install` in a project with no lockfile
// wrote package-lock.json, and the relay's pull request carried it as the agent's work). Kept in the
// worktree's own git folder, so they last across a resume and go with the worktree.
const SETUP_FILES = "cli-baton-setup-files.json";

async function setupFilesPath(cwd, signal) {
  const r = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-dir"], signal);
  return r.ok && r.out ? join(r.out, SETUP_FILES) : null;
}

/** Notes the untracked files the setup command left, with their content, so checkpoints leave them out. */
export async function recordSetupFiles(cwd, signal) {
  const r = await git(cwd, ["ls-files", "--others", "--exclude-standard", "--directory", "--no-empty-directory"], signal);
  const files = r.out.split(/\r?\n/).filter((e) => e && !e.endsWith("/"));
  const where = await setupFilesPath(cwd, signal);
  if (!where) return;
  const hashes = files.length ? (await git(cwd, ["hash-object", "--", ...files], signal)).out.split(/\r?\n/) : [];
  writeFileSync(where, JSON.stringify(Object.fromEntries(files.map((p, i) => [p, hashes[i] ?? null]).filter(([, h]) => h))));
}

/** The setup command's files that are still exactly as it left them: { path: true }. */
async function untouchedSetupFiles(cwd, candidates, signal) {
  if (!candidates.length) return {};
  const where = await setupFilesPath(cwd, signal);
  let made;
  try { made = JSON.parse(readFileSync(where, "utf8")); } catch { return {}; }
  const mine = candidates.filter((p) => made[p]);
  if (!mine.length) return {};
  const now = (await git(cwd, ["hash-object", "--", ...mine], signal)).out.split(/\r?\n/);
  return Object.fromEntries(mine.filter((p, i) => now[i] === made[p]).map((p) => [p, true]));
}

/** Pathspecs that leave build output, huge new files and the setup's own files out of `git add`. Cheap: git collapses untracked folders. */
export async function untrackedExclusions(cwd, info = () => {}, signal) {
  const r = await git(cwd, ["ls-files", "--others", "--exclude-standard", "--directory", "--no-empty-directory"], signal);
  const out = [];
  const entries = r.out.split(/\r?\n/).filter(Boolean);
  const fromSetup = await untouchedSetupFiles(cwd, entries.filter((e) => !e.endsWith("/")), signal);
  for (const entry of entries) {
    const path = entry.replace(/\/$/, "");
    const base = path.split("/").at(-1);
    let why = null;
    if (entry.endsWith("/") && BUILD_DIRS.has(base)) why = "build or dependency output";
    else if (fromSetup[path]) why = "made by the setup command, not the agent";
    else if (SCRATCH_OUTPUT.test(path)) why = "a command's output";
    else if (!entry.endsWith("/")) { try { if (statSync(join(cwd, path)).size > BIG_FILE) why = "over 25 MB"; } catch { /* gone */ } }
    if (!why) continue;
    out.push(`:(exclude)${path}`);
    if (!warned.has(`${cwd}|${path}`)) { warned.add(`${cwd}|${path}`); info(fromSetup[path] ? `  (left out of checkpoints: ${path} was made by the setup command, not the agent)` : why === "a command's output" ? `  (left out of checkpoints: ${path} looks like a command's output; commit it yourself if it belongs)` : `  (left out of checkpoints: ${path} is ${why}; add it to .gitignore)`); }
  }
  return out;
}

/**
 * Whether git's unfinished operation is the relay's own (D-274): the merge cli-baton started to bring in the
 * latest of the branch the work goes into, left for an agent to resolve, or one on the relay's branch that
 * an agent was in the middle of when the relay's process ended. Anything else is the user's.
 */
function relaysOwnOp(st, op) {
  if (!st) return false;
  if (op.kind === "merge" && st.catchUp?.pending && st.catchUp.tip && op.other === st.catchUp.tip) return true;
  return Boolean(st.inFlight && st.branch && op.branch === st.branch);
}

/**
 * A rebase, merge, cherry-pick, revert or `git am` the relay's agent left unfinished (D-274). Found in a
 * rehearsal: an agent stopped mid-rebase left git on a detached HEAD, the next checkpoints landed there,
 * and the relay ended stuck. Every file as the agent left it, committed or not, is saved in a commit under
 * refs/cli-baton/rescued/ first; then the operation is cancelled, which puts the branch back where it was
 * before it started. Nothing is cancelled when saving fails. The next agent is told where everything is.
 */
async function putAsideAgentsOp(o, st, info, signal, turn) {
  const op = await unfinishedOp(o.cwd, signal);
  if (!op || (op.kind === "merge" && st.catchUp?.pending && op.other === st.catchUp.tip)) return;
  const name = OP_NAMES[op.kind], files = op.conflicts?.length ? ` with conflicts in ${op.conflicts.slice(0, 5).join(", ")}` : "";
  const r = await rescueAndAbort(o.cwd, op, { exclude: (top) => untrackedExclusions(top, () => {}, signal), signal });
  if (!r.ok) { info(`  note: turn ${turn} left ${name} unfinished${files}, and cli-baton couldn't put it aside: ${r.error}`); return; }
  const short = r.rescued.slice(0, 8);
  (st.gitOps ??= []).push({ turn, kind: op.kind, conflicts: (op.conflicts ?? []).slice(0, 20), rescued: r.rescued, ref: r.ref, at: Date.now() });
  const back = r.restored?.length ? ` Your uncommitted edits made while it was stopped are back in the folder (${r.restored.slice(0, 5).join(", ")}${r.restored.length > 5 ? ", …" : ""}).` : "";
  const only = r.notRestored?.length ? ` These files are on the branch differently, so your version of them is only in that commit: ${r.notRestored.slice(0, 8).join(", ")}${r.notRestored.length > 8 ? ", …" : ""}.` : "";
  st.pendingGitOp = `Your last turn left ${name} unfinished${files}. cli-baton cancelled it, which put the branch back where it was before it started.${back} Nothing is lost: every file as you left it, committed or not, is in commit ${short} (\`git diff HEAD ${short}\` shows what differs, \`git checkout ${short} -- <file>\` takes a file back).${only} Don't start ${name} again unless the task needs it, and finish it in the same turn if you do.`;
  info(`  note: turn ${turn} left ${name} unfinished${files}; cli-baton saved every file as it was (commit ${short}) and cancelled it, so the branch is back where it was before`);
}

/**
 * Puts right what an agent can leave behind that would stop the relay or mislead it: a stale git
 * lock, a changed hooks path, another branch checked out; and notes edits in the user's own
 * checkout, which the relay can't tell from the user's (it never touches them).
 */
async function afterTurn(o, st, info, snap, signal) {
  const n = st.turns.length + 1;
  // A turn that ended has no git command running: a lock file left now is from a killed process
  // and would make every later commit fail.
  const lock = (await git(o.cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index.lock"], signal)).out;
  if (lock && existsSync(lock)) { rmSync(lock, { force: true }); info("  note: removed git's index.lock that the agent's turn left behind"); }
  if ("hooksPath" in st) {
    const now_ = (await git(o.cwd, ["config", "--get", "core.hooksPath"], signal)).out || null;
    if (now_ !== st.hooksPath) {
      await git(o.cwd, st.hooksPath ? ["config", "core.hooksPath", st.hooksPath] : ["config", "--unset", "core.hooksPath"], signal);
      info(`  note: the agent changed git's hooks path to ${now_ ?? "the default"}; it is back to ${st.hooksPath ?? "the default"}`);
    }
  }
  await putAsideAgentsOp(o, st, info, signal, n);
  await backOnBranch(o.cwd, st, info, signal);
  await sweepStrays(o, st, info, n);
  if (snap) {
    const after = await checkoutSnapshot(o, st, signal);
    const files = [...after.files].filter((f) => !snap.files.has(f) || after.hash !== snap.hash);
    if (after.hash !== snap.hash && files.length) {
      (st.outside ??= []).push({ turn: n, files: files.slice(0, 20) });
      info(`  note: files in your own checkout changed during turn ${n} (${files.slice(0, 5).join(", ")}${files.length > 5 ? ", …" : ""}). If you didn't change them, the agent wrote outside its worktree; the relay leaves them as they are.`);
    }
  }
}

/**
 * Stops the processes a turn left running: a dev server, a watcher, a backgrounded test run. They
 * keep writing to the work, hold ports and keep running after the relay ends, with no one to stop
 * them. With --keep-processes they are only reported. How each platform finds them: strays.js.
 */
// Said once: where processes can't be looked for, one an agent left would run on unnoticed.
function unchecked(strays, info) {
  if (strays.unchecked) return;
  strays.unchecked = true;
  info("  note: cli-baton couldn't look for processes the agents leave running on this computer, so any they leave keep running after their turn");
}

async function sweepStrays(o, st, info, n) {
  if (!o.strays) return;
  const found = findStrays(o.strays.marker, { exclude: [...o.strays.setup], platform: o.strays.platform });
  if (!found) unchecked(o.strays, info);
  if (!found?.length) return;
  const known = new Set((st.strays ?? []).filter((x) => !x.stopped).map((x) => x.pid));
  if (o.keepProcesses) {
    const fresh = found.filter((p) => !known.has(p.pid));
    if (!fresh.length) return;
    (st.strays ??= []).push(...fresh.map((p) => ({ ...p, turn: n, stopped: false })));
    info(`  note: ${fresh.length === 1 ? "a process" : `${fresh.length} processes`} left running after turn ${n}: ${describeStrays(fresh)}. --keep-processes leaves ${fresh.length === 1 ? "it" : "them"} running.`);
    return;
  }
  const done = await stopStrays(found);
  st.strays = [...(st.strays ?? []).filter((x) => !done.some((d) => d.pid === x.pid)), ...done.map((p) => ({ ...p, turn: n }))].slice(-50);
  const ok = done.filter((p) => p.stopped), bad = done.filter((p) => !p.stopped);
  if (ok.length) info(`  note: stopped ${ok.length === 1 ? "a process" : `${ok.length} processes`} left running after turn ${n}: ${describeStrays(ok)}`);
  if (bad.length) info(`  note: could not stop ${describeStrays(bad)}, left running after turn ${n}`);
}

/**
 * Merges the branch the work goes into (st.into) into the relay's branch when it has moved.
 * Returns null when there is nothing to bring in, { merged: true } after a clean merge commit, or
 * { conflicts } with the merge left in progress for the next agent to resolve.
 */
async function catchUp(st, o, info, now) {
  const tip = (await git(o.cwd, ["rev-parse", "--verify", "-q", `${st.into}^{commit}`], o.signal)).out;
  if (!tip) return null;
  if ((await git(o.cwd, ["merge-base", "--is-ancestor", tip, "HEAD"], o.signal)).ok) return null;
  const count = Number((await git(o.cwd, ["rev-list", "--count", `HEAD..${tip}`], o.signal)).out) || 0;
  const m = await git(o.cwd, ["-c", "user.name=cli-baton relay", "-c", "user.email=cli-baton-relay@users.noreply.github.com", "merge", "--no-edit", "--no-ff", "-m", `relay: merge the latest ${st.into} (${count} new commit${count === 1 ? "" : "s"})`, tip], o.signal);
  st.catchUp = { into: st.into, tip, commits: count, merges: (st.catchUp?.merges ?? 0) + 1, at: now(), pending: true, conflicts: [], ...(st.catchUp?.resolved ? { resolved: st.catchUp.resolved } : {}) };
  if (m.ok) {
    info(`  note: ${st.into} changed since the relay started (${count} new commit${count === 1 ? "" : "s"}); merged it in cleanly, checking again`);
    return { merged: true };
  }
  const unmerged = (await git(o.cwd, ["diff", "--name-only", "--diff-filter=U"], o.signal)).out.split(/\r?\n/).filter(Boolean);
  if (!unmerged.length) { await git(o.cwd, ["merge", "--abort"], o.signal); delete st.catchUp; info(`  note: could not merge the latest ${st.into}: ${firstLine(m.err || m.out)}`); return null; }
  st.catchUp.conflicts = unmerged.slice(0, 50);
  st.catchUp.resolved = [...new Set([...(st.catchUp.resolved ?? []), ...unmerged])].slice(0, 50);
  return { conflicts: st.catchUp.conflicts };
}

function catchUpProblem(st) {
  const c = st.catchUp;
  return `the branch this work goes into, \`${c.into}\`, changed while you worked (${c.commits} new commit${c.commits === 1 ? "" : "s"}), and merging it into this branch conflicts in ${c.conflicts.slice(0, 10).join(", ")}. The merge is in progress here: resolve the conflict markers in those files so that both the task's change and the changes from \`${c.into}\` are kept, and leave the rest to cli-baton (don't abort the merge or reset the branch)`;
}

/** The state of the user's own checkout (a worktree relay only): changed files and a hash of their content. */
async function checkoutSnapshot(o, st, signal) {
  if (!st.worktree || !st.repo) return null;
  const status = (await git(st.repo, ["status", "--porcelain", "-uall", "--", ".", ":(exclude).clibaton"], signal)).out;
  const diff = (await git(st.repo, ["diff", "HEAD"], signal)).out;
  const files = new Set(porcelainPaths(status));
  return { files, hash: hashOf(`${(await git(st.repo, ["rev-parse", "HEAD"], signal)).out}\n${status}\n${diff}`) };
}

/**
 * An agent may switch branches during its turn (`git checkout -b my-fix`, a detached HEAD) and
 * commit there. The relay's branch is what gets verified and handed back, so bring the agent's
 * work onto it: fast-forward when it builds on the branch, otherwise take the agent's files as they
 * are (committed or not) and let the checkpoint commit them. The agent's branch is left in place.
 */
async function backOnBranch(cwd, st, info, signal) {
  if (!st.branch) return;
  const cur = await git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], signal);
  if (cur.ok && cur.out === st.branch) return;
  const where = cur.ok ? `branch ${cur.out}` : "a detached HEAD";
  // Save whatever is uncommitted where the agent left it, so switching back loses nothing.
  await checkpoint(cwd, () => {}, "relay: the agent's uncommitted work, before returning to the relay's branch", signal);
  const theirs = (await git(cwd, ["rev-parse", "HEAD"], signal)).out;
  const sw = await git(cwd, ["switch", "-q", st.branch], signal);
  if (!sw.ok) { info(`  note: the agent left the work on ${where}, and switching back to ${st.branch} failed: ${firstLine(sw.err)}`); return; }
  const ff = await git(cwd, ["merge", "-q", "--ff-only", theirs], signal);
  if (!ff.ok) await git(cwd, ["restore", "--source", theirs, "--staged", "--worktree", "--", "."], signal);
  info(`  note: the agent moved to ${where}; its work is back on ${st.branch}${ff.ok ? "" : " (taken as it stood, since it didn't build on the branch)"}`);
}

/**
 * Commits the work. Returns { ok, sha, treeHash, error }: ok means nothing of the work is left
 * uncommitted (sha is null when there was nothing new to commit).
 */
async function checkpoint(cwd, info, message, signal) {
  // Excluding a folder the project's .gitignore already ignores makes `git add` exit 1 ("paths are
  // ignored"), though it staged everything: only exclude .clibaton when git would otherwise add it.
  const stateIgnored = (await git(cwd, ["check-ignore", "-q", ".clibaton"], signal)).ok;
  const paths = ["--", ".", ...(stateIgnored ? [] : [":(exclude).clibaton"]), ...(await untrackedExclusions(cwd, info, signal))];
  const add = await git(cwd, ["add", "-A", ...paths], signal);
  let error = null, sha = null;
  const staged = await git(cwd, ["diff", "--cached", "--quiet"], signal);
  const merging = (await git(cwd, ["rev-parse", "-q", "--verify", "MERGE_HEAD"], signal)).ok;
  let want = null;
  if (!staged.ok || merging) {
    want = (await git(cwd, ["write-tree"], signal)).out || null; // what git add staged, before any hook runs
    let c = await git(cwd, ["commit", "-q", "-m", message], signal);
    if (!c.ok && /tell me who you are|user\.email|user\.name/i.test(c.err)) c = await git(cwd, ["-c", "user.name=cli-baton relay", "-c", "user.email=cli-baton-relay@users.noreply.github.com", "commit", "-q", "-m", message], signal);
    if (c.ok) sha = (await git(cwd, ["rev-parse", "HEAD"], signal)).out;
    else error = `git commit failed: ${firstLine(c.err || c.out) || "no reason given"}`;
  }
  // Whatever git said, anything still changed here is not saved.
  const left = (await git(cwd, ["status", "--porcelain", ...paths], signal)).out;
  if (!error && left) error = `${add.ok ? "" : `git add failed: ${firstLine(add.err)}; `}changes remain uncommitted (${porcelainPaths(left).slice(0, 3).join(", ")})`;
  if (error) {
    info(`  (checkpoint not committed, changes stay staged: ${error.slice(0, 200)})`);
    return { ok: false, sha: null, error, treeHash: hashOf((await git(cwd, ["diff", "--cached"], signal)).out) };
  }
  const tree = (await git(cwd, ["rev-parse", "HEAD^{tree}"], signal)).out;
  return { ok: true, sha, treeHash: tree, ...(sha && want && want !== tree ? { hookChanged: true } : {}) };
}

/** Paths from `git status --porcelain` output; the output is trimmed, so the first line may have lost its leading space. */
/** A worktree relay stopped before any turn: its worktree and empty branch go (D-217). Returns a note. */
async function dropUnstarted(st, o) {
  if (!st.worktree || st.turns?.length || !o.repo) return "";
  unlinkOutsideLinks(st.worktree);
  if (!(await git(o.repo, ["worktree", "remove", "--force", st.worktree])).ok) return "";
  st.worktreeRemoved = true;
  if ((await git(o.repo, ["branch", "-D", st.branch])).ok) st.branchRemoved = true;
  return st.branchRemoved ? " Its worktree and branch were removed." : " Its worktree was removed.";
}

/** What a test run couldn't load ({ kind, names }), from its output, or null when nothing is missing. */
export function missingModules(output) {
  const t = String(output ?? "");
  const py = [...t.matchAll(/No module named '([\w.]+)'/g)].map((m) => m[1].split(".")[0]);
  if (py.length || /errors? during collection/.test(t) && /ModuleNotFoundError|ImportError/.test(t)) return { kind: "Python package", names: [...new Set(py)] };
  const js = [...t.matchAll(/Cannot find (?:module|package) '([^']+)'/g)].map((m) => m[1]).filter((n) => !/^[.\/]|^[A-Za-z]:/.test(n));
  if (js.length) return { kind: "package", names: [...new Set(js)] };
  return null;
}

/** Paths from `git status --porcelain -z`: "XY path\0", with a rename's original path as the next entry. */
export function zPaths(out) {
  const parts = String(out ?? "").split("\0");
  const paths = [];
  for (let i = 0; i < parts.length; i++) {
    // The status is two characters, but the output may arrive trimmed, losing a leading space.
    const m = /^([ MADRCUT?!]{1,2}) (.+)$/s.exec(parts[i]);
    if (!m) continue;
    paths.push(m[2]);
    if (/[RC]/.test(m[1])) i++; // the original path of a rename or copy
  }
  return paths;
}
function porcelainPaths(out) { return String(out ?? "").split(/\r?\n/).filter(Boolean).map((l) => l.replace(/^\s*\S{1,2}\s+/, "")); }

function firstLine(s) { return String(s ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 300) ?? ""; }

function hashOf(s) { return createHash("sha256").update(s).digest("hex").slice(0, 16); }

/** One line on what the relay's agents may do without asking (D-184). */
export function permissionLine(gw, o = {}) {
  const mode = gw.permissionMode?.({ fullAccess: o.fullAccess, permissions: o.permissions }) ?? (gw.fullAccess?.({ fullAccess: o.fullAccess }) ? "full" : "safe");
  if (mode === "full") return "Agents run with full access (no permission prompts, any command, no sandbox); --permissions auto lets each CLI review risky commands instead.\n";
  if (mode === "safe") return "Agents run with safe permissions: edits, the project's tests and read-only git.\n";
  return "Agents run in auto mode: Claude Code and Codex approve routine commands themselves and refuse risky ones (not a sandbox); other agents get edits and the project's tests. --permissions full or safe changes it.\n";
}

/** "Codex 0.40.0 is too old for auto mode, so it runs with safe permissions…", or "" (D-188). */
async function autoFallbackLine(gw, o = {}) {
  try {
    if (!gw.permissionModes) return "";
    const { fallbackLine } = await import("./permissions.js");
    return fallbackLine(await gw.permissionModes({ fullAccess: o.fullAccess, permissions: o.permissions }));
  } catch { return ""; }
}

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
import { existsSync, readFileSync, writeFileSync, statSync, renameSync, copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { GatewayError } from "./errors.js";
import { runProcess } from "./process.js";
import { continuationTargets, resolveOn, pickUp } from "./continue.js";
import { ignoreStateDir } from "./interactive.js";
import { runVerify } from "./workspace.js";
import { takeRelayLock } from "./supervise.js";

const COOLING = new Set(["quota", "transient", "timeout"]);

export const RELAY_DEFAULTS = { maxTurns: 30, maxHours: 24, stallTurns: 3, resetMarginMs: 60000, failedRounds: 3, reviewRounds: 2, maxCrashes: 3, cycleTurns: 2, maxCost: null, maxTokens: null };
const REVIEW_DIFF_CHARS = 80000;
export const REVIEW_SCHEMA = { type: "object", required: ["approve", "issues"], properties: { approve: { type: "boolean" }, issues: { type: "array", maxItems: 10, items: { type: "string" } } } };

function statePath(gw) { return join(gw.stateDir, "relay.json"); }
/** True while the relay recorded in this state is running in a live process. */
export function relayActive(st) {
  if (st?.status !== "running" || !st.pid) return false;
  try { process.kill(st.pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

export function readRelay(gw) {
  if (!gw.stateDir) return null;
  // relay.json is replaced atomically, so it is whole or missing; the backup covers a file that a
  // crash, a full disk or another program left unreadable.
  for (const f of [statePath(gw), `${statePath(gw)}.bak`]) {
    if (!existsSync(f)) continue;
    try { return JSON.parse(readFileSync(f, "utf8")); } catch { /* try the backup */ }
  }
  return null;
}
/** Writes the relay's state so that a crash at any moment leaves the old or the new state, never half of one. */
export function writeRelay(gw, st) {
  if (!gw.stateDir) return;
  ignoreStateDir(gw);
  const f = statePath(gw), tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(st, null, 2));
  try { if (existsSync(f)) copyFileSync(f, `${f}.bak`); } catch { /* the backup is best effort */ }
  try { renameSync(tmp, f); } catch (e) {
    // Windows refuses to replace a file another process has open for a moment: retry once, then write in place.
    try { renameSync(tmp, f); } catch { writeFileSync(f, JSON.stringify(st, null, 2)); rmSync(tmp, { force: true }); if (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES") throw e; }
  }
}

async function git(cwd, args, signal) {
  const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 60000, signal });
  return { ok: r.code === 0, out: `${r.stdout}`.trim(), err: `${r.stderr}`.trim() };
}

/** The prompt for a turn: the goal first, then short "continue" prompts that carry the test state. */
export function turnPrompt(st, tests) {
  if (!st.turns.length && st.pickedUp) {
    return `Continue the task where we left off. Check the current state of the repo first. When the task is complete, \`${st.verify}\` must pass. cli-baton runs it after every turn and commits a checkpoint.`;
  }
  if (!st.turns.length) {
    return `${st.goal}\n\nWork in this repository until the task is complete. When you are done, \`${st.verify}\` must pass. cli-baton runs it after every turn and commits a checkpoint.`;
  }
  if (st.uncommitted) {
    const now = tests ? ` \`${st.verify}\`: ${tests.summary ?? `${tests.failed} failed`}.` : "";
    return `Continue the task. cli-baton could not commit a checkpoint of the work so far, so it isn't saved and the task can't count as done. git said: ${String(st.uncommitted.error ?? "the commit failed").slice(0, 1000)}\nFix what blocks the commit (for example a problem a commit hook reports) without bypassing the hook, and keep \`${st.verify}\` passing.${now}`;
  }
  if (st.pendingReview) {
    return `Continue the task. \`${st.verify}\` passes, but a reviewer (${st.pendingReview.by}) found these problems. Fix them, and keep \`${st.verify}\` passing:\n${st.pendingReview.issues.map((i) => `- ${i}`).join("\n")}`;
  }
  const failing = tests?.failures?.length ? ` Failing: ${tests.failures.slice(0, 8).map((f) => f.name ?? f).join("; ")}.` : "";
  return tests
    ? `Continue the task. \`${st.verify}\` does not pass yet (${tests.summary ?? `${tests.failed} failed`}).${failing}`
    : "Continue the task.";
}

/** Earliest time any agent-capable target becomes ready again, or null if none will by waiting. */
export function nextReset(gw) {
  const waits = gw.status().targets
    .filter((t) => t.capabilities?.agentMode && t.state !== "ready" && t.until && COOLING.has(t.cls))
    .map((t) => t.until);
  return waits.length ? Math.min(...waits) : null;
}

/**
 * @param {import("./gateway.js").Gateway} gw
 * @param {{cwd: string, goal?: string, verify?: string, resume?: boolean, on?: string[], maxTurns?: number, maxHours?: number,
 *   stallTurns?: number, out?: {write(s:string):void}, info?: (s:string)=>void, notify?: (n:{title:string,message:string})=>void,
 *   sleep?: (ms:number, signal?:AbortSignal)=>Promise<void>, now?: ()=>number, signal?: AbortSignal}} o
 * @returns {Promise<{status: "done"|"stuck"|"limit"|"unavailable", turns: number, branch: string, sessionId: string, tests?: object}>}
 */
export async function relay(gw, o) {
  // One relay per checkout at a time: two would commit over each other.
  const lock = takeRelayLock(gw.stateDir);
  if (!lock.ok) throw new GatewayError(`a relay is already running in this folder (pid ${lock.pid})`, { code: "INVALID_REQUEST", hint: "Wait for it to finish, or stop it with Ctrl-C in its terminal; `cli-baton relay --resume` carries on later." });
  try { return await runRelay(gw, o); } finally { lock.release(); }
}

async function runRelay(gw, o) {
  const info = o.info ?? ((s) => process.stderr.write(`${s}\n`));
  const out = o.out ?? process.stdout;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms, signal) => new Promise((res) => { const t = setTimeout(res, ms); signal?.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true }); }));
  const notify = o.notify ?? (() => {});
  const cfg = { ...RELAY_DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([k, v]) => k in RELAY_DEFAULTS && v != null)) };

  const top = await git(o.cwd, ["rev-parse", "--show-toplevel"], o.signal);
  if (!top.ok) throw new GatewayError(`${o.cwd} is not a git repository`, { code: "INVALID_REQUEST", hint: "relay works on a branch of its own and commits a checkpoint after every turn, so it needs git. Run `git init` and commit first." });

  const existing = readRelay(gw);
  let st = o.resume ? existing : null;
  if (o.resume && !st) throw new GatewayError("no relay to resume in this folder", { code: "INVALID_REQUEST", hint: 'Start one with `cli-baton relay "<goal>" --verify "npm test"`.' });
  if (st?.status === "done" && o.resume) { info(`The relay on ${st.branch} already finished: ${st.summary ?? "tests pass"}.`); return { status: "done", turns: st.turns.length, branch: st.branch, sessionId: st.sessionId }; }
  if (!st) {
    if (!o.goal && !o.pickup) throw new GatewayError('usage: cli-baton relay "<goal>" --verify "<test command>"   (or --pickup to finish your latest Claude Code, Codex or Antigravity session)', { code: "INVALID_REQUEST" });
    if (!o.verify) throw new GatewayError("relay needs --verify: the command that proves the task is done", { code: "INVALID_REQUEST", hint: 'For example --verify "npm test". The relay stops when it passes.' });
    // --pickup: finish the session an agent was working on (it usually just hit its limit). Its
    // uncommitted work is that session's, so it becomes the relay's first checkpoint.
    const picked = o.pickup ? await pickUp(gw, { cwd: o.cwd, from: o.from, file: o.file, env: o.env }) : null;
    if (picked) info(picked.message);
    // Build output the project's .gitignore misses (target/, node_modules/ …) isn't the user's work.
    const dirty = await git(o.cwd, ["status", "--porcelain", "--", ".", ":(exclude).clibaton", ...(await untrackedExclusions(o.cwd, info, o.signal))], o.signal);
    if (dirty.out && !picked && existing?.status === "running") throw new GatewayError("a relay in this folder was cut off before it finished, and left uncommitted work", { code: "INVALID_REQUEST", hint: `Run \`cli-baton relay --resume\`: it commits that work as a checkpoint on ${existing.branch} and carries on.` });
    if (dirty.out && !picked) throw new GatewayError("the working tree has uncommitted changes", { code: "INVALID_REQUEST", hint: "Commit or stash them first: the relay commits a checkpoint after every turn on a branch of its own, and must not sweep your own edits into it. (With --pickup, uncommitted work is taken to be the agent session's, and becomes the first checkpoint.)" });
    const stamp = new Date(now()).toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
    const branch = `baton/relay-${stamp}`;
    const base = (await git(o.cwd, ["rev-parse", "HEAD"], o.signal)).out || null;
    const sw = await git(o.cwd, ["switch", "-c", branch], o.signal);
    if (!sw.ok) throw new GatewayError(`could not create branch ${branch}: ${sw.err}`, { code: "INVALID_REQUEST" });
    if (picked && dirty.out) await checkpoint(o.cwd, info, `relay: work in progress from the ${picked.source.tool} session`, o.signal);
    st = { version: 1, pid: process.pid, goal: o.goal ?? null, verify: o.verify, branch, base, review: o.review ? { by: o.reviewBy ?? null } : null, reviews: [], sessionId: picked ? picked.id : `relay-${stamp}`, startedAt: now(), status: "running", turns: [],
      ...(picked ? { pickedUp: { tool: picked.source.tool, nativeId: String(picked.source.id) }, avoidFirst: picked.switchFrom } : {}) };
    writeRelay(gw, st);
    info(`Relay started on branch ${branch} (session ${st.sessionId}). Stop any time with Ctrl-C; \`cli-baton relay --resume\` carries on.`);
  } else {
    const cur = await git(o.cwd, ["branch", "--show-current"], o.signal);
    if (cur.out !== st.branch) {
      const sw = await git(o.cwd, ["switch", st.branch], o.signal);
      if (!sw.ok) throw new GatewayError(`could not switch back to ${st.branch}: ${sw.err}`, { code: "INVALID_REQUEST", hint: "Commit or stash your changes, then run `cli-baton relay --resume` again." });
    }
    const crashed = st.status === "running"; // still marked running, yet its process is gone: it crashed
    st.status = "running";
    st.pid = process.pid;
    if (!crashed) st.stallFrom = st.turns.length; // a resume after a stop usually follows a hint: judge progress from here
    if (st.uncommitted) st.uncommitted.failures = 0; // the user may have fixed what blocked the commit
    info(`Resuming the relay on ${st.branch} after ${st.turns.length} turn(s)${crashed ? ", after its process ended unexpectedly" : ""}.`);
    writeRelay(gw, st);
    await recoverInFlight(gw, st, o, info, now);
  }

  const deadline = st.startedAt + cfg.maxHours * 3600000;
  let lastTests = st.turns.at(-1)?.tests ?? null;
  let failedRounds = 0;
  const onTargets = o.on?.length ? o.on.flatMap((n) => resolveOn(gw, n)) : null;
  const finish = (status, summary, extra = {}) => {
    st.status = status; st.summary = summary; st.endedAt = now();
    writeRelay(gw, st);
    notify({ title: status === "done" ? "cli-baton relay: done" : "cli-baton relay stopped", message: summary });
    info(`\n${status === "done" ? "✓" : "■"} ${summary}`);
    return { status, turns: st.turns.length, branch: st.branch, sessionId: st.sessionId, tests: lastTests, ...extra };
  };
  const commitStuck = () => finish("stuck", `The checkpoint commit failed ${st.uncommitted.failures} times in a row (${String(st.uncommitted.error).slice(0, 300)}). The work is on ${st.branch} but not committed, so the task isn't done. Fix what blocks the commit (for example a commit hook), then run \`cli-baton relay --resume\`.`);
  // `verify` passed on a committed revision: done, or in team mode reviewed first. Returns the
  // relay's result, or null to keep going (the reviewer's issues go to the next turn).
  const onPass = async (implementer) => {
    const head = (await git(o.cwd, ["rev-parse", "--short", "HEAD"], o.signal)).out;
    const done = `Done in ${st.turns.length} turn(s) across ${new Set(st.turns.map((t) => t.target)).size} agent(s): \`${st.verify}\` passes${head ? ` on commit ${head}` : ""}.`;
    if (!st.review) return finish("done", `${done} Review and merge branch ${st.branch}.`);
    // Team mode: a different agent reviews the whole change before it counts as done.
    const v = await review(gw, st, o, info, implementer);
    if (!v) return finish("done", `${done} No other agent was ready to review it, so it is unreviewed. Review and merge branch ${st.branch}.`);
    st.reviews.push({ by: v.by, approve: v.approve, issues: v.issues, at: now() });
    writeRelay(gw, st);
    if (v.approve) return finish("done", `${done} Reviewed and approved by ${v.by}${v.issues.length ? ` (notes: ${v.issues.join("; ")})` : ""}. Merge branch ${st.branch}.`);
    if (st.reviews.length >= cfg.reviewRounds) return finish("done", `${done} After ${st.reviews.length} review round(s), ${v.by} still reports: ${v.issues.join("; ")}. Check these before merging ${st.branch}.`, { reviewOpen: v.issues });
    st.pendingReview = { by: v.by, issues: v.issues };
    writeRelay(gw, st);
    return null;
  };

  while (true) {
    if (o.signal?.aborted) { st.status = "paused"; writeRelay(gw, st); info("Relay paused. `cli-baton relay --resume` carries on."); return { status: "paused", turns: st.turns.length, branch: st.branch, sessionId: st.sessionId }; }
    if (st.turns.length >= cfg.maxTurns) return finish("limit", `Stopped after ${st.turns.length} turns (--max-turns ${cfg.maxTurns}) without \`${st.verify}\` passing. Work so far is on ${st.branch}.`);
    if (now() >= deadline) return finish("limit", `Stopped after ${cfg.maxHours} h (--max-hours) without \`${st.verify}\` passing. Work so far is on ${st.branch}.`);
    if ((st.crashes ?? 0) >= cfg.maxCrashes) return finish("stuck", `The relay's process ended unexpectedly ${st.crashes} times in a row during turn ${st.turns.length + 1}, so it stopped instead of trying again. The work from each try is committed on ${st.branch}. Check the relay's log for what ended it, then run \`cli-baton relay --resume\`.`);
    const over = overBudget(st, cfg);
    if (over) return finish("limit", `Stopped at the spending limit: ${over}, without \`${st.verify}\` passing. Work so far is on ${st.branch}; raise the limit and run \`cli-baton relay --resume\` to continue.`);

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
        if (passes(lastTests)) {
          // The passing check ran before the commit: run it again on the committed revision.
          let v;
          try { v = await runVerify(st.verify, o.cwd, { signal: o.signal, env: gw.env }); } catch (e) { if (o.signal?.aborted) continue; throw e; }
          lastTests = summarize(v);
          if (t) t.tests = lastTests;
          writeRelay(gw, st);
          info(`  ${passes(lastTests) ? "✓" : "✗"} ${st.verify} on the committed revision: ${lastTests.summary}`);
          if (passes(lastTests)) { const r = await onPass(t?.target); if (r) return r; }
        }
        continue;
      }
    }

    const last = st.turns.at(-1)?.target;
    let ready = onTargets ? onTargets.filter((t) => gw.status().targets.some((s) => s.target === t && s.state === "ready" && s.capabilities?.agentMode)) : continuationTargets(gw, null);
    // Picked up from a tool that just stopped: the first turn goes elsewhere when it can.
    if (!st.turns.length && st.avoidFirst) { const other = ready.filter((t) => gw.config.targets[t]?.adapter !== st.avoidFirst); if (other.length) ready = other; }
    const ordered = last && ready.includes(last) ? [last, ...ready.filter((t) => t !== last)] : ready;

    if (!ordered.length) {
      const at = nextReset(gw);
      if (!at) return finish("unavailable", "No agent can continue: none is ready and none is waiting for a reset (sign-in or install problems). `cli-baton doctor` shows why.");
      if (at >= deadline) return finish("limit", `Every agent is at its limit until ${new Date(at).toLocaleString()}, past the --max-hours deadline. Work so far is on ${st.branch}; \`cli-baton relay --resume\` continues later.`);
      const wait = Math.max(0, at - now()) + cfg.resetMarginMs;
      info(`Every agent is at its usage limit. Waiting until ${new Date(now() + wait).toLocaleString()} (the earliest reset), then continuing.`);
      notify({ title: "cli-baton relay: waiting for a reset", message: `Every agent is at its limit. Continuing at ${new Date(now() + wait).toLocaleTimeString()}.` });
      st.waitingUntil = now() + wait; writeRelay(gw, st);
      await sleep(wait, o.signal);
      delete st.waitingUntil;
      continue;
    }

    const prompt = turnPrompt(st, lastTests);
    // Each turn's verify run gets an id of its own, so its result can't be confused with an earlier one.
    const runId = `${st.sessionId}#${st.turns.length + 1}@${now()}-${Math.random().toString(36).slice(2, 8)}`;
    let result = null, failure = null;
    for (const target of ordered) {
      info(`\n── turn ${st.turns.length + 1} on ${target}${last && target !== last ? ` (handoff from ${last})` : ""}`);
      // Written before the agent may edit anything: if this process dies mid-turn, the next start
      // knows a turn was in flight, on which agent, and commits what it left (recoverInFlight).
      st.inFlight = { n: st.turns.length + 1, target, pid: process.pid, startedAt: now() };
      writeRelay(gw, st);
      try {
        result = await streamAgentTurn(gw, `@${target}`, prompt, { sessionId: st.sessionId, mode: "agent", allowEdits: true, cwd: o.cwd, verify: st.verify, verifyRunId: runId, signal: o.signal }, out);
        break;
      } catch (e) {
        failure = e;
        // A turn cut off by a limit, a timeout or Ctrl-C may have left real edits: commit them before
        // anyone else works, so the next agent starts from a saved state, "work so far is on the
        // branch" is true, and a crash while waiting for a reset loses nothing.
        const partial = await checkpoint(o.cwd, info, `relay: partial work from interrupted turn ${st.turns.length + 1} (${target})`); // even after Ctrl-C
        if (partial.sha) { (st.partials ??= []).push({ at: now(), target, commit: partial.sha }); info(`  partial work from ${target} saved · checkpoint ${partial.sha.slice(0, 8)}`); }
        if (partial.ok) delete st.inFlight; // otherwise the next start retries the commit
        writeRelay(gw, st);
        if (o.signal?.aborted) break;
        const a = e.attempts?.find((x) => x.outcome === "error") ?? e.attempts?.[0];
        info(`  ${target} stopped: ${a?.code ?? e.code}${a?.reason ? `: ${a.reason}` : ""}`);
      }
    }
    if (!result) {
      if (o.signal?.aborted) continue;
      // Every candidate failed this round. Agents at a limit are waited out at the top of the loop.
      // Other failures (sign-in, bad output) don't fix themselves: retry a few rounds, then stop.
      const stillReady = ordered.filter((t) => gw.status().targets.some((s) => s.target === t && s.state === "ready"));
      if (!stillReady.length) continue; // every one of them just hit a limit: wait for the reset
      if (++failedRounds < cfg.failedRounds) continue;
      return finish("unavailable", `No agent could take turn ${st.turns.length + 1}: ${failure?.code ?? "error"}. Work so far is on ${st.branch}.`);
    }

    failedRounds = 0;
    const session = gw.sessionStore.load(st.sessionId);
    const ws = session.workspace?.tests ?? null;
    // Only this turn's own result counts. The workspace state is merged across turns, so when the
    // check didn't run or record this time, an earlier passing result would still be there and
    // would pass a regression (reproduced: verify output over its limit reused the last pass).
    lastTests = summarize(ws && ws.runId === runId ? ws : null) ?? { command: st.verify, exitCode: null, incomplete: "NO_RESULT", passed: 0, failed: 0, summary: "no result for this turn", failures: [] };
    const passed = passes(lastTests);
    const commit = await checkpoint(o.cwd, info, `relay turn ${st.turns.length + 1} (${result.target}): ${passed ? "tests pass" : lastTests.summary ?? `${lastTests.failed} failing`}`, o.signal);
    addSpend(st, result);
    delete st.inFlight;
    st.crashes = 0;
    st.turns.push({ n: st.turns.length + 1, target: result.target, handoffFrom: result.handoff?.from ?? null, at: now(), tests: lastTests, commit: commit.sha, diffHash: commit.treeHash, ...(result.usage ? { usage: { input: result.usage.input ?? 0, output: result.usage.output ?? 0, usd: result.cost?.usd ?? 0 } } : {}), ...(commit.ok ? {} : { uncommitted: true }) });
    if (commit.ok) delete st.uncommitted;
    else st.uncommitted = { error: commit.error, failures: (st.uncommitted?.failures ?? 0) + 1 };
    writeRelay(gw, st);
    info(`  ${passed ? "✓" : "✗"} ${st.verify}: ${lastTests.summary}${commit.sha ? ` · checkpoint ${commit.sha.slice(0, 8)}` : ""}`);

    // Done means a committed, verified revision: work that isn't committed isn't saved, whatever the tests say.
    if (!commit.ok) {
      info(`  ✗ the checkpoint commit failed, so this turn's work isn't saved yet; the relay isn't done until it is.`);
      if (st.uncommitted.failures >= cfg.stallTurns) return commitStuck();
      continue;
    }
    delete st.pendingReview;
    if (passed) {
      const r = await onPass(result.target);
      if (r) return r;
      continue;
    }

    // Stalled: the same failing count and the same tree for stallTurns turns in a row.
    const recent = st.turns.slice(st.stallFrom ?? 0).slice(-cfg.stallTurns);
    if (recent.length === cfg.stallTurns && recent.every((t) => t.diffHash === recent[0].diffHash && t.tests?.failed === recent[0].tests?.failed)) {
      return finish("stuck", `No progress in ${cfg.stallTurns} turns (same code, same ${recent[0].tests?.failed ?? "?"} failing). Work so far is on ${st.branch}; give the next agent a hint with \`cli-baton run --session ${st.sessionId} --agent --allow-edits "<hint>"\`, then \`cli-baton relay --resume\`.`);
    }
    const cycle = findCycle(st.turns.slice(st.stallFrom ?? 0), cfg.cycleTurns);
    if (cycle) return finish("stuck", `The agents are going in circles: the code went back to exactly what it was after turn ${cycle.firstTurn} ${cycle.count} times, with no fewer failing tests. Work so far is on ${st.branch}; give the next agent a hint with \`cli-baton run --session ${st.sessionId} --agent --allow-edits "<hint>"\`, then \`cli-baton relay --resume\`.`);
  }
}

/**
 * After a crash: the process that ran the turn recorded in st.inFlight is gone, and the agent may
 * have edited files before it died. Those edits are the agent's work, so they become a checkpoint
 * before anyone works on top of them, and the crash is counted so a turn that kills the relay every
 * time stops it instead of looping (maxCrashes).
 */
export async function recoverInFlight(gw, st, o, info, now = Date.now) {
  if (!st.inFlight) return null;
  const f = st.inFlight;
  if (f.pid && f.pid !== process.pid) { try { process.kill(f.pid, 0); return null; } catch (e) { if (e.code === "EPERM") return null; } }
  const c = await checkpoint(o.cwd, info, `relay: recovered work from turn ${f.n} (${f.target}), cut off when the relay's process ended`, o.signal);
  st.crashes = (st.crashes ?? 0) + 1;
  (st.recoveries ??= []).push({ at: now(), turn: f.n, target: f.target, commit: c.sha ?? null, ok: c.ok });
  if (c.ok) delete st.inFlight;
  else st.uncommitted = { error: c.error, failures: (st.uncommitted?.failures ?? 0) + 1 };
  writeRelay(gw, st);
  info(c.sha ? `  recovered the unfinished edits of turn ${f.n} (${f.target}) · checkpoint ${c.sha.slice(0, 8)}` : c.ok ? `  turn ${f.n} (${f.target}) was cut off before it changed anything` : `  turn ${f.n} (${f.target}) left edits that could not be committed yet: ${String(c.error).slice(0, 200)}`);
  return c;
}

/** Adds a run's reported usage to the relay's running total (kept in the state, so it survives restarts). */
function addSpend(st, r) {
  const s = (st.spent ??= { input: 0, output: 0, usd: 0 });
  s.input += Number(r?.usage?.input) || 0;
  s.output += Number(r?.usage?.output) || 0;
  s.usd += Number(r?.cost?.usd) || 0;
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

/** A verify result as the relay keeps it. */
function summarize(t) {
  return t ? { command: t.command, exitCode: t.exitCode, ...(t.incomplete ? { incomplete: t.incomplete } : {}), passed: t.passed, failed: t.failed, summary: t.summary, failures: (t.failures ?? []).slice(0, 20) } : null;
}
/** The verify command's exit code decides; a check that didn't finish never passes; older records without an exit code fall back to the counts. */
export function passes(t) {
  if (!t || t.incomplete) return false;
  return Number.isInteger(t.exitCode) ? t.exitCode === 0 : t.failed === 0 && t.passed > 0;
}

async function streamAgentTurn(gw, model, prompt, opts, out) {
  let result = null;
  for await (const ev of gw.stream(model, prompt, opts)) {
    if (ev.type === "text") out.write(ev.delta);
    else if (ev.type === "done" || ev.type === "result") result = ev.result;
  }
  out.write("\n");
  if (!result) throw new GatewayError("the agent turn ended without a result", { code: "EMPTY_OUTPUT" });
  return result;
}

/** Commits everything except cli-baton's own folder. Returns the commit and a hash of the tree. */
// Checkpoints use your own git identity; a repo with none gets a clearly automated one.
// New untracked folders that are build or dependency output, and very large new files, never go
// into a checkpoint, even when the project's .gitignore misses them (seen for real: a Rust repo
// whose .gitignore covered rust/target but not the target/ that `cargo test` at the root writes).
const BUILD_DIRS = new Set(["target", "node_modules", "dist", "build", "out", ".next", ".nuxt", ".turbo", ".cache", "coverage", ".venv", "venv", "env", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".gradle", "bin", "obj", ".parcel-cache", ".svelte-kit", ".test-tmp"]);
const BIG_FILE = 25 * 1024 * 1024;
const warned = new Set();

/** Pathspecs that leave build output and huge new files out of `git add`. Cheap: git collapses untracked folders. */
export async function untrackedExclusions(cwd, info = () => {}, signal) {
  const r = await git(cwd, ["ls-files", "--others", "--exclude-standard", "--directory", "--no-empty-directory"], signal);
  const out = [];
  for (const entry of r.out.split(/\r?\n/).filter(Boolean)) {
    const path = entry.replace(/\/$/, "");
    const base = path.split("/").at(-1);
    let why = null;
    if (entry.endsWith("/") && BUILD_DIRS.has(base)) why = "build or dependency output";
    else if (!entry.endsWith("/")) { try { if (statSync(join(cwd, path)).size > BIG_FILE) why = "over 25 MB"; } catch { /* gone */ } }
    if (!why) continue;
    out.push(`:(exclude)${path}`);
    if (!warned.has(`${cwd}|${path}`)) { warned.add(`${cwd}|${path}`); info(`  (left out of checkpoints: ${path} is ${why}; add it to .gitignore)`); }
  }
  return out;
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
  if (!staged.ok) {
    let c = await git(cwd, ["commit", "-q", "-m", message], signal);
    if (!c.ok && /tell me who you are|user\.email|user\.name/i.test(c.err)) c = await git(cwd, ["-c", "user.name=cli-baton relay", "-c", "user.email=cli-baton-relay@users.noreply.github.com", "commit", "-q", "-m", message], signal);
    if (c.ok) sha = (await git(cwd, ["rev-parse", "HEAD"], signal)).out;
    else error = `git commit failed: ${firstLine(c.err || c.out) || "no reason given"}`;
  }
  // Whatever git said, anything still changed here is not saved.
  const left = (await git(cwd, ["status", "--porcelain", ...paths], signal)).out;
  if (!error && left) error = `${add.ok ? "" : `git add failed: ${firstLine(add.err)}; `}changes remain uncommitted (${left.split(/\r?\n/).slice(0, 3).map((l) => l.slice(3)).join(", ")})`;
  if (error) {
    info(`  (checkpoint not committed, changes stay staged: ${error.slice(0, 200)})`);
    return { ok: false, sha: null, error, treeHash: hashOf((await git(cwd, ["diff", "--cached"], signal)).out) };
  }
  const tree = (await git(cwd, ["rev-parse", "HEAD^{tree}"], signal)).out;
  return { ok: true, sha, treeHash: tree };
}

function firstLine(s) { return String(s ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 300) ?? ""; }

function hashOf(s) { return createHash("sha256").update(s).digest("hex").slice(0, 16); }

/**
 * Asks a different ready agent, in a fresh session and read-only, whether the change does what the
 * goal asks. Returns { by, approve, issues } or null when no other agent can review.
 */
async function review(gw, st, o, info, implementer) {
  const implAdapter = gw.config.targets[implementer]?.adapter;
  const ready = gw.status().targets.filter((t) => t.state === "ready");
  let pool = st.review.by ? resolveOn(gw, st.review.by).filter((id) => ready.some((t) => t.target === id)) : ready.map((t) => t.target).filter((id) => gw.config.targets[id]?.adapter !== implAdapter);
  // Prefer another vendor: a second opinion from the same model family adds less.
  const implProvider = gw.config.targets[implementer]?.provider;
  pool = [...pool.filter((id) => gw.config.targets[id]?.provider !== implProvider), ...pool.filter((id) => gw.config.targets[id]?.provider === implProvider)];
  if (!pool.length) return null;
  const range = st.base ? [`${st.base}..HEAD`] : ["HEAD~1..HEAD"];
  const diff = (await git(o.cwd, ["diff", ...range, "--", ".", ":(exclude).clibaton"], o.signal)).out;
  const stat = (await git(o.cwd, ["diff", "--stat", ...range, "--", ".", ":(exclude).clibaton"], o.signal)).out;
  const goal = st.goal ?? (await gw.sessions.handoff(st.sessionId).then((h) => h.text.slice(0, 6000), () => "(see the diff)"));
  const shown = diff.length > REVIEW_DIFF_CHARS ? `${diff.slice(0, REVIEW_DIFF_CHARS)}\n… (diff cut at ${REVIEW_DIFF_CHARS} characters; the stat above lists every file)` : diff;
  // Files the task names (TASK.md, a spec) that the diff doesn't show: the reviewer has no repo access.
  const named = [...new Set(String(goal).match(/[\w./-]+\.(?:md|txt|rst|json|ya?ml|toml)\b/g) ?? [])].filter((f) => !diff.includes(`b/${f}`)).slice(0, 5);
  let refs = "", budget = 20000;
  for (const f of named) {
    const body = (await git(o.cwd, ["show", `HEAD:${f}`], o.signal));
    if (!body.ok || !body.out || body.out.length > budget) continue;
    refs += `\n\n## ${f}\n${body.out}`;
    budget -= body.out.length;
  }
  const prompt = `Review this change before it is merged. Approve it unless it fails to do what the task asks, breaks something, or has a real bug. Don't flag style or preferences. List each problem as one concrete sentence a developer can act on.\n\n## Task\n${goal}\n\n## Tests\n\`${st.verify}\` passes.${refs}\n\n## Changed files\n${stat}\n\n## Diff\n${shown}`;
  for (const id of pool) {
    try {
      info(`\n── review by ${id}`);
      const r = await gw.run(`@${id}`, prompt, { schema: REVIEW_SCHEMA, signal: o.signal });
      addSpend(st, r);
      const issues = (r.data.issues ?? []).map((x) => String(x).trim()).filter(Boolean).slice(0, 10);
      // Approval wins: notes that came with it are kept, but they don't block the merge.
      const approve = r.data.approve === true;
      info(`  ${approve ? `✓ approved${issues.length ? ` (notes: ${issues.join("; ")})` : ""}` : `✗ ${issues.length} issue(s): ${issues.join("; ")}`}`);
      return { by: id, approve, issues: issues.length || approve ? issues : ["The reviewer did not approve but gave no reason."] };
    } catch (e) {
      info(`  ${id} could not review: ${e.attempts?.find((a) => a.outcome === "error")?.code ?? e.code}`);
    }
  }
  return null;
}

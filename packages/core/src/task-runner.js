import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createGateway } from "./gateway.js";
import { relay, readRelay, untrackedExclusions } from "./relay.js";
import { pickUp, resolveOn } from "./continue.js";
import { runProcess, trackChildren } from "./process.js";
import { runVerify } from "./workspace.js";
import { gitAt, digest } from "./tasks.js";

export async function checkout(j, signal) {
  if (!existsSync(join(j.workspace, ".git"))) {
    if (j.initialized) throw new Error("Worktree is missing. Restore it before resuming.");
    gitAt(j.source, "worktree", "add", "-b", j.branch, j.workspace, j.base);
  }
  const common = cwd => realpathSync(gitAt(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  if (common(j.workspace) !== common(j.source) || gitAt(j.workspace, "branch", "--show-current") !== j.branch)
    throw new Error("Unexpected worktree or branch. Preserving both checkouts.");
  gitAt(j.workspace, "merge-base", "--is-ancestor", j.base, "HEAD");
  if (!j.initialized && gitAt(j.workspace, "rev-parse", "HEAD") !== j.base) throw new Error("Unexpected starting revision.");
  if (j.pickup && !j.initialized) {
    // Build a tree of visible files with a private index. Never stash or stage in the source.
    const env = { ...process.env, GIT_INDEX_FILE: join(j.stateDir, "pickup.index") };
    const sourceGit = async args => {
      const r = await runProcess({ bin: "git", args, cwd: j.source, env, signal, timeoutMs: 60000 });
      if (r.code !== 0) throw new Error("Could not snapshot local changes.");
      return r.stdout.trim();
    };
    await sourceGit(["read-tree", j.base]);
    await sourceGit(["add", "-A", "--", ".", ":(exclude,glob)**/.clibaton/**", ":(exclude,glob)**/.env*", ":(exclude,glob)**/*.pem", ...(await untrackedExclusions(j.source))]);
    const tree = await sourceGit(["write-tree"]);
    if (gitAt(j.source, "rev-parse", "HEAD") !== j.base) throw new Error("The source revision moved before pickup.");
    gitAt(j.workspace, "read-tree", "-m", "-u", j.base, tree);
  }
}

export function mergeCheck(j, head) {
  const against = gitAt(j.source, "rev-parse", "--verify", "HEAD");
  gitAt(j.workspace, "merge-base", "--is-ancestor", j.base, head);
  try {
    gitAt(j.source, "merge-tree", "--write-tree", "--name-only", against, head);
    return { against, clean: true };
  } catch (e) {
    if (e.status !== 1) throw e;
    return { against, clean: false, conflicts: e.stdout.split(/\r?\n\r?\n/)[0].split(/\r?\n/).slice(1, 101) };
  }
}

const testFile = /(^|\/)(__tests__|tests?|specs?|features|\.github\/workflows)(\/|$)|(^|[./_-])(test|spec)([./_-]|$)|(\.snap|Test\.java)$|(^|\/)(jest|vitest|pytest|mocha|playwright)\.config\./i;
export function inspectDiff(j, head) {
  const diff = (...args) => gitAt(j.workspace, "diff", "--no-renames", ...args, j.base, head, "--");
  const files = diff("--name-only", "-z").split("\0").filter(Boolean);
  const issues = [];
  if (!files.length) issues.push("No change from the starting revision. Implement the requested behavior.");
  for (const path of files) {
    if (testFile.test(path)) {
      const patch = gitAt(j.workspace, "diff", "--no-renames", "-U0", j.base, head, "--", path);
      if (/^-(?!--)|^\+.*(?:\.skip\b|\.only\b|@Disabled|pytest\.mark\.(?:skip|xfail)|\b(?:xit|xdescribe|fit|fdescribe)\()|^deleted file|^Binary files/m.test(patch))
        issues.push(`Preserve the existing checks in ${path}. Add coverage separately without skips or deletions.`);
    }
    if (/(^|\/)package\.json$/.test(path)) {
      const scripts = rev => {
        try { return JSON.parse(gitAt(j.workspace, "show", `${rev}:${path}`)).scripts ?? {}; }
        catch { return {}; }
      };
      const after = scripts(head);
      if (Object.entries(scripts(j.base)).some(([k, v]) => /test|check|lint|verify|coverage|build/i.test(k) && after[k] !== v)) issues.push(`Restore the original validation scripts in ${path}.`);
    }
  }
  return { files, issues };
}

async function acceptance(j, signal) {
  if (digest(readFileSync(j.accept)) !== j.acceptHash) throw new Error("Acceptance script changed after enqueue.");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = await runProcess({ bin: process.execPath, args: [j.accept], cwd: j.workspace, env, signal, timeoutMs: 300000 });
  if (r.code !== 0 && r.code !== 1) throw new Error("Acceptance process did not finish normally.");
  return { code: r.code, reason: (r.stderr || r.stdout).trim().slice(0, 1200) };
}

export function reserveBudget(gw, j, patch, target) {
  const t = gw.config.targets[target], caps = gw.caps(t);
  if (t.allowApiKey) return false;
  if (["free", "subscription"].includes(caps.cost.billing)) return true;
  if (caps.agentMode || ![caps.cost.inputPerM, caps.cost.outputPerM, caps.contextWindow, caps.maxOutput].every(n => Number.isFinite(n) && n > 0)) return false;
  const reserve = gw.costEstimate(caps, caps.contextWindow, caps.maxOutput);
  if (j.reservedUsd + reserve > j.maxUsd) return false;
  // Charge the full request ceiling before dispatch, even if the worker dies mid-call.
  j.reservedUsd += reserve;
  patch({ reservedUsd: j.reservedUsd }, `Reserved $${reserve.toFixed(4)} for ${target}`);
  return true;
}

export async function runTask(j, { patch, signal, gateway = createGateway }) {
  if (j.deadline <= Date.now()) return { status: "limit" };
  if (j.config && digest(readFileSync(j.config)) !== j.configHash) throw new Error("Gateway configuration changed after enqueue.");
  if (existsSync(join(j.stateDir, "relay.json")) && !readRelay(j)) throw new Error("Unreadable relay record. Preserving workspace.");
  trackChildren(children => patch({ children }));
  const gw = await gateway({ cwd: j.workspace, stateDir: j.stateDir, config: j.config || {} });
  gw.settings.session.enrich = false;
  const info = message => patch({}, gw.redact(message));
  const update = (fields, note) => { Object.assign(j, fields); patch(fields, note); };
  try {
    const state = readRelay(j);
    if (j.pickup && !j.picked) {
      const { source, session, id, message, switchFrom } = await pickUp(gw, { cwd: j.source, from: j.from, file: j.file });
      const asks = session.turns.filter(t => t.role === "user").map(t => t.text).join("\n");
      update({ picked: { id, source: { tool: source.tool, id: source.id }, message, switchFrom }, imported: asks }, message);
    }
    await checkout(j, signal);
    if (!j.initialized) update({ initialized: true }, `Created ${j.branch} in ${j.workspace}`);
    if (!j.prepared) {
      if (j.prepare) {
        const prep = await runVerify(j.prepare, j.workspace, { signal });
        if (prep.exitCode !== 0) throw new Error(`Setup failed. ${prep.output.slice(-350)}`);
      }
      if (j.accept) {
        const before = await acceptance(j, signal);
        if (before.code !== 1) throw new Error("Acceptance already passes on the starting tree. Strengthen the check.");
        update({ baseline: before.code }, "Acceptance failed on the starting tree as expected");
      }
      update({ prepared: true }, "Ready to work");
    }
    const requirements = [j.imported, j.goal, ...j.corrections.map(c => `Correction: ${c}`)].filter(Boolean).join("\n");
    if (!requirements.trim()) throw new Error("No user requirements found.");
    const allowed = j.on?.flatMap(name => resolveOn(gw, name)) ?? gw.status().targets.filter(t => t.capabilities.agentMode).map(t => t.target);
    if (!allowed.length) throw new Error("No coding agent configured.");
    const reviewer = j.reviewBy ? resolveOn(gw, j.reviewBy) : allowed;
    const assess = async turn => {
      const report = inspectDiff(j, turn.head);
      if (turn.tests.failed > 0 || turn.tests.passed === 0) report.issues.push("Regression output reports failures or zero passing tests.");
      if (j.accept) {
        const check = await acceptance(j, signal);
        report.acceptance = { code: check.code, sha256: j.acceptHash };
        if (check.code) report.issues.push(gw.redact(`Acceptance failed. ${check.reason}`));
      }
      report.requirements = digest(requirements);
      info(`Independent checks on ${turn.head.slice(0, 10)} · ${report.issues.join(" ") || "passed"}`);
      return report;
    };
    const r = await relay(gw, {
      ...j, cwd: j.workspace, on: allowed, resume: !!state, recovered: !!state && !j.manual,
      startedAt: j.created, maxAttempts: j.maxTurns * 3, deferWait: true, signal, info, out: { write() {} },
      requirements, revision: digest(requirements), assess, reserve: target => reserveBudget(gw, j, patch, target),
      review: !!(j.review || !j.accept || j.corrections.length), reviewTargets: reviewer, freshReview: !j.review,
      instructions: [j.corrections.length && requirements, "Work only inside this isolated checkout. Keep existing tests intact. Do not push, switch branches or modify the source checkout. The scheduler commits and verifies your work."].filter(Boolean).join("\n")
    });
    const st = readRelay(j);
    const result = { status: r.status, summary: st.summary, wake: r.waitingUntil };
    if (r.status !== "done") return result;
    const last = st.turns.at(-1);
    if (last.assessment?.requirements !== digest(requirements) || last.assessment.issues.length || (j.accept && last.assessment.acceptance?.code !== 0))
      throw new Error("Missing independent evidence for this revision.");
    const merge = mergeCheck(j, last.head);
    if (!merge.clean) Object.assign(result, { status: "conflict", summary: "Merge conflict with source HEAD. Review the preserved branch." });
    return { ...result, head: last.head, merge };
  } catch (e) {
    return { status: signal.aborted ? "paused" : "blocked", summary: gw.redact(e.message).slice(0, 500) };
  } finally {
    await gw.close();
    trackChildren(null);
  }
}

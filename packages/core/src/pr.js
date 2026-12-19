// Wake up to a pull request (D-160). `relay --pr`: when a relay ends as done, its work becomes one
// squashed commit on a branch of its own (baton/pr-<relay-id>), pushed and opened as a DRAFT pull
// request with GitHub's own CLI (gh). The relay's branch is left exactly as it is. Without --pr
// nothing is pushed. Anything that stops it (no GitHub remote, gh missing or signed out, a failed
// push) is said plainly with what to run, and the relay still counts as done.
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess, findExecutable } from "./process.js";

async function run(bin, args, cwd, env) {
  try {
    const r = await runProcess({ bin, args, cwd, env, timeoutMs: 120000 });
    return { ok: r.code === 0, out: `${r.stdout}`.trim(), err: `${r.stderr}`.trim() };
  } catch (e) { return { ok: false, out: "", err: e.message, missing: e.code === "CLI_NOT_FOUND" }; }
}
const firstLine = (s) => String(s ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 300) ?? "";

/** The repository's GitHub remote: origin when it's on GitHub, else the first remote that is. Read from the config as written. */
export async function githubRemote(cwd, env) {
  const list = await run("git", ["config", "--get-regexp", "^remote\\..*\\.url$"], cwd, env);
  const remotes = list.out.split(/\r?\n/).filter(Boolean).map((l) => { const m = l.match(/^remote\.(.+)\.url\s+(.+)$/); return m ? { name: m[1], url: m[2].trim() } : null; }).filter(Boolean);
  const gh = (u) => /(^|[@/.])github\.com[:/]/i.test(u) || /^https?:\/\/[^/]*github[^/]*\//i.test(u);
  return remotes.find((r) => r.name === "origin" && gh(r.url)) ?? remotes.find((r) => gh(r.url)) ?? null;
}

/** Conventional commits, capitals and full stops, from the subjects of recent commits. */
export function commitStyle(subjects) {
  const s = subjects.filter(Boolean).slice(0, 30);
  const half = (n) => s.length > 0 && n * 2 >= s.length;
  const conventional = half(s.filter((x) => /^(feat|fix|chore|docs|refactor|test|tests|perf|build|ci|style|revert)(\([^)]+\))?!?: /.test(x)).length);
  const body = s.map((x) => x.replace(/^[a-z]+(\([^)]+\))?!?: /, ""));
  return { conventional, lower: half(body.filter((x) => /^[a-z]/.test(x)).length), period: half(body.filter((x) => /\.$/.test(x)).length) };
}

/** The squashed commit's message: a subject from the goal in the repository's style, then the goal and the done summary. */
export function prMessage({ goal, summary, kind, style }) {
  const g = String(goal ?? "").replace(/\s+/g, " ").trim();
  let subject = (g.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? g).replace(/[.!?]+$/, "") || "Work from a cli-baton relay";
  if (subject.length > 72) subject = `${subject.slice(0, 72).replace(/\s+\S*$/, "")}…`;
  const type = { fix: "fix", feature: "feat", refactor: "refactor", test: "test", docs: "docs" }[String(kind ?? "").split("/")[0]] ?? "chore";
  if (style?.lower) subject = subject[0].toLowerCase() + subject.slice(1);
  else subject = subject[0].toUpperCase() + subject.slice(1);
  if (style?.period && !/[.…]$/.test(subject)) subject += ".";
  if (style?.conventional) subject = `${type}: ${style.lower ? subject : subject[0].toLowerCase() + subject.slice(1)}`;
  const done = String(summary ?? "").split(/\n\s*\n/)[0].trim();
  const bodyParts = [g.length > subject.length ? wrap(g) : null, done ? wrap(done) : null].filter(Boolean);
  return { subject, message: `${subject}\n\n${bodyParts.join("\n\n")}`.trim() };
}

function wrap(text, width = 72) {
  const out = [];
  for (const para of String(text).split(/\n/)) {
    let line = "";
    for (const w of para.split(/\s+/).filter(Boolean)) { if (line && line.length + 1 + w.length > width) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w; }
    out.push(line);
  }
  return out.join("\n");
}

const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim().slice(0, 300);

/**
 * The pull request's body: the goal, what was asked with its evidence, the tests before and after,
 * the agents and turns, and the notes for review.
 */
export function prBody({ goal, requirements = [], testsBefore, testsAfter, turns = [], earlySwitches = 0, rollbacks = 0, review = [], relayId, branch }) {
  const lines = ["## Goal", "", String(goal ?? "(picked up from an agent session)").trim(), ""];
  lines.push("## What was asked, and the evidence", "");
  if (requirements.length) {
    lines.push("| Requirement | Holds | Evidence |", "| --- | --- | --- |");
    for (const r of requirements) lines.push(`| ${cell(`${r.id} ${r.text}`)} | ${r.met ? "yes" : "no"} | ${cell(r.evidence || "none recorded")} |`);
  } else lines.push("No separate list of requirements was checked: done rests on the tests and checks below.");
  lines.push("", "## Tests", "");
  const t = (x) => (x ? `${Number.isInteger(x.passed) ? x.passed : "?"} passing, ${Number.isInteger(x.failed) ? x.failed : "?"} failing` : "not run");
  lines.push(`${t(testsBefore)} before → ${t(testsAfter)} after${testsAfter?.command ? ` (\`${testsAfter.command}\`)` : ""}`, "");
  lines.push("## Agents and turns", "");
  const per = {};
  for (const x of turns) per[x.target] = (per[x.target] ?? 0) + 1;
  lines.push(`${turns.length} turn${turns.length === 1 ? "" : "s"}: ${Object.entries(per).map(([a, n]) => `${a} ${n}`).join(", ") || "none"}.${earlySwitches ? ` Switched early ${earlySwitches} time${earlySwitches === 1 ? "" : "s"} before a usage limit.` : ""}${rollbacks ? ` Rolled back ${rollbacks} time${rollbacks === 1 ? "" : "s"} when the same tests kept failing.` : ""}`, "");
  lines.push("## Notes for review", "");
  if (review.length) for (const r of review) lines.push(`- ${String(r).trim()}`);
  else lines.push("- Nothing in particular was flagged. Read the diff as you would any pull request.");
  lines.push("", `This is a draft opened by \`cli-baton relay --pr\`: one squashed commit of relay ${relayId}'s work. The relay's own commits are on \`${branch}\`.`);
  return lines.join("\n");
}

/**
 * Makes the squashed branch and opens the draft pull request.
 * @returns {Promise<{ url?: string, branch: string, pushed?: boolean, problem?: string }>}
 */
export async function openDraftPr({ repo, branch, into, base, relayId, goal, summary, kind, body, env = process.env }) {
  const prBranch = `baton/pr-${relayId}`;
  const then = (what) => `${what}git push -u origin ${prBranch} && gh pr create --draft --head ${prBranch}`;
  // 1. One squashed commit of the relay's work, on top of where it branched from what it goes into.
  const intoRef = into && (await run("git", ["rev-parse", "--verify", "--quiet", `${into}^{commit}`], repo, env)).ok ? into : null;
  const parent = intoRef ? (await run("git", ["merge-base", intoRef, branch], repo, env)).out : base;
  const tree = (await run("git", ["rev-parse", `${branch}^{tree}`], repo, env)).out;
  if (!parent || !tree) return { branch: prBranch, problem: `couldn't find the relay's branch ${branch} or where it started, so no pull request was made` };
  if ((await run("git", ["rev-parse", `${parent}^{tree}`], repo, env)).out === tree) return { branch: prBranch, problem: `the relay's work changes nothing compared with ${intoRef ?? "where it started"}, so there's nothing to open a pull request for` };
  const subjects = (await run("git", ["log", "-30", "--format=%s", parent], repo, env)).out.split(/\r?\n/);
  const { subject, message } = prMessage({ goal, summary, kind, style: commitStyle(subjects) });
  let c = await run("git", ["commit-tree", tree, "-p", parent, "-m", message], repo, env);
  if (!c.ok && /tell me who you are|user\.email|user\.name/i.test(c.err)) c = await run("git", ["-c", "user.name=cli-baton relay", "-c", "user.email=cli-baton-relay@users.noreply.github.com", "commit-tree", tree, "-p", parent, "-m", message], repo, env);
  if (!c.ok || !c.out) return { branch: prBranch, problem: `couldn't make the squashed commit: ${firstLine(c.err)}` };
  const b = await run("git", ["branch", "-f", prBranch, c.out], repo, env);
  if (!b.ok) return { branch: prBranch, problem: `couldn't create branch ${prBranch}: ${firstLine(b.err)}` };
  // 2. Where it goes, and the tool that opens it.
  const remote = await githubRemote(repo, env);
  if (!remote) return { branch: prBranch, problem: `this repository has no GitHub remote, so ${prBranch} wasn't pushed. Add one (git remote add origin https://github.com/<owner>/<repo>.git), then run: ${then("")}` };
  const ghPath = findExecutable("gh", env);
  if (!ghPath) return { branch: prBranch, problem: `GitHub's CLI (gh) isn't installed, so ${prBranch} wasn't pushed. Install it from https://cli.github.com, run gh auth login, then run: ${then("")}` };
  const auth = await run(ghPath, ["auth", "status"], repo, env);
  if (!auth.ok) return { branch: prBranch, problem: `gh isn't signed in${auth.missing ? " (it couldn't start)" : ""}, so ${prBranch} wasn't pushed. Run gh auth login, then: ${then("")}` };
  // 3. Push the squashed branch (never the relay's own), then open the draft.
  const push = await run("git", ["push", "-u", remote.name, `${prBranch}:refs/heads/${prBranch}`], repo, env);
  if (!push.ok) return { branch: prBranch, problem: `pushing ${prBranch} to ${remote.name} failed: ${firstLine(push.err) || "no reason given"}. Fix that, then run: git push -u ${remote.name} ${prBranch} && gh pr create --draft --head ${prBranch}` };
  const dir = mkdtempSync(join(tmpdir(), "baton-pr-"));
  const bodyFile = join(dir, "body.md");
  writeFileSync(bodyFile, body);
  const intoBranch = into && !/^[0-9a-f]{7,40}$/i.test(into) ? into : null;
  const pr = await run(ghPath, ["pr", "create", "--draft", "--head", prBranch, ...(intoBranch ? ["--base", intoBranch] : []), "--title", subject, "--body-file", bodyFile], repo, env);
  rmSync(dir, { recursive: true, force: true });
  if (!pr.ok) return { branch: prBranch, pushed: true, problem: `${prBranch} was pushed, but gh couldn't open the pull request: ${firstLine(pr.err) || "no reason given"}. Run: gh pr create --draft --head ${prBranch}` };
  const url = pr.out.split(/\r?\n/).map((l) => l.trim()).reverse().find((l) => /^https:\/\/\S+\/pull\/\d+/.test(l));
  return url ? { url, branch: prBranch, pushed: true } : { branch: prBranch, pushed: true, problem: `gh ran but didn't print the pull request's address; check with: gh pr view ${prBranch}` };
}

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

const TYPES = "feat|fix|chore|docs|refactor|test|tests|perf|build|ci|style|revert";
const CONVENTIONAL = new RegExp(`^(${TYPES})(\\(([^)]+)\\))?!?: `);
// "Area: summary": a short lower-case word or path before the colon that isn't a conventional type.
const AREA = /^([a-z0-9][\w./-]{0,24}): \S/;

/**
 * The repository's house style for a commit subject or PR title (D-214), from recent commit subjects
 * (and merged PR titles): Conventional Commits with or without scopes, "Area: summary", or plain
 * sentences; capitals and full stops; the usual length. A commitlint config means Conventional
 * Commits with a lower-case description, whatever the history says.
 */
export function commitStyle(subjects, { commitlint = false } = {}) {
  const s = subjects.map((x) => String(x ?? "").trim()).filter(Boolean).filter((x) => !/^Merge (branch|pull request|remote-tracking)/.test(x)).slice(0, 50);
  const half = (n) => s.length > 0 && n * 2 >= s.length;
  const conv = s.map((x) => x.match(CONVENTIONAL)).filter(Boolean);
  const conventional = commitlint || half(conv.length);
  const areas = conventional ? [] : s.map((x) => x.match(AREA)?.[1]).filter(Boolean);
  const kind = conventional ? "conventional" : half(areas.length) ? "area" : "plain";
  const body = s.map((x) => x.replace(CONVENTIONAL, "").replace(kind === "area" ? AREA : /^$/, (m) => m.slice(-1)).trimStart());
  const count = (list) => list.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map());
  const scopes = count(conv.map((m) => m[3]).filter(Boolean));
  const lengths = s.map((x) => x.length).sort((a, b) => a - b);
  // The usual length: three quarters of the subjects are this long or shorter (never under 50 or over 100).
  const usual = lengths.length ? lengths[Math.min(lengths.length - 1, Math.floor(lengths.length * 0.75))] : 72;
  return {
    conventional, kind,
    lower: commitlint || half(body.filter((x) => /^[a-z]/.test(x)).length),
    period: half(body.filter((x) => /\.$/.test(x)).length),
    // Scopes only when most conventional subjects have one.
    scoped: conventional && conv.filter((m) => m[3]).length * 2 > conv.length,
    scopes: [...scopes.keys()].sort((a, b) => scopes.get(b) - scopes.get(a)),
    areas: [...count(areas).keys()],
    maxLength: Math.max(50, Math.min(100, usual)),
    commitlint
  };
}

/** Whether the repository enforces Conventional Commits with commitlint (a config file, or a "commitlint" key in package.json). */
export function hasCommitlint(files = [], packageJson = null) {
  return files.some((f) => /^(\.commitlintrc(\.(json|ya?ml|js|cjs|mjs|ts))?|commitlint\.config\.(js|cjs|mjs|ts))$/.test(f)) || Boolean(packageJson?.commitlint);
}

const isDoc = (f) => /\.(md|mdx|rst|adoc)$/i.test(f) || /(^|\/)docs?\//i.test(f);
const isTest = (f) => /(^|\/)(tests?|__tests__|spec)\//i.test(f) || /[._-](test|spec)\.[a-z]+$/i.test(f);

/** The change's type: from the relay's kind of task, else the files it changed, else the goal's wording. */
export function changeType({ kind, files = [], goal = "" }) {
  const k = { fix: "fix", feature: "feat", refactor: "refactor", test: "test", docs: "docs" }[String(kind ?? "").split("/")[0]];
  if (k) return k;
  if (files.length && files.every(isDoc)) return "docs";
  if (files.length && files.every(isTest)) return "test";
  const g = String(goal).toLowerCase();
  if (/\b(fix|bug|broken|crash|regression|wrong|error)\b/.test(g)) return "fix";
  if (/\brefactor|clean ?up|rename|simplif/.test(g)) return "refactor";
  if (/\b(add|new|support|implement|introduce|allow|let)\b/.test(g)) return "feat";
  return "chore";
}

/** A scope or area for the change: one the history already uses that the changed files point to, else the files' shared folder. */
export function changeScope({ files = [], known = [], fallback = false }) {
  const parts = (f) => f.toLowerCase().replace(/\.[^./]+$/, "").split(/[\\/]/);
  for (const k of known) if (files.some((f) => parts(f).includes(k.toLowerCase()))) return k;
  if (!fallback || !files.length) return null;
  const dirs = files.map((f) => f.split(/[\\/]/).filter(Boolean));
  const shared = [];
  for (let i = 0; dirs.every((d) => d.length > i + 1 && d[i] === dirs[0][i]); i++) shared.push(dirs[0][i]);
  const generic = new Set(["src", "lib", "packages", "app", "apps", "pkg", "internal", "core"]);
  const name = [...shared].reverse().find((x) => !generic.has(x.toLowerCase()));
  return name ? name.toLowerCase() : files.length === 1 ? parts(files[0]).at(-1) : null;
}

/** The squashed commit's message (and the PR's title): a subject from the goal in the repository's style, then the goal and the done summary. */
export function prMessage({ goal, summary, kind, style, files = [] }) {
  const g = String(goal ?? "").replace(/\s+/g, " ").trim();
  let text = (g.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? g).replace(/[.!?]+$/, "") || "Work from a cli-baton relay";
  const lower = (x) => x[0].toLowerCase() + x.slice(1);
  const upper = (x) => x[0].toUpperCase() + x.slice(1);
  let prefix = "";
  if (style?.conventional) {
    const scope = style.scoped ? changeScope({ files, known: style.scopes ?? [], fallback: true }) : changeScope({ files, known: style.scopes ?? [] });
    prefix = `${changeType({ kind, files, goal: g })}${scope ? `(${scope})` : ""}: `;
    // After a conventional type the description is lower-case unless the history capitalises it.
    text = style.lower || style.commitlint ? lower(text) : upper(text);
  } else if (style?.kind === "area") {
    const area = changeScope({ files, known: style.areas ?? [], fallback: true });
    if (area) prefix = `${area}: `;
    text = style.lower ? lower(text) : upper(text);
  } else text = style?.lower ? lower(text) : upper(text);
  const max = (style?.maxLength ?? 72) - prefix.length;
  if (text.length > max) text = `${text.slice(0, max).replace(/\s+\S*$/, "")}…`;
  if (style?.period && !/[.…]$/.test(text)) text += ".";
  const subject = prefix + text;
  const done = String(summary ?? "").split(/\n\s*\n/)[0].trim();
  const bodyParts = [g.length > text.length ? wrap(g) : null, done ? wrap(done) : null].filter(Boolean);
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
 * The house style of the branch a pull request goes into: its last 50 commit subjects, the last
 * merged PR titles when gh is there and signed in, and whether commitlint is configured. No model call.
 */
export async function repoStyle({ repo, ref = "HEAD", env = process.env, gh = findExecutable("gh", env) }) {
  const subjects = (await run("git", ["log", "-50", "--format=%s", ref], repo, env)).out.split(/\r?\n/);
  let titles = [];
  if (gh) {
    const t = await run(gh, ["pr", "list", "--state", "merged", "--limit", "10", "--json", "title", "--jq", ".[].title"], repo, env);
    if (t.ok) titles = t.out.split(/\r?\n/).filter(Boolean);
  }
  const top = (await run("git", ["ls-tree", "--name-only", ref], repo, env)).out.split(/\r?\n/);
  let pkg = null;
  try { pkg = JSON.parse((await run("git", ["show", `${ref}:package.json`], repo, env)).out || "null"); } catch { pkg = null; }
  return commitStyle([...titles, ...subjects], { commitlint: hasCommitlint(top, pkg) });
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
  const style = await repoStyle({ repo, ref: intoRef ?? parent, env });
  const files = (await run("git", ["diff", "--name-only", parent, tree], repo, env)).out.split(/\r?\n/).filter(Boolean);
  const { subject, message } = prMessage({ goal, summary, kind, style, files });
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

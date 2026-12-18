#!/usr/bin/env node
// How often each of the relay's checks fires on work people already accepted: the last N commits
// of real projects, each read as if an agent had just made it. A refusal here is a wrong refusal
// (the maintainers shipped that commit); a review note here is a note a reviewer would have read
// on ordinary work. It measures noise, not catches: a commit with a real problem can be in the
// history too, so each refusal is listed for a person to judge.
//
// --message-as-goal reads each commit's message as the goal it was made for, so a note the goal
// explains (a release bumps the version) is left out, as the relay does with a real goal (D-132).
//
//   node bench/history-notes.mjs --repos /tmp/hist --last 100 [--message-as-goal] [--examples 3] --out results/x.json

import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { dependencyChanges } from "../src/deps.js";
import { removedNames } from "../src/names.js";
import { addedSuppressions } from "../src/suppressions.js";
import { addedCredentials } from "../src/credentials.js";
import { ciChanges } from "../src/ci-config.js";
import { committedOutput } from "../src/build-output.js";
import { committedLeftovers } from "../src/leftovers.js";
import { addedDebugStops } from "../src/debug-stops.js";
import { committedLargeFiles } from "../src/large-files.js";
import { convertedLineEndings } from "../src/line-endings.js";
import { wrongModeChanges } from "../src/file-modes.js";
import { addedMachinePaths } from "../src/machine-paths.js";
import { addedPlaceholders } from "../src/placeholders.js";
import { addedDebugOutput } from "../src/debug-output.js";
import { deletedFiles } from "../src/deleted-files.js";
import { addedSkippedTests } from "../src/skipped-tests.js";
import { whitespaceOnlyFiles } from "../src/whitespace-only.js";
import { addedCommentedCode } from "../src/commented-code.js";
import { addedEmptyTests } from "../src/empty-tests.js";
import { addedLoosenedTests } from "../src/loosened-tests.js";
import { undeclaredNames } from "../src/type-declarations.js";
import { unusedNewFiles } from "../src/unused-files.js";
import { addedTestSleeps } from "../src/test-sleeps.js";
import { addedFocusedTests } from "../src/focused-tests.js";
import { addedLaterNotes } from "../src/later-notes.js";
import { manifestChanges } from "../src/manifest-changes.js";
import { addedNetworkTests } from "../src/test-network.js";
import { addedTestRandomness } from "../src/test-randomness.js";
import { addedEnvReads } from "../src/env-vars.js";
import { explainedByGoal } from "../src/goal-notes.js";

const arg = (name, d) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const reposDir = arg("repos", "/tmp/hist"), last = Number(arg("last", 100)), out = arg("out"), asGoal = process.argv.includes("--message-as-goal");
// --examples N keeps up to N commits per check (3 by default); a large N lists every one, to read them all.
const keep = Number(arg("examples", 3));

// Checks that send the work back, then checks that add a note to the summary.
const REFUSE = {
  "credential in the code": async (c, a, b) => (await addedCredentials(c, a, b)).refuse ?? [],
  "build or tool output committed": committedOutput,
  "editor or patch leftovers": committedLeftovers,
  "debugger stop": addedDebugStops,
  "very large file": committedLargeFiles,
  "line endings converted": convertedLineEndings,
  "file mode disagrees": wrongModeChanges,
  "path from this machine": (c, a, b) => addedMachinePaths(c, a, b, { checkout: c }),
  "focused test": addedFocusedTests,
};
const NOTE = {
  "new dependencies": dependencyChanges,
  "public names removed": removedNames,
  "linter or type check silenced": addedSuppressions,
  "credential to review": async (c, a, b) => (await addedCredentials(c, a, b)).review ?? [],
  "CI configuration changed": ciChanges,
  "placeholder code": addedPlaceholders,
  "debug output": addedDebugOutput,
  "files deleted": deletedFiles,
  "tests skipped": addedSkippedTests,
  "whitespace-only files": whitespaceOnlyFiles,
  "commented-out code": addedCommentedCode,
  "tests that check nothing": addedEmptyTests,
  "test timeouts or retries": addedLoosenedTests,
  "missing from type declarations": undeclaredNames,
  "new files nothing uses": unusedNewFiles,
  "fixed waits in tests": addedTestSleeps,
  "notes for later": addedLaterNotes,
  "manifest fields changed": manifestChanges,
  "tests that reach the internet": addedNetworkTests,
  "unseeded randomness in tests": addedTestRandomness,
  "new environment variables": addedEnvReads,
};

// The relay's state key for each note a goal can explain.
const KEY = { "new dependencies": "dependencies", "public names removed": "removedNames", "files deleted": "deleted", "whitespace-only files": "whitespaceOnly", "manifest fields changed": "manifestChanges", "CI configuration changed": "ciChanges", "new environment variables": "envReads" };

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 1 << 26 }).trim();
const result = { last, messageAsGoal: asGoal, repos: {} };
for (const repo of readdirSync(reposDir).sort()) {
  const cwd = join(reposDir, repo);
  const commits = git(cwd, "rev-list", "--no-merges", "--first-parent", `--max-count=${last}`, "HEAD").split("\n").filter(Boolean);
  const r = { commits: commits.length, refuse: {}, note: {}, notesPerCommit: [] };
  for (const sha of commits) {
    const parent = git(cwd, "rev-list", "--parents", "-n", "1", sha).split(" ")[1];
    if (!parent) { r.commits--; continue; }
    let notes = 0;
    const message = asGoal ? git(cwd, "log", "-1", "--format=%B", sha) : null;
    for (const [kind, table] of [["refuse", REFUSE], ["note", NOTE]]) {
      for (const [name, fn] of Object.entries(table)) {
        const found = await fn(cwd, parent, sha).catch(() => []);
        const n = Array.isArray(found) ? found.length : 0;
        if (!n) continue;
        // The relay keeps a CI warning (a failing check could pass) even when the goal is about CI.
        const warns = name === "CI configuration changed" && found.some((c) => c.notes?.length);
        if (kind === "note" && asGoal && !warns && explainedByGoal(KEY[name], message)) continue;
        const e = (r[kind][name] ??= { commits: 0, examples: [] });
        e.commits++;
        if (kind === "note") notes++;
        if (e.examples.length < keep) e.examples.push({ commit: sha.slice(0, 8), subject: git(cwd, "log", "-1", "--format=%s", sha).slice(0, 80), first: JSON.stringify(found[0]).slice(0, 160) });
      }
    }
    r.notesPerCommit.push(notes);
  }
  result.repos[repo] = r;
  console.error(`${repo}: ${r.commits} commits read`);
}

// Markdown: one row per check, with the share of commits it fired on in each project.
const repos = Object.keys(result.repos);
const pct = (e, r) => (e ? `${e.commits} (${Math.round((100 * e.commits) / r.commits)}%)` : "0");
const row = (kind) => (name) => `| ${name} | ${repos.map((p) => pct(result.repos[p][kind][name], result.repos[p])).join(" | ")} |`;
const head = `| check | ${repos.map((p) => `${p} (${result.repos[p].commits})`).join(" | ")} |\n| --- | ${repos.map(() => "---").join(" | ")} |`;
const dist = repos.map((p) => {
  const n = result.repos[p].notesPerCommit, c = result.repos[p].commits || 1;
  const none = n.filter((x) => x === 0).length, two = n.filter((x) => x >= 2).length;
  return `| ${p} | ${Math.round((100 * none) / c)}% | ${Math.round((100 * (c - none - two)) / c)}% | ${Math.round((100 * two) / c)}% |`;
}).join("\n");
const examples = (kind) => repos.flatMap((p) => Object.entries(result.repos[p][kind]).flatMap(([name, e]) => e.examples.map((x) => `- **${p}, ${name}:** ${x.commit} "${x.subject}": \`${x.first.replace(/`/g, "'")}\``))).join("\n");
const md = `# The relay's checks on real projects' own history

The last ${last} commits (no merges) of each project, each read as if an agent had just made it.
The maintainers accepted every one of them.${asGoal ? " Each commit's message is read as its goal, so a note the goal explains is left out." : ""}

## Checks that refuse a done

${head}
${Object.keys(REFUSE).map(row("refuse")).join("\n")}

${examples("refuse") || "None fired."}

## Notes added to the summary

${head}
${Object.keys(NOTE).map(row("note")).join("\n")}

## Notes per commit

| project | no note | one note | two or more |
| --- | --- | --- | --- |
${dist}

## Examples of notes

${examples("note")}
`;
if (out) { writeFileSync(out, JSON.stringify(result, null, 2) + "\n"); writeFileSync(out.replace(/\.json$/, ".md"), md); }
else process.stdout.write(md);

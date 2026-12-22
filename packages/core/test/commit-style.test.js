// D-214: the squashed commit's subject and the PR title follow the repository's own style, read from
// the target branch's last 50 commit subjects (and merged PR titles when gh is there): Conventional
// Commits with or without scopes, "Area: summary", or plain sentences, and the usual length. A
// commitlint config means a lower-case description. Fixture repositories with real git; no model call
// is made (none exists in this code path) and gh is left out unless a test passes one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { repoStyle, commitStyle, prMessage, changeType, changeScope, hasCommitlint } from "../src/pr.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
/** A repository whose history is `subjects` (oldest first), with `files` in its first commit. */
function repo(subjects, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "style-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.invalid");
  for (const [f, c] of Object.entries({ "README.md": "x\n", ...files })) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), c); }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", subjects[0]);
  for (const s of subjects.slice(1)) git(dir, "commit", "-q", "--allow-empty", "-m", s);
  return dir;
}
const style = (dir) => repoStyle({ repo: dir, ref: "main", gh: null });

test("Conventional Commits with scopes: type and a scope from the history that the files point to", async () => {
  const dir = repo(["feat(relay): add --pickup", "fix(dashboard): show the reset", "feat(relay): resume after a reboot", "docs(readme): say where things live", "fix(relay): keep the lock"]);
  const s = await style(dir);
  assert.equal(s.kind, "conventional");
  assert.equal(s.scoped, true);
  assert.equal(prMessage({ goal: "Add a --json flag to the report. Test it.", style: s, files: ["packages/core/src/relay.js", "packages/core/test/relay.test.js"] }).subject, "feat(relay): add a --json flag to the report");
  assert.equal(prMessage({ goal: "Show the right reset time", kind: "fix/js", style: s, files: ["src/dashboard.js"] }).subject, "fix(dashboard): show the right reset time");
  // No known scope matches: the files' shared folder.
  assert.equal(prMessage({ goal: "Add retries", style: s, files: ["src/uploader/retry.js", "src/uploader/index.js"] }).subject, "feat(uploader): add retries");
});

test("Conventional Commits without scopes: just the type", async () => {
  const s = await style(repo(["feat: add --pickup", "fix: show the reset", "chore: bump deps", "docs: say where things live"]));
  assert.equal(s.scoped, false);
  assert.equal(prMessage({ goal: "Update the install guide", style: s, files: ["docs/INSTALL.md"] }).subject, "docs: update the install guide");
  assert.equal(prMessage({ goal: "Cover the parser's edge cases", style: s, files: ["test/parser.test.js"] }).subject, "test: cover the parser's edge cases");
  assert.equal(prMessage({ goal: "Fix the crash on empty input", style: s, files: ["src/parse.js"] }).subject, "fix: fix the crash on empty input");
});

test("\"Area: summary\": the area the history uses for those files, the history's capitalisation", async () => {
  const s = await style(repo(["relay: Resume after a reboot", "dashboard: Show the reset", "report: Count relays once", "dashboard: Pair a phone"]));
  assert.equal(s.kind, "area");
  assert.equal(prMessage({ goal: "show the queue", style: s, files: ["src/dashboard.js"] }).subject, "dashboard: Show the queue");
});

test("plain sentences: no prefix, the history's capitals and full stops, and its usual length", async () => {
  const s = await style(repo(["Add the uploader.", "Fix the reset time.", "Show the queue on the dashboard.", "Count relays once."]));
  assert.equal(s.kind, "plain");
  assert.equal(prMessage({ goal: "add retries to the uploader", style: s }).subject, "Add retries to the uploader.");
  const long = prMessage({ goal: "make the uploader retry every request that fails with a network error, with backoff, and say so in the log", style: s }).subject;
  assert.ok(long.length <= s.maxLength + 1, `${long.length} <= ${s.maxLength}`);
  assert.equal(s.maxLength, 50, "short subjects: the floor");
});

test("a commitlint config means a lower-case Conventional Commits description, whatever the history", async () => {
  const dir = repo(["Add the uploader", "Fix the reset time"], { "commitlint.config.js": "module.exports = { extends: ['@commitlint/config-conventional'] };\n" });
  const s = await style(dir);
  assert.equal(s.commitlint, true);
  assert.equal(s.conventional, true);
  assert.equal(prMessage({ goal: "Add Retries To The Uploader", style: s, files: ["src/up.js"] }).subject, "feat: add Retries To The Uploader");
  assert.equal(hasCommitlint([".commitlintrc.json"]), true);
  assert.equal(hasCommitlint(["package.json"], { commitlint: { extends: [] } }), true);
  assert.equal(hasCommitlint(["package.json"], { name: "x" }), false);
});

test("merged PR titles count with the commit subjects, and merge commits don't", () => {
  const s = commitStyle(["feat: a", "fix: b", "Merge pull request #3 from x/y", "Merge branch 'main' into x", "Update readme"]);
  assert.equal(s.conventional, true, "two of three real subjects");
  assert.equal(changeType({ files: [], goal: "Rename the option" }), "refactor");
  assert.equal(changeType({ files: [], goal: "Tidy" }), "chore");
  assert.equal(changeScope({ files: ["a/b.js"], known: [] }), null, "no scope unless the repo uses them");
});

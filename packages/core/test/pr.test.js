// Wake up to a pull request (D-160): `relay --pr` pushes one squashed commit on baton/pr-<id> and
// opens a draft with gh. A fake gh stands first on PATH (as isolation.test.js stands in for git),
// and the "GitHub" remote is rewritten to a local bare repository: nothing touches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { openDraftPr, prMessage, commitStyle, prBody, githubRemote } from "../src/pr.js";
import { findExecutable } from "../src/process.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const isWin = process.platform === "win32";
const URL_ = "https://github.com/acme/widget/pull/42";

/** A fake gh: `--version`, `auth status` (FAKE_GH_AUTH=no: signed out) and `pr create`, logged to FAKE_GH_LOG. */
function fakeGh() {
  const dir = mkdtempSync(join(tmpdir(), "fake-gh-"));
  const log = join(dir, "calls.jsonl");
  writeFileSync(join(dir, "gh.js"), `const fs = require("fs");
const a = process.argv.slice(2);
const body = a.includes("--body-file") ? fs.readFileSync(a[a.indexOf("--body-file") + 1], "utf8") : null;
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args: a, body, cwd: process.cwd() }) + "\\n");
if (a[0] === "--version") { console.log("gh version 2.99.0"); process.exit(0); }
if (a[0] === "auth") { if (process.env.FAKE_GH_AUTH === "no") { console.error("You are not logged into any GitHub hosts. To log in, run: gh auth login"); process.exit(1); } console.log("Logged in to github.com"); process.exit(0); }
if (a[0] === "pr" && a[1] === "create") { console.log("Creating draft pull request for baton/pr into main\\n\\n${URL_}"); process.exit(0); }
process.exit(2);
`);
  if (isWin) writeFileSync(join(dir, "gh.cmd"), '@"%~dp0\\gh.js" %*\r\n');
  else { writeFileSync(join(dir, "gh"), `#!${process.execPath}\nrequire(${JSON.stringify(join(dir, "gh.js"))});\n`); chmodSync(join(dir, "gh"), 0o755); }
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, log, calls };
}

/** A project whose origin says github.com but is rewritten to a local bare repository. */
function project({ remote = "github" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pr-"));
  const bare = join(root, "widget.git").replace(/\\/g, "/");
  git(root, "init", "-q", "--bare", bare);
  const dir = join(root, "widget");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nconsole.log('# pass ' + Math.min(n, 2) + '\\n# fail ' + Math.max(0, 2 - n)); if (n < 2) process.exit(1);\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat: start the widget");
  git(dir, "commit", "-q", "--allow-empty", "-m", "fix(io): read the right file");
  if (remote === "github") {
    git(dir, "remote", "add", "origin", "https://github.com/acme/widget.git");
    git(dir, "config", `url.${bare}.insteadOf`, "https://github.com/acme/widget.git");
  } else if (remote === "local") git(dir, "remote", "add", "origin", bare);
  else if (remote === "broken") { git(dir, "remote", "add", "origin", "https://github.com/acme/widget.git"); git(dir, "config", `url.${join(root, "missing.git").replace(/\\/g, "/")}.insteadOf`, "https://github.com/acme/widget.git"); }
  return { dir, bare, root };
}

const stepper = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
  async invoke(req) { const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}step\n`); return { text: "Wrote a step." }; } });

async function gateway(dir, env) {
  return createGateway({ adapters: [stepper("aa")], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, env, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
}
const quiet = { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {} };

test("relay --pr: done pushes one squashed commit on baton/pr-<id> and opens a draft, leaving the relay's branch as it is", async () => {
  const { dir, bare, root } = project();
  const gh = fakeGh();
  const env = { ...process.env, PATH: `${gh.dir}${delimiter}${process.env.PATH}`, FAKE_GH_LOG: gh.log };
  const gw = await gateway(dir, env);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write the two steps in steps.txt. Keep check.js as it is.", verify: "node check.js", on: ["aa"], worktree: true, id: "p1", worktreeDir: join(root, "wt"), setup: "none", pr: true, sleep: async () => { throw new Error("no wait"); } });
    assert.equal(r.status, "done");
    const st = readRelay(gw, "p1");
    assert.deepEqual(st.pr, { branch: "baton/pr-p1", url: URL_, pushed: true });
    assert.match(st.summary, /Draft pull request: https:\/\/github\.com\/acme\/widget\/pull\/42 \(one squashed commit on baton\/pr-p1\)/);
    // One commit on top of main, with the relay's final tree; the relay's own branch keeps its commits.
    const pushed = git(bare, "rev-parse", "refs/heads/baton/pr-p1");
    assert.equal(git(bare, "rev-parse", `${pushed}^`), git(dir, "rev-parse", "main"));
    assert.equal(git(bare, "rev-parse", `${pushed}^{tree}`), git(dir, "rev-parse", `${st.branch}^{tree}`));
    assert.equal(git(dir, "rev-list", "--count", `main..${st.branch}`), "2", "the relay's two checkpoints are still there");
    assert.equal(git(bare, "for-each-ref", "--format=%(refname)", "refs/heads"), "refs/heads/baton/pr-p1", "only the PR branch was pushed");
    // The message follows the repository's style (conventional commits here), from the goal and the summary.
    const msg = git(bare, "log", "-1", "--format=%B", pushed);
    assert.match(msg, /^chore: write the two steps in steps\.txt\n\nWrite the two steps in steps\.txt\. Keep check\.js as it is\.\n\nDone in 2 turn\(s\)/);
    assert.doesNotMatch(msg, /Co-Authored-By|Generated with/i);
    // The draft: gh was asked for exactly that, with the body holding what the goal asked for.
    const create = gh.calls().find((c) => c.args[0] === "pr" && c.args[1] === "create");
    assert.deepEqual(create.args.slice(0, 7), ["pr", "create", "--draft", "--head", "baton/pr-p1", "--base", "main"]);
    assert.equal(create.args[create.args.indexOf("--title") + 1], "chore: write the two steps in steps.txt");
    for (const part of ["## Goal\n\nWrite the two steps in steps.txt. Keep check.js as it is.", "## What was asked, and the evidence", "## Tests\n\n0 passing, 2 failing before → 2 passing, 0 failing after (`node check.js`)", "## Agents and turns\n\n2 turns: aa 2.", "## Notes for review", "The relay's own commits are on `baton/relay-p1`."]) assert.ok(create.body.includes(part), `${part}\n---\n${create.body}`);
  } finally { await gw.close(); }
});

test("relay without --pr pushes nothing and never runs gh", async () => {
  const { dir, bare } = project();
  const gh = fakeGh();
  const gw = await gateway(dir, { ...process.env, PATH: `${gh.dir}${delimiter}${process.env.PATH}`, FAKE_GH_LOG: gh.log });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write the two steps.", verify: "node check.js", on: ["aa"], sleep: async () => { throw new Error("no wait"); } });
    assert.equal(r.status, "done");
    assert.equal(readRelay(gw).pr, undefined);
    assert.equal(git(bare, "for-each-ref"), "");
    assert.deepEqual(gh.calls(), []);
  } finally { await gw.close(); }
});

test("relay --pr with no GitHub remote: still done, and it says exactly what to run", async () => {
  const { dir, bare } = project({ remote: "local" });
  const gh = fakeGh();
  const gw = await gateway(dir, { ...process.env, PATH: `${gh.dir}${delimiter}${process.env.PATH}`, FAKE_GH_LOG: gh.log });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write the two steps.", verify: "node check.js", on: ["aa"], pr: true, sleep: async () => { throw new Error("no wait"); } });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.match(st.pr.problem, /this repository has no GitHub remote, so baton\/pr-\S+ wasn't pushed\. Add one .* then run: git push -u origin baton\/pr-\S+ && gh pr create --draft --head baton\/pr-/);
    assert.match(st.summary, /No pull request: .* The relay is still done\./);
    assert.ok(git(dir, "rev-parse", st.pr.branch), "the squashed branch is ready locally");
    assert.equal(git(bare, "for-each-ref"), "", "nothing was pushed");
  } finally { await gw.close(); }
});

test("openDraftPr: gh signed out or a failed push is said plainly, with what to run", async () => {
  const gh = fakeGh();
  const base = { ...process.env, PATH: `${gh.dir}${delimiter}${process.env.PATH}`, FAKE_GH_LOG: gh.log };
  const work = (dir) => { git(dir, "switch", "-q", "-c", "baton/relay-x"); writeFileSync(join(dir, "steps.txt"), "a\nb\n"); git(dir, "commit", "-qam", "relay turn 1"); git(dir, "switch", "-q", "main"); };
  {
    const { dir, bare } = project();
    work(dir);
    const p = await openDraftPr({ repo: dir, branch: "baton/relay-x", into: "main", relayId: "x", goal: "Write steps.", summary: "Done.", body: "b", env: { ...base, FAKE_GH_AUTH: "no" } });
    assert.match(p.problem, /^gh isn't signed in, so baton\/pr-x wasn't pushed\. Run gh auth login, then: git push -u origin baton\/pr-x && gh pr create --draft --head baton\/pr-x$/);
    assert.equal(git(bare, "for-each-ref"), "");
  }
  {
    const { dir } = project({ remote: "broken" });
    work(dir);
    const p = await openDraftPr({ repo: dir, branch: "baton/relay-x", into: "main", relayId: "x", goal: "Write steps.", summary: "Done.", body: "b", env: base });
    assert.match(p.problem, /^pushing baton\/pr-x to origin failed: .+\. Fix that, then run: git push -u origin baton\/pr-x && gh pr create --draft --head baton\/pr-x$/);
    assert.equal(p.pushed, undefined);
  }
  {
    const { dir } = project();
    const p = await openDraftPr({ repo: dir, branch: "main", into: "main", relayId: "y", goal: "Nothing.", summary: "Done.", body: "b", env: base });
    assert.match(p.problem, /changes nothing/);
  }
});

test("openDraftPr: gh not installed is said plainly (POSIX: a PATH with only git on it)", { skip: isWin ? "needs a symlink to git on a PATH without gh; Windows symlinks need admin rights" : false }, async () => {
  const { dir, bare } = project();
  git(dir, "switch", "-q", "-c", "baton/relay-z"); writeFileSync(join(dir, "steps.txt"), "a\n"); git(dir, "commit", "-qam", "relay turn 1");
  const only = mkdtempSync(join(tmpdir(), "only-git-"));
  symlinkSync(findExecutable("git"), join(only, "git"));
  const p = await openDraftPr({ repo: dir, branch: "baton/relay-z", into: "main", relayId: "z", goal: "Write a step.", summary: "Done.", body: "b", env: { ...process.env, PATH: only } });
  assert.match(p.problem, /^GitHub's CLI \(gh\) isn't installed, so baton\/pr-z wasn't pushed\. Install it from https:\/\/cli\.github\.com, run gh auth login, then run: git push -u origin baton\/pr-z && gh pr create --draft --head baton\/pr-z$/);
  assert.equal(git(bare, "for-each-ref"), "");
});

test("commit style, message and body", async () => {
  const pick = ({ conventional, lower, period }) => ({ conventional, lower, period });
  assert.deepEqual(pick(commitStyle(["feat: a", "fix(io): b", "chore: c"])), { conventional: true, lower: true, period: false });
  assert.deepEqual(pick(commitStyle(["Add the thing", "Fix the other.", "Update docs"])), { conventional: false, lower: false, period: false });
  assert.equal(prMessage({ goal: "add rotate(n) to FixedDeque. And test it.", summary: "Done in 3 turn(s).", kind: "feature/js", style: { conventional: true, lower: true } }).subject, "feat: add rotate(n) to FixedDeque");
  assert.equal(prMessage({ goal: "fix the parser", summary: "", kind: "fix/js", style: { conventional: false, lower: false } }).subject, "Fix the parser");
  assert.ok(prMessage({ goal: "x ".repeat(80), summary: "" }).subject.length <= 73);
  const body = prBody({ goal: "G", requirements: [{ id: "R1", text: "a | b", met: true, evidence: "src/a.js:3 x" }], testsBefore: { passed: 1, failed: 2 }, testsAfter: { passed: 3, failed: 0, command: "npm test" }, turns: [{ target: "a" }, { target: "b" }, { target: "b" }], earlySwitches: 1, rollbacks: 1, review: ["It adds a dependency: x."], relayId: "r", branch: "baton/relay-r" });
  assert.match(body, /\| R1 a \\\| b \| yes \| src\/a\.js:3 x \|/);
  assert.match(body, /1 passing, 2 failing before → 3 passing, 0 failing after \(`npm test`\)/);
  assert.match(body, /3 turns: a 1, b 2\. Switched early 1 time before a usage limit\. Rolled back 1 time when the same tests kept failing\./);
  assert.match(body, /- It adds a dependency: x\./);
  const { dir } = project();
  assert.deepEqual(await githubRemote(dir), { name: "origin", url: "https://github.com/acme/widget.git" }, "read as written, not as rewritten");
});

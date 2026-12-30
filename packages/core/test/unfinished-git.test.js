// A project left in the middle of something (D-274): a rebase, merge or cherry-pick git stopped. One you started
// is explained before the first turn, with the one command that finishes it, and never finished or cancelled for
// you. One the relay's own agent left is put aside without losing a commit or an uncommitted change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { unfinishedOp, opWords } from "../src/unfinished-git.js";

/** The agents a test names, plus the read-only checkers it set up: since D-356 a check stays with the named agents. */
const withJudges = (gw, on) => [...on, ...gw.status().targets.filter((t) => !t.capabilities?.agentMode).map((t) => t.target)];

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const GOAL = "Add a multiply(a, b) function to math.js that returns the product of a and b, and export it.";
const start = () => ({ t: Date.UTC(2026, 11, 27, 9) });

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "relay-unfinished-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  // Byte for byte, also on Windows, where git would otherwise write the files back with CRLF.
  git(dir, "config", "core.autocrlf", "false");
  writeFileSync(join(dir, "math.js"), "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n");
  writeFileSync(join(dir, "notes.txt"), "base\n");
  writeFileSync(join(dir, "test.js"), "const { add } = require('./math');\nif (add(2, 3) !== 5) { console.log('not ok 1 - add\\n# pass 0\\n# fail 1'); process.exit(1); }\nconsole.log('ok 1 - add\\n# pass 1\\n# fail 0');\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}
/** Two branches that change the same line of notes.txt. */
function conflicting(dir) {
  git(dir, "switch", "-q", "-c", "theirs");
  writeFileSync(join(dir, "notes.txt"), "theirs\n"); git(dir, "commit", "-q", "-am", "theirs");
  git(dir, "switch", "-q", "main");
  writeFileSync(join(dir, "notes.txt"), "mine\n"); git(dir, "commit", "-q", "-am", "mine");
}
/** Every file in the folder, outside .git, with a hash of its bytes. */
function files(dir, sub = "", out = {}) {
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const p = sub ? `${sub}/${e.name}` : e.name;
    if (p === ".git" || p === ".clibaton") continue;
    if (e.isDirectory()) files(dir, p, out); else out[p] = createHash("sha1").update(readFileSync(join(dir, p))).digest("hex");
  }
  return out;
}
const gitDir = (dir) => git(dir, "rev-parse", "--absolute-git-dir");

const checker = (log) => ({ id: "chk", kind: "cli", capabilities: () => ({ agentMode: false, structuredOutput: "prompt" }),
  async invoke(req) { log.push(req.prompt); return { text: JSON.stringify({ requirements: [...req.prompt.matchAll(/^\W*(R\d+) \(/gm)].map(([, id]) => ({ id, met: true, evidence: [{ file: "math.js", line: 9, quote: "module.exports = { add, multiply };" }] })) }), usage: { input: 1, output: 1 } }; } });
const MULTIPLY = "function add(a, b) {\n  return a + b;\n}\n\nfunction multiply(a, b) {\n  return a * b;\n}\n\nmodule.exports = { add, multiply };\n";
const agent = (id, log, mess) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
  async invoke(req) { log.push(req.prompt); await mess?.(req.cwd, log.length); return { text: "Done.", usage: { input: 1, output: 1 } }; } });

async function relayed(dir, adapters, extra = {}) {
  const clock = start();
  const gw = await createGateway({ adapters, detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(adapters.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
  try {
    const notes = [];
    let r, error;
    try { r = await relay(gw, { cwd: dir, goal: GOAL, verify: "node test.js", on: withJudges(gw, [adapters[0].id]), stallTurns: 9, now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, out: { write() {} }, info: (l) => { notes.push(l); if (process.env.RELAY_DEBUG) console.error(l); }, ...extra }); } catch (e) { error = e; if (process.env.RELAY_DEBUG) console.error(e); }
    return { r, error, notes, st: readRelay(gw) };
  } finally { await gw.close(); }
}

test("unfinished: what git is in the middle of, in plain words, with the one command that finishes it (D-274)", async () => {
  const dir = repo(); conflicting(dir);
  tryGit(dir, "rebase", "theirs");
  let op = await unfinishedOp(dir);
  assert.equal(op.kind, "rebase");
  assert.deepEqual(op.conflicts, ["notes.txt"]);
  assert.equal(op.branch, "main");
  let w = opWords(op);
  assert.match(w.what, /in the middle of a rebase of main, which git stopped on a conflict in notes\.txt\./);
  assert.equal(w.command, "git rebase --continue");
  assert.match(w.fix, /Fix the conflict in that file, then run `git rebase --continue`/);
  git(dir, "rebase", "--abort");

  tryGit(dir, "merge", "theirs");
  op = await unfinishedOp(dir);
  assert.deepEqual([op.kind, op.conflicts, op.otherName], ["merge", ["notes.txt"], "theirs"]);
  assert.match(opWords(op).what, /a merge of theirs, which git stopped on a conflict in notes\.txt/);
  writeFileSync(join(dir, "notes.txt"), "both\n"); git(dir, "add", "notes.txt");
  op = await unfinishedOp(dir);
  assert.match(opWords(op).what, /its conflicts are resolved, but it isn't committed yet/);
  assert.match(opWords(op).fix, /^Run `git merge --continue`/);
  git(dir, "merge", "--abort");

  tryGit(dir, "cherry-pick", "theirs");
  op = await unfinishedOp(dir);
  assert.equal(opWords(op).command, "git cherry-pick --continue");
  git(dir, "cherry-pick", "--abort");

  // A rebase stopped for you to change a commit, with no conflict.
  const env = { ...process.env, GIT_SEQUENCE_EDITOR: "node -e \"const f=process.argv[1],s=require('fs');s.writeFileSync(f,s.readFileSync(f,'utf8').replace(/^pick/m,'edit'))\"" };
  spawnSync("git", ["rebase", "-i", "HEAD~1"], { cwd: dir, env, encoding: "utf8" });
  op = await unfinishedOp(dir);
  assert.equal(op.kind, "rebase");
  assert.match(opWords(op).what, /stopped at commit [0-9a-f]+ mine, for you to change it/);
  git(dir, "rebase", "--abort");
  assert.equal(await unfinishedOp(dir), null);
});

test("unfinished: a relay that would start in your rebase, merge or cherry-pick says so and touches nothing (D-274)", async () => {
  for (const [args, command] of [[["rebase", "theirs"], "git rebase --continue"], [["merge", "theirs"], "git merge --continue"], [["cherry-pick", "theirs"], "git cherry-pick --continue"]]) {
    const dir = repo(); conflicting(dir);
    tryGit(dir, ...args);
    const before = files(dir), head = git(dir, "rev-parse", "HEAD"), work = [];
    for (const extra of [{}, { worktree: true, setup: "none" }, { pickup: true }]) {
      const { r, error } = await relayed(dir, [agent("aa", work), checker([])], extra);
      assert.equal(r, undefined, `${args[0]} ${JSON.stringify(extra)}: no relay`);
      assert.match(error.message, new RegExp(`in the middle of a ${args[0]}`), error.message);
      assert.match(error.hint, new RegExp(command.replace(/ /g, " ").replace(/[-]/g, "\\-")), error.hint);
      assert.match(error.hint, /doesn't finish or cancel something you started/);
    }
    assert.equal(work.length, 0, "no agent turn");
    assert.ok((await unfinishedOp(dir))?.kind, "still in progress: not finished, not cancelled");
    assert.deepEqual(files(dir), before, "no file changed");
    assert.equal(git(dir, "rev-parse", "HEAD"), head);
  }
});

test("unfinished: a rebase the relay's own agent leaves is put aside, losing no commit and no uncommitted change, and the relay goes on (D-274)", async () => {
  const dir = repo(), work = [], checks = [];
  let state = null, branch = null;
  // Turn 1: commits the work on the relay's branch, then starts a rebase onto a side branch it makes, which
  // stops on a conflict; while stopped, it edits the conflicted file and writes a new file.
  const mess = async (cwd, n) => {
    if (n > 1) return;
    branch = git(cwd, "branch", "--show-current");
    writeFileSync(join(cwd, "math.js"), MULTIPLY);
    writeFileSync(join(cwd, "notes.txt"), "agent\n");
    git(cwd, "commit", "-q", "-am", "multiply, and a note");
    git(cwd, "switch", "-q", "-c", "agent-side", "HEAD~1");
    writeFileSync(join(cwd, "notes.txt"), "side\n"); git(cwd, "commit", "-q", "-am", "side");
    git(cwd, "switch", "-q", branch);
    tryGit(cwd, "rebase", "agent-side");
    writeFileSync(join(cwd, "notes.txt"), "half resolved\n");
    writeFileSync(join(cwd, "draft.md"), "a new file, not committed\n");
    state = { files: files(cwd), branchTip: git(cwd, "rev-parse", branch) };
  };
  const { r, st, notes } = await relayed(dir, [agent("aa", work, mess), checker(checks)]);
  assert.equal(r?.status, "done", st?.summary);
  assert.equal(await unfinishedOp(dir), null, "the rebase is gone");
  assert.equal(git(dir, "branch", "--show-current"), st.branch);
  assert.equal(st.branch, branch);
  // No commit lost: the agent's own commit is on the relay's branch.
  assert.equal(tryGit(dir, "merge-base", "--is-ancestor", state.branchTip, st.branch).status, 0);
  assert.equal(readFileSync(join(dir, "math.js"), "utf8"), MULTIPLY);
  // No uncommitted change lost: every file as the agent left it is in the saved commit.
  const saved = st.gitOps?.[0];
  assert.ok(saved?.rescued, JSON.stringify(st.gitOps));
  for (const [f, sum] of Object.entries(state.files)) {
    const body = execFileSync("git", ["show", `${saved.rescued}:${f}`], { cwd: dir });
    assert.equal(createHash("sha1").update(body).digest("hex"), sum, f);
  }
  assert.ok(git(dir, "for-each-ref", "refs/cli-baton/rescued").includes(saved.rescued), "kept under a ref, so it isn't cleaned up");
  assert.match(readFileSync(join(dir, "draft.md"), "utf8"), /not committed/, "the new file is still in the folder, and committed with the work");
  assert.ok(notes.some((l) => /left a rebase unfinished/.test(l)), notes.join("\n"));
  assert.match(st.summary, /left a rebase unfinished/);
});

test("unfinished: a merge the relay's own agent leaves is put aside too, and its message to the next agent says where everything is (D-274)", async () => {
  const dir = repo(), work = [];
  git(dir, "switch", "-q", "-c", "elsewhere");
  writeFileSync(join(dir, "notes.txt"), "elsewhere\n"); git(dir, "commit", "-q", "-am", "elsewhere");
  git(dir, "switch", "-q", "main");
  const mess = async (cwd, n) => {
    if (n === 1) { writeFileSync(join(cwd, "notes.txt"), "agent\n"); git(cwd, "commit", "-q", "-am", "note"); tryGit(cwd, "merge", "elsewhere"); return; }
    writeFileSync(join(cwd, "math.js"), MULTIPLY);
  };
  const { r, st } = await relayed(dir, [agent("aa", work, mess), checker([])]);
  assert.equal(r?.status, "done", st?.summary);
  assert.equal(st.gitOps?.[0]?.kind, "merge");
  assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), "agent\n", "the agent's committed note, as before the merge");
  assert.equal(existsSync(join(gitDir(dir), "MERGE_HEAD")), false);
  assert.ok(work.length >= 2);
  assert.match(work[1], new RegExp(`left a merge unfinished[^\\n]*${st.gitOps[0].rescued.slice(0, 8)}`), "the next agent is told where everything is");
});

test("unfinished: a relay resumed after its process ended in the middle of its agent's rebase puts it aside before saving the turn's work (D-274)", async () => {
  const { recoverInFlight } = await import("../src/relay.js");
  const dir = repo(); conflicting(dir);
  git(dir, "switch", "-q", "-c", "baton/relay-x");
  writeFileSync(join(dir, "math.js"), MULTIPLY); git(dir, "commit", "-q", "-am", "the agent's commit");
  const tip = git(dir, "rev-parse", "HEAD");
  tryGit(dir, "rebase", "theirs");
  writeFileSync(join(dir, "draft.md"), "mid-rebase\n");
  const left = files(dir);
  const gw = await createGateway({ adapters: [], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: {} } });
  try {
    const st = { version: 1, branch: "baton/relay-x", base: tip, turns: [], inFlight: { n: 1, target: "aa", head: tip, startedAt: 1, pid: 2 ** 22 + 7 } };
    const notes = [];
    const c = await recoverInFlight(gw, st, { cwd: dir }, (l) => notes.push(l), () => 5);
    assert.equal(await unfinishedOp(dir), null);
    assert.equal(git(dir, "branch", "--show-current"), "baton/relay-x");
    assert.ok(c.ok);
    assert.equal(tryGit(dir, "merge-base", "--is-ancestor", tip, "HEAD").status, 0, "the agent's commit is on the branch");
    assert.equal(git(dir, "show", "HEAD:draft.md"), "mid-rebase", "the new file is the recovered checkpoint");
    for (const [f, sum] of Object.entries(left)) assert.equal(createHash("sha1").update(execFileSync("git", ["show", `${st.gitOps[0].rescued}:${f}`], { cwd: dir })).digest("hex"), sum, f);
  } finally { await gw.close(); }
});

// Found in review: excluding .clibaton makes `git add` fail where the project ignores it, so nothing was ever
// put aside there; and from a subfolder only that folder was saved before the whole operation was cancelled.
test("unfinished: everything is saved first in a project that ignores .clibaton, and from a subfolder (D-274)", async () => {
  const { rescueAndAbort } = await import("../src/unfinished-git.js"), { mkdirSync } = await import("node:fs");
  for (const [ignore, sub] of [[".clibaton/\n", "."], [".clibaton\n", "."], ["", "app"]]) {
    const dir = repo();
    mkdirSync(join(dir, "app")); mkdirSync(join(dir, ".clibaton"));
    writeFileSync(join(dir, "app", "a.txt"), "a\n"); writeFileSync(join(dir, ".clibaton", "x.json"), "{}");
    if (ignore) writeFileSync(join(dir, ".gitignore"), ignore);
    git(dir, "add", "app", ...(ignore ? [".gitignore"] : [])); git(dir, "commit", "-qm", "app");
    conflicting(dir);
    tryGit(dir, "rebase", "theirs");
    writeFileSync(join(dir, "math.js"), MULTIPLY); // the agent's own edit, outside app/
    writeFileSync(join(dir, "app", "new.txt"), "new\n");
    const cwd = join(dir, sub), r = await rescueAndAbort(cwd, await unfinishedOp(cwd)), name = JSON.stringify([ignore, sub]);
    assert.equal(r.ok, true, `${name}: ${r.error}`);
    assert.equal(git(dir, "show", `${r.rescued}:math.js`), MULTIPLY.trim(), name);
    assert.equal(git(dir, "show", `${r.rescued}:app/new.txt`), "new", name);
    assert.doesNotMatch(git(dir, "ls-tree", "-r", "--name-only", r.rescued), /\.clibaton\//, name);
    assert.equal(readFileSync(join(dir, "math.js"), "utf8").replaceAll("\r\n", "\n"), MULTIPLY, `${name}: the edit is back in the folder`);
    assert.equal(readFileSync(join(dir, "app", "new.txt"), "utf8").trim(), "new", name);
    assert.equal(await unfinishedOp(dir), null, name);
  }
});

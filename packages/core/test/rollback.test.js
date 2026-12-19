// Roll back on thrash (D-159): two turns in a row that change the same files and leave the same
// tests failing send the relay's own branch back to its best checkpoint so far. Nothing is lost
// (refs/baton/discarded/<relay>/<n>), and the next agent is told what was tried.
// Agents are scripted (no model calls); git, the files and the tests they run are real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { relay, readRelay, betterTests, sameFailures, whatWasTried, turnPrompt } from "../src/relay.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
// On Windows git may check files out with CRLF line endings.
const text = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const quiet = { verifyRequirements: false, learn: false, out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} };

/** Three steps to write; check.js reports each missing step as a named failing test (TAP). */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "rollback-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "lib.js"), "module.exports = 1;\n");
  writeFileSync(join(dir, "check.js"), [
    "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;",
    "const names = ['step one', 'step two', 'step three'];",
    "names.forEach((s, i) => console.log((i < n ? 'ok ' : 'not ok ') + (i + 1) + ' - ' + s));",
    "console.log('# pass ' + Math.min(n, 3) + '\\n# fail ' + Math.max(0, 3 - n));",
    "if (n < 3) process.exit(1);"
  ].join("\n") + "\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/**
 * Scripted agents. "solver" writes one step per turn. "thrasher" writes one step on its first turn,
 * then keeps rewriting lib.js and gets no closer. "spreader" changes a different file each turn.
 */
function agent(id, kind, log) {
  let n = 0;
  return {
    id, kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      log.push({ id, prompt: req.messages?.at(-1)?.content ?? "" });
      n++;
      const step = () => { const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}${id} step\n`); };
      if (kind === "solver" || (kind === "thrasher" && n === 1)) { step(); return { text: `${id}: wrote a step.` }; }
      if (kind === "thrasher") { writeFileSync(join(req.cwd, "lib.js"), `module.exports = ${n}; // attempt ${n}\n`); return { text: `Rewrote the exports in lib.js to a cached value (attempt ${n}). It should pass now.` }; }
      writeFileSync(join(req.cwd, `notes-${n}.md`), `attempt ${n}\n`);
      return { text: `${id}: tried another file.` };
    }
  };
}

async function gateway(agents, dir) {
  return createGateway({ adapters: agents, detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
}

test("relay: the same failures after two turns on the same files roll the branch back to the best checkpoint, and the next agent is told", async () => {
  const dir = repo(), log = [];
  const mainBefore = git(dir, "rev-parse", "main");
  const gw = await gateway([agent("aa", "thrasher", log), agent("bb", "solver", log)], dir);
  try {
    const info = [];
    const r = await relay(gw, { ...quiet, info: (s) => info.push(s), cwd: dir, goal: "Write the three steps.", verify: "node check.js", on: ["aa", "bb"], sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done", info.join("\n"));
    const st = readRelay(gw);
    // aa writes step one (the best so far), then rewrites lib.js twice with the same 2 failures.
    assert.deepEqual(st.turns.map((t) => t.target), ["aa", "aa", "aa", "bb", "bb"]);
    assert.equal(st.rollbacks.length, 1);
    const rb = st.rollbacks[0];
    assert.equal(rb.turn, 3);
    assert.equal(rb.commits, 2);
    assert.equal(rb.to, st.turns[0].head, "back to turn 1, the last new best");
    assert.equal(rb.failed, 2);
    assert.deepEqual(rb.files, ["lib.js"]);
    assert.equal(rb.summary, 'changing lib.js, as in "Rewrote the exports in lib.js to a cached value (attempt 3)"');
    assert.deepEqual(st.turns.map((t) => Boolean(t.discarded)), [false, true, true, false, false]);
    // Nothing is lost: the discarded commits are kept under the relay's ref.
    const id = st.branch.replace(/^baton\/relay-/, "");
    assert.equal(rb.ref, `refs/baton/discarded/${id}/1`);
    assert.equal(git(dir, "rev-parse", rb.ref), st.turns[2].head);
    assert.match(git(dir, "show", `${rb.ref}:lib.js`), /attempt 3/);
    // The branch the work goes to no longer has the thrashing: lib.js is as it started.
    assert.equal(text(join(dir, "lib.js")), "module.exports = 1;\n");
    assert.equal(git(dir, "log", "--format=%s", `${st.base}..HEAD`).split("\n").length, 3, "turn 1 plus bb's two turns");
    // The next agent is told, in its prompt and in the handoff notes.
    const bbFirst = log.find((x) => x.id === "bb").prompt;
    assert.match(bbFirst, /Already tried, and it failed the same way: changing lib\.js, as in "Rewrote the exports in lib\.js to a cached value \(attempt 3\)"\. Don't repeat it\./);
    const notes = gw.sessions.get(st.sessionId).notes;
    assert.ok(notes.some((n) => n.kind === "fact" && /^Already tried, and it failed the same way: changing lib\.js/.test(n.text)), JSON.stringify(notes));
    assert.ok(info.some((s) => s.includes(`rolled back 2 commits to ${rb.to.slice(0, 8)}: same 2 failures; the next agent is told not to repeat changing lib.js`)), info.join("\n"));
    assert.match(st.summary, /rolling back 1 time when the same tests kept failing/);
    // Only the relay's own branch moved.
    assert.equal(git(dir, "rev-parse", "main"), mainBefore);
  } finally { await gw.close(); }
});

test("relay: in a worktree relay, the rollback moves only the relay's branch in its own worktree", async () => {
  const dir = repo(), log = [], wtDir = mkdtempSync(join(tmpdir(), "rollback-wt-"));
  writeFileSync(join(dir, "mine.txt"), "my own uncommitted edit\n");
  const headBefore = git(dir, "rev-parse", "HEAD");
  const gw = await gateway([agent("aa", "thrasher", log), agent("bb", "solver", log)], dir);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write the three steps.", verify: "node check.js", on: ["aa", "bb"], worktree: true, id: "w1", worktreeDir: wtDir, setup: "none" });
    assert.equal(r.status, "done");
    const st = readRelay(gw, "w1");
    assert.equal(st.rollbacks.length, 1);
    assert.equal(st.rollbacks[0].ref, "refs/baton/discarded/w1/1");
    assert.equal(git(dir, "rev-parse", "refs/baton/discarded/w1/1"), st.turns[2].head, "the ref is in the shared repository");
    assert.equal(git(dir, "rev-parse", "HEAD"), headBefore, "your checkout's branch didn't move");
    assert.equal(text(join(dir, "mine.txt")), "my own uncommitted edit\n");
    assert.equal(text(join(dir, "lib.js")), "module.exports = 1;\n");
    assert.equal(git(dir, "show", `${st.branch}:lib.js`), "module.exports = 1;");
  } finally { await gw.close(); }
});

test("relay: at most two rollbacks, then it carries on as before; --no-rollback turns it off", async () => {
  {
    const dir = repo(), log = [];
    const gw = await gateway([agent("aa", "thrasher", log)], dir);
    try {
      const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write the three steps.", verify: "node check.js", on: ["aa"], maxTurns: 9, sleep: async () => assert.fail("no wait") });
      assert.notEqual(r.status, "done");
      const st = readRelay(gw);
      assert.equal(st.rollbacks.length, 2);
      assert.deepEqual(st.rollbacks.map((x) => x.ref.split("/").at(-1)), ["1", "2"]);
      for (const x of st.rollbacks) assert.ok(git(dir, "rev-parse", x.ref));
      assert.ok(st.turns.length > 5, "turns after the second rollback still ran");
      assert.match(text(join(dir, "lib.js")), /attempt/, "after the limit, nothing more is rolled back");
    } finally { await gw.close(); }
  }
  {
    const dir = repo(), log = [];
    const gw = await gateway([agent("aa", "thrasher", log), agent("bb", "solver", log)], dir);
    try {
      const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write the three steps.", verify: "node check.js", on: ["aa", "bb"], maxRollbacks: 0, sleep: async () => assert.fail("no wait") });
      assert.equal(r.status, "done");
      const st = readRelay(gw);
      assert.equal(st.rollbacks, undefined);
      assert.match(text(join(dir, "lib.js")), /attempt 3/, "the thrashing stays on the branch, as before");
      assert.equal(git(dir, "for-each-ref", "refs/baton/"), "");
    } finally { await gw.close(); }
  }
});

test("relay: no rollback when the turns change different files", async () => {
  const dir = repo(), log = [];
  const gw = await gateway([agent("aa", "spreader", log), agent("bb", "solver", log)], dir);
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write the three steps.", verify: "node check.js", on: ["aa", "bb"], sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.equal(st.rollbacks, undefined);
    assert.ok(existsSync(join(dir, "notes-2.md")));
  } finally { await gw.close(); }
});

test("betterTests, sameFailures and whatWasTried", () => {
  const t = (failed, passed, names) => ({ exitCode: failed ? 1 : 0, failed, passed, failures: (names ?? []).map((name) => ({ name })) });
  assert.equal(betterTests(t(1, 2), t(2, 1)), true);
  assert.equal(betterTests(t(2, 2), t(2, 1)), true, "as many failing, more passing");
  assert.equal(betterTests(t(2, 1), t(2, 1)), false, "equal is not better");
  assert.equal(betterTests({ incomplete: "TIMEOUT" }, t(3, 0)), false, "an unfinished run is never better");
  assert.equal(betterTests(t(3, 0), null), true, "anything counted beats nothing known");
  assert.equal(sameFailures(t(2, 1, ["a", "b"]), t(2, 1, ["b", "a"])), true);
  assert.equal(sameFailures(t(2, 1, ["a", "b"]), t(2, 1, ["a", "c"])), false, "other tests fail");
  assert.equal(sameFailures(t(2, 1), t(2, 1)), true, "no names: the count decides");
  assert.equal(sameFailures(t(0, 3), t(0, 3)), false, "passing runs aren't failures");
  assert.equal(whatWasTried(["src/a.js"], "I switched the parser to a regex. Then I ran the tests."), 'changing src/a.js, as in "I switched the parser to a regex"');
  assert.equal(whatWasTried(["a", "b"], ""), "changing a and b");
  assert.equal(whatWasTried(["a", "b", "c", "d", "e"], "```js\nx\n```"), "changing a, b, c and 2 more files");
  const prompt = turnPrompt({ verify: "npm test", turns: [{}], tried: ["changing a.js"] }, t(1, 2, ["x"]));
  assert.match(prompt, /Already tried, and it failed the same way: changing a\.js\. Don't repeat it\.$/);
});

test("cli: --no-rollback is a relay option in help relay", () => {
  const help = spawnSync(process.execPath, [CLI, "help", "relay"], { encoding: "utf8" });
  assert.match(help.stdout, /--no-rollback turns it off/);
  assert.match(help.stdout, /refs\/baton\/discarded\/<relay>\/<n>/);
});

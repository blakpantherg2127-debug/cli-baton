import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { writeRelay, readRelay } from "../src/relay.js";
import { openPrFor, reviewNotes } from "../src/open-pr.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString().trim();
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));

function doneRelay(extra = {}) {
  const r = tmp("openpr-");
  git(r, "init", "-q", "-b", "main"); git(r, "config", "user.name", "T"); git(r, "config", "user.email", "t@example.invalid");
  writeFileSync(join(r, "a"), "1"); git(r, "add", "-A"); git(r, "commit", "-qm", "a");
  git(r, "switch", "-q", "-c", "baton/relay-x"); writeFileSync(join(r, "b"), "2"); git(r, "add", "-A"); git(r, "commit", "-qm", "b"); git(r, "switch", "-q", "main");
  const gw = { stateDir: join(r, ".clibaton"), cwd: r, env: process.env };
  const summary = "Done: b is added and the tests pass.\n\nReview before you merge:\n- a.txt was deleted outside the tests\n- a fixed wait was added";
  writeRelay(gw, { version: 1, id: "x", worktree: join(r, "wt"), repo: r, goal: "Add b.", branch: "baton/relay-x", into: "main", status: "done", summary, turns: [{ n: 1, target: "claude", tests: { passed: 3, failed: 0, command: "npm test" } }], ...extra });
  return { r, gw };
}

test("Create PR: a done relay gets one draft pull request with the relay's evidence, and a second ask gives back the same one (D-185)", async () => {
  const { r, gw } = doneRelay();
  const calls = [];
  const openPr = async (a) => { calls.push(a); return { url: "https://github.com/o/r/pull/7", branch: "baton/pr-x", pushed: true }; };
  const first = await openPrFor(gw, { id: "x", openPr });
  assert.deepEqual(first, { ok: true, url: "https://github.com/o/r/pull/7", branch: "baton/pr-x" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].repo, r);
  assert.equal(calls[0].branch, "baton/relay-x");
  assert.equal(calls[0].into, "main");
  assert.equal(calls[0].summary, "Done: b is added and the tests pass.", "the commit body is the done line, not the review notes");
  assert.match(calls[0].body, /## Goal\n\nAdd b\./);
  assert.match(calls[0].body, /3 passing, 0 failing after \(`npm test`\)/);
  assert.match(calls[0].body, /- a\.txt was deleted outside the tests\n- a fixed wait was added/, "the review notes go into the pull request");
  assert.equal(readRelay(gw, "x").pr.url, "https://github.com/o/r/pull/7", "saved, so the dashboard shows it");
  const again = await openPrFor(gw, { id: "x", openPr });
  assert.equal(again.already, true);
  assert.equal(calls.length, 1, "never a second pull request");
});

test("Create PR: only for done work with turns, and a problem is said plainly and kept (D-185)", async () => {
  const never = async () => { throw new Error("must not be called"); };
  for (const [extra, why] of [[{ status: "stuck" }, /is stuck, not done/], [{ turns: [] }, /made no turns/]]) {
    const { gw } = doneRelay(extra);
    const r = await openPrFor(gw, { id: "x", openPr: never });
    assert.equal(r.ok, false);
    assert.match(r.reason, why);
  }
  const { gw } = doneRelay();
  assert.match((await openPrFor(gw, { id: "nope", openPr: never })).reason, /no relay nope/);
  const r = await openPrFor(gw, { id: "x", openPr: async () => ({ branch: "baton/pr-x", problem: "gh isn't signed in, so baton/pr-x wasn't pushed. Run gh auth login" }) });
  assert.deepEqual(r, { ok: false, branch: "baton/pr-x", reason: "gh isn't signed in, so baton/pr-x wasn't pushed. Run gh auth login" });
  assert.match(readRelay(gw, "x").pr.problem, /gh isn't signed in/);
  assert.deepEqual(reviewNotes("x"), []);
});

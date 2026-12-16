import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createGateway } from "../src/index.js";
import { readRelay, relay } from "../src/relay.js";

// Real Git, real verification subprocess, no provider calls. A passing check depends
// on the exact contents of the file that the checkpoint is supposed to preserve.
async function fixture(t, { hook, review = false, ignoredState = false, dirtyCheck = false } = {}) {
  const root = resolve(tmpdir());
  const cwd = mkdtempSync(join(root, "baton-integrity-"));
  let gw;
  t.after(async () => {
    await gw?.close();
    assert.equal(dirname(resolve(cwd)), root);
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  });
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgSign", "false");
  git("config", "core.autocrlf", "false");
  git("config", "core.hooksPath", ".git/hooks");
  const value = join(cwd, "value.txt");
  writeFileSync(value, "initial");
  if (ignoredState) writeFileSync(join(cwd, ".gitignore"), ".clibaton/\n");
  writeFileSync(join(cwd, "check.cjs"), `
    const fs = require("node:fs");
    const value = fs.readFileSync("value.txt", "utf8");
    if (${dirtyCheck}) fs.writeFileSync("value.txt", "modified during verification");
    if (value === "overflow" && !fs.existsSync(".clibaton/allow-check")) {
      fs.writeFileSync(".clibaton/overflow-ran", "yes");
      process.stdout.write(Buffer.alloc(8 * 1024 * 1024 + 1, 120));
    } else if (value !== "ok" && value !== "overflow") process.exitCode = 1;
  `);
  git("add", "-A");
  git("commit", "-q", "-m", "initial");
  if (hook) {
    mkdirSync(join(cwd, ".git", "hooks"), { recursive: true });
    writeFileSync(join(cwd, ".git", "hooks", "pre-commit"), `#!/bin/sh\n${hook}\n`, { mode: 0o755 });
  }

  const calls = { writes: 0, reviews: 0 };
  const writer = {
    id: "writer", kind: "cli", capabilities: () => ({ agentMode: true }),
    async invoke(req) {
      writeFileSync(join(req.cwd, "value.txt"), ++calls.writes === 1 ? "ok" : "overflow");
      return { text: "Edited value.txt", usage: { input: 1, output: 1 } };
    }
  };
  const reviewer = {
    id: "reviewer", kind: "cli", capabilities: () => ({ agentMode: false, structuredOutput: "prompt" }),
    async invoke() {
      const verdict = ++calls.reviews === 1 ? { approve: false, issues: ["Revise value.txt"] } : { approve: true, issues: [] };
      return { text: JSON.stringify(verdict), usage: { input: 1, output: 1 } };
    }
  };
  const adapters = review ? [writer, reviewer] : [writer];
  gw = await createGateway({
    adapters, detect: false, stateDir: join(cwd, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(adapters.map(({ id }) => [id, { adapter: id, provider: id }])) }
  });
  const options = { cwd, on: ["writer"], maxTurns: review ? 2 : 1, info() {}, out: { write() {} } };
  const run = () => relay(gw, { ...options, goal: "Write ok into value.txt", verify: "node check.cjs", review });
  const resume = () => relay(gw, { ...options, resume: true });
  return { cwd, value, git, calls, run, resume, state: () => readRelay(gw) };
}

test("relay: a rejected commit leaves the passing edit staged and the relay unfinished", async (t) => {
  const f = await fixture(t, { hook: "test -f .clibaton/allow-commit" });
  const result = await f.run();
  assert.equal(f.git("show", "HEAD:value.txt"), "initial");
  assert.equal(f.git("show", ":value.txt"), "ok");
  assert.equal(result.status, "checkpoint_failed");
  assert.equal(f.state().status, result.status);
  assert.equal(f.state().turns[0].tests, null);
  writeFileSync(join(f.cwd, ".clibaton", "allow-commit"), "yes");
  const resumed = await f.resume();
  assert.equal(resumed.status, "done");
  assert.equal(f.calls.writes, 1, "retry the checkpoint rather than spending a new turn");
  assert.equal(f.git("show", "HEAD:value.txt"), "ok");
  assert.equal(resumed.tests.head, f.git("rev-parse", "HEAD"));
});

test("relay: a verification overflow after review cannot reuse the first turn's pass", async (t) => {
  const f = await fixture(t, { review: true });
  const result = await f.run();
  assert.equal(f.state().turns[0].tests.exitCode, 0);
  assert.equal(f.calls.writes, 2);
  assert.ok(existsSync(join(f.cwd, ".clibaton", "overflow-ran")));
  assert.notEqual(result.status, "done");
  assert.equal(f.calls.reviews, 1, "only the first, successfully verified edit should reach review");
  assert.notEqual(f.state().turns.at(-1).tests?.exitCode, 0);
  assert.equal(result.status, "verification_failed");
  const head = f.git("rev-parse", "HEAD");
  assert.equal(result.tests.head, head);
  assert.match(result.tests.summary, /Verification incomplete/);
  writeFileSync(join(f.cwd, ".clibaton", "allow-check"), "yes");
  assert.equal((await f.resume()).status, "done");
  assert.equal(f.calls.writes, 2, "resume reruns the check without rewriting the revision");
  assert.equal(f.state().reviews.at(-1).head, head);
  assert.equal(f.state().reviews.at(-1).approve, true);
});

test("relay: a hook replacing a passing edit with a broken commit prevents completion", async (t) => {
  const f = await fixture(t, { hook: "printf broken > value.txt\ngit add value.txt" });
  const result = await f.run();
  assert.equal(f.git("show", "HEAD:value.txt"), "broken");
  assert.notEqual(result.status, "done");
  assert.notEqual(f.state().status, "done");
});

for (const change of ["dirty working tree", "changed HEAD"]) {
  test(`relay: --resume invalidates a completed result after a ${change}`, async (t) => {
    const f = await fixture(t);
    assert.equal((await f.run()).status, "done");
    assert.equal((await f.resume()).status, "done", "the original verified state can still be resumed");
    writeFileSync(f.value, "broken");
    if (change === "changed HEAD") f.git("commit", "-q", "-am", "unverified edit");
    const head = f.git("rev-parse", "HEAD");
    assert.notEqual((await f.resume()).status, "done");
    assert.equal(f.calls.writes, 1);
    assert.equal(f.git("rev-parse", "HEAD"), head, "checking a completed relay must leave subsequent edits alone");
    assert.equal(readFileSync(f.value, "utf8"), "broken");
  });
}

test("relay: a check that edits a tracked file cannot certify the committed revision", async (t) => {
  const f = await fixture(t, { dirtyCheck: true });
  assert.equal((await f.run()).status, "verification_failed");
  assert.match(f.state().summary, /working tree changed/);
  assert.equal(f.git("show", "HEAD:value.txt"), "ok");
  assert.match(f.git("diff"), /modified during verification/);
});

test("relay: a repo ignoring .clibaton can still checkpoint without staging its state", async (t) => {
  const f = await fixture(t, { ignoredState: true });
  assert.equal((await f.run()).status, "done");
  assert.equal(f.git("diff", "--name-only", "main..HEAD"), "value.txt");
});

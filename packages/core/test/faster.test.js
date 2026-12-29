// Less waiting around the agents (D-308): git answers that can't change are kept, agents are asked at the same time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { runProcess } from "../src/process.js";
import { clearGitMemo, gitMemoKey, headOf } from "../src/git-memo.js";
import { createGateway } from "../src/index.js";
import agy, { resetAgyReadiness } from "../src/adapters/agy.js";

const sync = (cwd, ...a) => { const r = spawnSync("git", a, { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "faster-"));
  sync(dir, "init", "-q", "-b", "main"); sync(dir, "config", "user.name", "t"); sync(dir, "config", "user.email", "t@example.com");
  writeFileSync(join(dir, "a.txt"), "one\n"); sync(dir, "add", "."); sync(dir, "commit", "-qm", "one");
  return dir;
}
const git = async (cwd, ...args) => (await runProcess({ bin: "git", args, cwd })).stdout.trim();

test("HEAD is read from git's files: on a branch, detached, packed, in a worktree, in a subfolder", () => {
  const dir = repo(), sha = sync(dir, "rev-parse", "HEAD");
  mkdirSync(join(dir, "sub")); assert.equal(headOf(join(dir, "sub")), sha);
  sync(dir, "pack-refs", "--all"); assert.equal(headOf(dir), sha);
  const wt = `${dir}-wt`; sync(dir, "worktree", "add", "-q", "-b", "side/x", wt);
  writeFileSync(join(wt, "b.txt"), "b\n"); sync(wt, "add", "."); sync(wt, "commit", "-qm", "two");
  assert.equal(headOf(wt), sync(wt, "rev-parse", "HEAD")); assert.notEqual(headOf(wt), sha); assert.equal(headOf(dir), sha);
  sync(dir, "checkout", "-q", "--detach"); assert.equal(headOf(dir), sha);
  assert.equal(headOf(mkdtempSync(join(tmpdir(), "faster-none-"))), null);
});

test("a kept answer is never an old one: a new commit, a reset and a switch of branch all count", async () => {
  clearGitMemo();
  const dir = repo(), base = sync(dir, "rev-parse", "HEAD");
  assert.equal(await git(dir, "rev-parse", "HEAD"), base); assert.equal(await git(dir, "diff", base, "HEAD"), "");
  writeFileSync(join(dir, "a.txt"), "two\n"); sync(dir, "commit", "-qam", "two");
  const second = sync(dir, "rev-parse", "HEAD");
  for (let i = 0; i < 2; i++) { assert.equal(await git(dir, "rev-parse", "HEAD"), second); assert.match(await git(dir, "diff", base, "HEAD"), /\+two/); assert.equal(await git(dir, "show", "HEAD:a.txt"), "two"); }
  sync(dir, "reset", "-q", "--hard", base);
  assert.equal(await git(dir, "show", "HEAD:a.txt"), "one"); assert.equal(await git(dir, "diff", base, "HEAD"), "");
  sync(dir, "checkout", "-q", "-b", "other", second); assert.equal(await git(dir, "show", "HEAD:a.txt"), "two");
});

test("only reads of what commits hold are kept", () => {
  const dir = repo(), sha = sync(dir, "rev-parse", "HEAD"), key = (...args) => gitMemoKey({ bin: "git", args, cwd: dir });
  for (const a of [["rev-parse", "HEAD"], ["rev-parse", "HEAD^{tree}"], ["diff", "-U0", "--no-color", sha, "HEAD"], ["diff", sha, "HEAD", "--", "a.txt"], ["show", "HEAD:a.txt"], ["show", `${sha}:a.txt`], ["ls-tree", "-r", sha]]) assert.ok(key(...a), a.join(" "));
  for (const a of [["diff", "HEAD"], ["diff", sha], ["diff"], ["diff", "--cached", sha, "HEAD"], ["diff", "main", "HEAD"], ["status", "--porcelain"], ["show", "HEAD"], ["show", ":a.txt"], ["rev-parse", "main"], ["rev-parse", "--show-toplevel"], ["ls-files"], ["commit", "-m", "x"], ["checkout", sha, "--", "a.txt"]]) assert.equal(key(...a), null, a.join(" "));
  assert.equal(gitMemoKey({ bin: "git", args: ["rev-parse", "HEAD"], cwd: dir, env: { ...process.env, GIT_DIR: "/elsewhere" } }), null);
});

test("agents are looked for at the same time, and listed in the same order", async () => {
  let now = 0, most = 0;
  const slow = (id, ms) => ({ id, kind: "cli", capabilities: () => ({}), async detect() { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, ms)); now--; if (id === "broken") throw new Error("no"); return [{ id, model: "m" }]; }, async probe() { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, ms)); now--; return { installed: true }; }, async invoke() { return { text: "" }; } });
  const gw = await createGateway({ adapters: [slow("first", 60), slow("broken", 5), slow("third", 1)], detect: true, stateDir: false, sharedStateDir: false, env: { PATH: "" } });
  try {
    const mine = gw.detected.filter((d) => ["first", "broken", "third"].includes(d.adapter));
    assert.deepEqual(mine.map((d) => [d.adapter, d.found]), [["first", true], ["broken", false], ["third", true]]);
    assert.ok(most >= 3, `${most} at once`);
    most = 0; const seen = (await gw.doctor()).map((d) => d.adapter).filter((a) => ["first", "broken", "third"].includes(a));
    assert.deepEqual(seen, ["first", "third", "broken"]); assert.ok(most >= 3, `${most} at once`);
  } finally { await gw.close(); }
});

test("Antigravity's models are asked once an hour, doctor asks anew, and a turn still checks it is signed in", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "faster-agy-")), bin = join(cacheDir, "agy.exe"); writeFileSync(bin, "x");
  let asks = 0, out = "gemini-3-pro-high\tPro\ngemini-3-flash\tFlash\n";
  const ctx = (o = {}) => ({ env: { AGY_BIN: bin }, cacheDir, signal: new AbortController().signal, now: Date.now, async spawn() { asks++; return { code: 0, stdout: out, stderr: "" }; }, ...o });
  resetAgyReadiness();
  const first = await agy.detect(ctx()); assert.equal(asks, 1); assert.equal(first.length, 2);
  assert.deepEqual(await agy.detect(ctx()), first); assert.equal(asks, 1, "remembered");
  await agy.detect(ctx({ fresh: true })); assert.equal(asks, 2, "doctor asks anew");
  await agy.detect(ctx({ now: () => Date.now() + 2 * 3600000 })); assert.equal(asks, 3, "after an hour");
  out = ""; assert.match((await agy.detect(ctx({ fresh: true })))[0].skip, /sign in/);
  assert.match((await agy.detect(ctx()))[0].skip, /sign in/, "signed out isn't remembered as signed in");
  assert.equal(readdirSync(cacheDir).filter((f) => /tmp/.test(f)).length, 0);
});

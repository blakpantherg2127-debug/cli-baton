// The open app keeps an answer while nothing changed. What it keeps must never outlive a change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { execFileSync } from "node:child_process";
import { refsStamp } from "../src/git-stamp.js";
import { prReady } from "../src/pr-ready.js";

const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
const commit = (dir, m) => git(dir, "commit", "-q", "--allow-empty", "-m", m);

function repo(...opts) {
  const dir = mkdtempSync(join(tmpdir(), "kept-"));
  execFileSync("git", ["init", "-q", "-b", "main", ...opts, dir], { env, stdio: "pipe" });
  commit(dir, "a"); git(dir, "branch", "work");
  return dir;
}

test("a branch that moves changes the stamp: a local one, one packed away, and origin's", () => {
  const dir = repo();
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  const local = refsStamp(dir, ["work", "main"]), remote = refsStamp(dir, ["work", "origin/main"]);
  assert.ok(local && local === refsStamp(dir, ["work", "main"]), "the same while nothing changes");
  commit(dir, "b"); git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  assert.notEqual(refsStamp(dir, ["work", "main"]), local);
  assert.notEqual(refsStamp(dir, ["work", "origin/main"]), remote);
  git(dir, "pack-refs", "--all");
  const packed = refsStamp(dir, ["work", "main"]);
  commit(dir, "c");
  assert.notEqual(refsStamp(dir, ["work", "main"]), packed);
});

test("where git keeps its branches in another way, or a branch isn't found, nothing is kept", (t) => {
  assert.equal(refsStamp(repo(), ["work", "gone"]), null, "a branch that isn't there: git is asked");
  let dir; try { dir = repo("--ref-format=reftable"); } catch { return t.skip("this git has no reftable"); }
  assert.equal(refsStamp(dir, ["work", "main"]), null);
});

test("gh that couldn't answer is asked again a few minutes later (the computer was offline at the first look)", { skip: process.platform === "win32" && "a stand-in gh would have to be an .exe here" }, async () => {
  const dir = repo(), bin = mkdtempSync(join(tmpdir(), "kept-bin-")), online = join(bin, "online");
  git(dir, "remote", "add", "origin", "https://github.com/x/y.git");
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n[ -e "${online}" ]\n`, { mode: 0o755 });
  const e = { ...process.env }; const path = Object.keys(e).find((k) => k.toUpperCase() === "PATH"), was = e[path]; delete e[path]; e.PATH = bin + delimiter + was;
  const now = Date.now();
  assert.equal((await prReady(dir, e, now)).ok, false);
  writeFileSync(online, "");
  assert.equal((await prReady(dir, e, now + 60000)).ok, false, "not at every refresh");
  assert.equal((await prReady(dir, e, now + 6 * 60000)).ok, true);
});

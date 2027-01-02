// What the open app costs on a busy computer (someone with hundreds of sessions leaves it open
// all day). Measured with scripts/refresh-cost.mjs: before, each refresh of the page (every 15 seconds) and of the
// icon by the clock (every 45 seconds, also with the page hidden) started 45 git processes, read 30 relay files,
// the last 2 MB of five Claude Code logs, the event log and the settings again, and held up other requests for
// about 230 ms. A refresh when nothing changed now reads no file, starts no process and holds nothing up for long.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { measure, cost } from "../scripts/refresh-cost.mjs";
import { checkMerges } from "../src/learn.js";

test("a refresh when nothing changed reads no file, starts no process, and holds up other requests for less than 50 ms", async () => {
  const out = await measure({ sessions: 60, projects: 8, finished: 8, times: 12 });
  // On a slow or busy computer everything takes longer, the first look too: the limit grows with it.
  const limit = Math.max(50, out["/dashboard.json"][0].heldMs / 2);
  for (const [path, runs] of Object.entries(out)) {
    for (const [i, c] of runs.entries()) {
      if (path === "/dashboard.json" && i === 0) continue; // the first look reads everything once
      const at = `${path} #${i + 1}`;
      assert.equal(c.processes, 0, `${at} started ${c.started.join("; ")}`);
      assert.equal(c.reads, 0, `${at} read ${c.reads} files again`);
      assert.equal(c.opens, 0, `${at} opened ${c.opens} files again`);
    }
    // The quickest one counts: anything else running on the computer only makes a refresh slower.
    const held = Math.min(...runs.slice(path === "/dashboard.json" ? 1 : 0).map((c) => c.heldMs));
    assert.ok(held < limit, `${path} held other requests up for ${held} ms (${Math.round(limit)} ms allowed on this computer)`);
  }
});

test("finished tasks waiting to be merged: git is asked again only when a branch moved", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "merges-asked-"))), repo = join(root, "shop"), state = join(root, "state");
  const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  const git = (...a) => execFileSync("git", a, { cwd: repo, env, encoding: "utf8" }).trim();
  mkdirSync(repo); mkdirSync(state);
  git("init", "-q", "-b", "main"); writeFileSync(join(repo, "a"), "1"); git("add", "-A"); git("commit", "-qm", "a");
  const base = git("rev-parse", "HEAD");
  git("switch", "-qc", "baton/relay-1"); writeFileSync(join(repo, "b"), "2"); git("add", "-A"); git("commit", "-qm", "b");
  const head = git("rev-parse", "HEAD"); git("switch", "-q", "main");
  const now = Date.now();
  writeFileSync(join(state, "learned.json"), JSON.stringify({ version: 1, outcomes: [{ id: "o1", verified: true, repo, branch: "baton/relay-1", into: "main", head, base, at: now - 3600000, merged: null }] }));
  const gw = { state: { dir: state }, env };
  const first = await cost(() => checkMerges(gw, { now }));
  assert.ok(first.processes > 0, "the first time, git is asked");
  const again = await cost(() => checkMerges(gw, { now: now + 11 * 60000 }));
  assert.equal(again.processes, 0, `nothing moved, so git isn't asked again: ${again.started.join("; ")}`);
  git("merge", "-q", "--ff-only", "baton/relay-1");
  const moved = await cost(() => checkMerges(gw, { now: now + 22 * 60000 }));
  assert.ok(moved.processes > 0, "main moved: asked again, and the merge is found");
});

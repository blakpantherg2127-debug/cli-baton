// D-194: a relay whose setup leaves links in node_modules pointing nowhere runs setup once more, and
// if they are still broken, starts no agent and says which link and where it points.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { brokenLinks } from "../src/links.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const link = (target, path) => symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");

test("brokenLinks finds links in node_modules (and @scope folders, and a workspace's own) whose target is gone, and only those", () => {
  const dir = mkdtempSync(join(tmpdir(), "links-"));
  const real = join(dir, "packages", "core");
  mkdirSync(real, { recursive: true });
  mkdirSync(join(dir, "node_modules", "@scope"), { recursive: true });
  mkdirSync(join(dir, "packages", "jobs", "node_modules"), { recursive: true });
  link(real, join(dir, "node_modules", "core"));
  link(join(dir, "nowhere", "learn"), join(dir, "node_modules", "@scope", "learn"));
  link(join(dir, "gone"), join(dir, "packages", "jobs", "node_modules", "dep"));
  const found = brokenLinks(dir).sort((a, b) => a.link.localeCompare(b.link));
  assert.deepEqual(found.map((b) => b.link), ["node_modules/@scope/learn", "packages/jobs/node_modules/dep"]);
  assert.equal(found[0].target.toLowerCase(), join(dir, "nowhere", "learn").toLowerCase());
  assert.deepEqual(brokenLinks(real), [], "no node_modules, nothing broken");
});

// A repo whose setup script makes a link to a missing folder on its first `brokenRuns` runs.
async function setup(brokenRuns, log) {
  const dir = mkdtempSync(join(tmpdir(), "relay-links-"));
  const counter = join(mkdtempSync(join(tmpdir(), "links-runs-")), "runs");
  writeFileSync(counter, "0");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length; console.log(n >= 3 ? '# pass 1\\n# fail 0' : 'not ok 1 - needs 3 steps\\n# pass 0\\n# fail 1'); process.exit(n >= 3 ? 0 : 1);\n");
  writeFileSync(join(dir, "setup.js"), `const fs = require('fs'), path = require('path');
const n = Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8')) + 1; fs.writeFileSync(${JSON.stringify(counter)}, String(n));
fs.rmSync('node_modules', { recursive: true, force: true }); fs.mkdirSync('node_modules/@scope', { recursive: true });
const target = n <= ${brokenRuns} ? path.resolve('missing', 'learn') : path.resolve('.');
fs.symlinkSync(target, 'node_modules/@scope/learn', process.platform === 'win32' ? 'junction' : 'dir');
`);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  const clock = { t: Date.parse("2026-12-22T10:00:00Z") };
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => { log.push(req.prompt); writeFileSync(join(req.cwd, "steps.txt"), "a\nb\nc\n"); return { text: "done", usage: { input: 1, output: 1 } }; } };
  const gw = await createGateway({ adapters: [a], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  const go = () => relay(gw, { verifyRequirements: false, out: { write() {} }, id: "lk1", cwd: dir, goal: "Write three steps.", verify: "node check.js", worktree: true, worktreeDir: join(mkdtempSync(join(tmpdir(), "links-wt-"))), setup: "node setup.js", now: () => clock.t, sleep: async () => assert.fail("no wait") });
  return { gw, go, runs: () => Number(readFileSync(counter, "utf8")) };
}

test("relay: setup that leaves a broken link twice starts no agent, and says which link and where it points", async () => {
  const log = [];
  const { gw, go, runs } = await setup(99, log);
  try {
    await assert.rejects(go, (e) => {
      assert.match(e.message, /left a broken link in node_modules, twice: node_modules\/@scope\/learn points to .*missing.*learn, which doesn't exist\. The tests would fail for a reason no agent can fix, so no agent was started/);
      assert.match(e.hint, /Microsoft Store app/);
      return true;
    });
    assert.equal(runs(), 2, "setup ran once more");
    assert.equal(log.length, 0, "no agent turn");
    assert.equal(readRelay(gw, "lk1").status, "unavailable");
  } finally { await gw.close(); }
});

test("relay: a broken link that a second setup run fixes doesn't stop the relay", async () => {
  const log = [];
  const { gw, go, runs } = await setup(1, log);
  try {
    const r = await go();
    assert.equal(r.status, "done", readRelay(gw, "lk1")?.summary);
    assert.equal(runs(), 2);
    assert.equal(log.length, 1);
  } finally { await gw.close(); }
});

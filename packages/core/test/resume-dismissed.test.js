// A relay you dismissed and then resume, or correct after it finished, is yours again: it must
// show on the dashboard. Found by reading the resume path: dismissedAt was kept, so a resumed relay
// ran, and finished, out of sight of "Needs you" and the running list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay, writeRelay } from "../src/relay.js";
import { dashboardReport } from "../src/dashboard.js";

function repo() {
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const dir = mkdtempSync(join(tmpdir(), "resume-dismissed-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nconsole.log('# pass ' + Math.min(n, 2) + '\\n# fail ' + Math.max(0, 2 - n)); if (n < 2) process.exit(1);\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "init");
  return dir;
}
const stepper = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
  async invoke(req) { const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}step\n`); return { text: "ok" }; } };
const quiet = { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, verify: "node check.js", on: ["aa"], sleep: async () => assert.fail("no wait") };

test("a dismissed relay that is corrected after done is no longer dismissed, and needs you again when done", async () => {
  const dir = repo();
  const gw = await createGateway({ adapters: [stepper], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  try {
    assert.equal((await relay(gw, { ...quiet, cwd: dir, goal: "Write two steps." })).status, "done");
    writeRelay(gw, { ...readRelay(gw), dismissedAt: Date.now() });
    assert.ok(readRelay(gw).dismissedAt);
    const again = await relay(gw, { ...quiet, cwd: dir, resume: true, correct: "Write one more step." });
    assert.equal(again.status, "done");
    assert.equal(readRelay(gw).dismissedAt, undefined, "resuming it undoes the dismissal");
    const d = await dashboardReport({ ...gw, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, env: { HOME: mkdtempSync(join(tmpdir(), "rd-home-")) } }, { cwds: [dir], quota: false, sessions: false, learnMerges: false });
    assert.equal(d.finished[0].dismissed, false, "the dashboard shows it again");
  } finally { await gw.close(); }
});

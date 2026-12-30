// What is happening now (D-364): the file or command an agent is on, the latest test count, how long the turn has gone,
// and a quiet line when nothing happened for a while, from the agents' own output. No model calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { activityIn, activityReader } from "../src/activity.js";
import { nowWords, appView } from "../src/app-view.js";
import { createGateway } from "../src/index.js";
import { relay, listRelays } from "../src/relay.js";

const claudeLine = (content, type = "assistant") => JSON.stringify({ type, message: { content } });

test("Claude Code's and Codex's own output says which file, which command, and the last test count", () => {
  assert.deepEqual(activityIn(claudeLine([{ type: "tool_use", name: "Edit", input: { file_path: "/w/src/cart.js" } }]), "claude"), [{ kind: "file", doing: "changing", file: "/w/src/cart.js" }]);
  assert.deepEqual(activityIn(claudeLine([{ type: "tool_use", name: "Bash", input: { command: "npm test" } }]), "claude"), [{ kind: "command", command: "npm test" }]);
  assert.deepEqual(activityIn(claudeLine([{ type: "tool_result", content: [{ type: "text", text: "Tests:  2 failed, 31 passed, 33 total" }] }], "user"), "claude"), [{ kind: "tests", passed: 31, failed: 2 }]);
  assert.deepEqual(activityIn(JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "pytest -q" } }), "codex"), [{ kind: "command", command: "pytest -q" }]);
  assert.deepEqual(activityIn(JSON.stringify({ type: "item.completed", item: { type: "command_execution", aggregated_output: "# pass 9\n# fail 0\n" } }), "codex"), [{ kind: "tests", passed: 9, failed: 0 }]);
  assert.deepEqual(activityIn(JSON.stringify({ type: "item.completed", item: { type: "file_change", changes: [{ path: "a.py", kind: "add" }] } }), "codex"), [{ kind: "file", doing: "writing", file: "a.py" }]);
  assert.deepEqual(activityIn("not json", "claude"), []);
  const seen = [];
  const read = activityReader("claude", (a) => seen.push(a));
  const line = claudeLine([{ type: "tool_use", name: "Write", input: { file_path: "x.js" } }]);
  read(line.slice(0, 10)); read(`${line.slice(10)}\n`);
  assert.equal(seen.length, 1, "a line cut in two chunks counts once");
});

test("the page says it in sentences, with a quiet line after five minutes", () => {
  const now = Date.UTC(2026, 11, 30, 10, 0);
  const w = nowWords({ since: now - 12 * 60000, at: now - 6 * 60000, doing: "changing", file: "src/cart.js", tests: { passed: 31, failed: 2 } }, now);
  assert.deepEqual(w, { since: "This turn has gone 12 minutes.", doing: "Changing src/cart.js.", tests: "Its last test run: 2 of 33 tests fail.", quiet: "Nothing new for 6 minutes: it may be thinking, or a long command may be running." });
  assert.equal(nowWords({ since: now - 60000, at: now - 1000, command: "npm test" }, now).quiet, null);
  const v = appView({ at: now, agents: [], finished: [], relays: [{ project: "shop", goal: "Add the cart", phase: "running", status: "running", agent: "claude-sonnet", turns: 1, live: { since: now - 3 * 60000, at: now - 1000, doing: "changing", file: "src/cart.js", tests: null } }] }, { now });
  assert.match(v.detail, /This turn has gone 3 minutes\. Changing src\/cart\.js\./);
});

test("a relay keeps what its agent is on in its record during the turn, at most every few seconds, and drops it after", async () => {
  const dir = mkdtempSync(join(tmpdir(), "now-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main"); git("config", "user.name", "T"); git("config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "check.js"), "process.exit(require('fs').existsSync('done.txt') ? 0 : 1)\n");
  git("add", "-A"); git("commit", "-qm", "start");
  let during = null;
  const agent = {
    id: "fake", kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req, ctx) {
      ctx.activity?.({ kind: "file", doing: "changing", file: join(req.cwd, "src", "cart.js") });
      ctx.activity?.({ kind: "command", command: `curl -H "Authorization: Bearer ${"s3cr3t".repeat(4)}" example.invalid` });
      ctx.activity?.({ kind: "tests", passed: 3, failed: 1 });
      await new Promise((r) => setTimeout(r, 4600));
      during = listRelays(gw)[0].now;
      writeFileSync(join(req.cwd, "done.txt"), "x");
      return { text: "done", usage: { input: 1, output: 1 } };
    }
  };
  const gw = await createGateway({ adapters: [agent], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { fake: { adapter: "fake", provider: "p" } } } });
  try {
    const r = await relay(gw, { cwd: dir, goal: "Make done.txt", verify: "node check.js", on: ["fake"], verifyRequirements: false, out: { write() {} }, info: () => {}, sleep: async () => {} });
    assert.equal(r.status, "done");
    assert.ok(during, "the record said what the agent was on during the turn");
    assert.equal(during.doing, "running");
    assert.ok(!during.command.includes("s3cr3t"), "a key in a command is hidden");
    assert.deepEqual(during.tests.passed, 3);
    const after = listRelays(gw)[0];
    assert.equal(after.now, undefined, "gone once the turn ended");
  } finally { await gw.close(); }
});

// What is happening now (D-364): the file or command an agent is on, the latest test count, how long the turn has gone,
// and a quiet line when nothing happened for a while, from the agents' own output. No model calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { activityIn, activityReader, testRunOf } from "../src/activity.js";
import { nowWords, appView } from "../src/app-view.js";
import { createGateway } from "../src/index.js";
import { relay, listRelays, writeRelay } from "../src/relay.js";
import { dashboardReport } from "../src/dashboard.js";

const claudeLine = (content, type = "assistant") => JSON.stringify({ type, message: { content } });

test("Claude Code's and Codex's own output says which file, which command, and the last test count", () => {
  assert.deepEqual(activityIn(claudeLine([{ type: "tool_use", name: "Edit", input: { file_path: "/w/src/cart.js" } }]), "claude"), [{ kind: "file", doing: "changing", file: "/w/src/cart.js" }]);
  assert.deepEqual(activityIn(claudeLine([{ type: "tool_use", name: "Bash", input: { command: "npm test" } }]), "claude"), [{ kind: "command", command: "npm test" }]);
  assert.deepEqual(activityIn(claudeLine([{ type: "tool_result", content: [{ type: "text", text: "Tests:  2 failed, 31 passed, 33 total" }] }], "user"), "claude"), [{ kind: "tests", passed: 31, failed: 2, command: null }]);
  assert.deepEqual(activityIn(JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "pytest -q" } }), "codex"), [{ kind: "command", command: "pytest -q" }]);
  assert.deepEqual(activityIn(JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "node --test", aggregated_output: "# pass 9\n# fail 0\n" } }), "codex"), [{ kind: "tests", passed: 9, failed: 0, command: "node --test" }]);
  assert.deepEqual(activityIn(JSON.stringify({ type: "item.completed", item: { type: "file_change", changes: [{ path: "a.py", kind: "add" }] } }), "codex"), [{ kind: "file", doing: "writing", file: "a.py" }]);
  assert.deepEqual(activityIn("not json", "claude"), []);
  const seen = [];
  const read = activityReader("claude", (a) => seen.push(a));
  const line = claudeLine([{ type: "tool_use", name: "Write", input: { file_path: "x.js" } }]);
  read(line.slice(0, 10)); read(`${line.slice(10)}\n`);
  assert.equal(seen.length, 1, "a line cut in two chunks counts once");
});

test("the page says it in short lines, the most useful first; a quiet line takes the first one's place after five minutes", () => {
  const now = Date.UTC(2026, 11, 30, 10, 0);
  const w = nowWords({ since: now - 25 * 60000, at: now - 1000, doing: "changing", file: "src/delivery-date.js", tests: { passed: 31, failed: 2 } }, now);
  assert.deepEqual(w.lines, [{ text: "Changing delivery-date.js", title: "src/delivery-date.js" }, { text: "31 of 33 tests pass" }, { text: "25 minutes so far" }]);
  assert.equal(nowWords({ since: now - 60000, at: now - 1000, tests: { passed: 33, failed: 0 } }, now).lines[0].text, "All 33 tests pass");
  const quiet = nowWords({ since: now - 12 * 60000, at: now - 9 * 60000, command: "npm run build && npm test" }, now);
  assert.deepEqual(quiet.lines[0], { text: "Nothing new for 9 minutes", title: "It may be thinking, or a long command may be running: npm run build && npm test" });
  const long = nowWords({ since: now - 60000, at: now - 1000, command: "npm run build && npm test" }, now);
  assert.deepEqual(long.lines[0], { text: "Running the tests", title: "npm run build && npm test" }, "a command that runs tests says so");
  const other = nowWords({ since: now - 60000, at: now - 1000, command: "python scripts/make_monthly_report.py --input data/orders/2026/december.csv" }, now);
  assert.ok(other.lines[0].text.length <= 40 && other.lines[0].text.startsWith("Running python"), other.lines[0].text);
  assert.equal(other.lines[0].title, "python scripts/make_monthly_report.py --input data/orders/2026/december.csv");
  const v = appView({ at: now, agents: [], finished: [], relays: [{ project: "shop", goal: "Add the cart", phase: "running", status: "running", agent: "claude-sonnet", turns: 1, live: { since: now - 3 * 60000, at: now - 1000, doing: "changing", file: "src/cart.js", tests: null } }] }, { now });
  assert.deepEqual(v.detailLines.map((l) => l.text), ["Changing cart.js", "Turn 2, 3 minutes so far"]);
});

test("a count in a document isn't a test run: only a command that runs tests counts, the relay's own check too", () => {
  const seen = [];
  const read = activityReader("claude", (a) => seen.push(a));
  read(`${claudeLine([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "cat docs/release.md" } }])}\n`);
  read(`${claudeLine([{ type: "tool_result", tool_use_id: "t1", content: "Tests  4 failed | 1263 passed (1267)" }], "user")}\n`);
  read(`${claudeLine([{ type: "tool_use", id: "t2", name: "Bash", input: { command: "cd app && npx vitest run" } }])}\n`);
  read(`${claudeLine([{ type: "tool_result", tool_use_id: "t2", content: "Tests  1 failed | 40 passed (41)" }], "user")}\n`);
  const tests = seen.filter((a) => a.kind === "tests");
  assert.deepEqual(tests.map((t) => t.command), ["cat docs/release.md", "cd app && npx vitest run"], "each count is tied to its command");
  assert.equal(testRunOf(tests[0], "npm test"), null, "cat of a document: not a test run");
  assert.deepEqual(testRunOf(tests[1], "npm test"), { passed: 40, failed: 1 });
  assert.deepEqual(testRunOf({ kind: "tests", passed: 3, failed: 0, command: "node check.js" }, "node check.js"), { passed: 3, failed: 0 }, "the relay's own check");
  assert.equal(testRunOf({ kind: "tests", passed: 3, failed: 0, command: "grep -r Tests ." }, null), null);
  assert.equal(testRunOf({ kind: "tests", passed: 3, failed: 0, command: null }, "npm test"), null, "with no command, it isn't counted");
});

test("after a stop, the notes of the turn before don't come back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "now-old-"));
  const now = Date.now();
  writeRelay({ stateDir: join(dir, ".clibaton") }, { version: 1, id: "o1", branch: "baton/relay-o1", into: "main", repo: dir, goal: "Add the cart", status: "running", startedAt: now - 4 * 3600000, turns: [{ n: 1 }], pid: process.pid,
    inFlight: { target: "claude", startedAt: now - 60000, pid: process.pid }, now: { at: now - 3 * 3600000, doing: "changing", file: "old.js", command: null, tests: { passed: 1, failed: 0 } } });
  const gw = { env: { HOME: mkdtempSync(join(tmpdir(), "h-")) }, stateDir: null, sharedDir: mkdtempSync(join(tmpdir(), "s-")), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] };
  const d = await dashboardReport(gw, { cwds: [dir], quota: false, events: false, sessions: false, learnMerges: false, alive: () => true });
  const live = d.relays[0]?.live;
  assert.ok(live, "the turn is running");
  assert.equal(live.file, null, "the old file isn't said");
  assert.equal(live.tests, null);
  assert.equal(live.at, null);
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
      ctx.activity?.({ kind: "tests", passed: 3, failed: 1, command: "node check.js" }); // the relay's own check
      ctx.activity?.({ kind: "tests", passed: 99, failed: 0, command: "cat CHANGELOG.md" }); // a count in a document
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

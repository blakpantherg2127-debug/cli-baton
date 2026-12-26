// D-257: at the reset, Claude Code wakes the helper agents of a stopped session by itself, with no prompt
// a hook could answer. Seen for real on 2026-12-25: eleven of them went back to work within three seconds,
// in the folder where a relay was finishing the same task. The relay steps aside then, its work committed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { sessionBack } from "../src/session-back.js";

const tmp = (n) => mkdtempSync(join(tmpdir(), n));
const line = (r) => `${JSON.stringify(r)}\n`;
const says = (content, more = {}) => line({ type: "assistant", timestamp: new Date().toISOString(), sessionId: "s1", message: { role: "assistant", model: "claude-opus-5-6", content }, ...more });
const text = (t) => says([{ type: "text", text: t }]);
const uses = (name) => says([{ type: "tool_use", id: "t1", name, input: { file_path: "a.txt" } }]);
const wall = () => says([{ type: "text", text: "You've hit your 5-hour limit" }], { error: "rate_limit", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "You've hit your 5-hour limit" }] }, quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(Date.now() / 1000) + 3600 } });
const woken = () => line({ type: "attachment", isSidechain: true, timestamp: new Date().toISOString(), attachment: { type: "critical_system_reminder", content: "You were paused, maybe for hours, and can go on now." } });
function session() {
  const root = tmp("back-"), main = join(root, "s1.jsonl"), dir = join(root, "s1", "subagents", "workflows", "wf_1");
  mkdirSync(dir, { recursive: true });
  const helper = join(dir, "agent-1.jsonl");
  writeFileSync(main, text("Starting the helpers.") + wall());
  writeFileSync(helper, text("Checking the lessons.") + wall());
  return { main, helper, dir };
}

test("a helper that goes on after its limit means the session is back", () => {
  const s = session(), back = sessionBack(s.main);
  assert.equal(back(), false, "everything stopped");
  appendFileSync(s.helper, woken());
  assert.equal(back(), false, "woken, but it has done nothing yet");
  appendFileSync(s.helper, text("I was paused, so first I'll check what changed."));
  assert.equal(back(), true);
});

test("a helper still finishing up when the relay starts isn't back; one that then stops and goes on is", () => {
  const s = session(), late = join(s.dir, "agent-2.jsonl");
  writeFileSync(late, wall() + text("Woken at an earlier reset."));
  const back = sessionBack(s.main);
  appendFileSync(late, uses("Edit"));
  assert.equal(back(), false, "it never stopped at this limit");
  appendFileSync(late, wall());
  assert.equal(back(), false);
  appendFileSync(late, text("Going on."));
  assert.equal(back(), true);
});

test("asking something in the stopped chat isn't going on with the work; editing a file is", () => {
  const s = session(), back = sessionBack(s.main);
  appendFileSync(s.main, text("The relay is on its second turn.") + uses("Read"));
  assert.equal(back(), false);
  appendFileSync(s.main, wall());
  assert.equal(back(), false, "another limit is not work");
  const cut = uses("Edit");
  appendFileSync(s.main, cut.slice(0, 40));
  assert.equal(back(), false, "half a line, still being written");
  appendFileSync(s.main, cut.slice(40));
  assert.equal(back(), true);
});

test("a new helper that edits files counts, and one that only reads doesn't", () => {
  const s = session(), back = sessionBack(s.main), fresh = join(s.dir, "agent-9.jsonl");
  writeFileSync(fresh, uses("Grep"));
  assert.equal(back(), false);
  appendFileSync(fresh, uses("Write"));
  assert.equal(back(), true);
});

test("a log that is gone or no session at all is never back", () => {
  assert.equal(sessionBack(join(tmp("back-none-"), "nothing.jsonl"))(), false);
});

test("the relay steps aside when the session goes on: its work is committed, nothing restarts it, and --resume still can", { timeout: 60000 }, async () => {
  const s = session(), dir = tmp("back-repo-"), git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nconsole.log('# pass ' + Math.min(n, 2) + '\\n# fail ' + Math.max(0, 2 - n)); if (n < 2) process.exit(1);\n");
  git("add", "-A"); git("commit", "-q", "-m", "init");
  writeFileSync(s.main, line({ type: "user", timestamp: new Date().toISOString(), sessionId: "s1", cwd: dir, message: { role: "user", content: "Write two steps in steps.txt." } }) + text("Starting the helpers.") + wall());
  let turns = 0;
  const bb = { id: "bb", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
    async invoke(req, ctx) {
      turns++;
      writeFileSync(join(req.cwd, "steps.txt"), `${readFileSync(join(req.cwd, "steps.txt"), "utf8")}step\n`);
      if (turns > 1) return { text: "Did the second step." };
      appendFileSync(s.helper, woken() + text("I was paused, so first I'll check what changed."));
      // A long turn, until someone stops it.
      return await new Promise((_, no) => { const t = setTimeout(() => no(new Error("nobody stopped the turn")), 20000); ctx.signal.addEventListener("abort", () => { clearTimeout(t); no(Object.assign(new Error("cancelled"), { code: "CANCELLED" })); }); });
    } };
  const gw = await createGateway({ adapters: [bb], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { bb: { adapter: "bb", provider: "bb" } } } });
  const said = [], notes = [], o = { verifyRequirements: false, learn: false, baseline: false, info: (m) => said.push(m), verify: "node check.js", on: ["bb"], cwd: dir, sessionBackMs: 2500 }; // longer than the turn takes to begin: what happens before the first look counts too (found on CI)
  try {
    const r = await relay(gw, { ...o, pickup: true, from: "claude", file: s.main, notify: (n) => notes.push(n) });
    assert.equal(r.status, "paused", said.join("\n"));
    const st = readRelay(gw);
    assert.ok(st.steppedAside?.at);
    assert.equal(st.pausedAll, undefined, "`cli-baton resume` leaves it alone");
    assert.match(said.join("\n"), /Claude Code is working on this again/);
    assert.match(notes.map((n) => n.message).join("\n"), /Claude Code is working on this again/);
    assert.equal(git("status", "--porcelain", "--", ".", ":(exclude).clibaton"), "", "the half-done turn is committed");
    assert.equal(readFileSync(join(dir, "steps.txt"), "utf8").trim(), "step");
    assert.equal(git("branch", "--show-current"), st.branch, "Claude goes on from the relay's work");
    const again = await relay(gw, { ...o, resume: true });
    assert.equal(again.status, "done", said.join("\n"));
    assert.equal(readRelay(gw).steppedAside, undefined);
    assert.equal(readRelay(gw).crashes ?? 0, 0);
  } finally { await gw.close(); }
});

// What a review on the maintainer's real logs found in D-162–D-164, each in the real shape (D-165).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { Session } from "../src/sessions.js";
import { buildSkeleton, notAFact } from "../src/handoff.js";
import { fromClaudeCode, fromCodexRollout } from "../src/spec.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
function repo(name, files) {
  const d = mkdtempSync(join(tmpdir(), `${name}-`));
  git(d, "init", "-q", "-b", "main"); git(d, "config", "user.name", "T"); git(d, "config", "user.email", "t@example.invalid");
  for (const [f, body] of Object.entries(files)) { mkdirSync(join(d, f, ".."), { recursive: true }); writeFileSync(join(d, f), body); }
  git(d, "add", "-A"); git(d, "commit", "-qm", "init");
  return d;
}
const claudeLog = (cwd, text) => [
  { type: "user", timestamp: "2026-12-19T09:00:00Z", sessionId: "s1", cwd, message: { role: "user", content: "Fix the parser in src/parse.js." } },
  { type: "assistant", timestamp: "2026-12-19T09:01:00Z", sessionId: "s1", cwd, message: { role: "assistant", model: "m", content: [{ type: "text", text }] } }
].map((r) => JSON.stringify(r)).join("\n");

test("the code map is of the session's own project: none from another folder, one in a clone of it", async () => {
  const project = repo("proj", { "src/parse.js": "export function parse(s) { return s; }\n" });
  const other = repo("other", { "src/parse.js": "export function somethingElse() {}\n" });
  const clone = mkdtempSync(join(tmpdir(), "clone-")); git(clone, "clone", "-q", project, ".");
  const gw = await createGateway({ detect: false, stateDir: join(mkdtempSync(join(tmpdir(), "st-")), ".clibaton"), sharedStateDir: false, config: { targets: {} } });
  try {
    const r = gw.sessions.import(claudeLog(project, "Changed src/parse.js so parse() trims its input."), { from: "claude", id: "map-1" });
    const s = gw.sessionStore.load(r.id);
    assert.equal(await gw.codeMapFor(s, { cwd: other, budget: 32000 }), null, "another repository's files are never mapped");
    assert.match(String(await gw.codeMapFor(s, { cwd: clone, budget: 32000 })), /src\/parse\.js: parse:1/, "a clone of the session's project is mapped");
    assert.match(String(await gw.codeMapFor(s, { cwd: project, budget: 32000 })), /src\/parse\.js: parse:1/);
  } finally { await gw.close(); }
});

test("routine records Claude Code and Codex write aren't reported as unknown (seen in 50 real logs)", () => {
  const routine = ["api-request", "api-request-blob", "atis-latch", "last-prompt", "cost-state", "tools-used", "session-owner", "mode", "file-history-delta", "ai-title"];
  const claude = [claudeLog("C:\\proj", "Done."), ...routine.map((type) => JSON.stringify({ type, timestamp: "2026-12-19T09:02:00Z", sessionId: "s1" }))].join("\n");
  assert.equal(fromClaudeCode(claude).unknownRecords.count, 0);
  const meta = JSON.stringify({ timestamp: "2026-12-19T09:00:00Z", type: "session_meta", payload: { id: "t1", cwd: "C:\\proj" } });
  const codex = [meta,
    JSON.stringify({ timestamp: "2026-12-19T09:00:01Z", type: "token_usage_record", payload: {} }),
    JSON.stringify({ timestamp: "2026-12-19T09:00:02Z", type: "world_state", payload: {} }),
    JSON.stringify({ timestamp: "2026-12-19T09:00:03Z", type: "event_msg", payload: { type: "item_completed" } }),
    JSON.stringify({ timestamp: "2026-12-19T09:00:04Z", type: "response_item", payload: { type: "agent_message", content: [] } })].join("\n");
  assert.equal(fromCodexRollout(codex).unknownRecords.count, 0);
});

test("Codex's own /goal (thread_goal_updated) is the handoff's goal, with its character references decoded", () => {
  const rec = (o) => JSON.stringify(o);
  const log = [
    rec({ timestamp: "2026-12-16T15:29:00Z", type: "session_meta", payload: { id: "t1", cwd: "C:\\proj" } }),
    rec({ timestamp: "2026-12-16T15:29:01Z", type: "event_msg", payload: { type: "thread_goal_updated", goal: { objective: "&#x20;go ahead and fix all 3 issues and prove it on a real project", status: "active" } } }),
    rec({ timestamp: "2026-12-16T15:29:02Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "WHATS your honest assessment?" }] } }),
    rec({ timestamp: "2026-12-16T15:29:30Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "It holds up on two of three issues." }] } })
  ].join("\n");
  const s = new Session("t");
  for (const r of fromCodexRollout(log)) if (r.type === "turn" || r.type === "note") s.apply(r);
  assert.equal(buildSkeleton(s).goal, "go ahead and fix all 3 issues and prove it on a real project");
});

test("noise seen on real long sessions isn't a decision or a fact; real ones still are", () => {
  for (const t of ["While CI finishes, I'll start step 4, the final report.", "CI for #119, the junction fix, with one Windows job left.",
    "[PR #125](https://github.com/o/r/pull/125) is open and testing the combination.", "I'm stopped here: this session still can't run any command.",
    "Shell quoting tripped; switching to the Write tool for the test files."]) assert.equal(notAFact(t, false), true, t);
  for (const t of ["We keep the old /export.json endpoint for one release.", "The parser drops rows whose id is missing, in src/parse.js."]) assert.equal(notAFact(t, false), false, t);
  const s = new Session("u");
  s.apply({ type: "turn", role: "user", text: "LETS DO A PRODUCT TEST I HAVE 99 PERSCENT USAGE ON MY 5 HOUR LIMIT USING WHAT WE BUILT TRANSFER A TASK TO CODEX LETS SEE IF IT REAL WORKS ," });
  s.apply({ type: "turn", role: "assistant", text: "Handing it to Codex now.", target: "x" });
  assert.ok(!buildSkeleton(s).facts.some((f) => /PRODUCT TEST/.test(f)), "a long request with numbers in it is the request, not a fact");
});

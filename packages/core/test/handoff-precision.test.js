// Cleaner handoffs on long sessions (D-162). On real long sessions the handoff's Decisions and Facts
// picked up markdown table rows, status lines, the agent's narration, the user's requests repeated as
// facts, quoted lists from a compaction summary, and sentences cut off mid-word. The precision eval
// (eval/precision) scores six labelled long sessions; these tests hold its numbers and each rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Session } from "../src/sessions.js";
import { buildSkeleton, clip, notAFact } from "../src/handoff.js";
import { scorePrecision } from "../eval/precision/score.js";

const session = (turns) => { const s = new Session("t"); for (const [role, text] of turns) s.apply({ type: "turn", role, text, ...(role === "assistant" ? { target: "x" } : {}) }); return s; };

test("precision eval: most of Decisions and Facts is real, no real item is lost, nothing is cut mid-word", () => {
  const r = scorePrecision();
  assert.equal(r.sessions.length >= 6, true);
  assert.equal(r.unlabelled, 0, "every extracted item maps to a labelled sentence");
  assert.ok(r.precision >= 0.9, `precision ${(r.precision * 100).toFixed(1)}% (was 38.3% before D-162)`);
  assert.ok(r.recall >= 0.95, `recall ${(r.recall * 100).toFixed(1)}% must not drop (95.2% before D-162)`);
  assert.equal(r.cut, 0, "no item is cut in the middle of a word");
});

test("table rows, status lines, narration and echoes of the request are never decisions or facts", () => {
  const sk = buildSkeleton(session([
    ["user", "We're releasing 0.3.0 this week. Never force-push main. Can you get the seven PRs green?"],
    ["assistant", "Here's where they stand:\n| PR | What | CI |\n| --- | --- | --- |\n| #119 | worktree removal on junctions | 7 pass, Windows running |\nAll seven PRs are waiting on CI."],
    ["assistant", "Instead I'll prove it in CI. Run 4: 328 passed, 1 failed, Windows still running. The release branch is release/0.3, cut from main at 94d2bb9."],
    ["user", "Fix #121 and push. Keep the Windows matrix on Node 22 and 24."],
    ["assistant", "You asked me to fix #121. That matches the CI rate. Pushed the fix to #121."]
  ]));
  const listed = [...sk.decisions, ...sk.facts];
  for (const junk of ["| #119", "All seven PRs are waiting on CI", "Instead I'll prove it in CI", "Run 4:", "Can you get", "Fix #121 and push", "You asked me", "That matches", "Pushed the fix"]) {
    assert.ok(!listed.some((x) => x.includes(junk)), `${junk} is not a decision or fact: ${JSON.stringify(listed)}`);
  }
  for (const keep of ["Never force-push main.", "Keep the Windows matrix on Node 22 and 24.", "The release branch is release/0.3, cut from main at 94d2bb9."]) assert.ok(listed.includes(keep), `${keep} stays: ${JSON.stringify(listed)}`);
});

test("a request to do something now isn't a fact; a lasting instruction is", () => {
  for (const s of ["Fix #121 and push.", "Open the PR.", "Great, open the PR.", "And open the PR when it's ready.", "Find out why and fix it.", "Look at the workflow and speed it up.", "Can you also handle rate limits?"]) assert.equal(notAFact(s, true), true, s);
  for (const s of ["Never force-push main.", "Don't touch the Windows CI matrix; it stays on Node 22 and 24.", "Use the same lock file, src/lock.js, instead of a new mechanism.", "Hold #123 until Rowan has tried it.", "Split the slow e2e tests into their own job."]) assert.equal(notAFact(s, true), false, s);
  for (const s of ["Run 3: 321 passed, 0 failed.", "Still waiting on the Windows job for #120.", "You want exports over 100,000 rows to stream.", "That looks good."]) assert.equal(notAFact(s, false), true, s);
  assert.equal(notAFact("The orders table has 42 million rows.", false), false);
});

test("a compaction summary's quoted lines are not decisions", () => {
  const summary = `This session is being continued from a previous conversation that ran out of context.\n\nSummary:\n1. Primary Request and Intent:\n   Add CSV export.\n5. Problem Solving:\n   Decided to keep the old /export.json endpoint for one release.\n   - "Decided: just make it stream, the big ones crash"\n7. Pending Tasks:\n   - Add a progress bar`;
  const sk = buildSkeleton(session([["system", summary], ["user", "Continue."]]));
  assert.deepEqual(sk.decisions, ["Decided to keep the old /export.json endpoint for one release."]);
});

test("clip never cuts in the middle of a word", () => {
  const long = "We decided to version the webhook payloads separately from the REST API, because partners upgrade their receivers on a different schedule from their clients.";
  const c = clip(long, 60);
  assert.ok(c.length <= 60);
  assert.equal(c, "We decided to version the webhook payloads separately from…");
  assert.equal(clip("short", 60), "short");
  // One long token (a path): cut at its punctuation, not mid-name.
  assert.equal(clip("see packages/core/src/adapters/claude-stream-parser.js for details", 40), "see packages/core/src/adapters/claude…");
});

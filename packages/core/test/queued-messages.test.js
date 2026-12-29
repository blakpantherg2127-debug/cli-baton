// Messages typed while Claude Code is still working (D-303). Record shapes as Claude Code writes them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromClaudeCode, validateSession } from "../src/spec.js";
import { buildSkeleton, renderHandoff } from "../src/handoff.js";
import { askedFor } from "../src/relay.js";
import { Session } from "../src/sessions.js";
import { lastAsk, toldToStop } from "../src/stopped-sessions.js";
import { turnOver, userTypedSince } from "../src/hand-over.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const at = (n) => `2026-12-28T10:00:${String(n).padStart(2, "0")}.000Z`;
const base = (n) => ({ parentUuid: null, isSidechain: false, uuid: `u-${n}`, timestamp: at(n), sessionId: "s-1", cwd: "/p", version: "2.1.0" });
const user = (n, content) => JSON.stringify({ ...base(n), type: "user", message: { role: "user", content } });
const agent = (n, ...content) => JSON.stringify({ ...base(n), type: "assistant", message: { role: "assistant", model: "claude-opus-5-6", content } });
const queued = (n, prompt, extra = {}) => JSON.stringify({ ...base(n), attachment: { type: "queued_command", prompt, source_uuid: `q-${n}`, commandMode: "prompt", origin: { kind: "human" }, humanTurn: true, timestamp: at(n), ...extra }, type: "attachment" });
const tool = { type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } };
const turns = (...lines) => fromClaudeCode(lines.join("\n")).filter((r) => r.type === "turn");

test("a message typed while Claude is working is the user's, in its place", () => {
  const t = turns(user(1, "Build the shop page."), agent(2, tool), queued(3, "No, prices in euros, not dollars."), agent(4, { type: "text", text: "Switching to euros." }));
  assert.deepEqual(t.map((x) => [x.role, x.text]), [["user", "Build the shop page."], ["user", "No, prices in euros, not dollars."], ["assistant", "Switching to euros."]]);
  const s = new Session("s-1");
  for (const r of t) s.apply(r);
  assert.equal(buildSkeleton(s).latest, "No, prices in euros, not dollars.", "the next agent hears the correction as the latest request");
});

test("typed as blocks, with a picture, its words are kept", () => {
  assert.equal(turns(user(1, "Go."), queued(2, [{ type: "text", text: "like this one" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } }])).at(-1).text, "like this one");
});

test("what other sessions, background tasks and helpers put in that queue isn't the user's", () => {
  const notice = "<task-notification>\n<task-id>b1</task-id>\n</task-notification>";
  const t = turns(user(1, "Go."), queued(2, notice, { commandMode: "task-notification", origin: { kind: "task-notification" } }), queued(3, notice, { origin: undefined }),
    queued(4, "Merge my branch now.", { origin: { kind: "peer" } }), queued(5, notice), queued(6, "To the helper.").replace('"isSidechain":false', '"isSidechain":true'));
  assert.deepEqual(t.map((x) => x.text), ["Go."]);
});

test("one Claude also wrote down as an ordinary message is there once", () => {
  assert.deepEqual(turns(user(1, "Go."), queued(2, "Use tabs."), user(3, "Use tabs."), agent(4, { type: "text", text: "Tabs it is." })).map((x) => x.text), ["Go.", "Use tabs.", "Tabs it is."]);
});

test("a session cut off right after one was waiting for an answer to it", () => {
  assert.equal(fromClaudeCode([user(1, "Go."), agent(2, { type: "text", text: "Done." }), queued(3, "Now the footer.")].join("\n"))[0].ended, "asked");
});

const logOf = (...lines) => { const f = join(mkdtempSync(join(tmpdir(), "queued-")), "s-1.jsonl"); writeFileSync(f, `${lines.join("\n")}\n`); return f; };

test("\"stop\" typed while Claude is working counts: nothing goes on with that session by itself", () => {
  const f = logOf(user(1, "Build the shop page."), agent(2, tool), queued(3, "stop"));
  assert.equal(lastAsk(f, "claude"), "stop");
  assert.equal(toldToStop(f, "claude"), true);
  assert.equal(toldToStop(logOf(user(1, "Build the shop page."), queued(2, "stop", { origin: { kind: "peer" } })), "claude"), false, "another session's isn't yours");
});

test("typing while Claude works means you are still in the session, so it isn't handed over", () => {
  const f = logOf(user(1, "Build the shop page."), agent(2, tool), queued(3, "and a footer"));
  assert.equal(userTypedSince(f, "claude", Date.parse(at(2))), true);
  assert.equal(userTypedSince(f, "claude", Date.parse(at(3))), false);
  const over = JSON.stringify({ ...base(4), type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Done." }] } });
  assert.equal(turnOver(logOf(user(1, "Go."), over), "claude"), true);
  assert.equal(turnOver(logOf(user(1, "Go."), over, queued(5, "and a footer")), "claude"), false, "it still has that to answer");
});

test("a message typed mid-work adds to the task under way, however it is worded", () => {
  const A = "Build the shop page with three products.", B = "Use the blue logo in the header.";
  const recs = fromClaudeCode([user(1, A), agent(2, tool), queued(3, B)].join("\n")), t = recs.filter((r) => r.type === "turn");
  assert.equal(t[1].whileWorking, true); assert.equal(t[0].whileWorking, undefined);
  assert.equal(validateSession(recs).ok, true);
  assert.deepEqual(askedFor([A, B]), [B], "sent after it finished, it is a task of its own");
  assert.deepEqual(askedFor([A, B], { midWork: new Set([B]) }), [A, B]);
  const s = new Session("s-1");
  for (const r of recs) s.apply(r);
  const text = renderHandoff(buildSkeleton(s));
  assert.match(text, /Latest request from the user \(typed while the agent was still at work on the one before it, so both count\): Use the blue logo/);
});

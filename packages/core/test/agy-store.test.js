// Antigravity's sessions, read from its own files (D-398): its app's and its terminal version's, a person's apart from
// a program's, and the limit one stopped at. Made as the real 1.6.7 writes them (test/fakes/agy-store.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agyAsk, agyRecords, agySessions, agyWall } from "../src/agy-store.js";
import { logHealth, logHealthLines } from "../src/log-health.js";
import { firstMessage } from "../src/interactive.js";
import { validateSession } from "../src/spec.js";
import { addConversation } from "./fakes/agy-store.mjs";

const NOW = Math.floor(Date.now() / 1000) * 1000, MIN = 60000, HOUR = 60 * MIN;
const place = () => { const home = realpathSync.native(mkdtempSync(join(tmpdir(), "agy-store-"))), cwd = join(home, "my shop"); mkdirSync(cwd); return { home, cwd, env: { HOME: home, USERPROFILE: home } }; };

test("the app's sessions and the terminal's are found with their folder, and a program's calls are told apart", () => {
  const { home, cwd, env } = place();
  assert.deepEqual(agySessions(env), [], "no Antigravity here");
  addConversation(home, { id: "app-1", app: true, cwd, title: "Delivery date", steps: [{ at: NOW - 3 * MIN, asked: "Show the delivery date" }] });
  addConversation(home, { id: "term-1", cwd, typed: ["add a cart"], steps: [{ at: NOW - 2 * MIN, asked: "add a cart" }] });
  addConversation(home, { id: "robot-1", cwd, steps: [{ at: NOW - MIN, asked: "You are the translation engine for the shop." }] });
  const all = agySessions(env);
  assert.deepEqual(all.map((s) => [s.id, s.person, s.cwd, s.at]), [["robot-1", false, cwd, NOW - MIN], ["term-1", true, cwd, NOW - 2 * MIN], ["app-1", true, cwd, NOW - 3 * MIN]]);
  assert.equal(all[0].preview, "You are the translation engine for the shop.");
  assert.deepEqual(agySessions(env, { since: NOW - 2.5 * MIN }).map((s) => s.id), ["robot-1", "term-1"]);
  addConversation(home, { id: "new-1", app: true, cwd, steps: [], savedAt: NOW });
  assert.equal(agySessions(env).length, 3, "one just opened, with nothing in it yet");
  // `cli-baton continue` opened it for somebody, who typed nothing yet.
  addConversation(home, { id: "opened-1", cwd, steps: [{ at: NOW + MIN, asked: firstMessage("") }] });
  assert.deepEqual([agySessions(env)[0].id, agySessions(env)[0].person], ["opened-1", true]);
});

test("a session's words, edits and commands become records with their own times", () => {
  const { home, cwd, env } = place(), edited = join(cwd, "src", "cart.js");
  const { file } = addConversation(home, { id: "0a1b2c3d-0000-4000-8000-000000000001", app: true, cwd, steps: [
    { at: NOW - 9 * MIN, asked: "Show the delivery date at checkout." },
    { at: NOW - 8 * MIN, tool: "read_file", with: { Path: edited } }, { at: NOW - 8 * MIN + 1, did: true },
    { at: NOW - 7 * MIN, tool: "edit_file", with: { Path: edited, Target: "a", Replacement: "b" } },
    { at: NOW - 6 * MIN, tool: "write_to_file", with: { TargetFile: join(cwd, "src", "date.js"), CodeContent: "x" } },
    { at: NOW - 5 * MIN, tool: "run_command", with: { CommandLine: "npm test", toolSummary: "Run tests" } },
    { at: NOW - 4 * MIN, tool: "update_steps", with: { steps: [{ title: "the date", status: "completed" }] } },
    { at: NOW - 3 * MIN, said: "The date shows. Next: the cart." },
    { at: NOW - 2 * MIN, limit: NOW + 3 * HOUR }
  ] });
  const recs = agyRecords(file, { cwd });
  assert.deepEqual(recs.filter((r) => r.type === "turn").map((r) => [r.role, r.text, Date.parse(r.ts)]), [["user", "Show the delivery date at checkout.", NOW - 9 * MIN], ["assistant", "The date shows. Next: the cart.", NOW - 3 * MIN]]);
  assert.deepEqual(recs.filter((r) => r.type === "file").map((r) => r.path), [edited, join(cwd, "src", "date.js")]);
  assert.deepEqual(recs.filter((r) => r.type === "command").map((r) => r.command), ["npm test"]);
  assert.deepEqual(recs.find((r) => r.type === "workspace").todos, [{ text: "the date", status: "completed" }]);
  assert.equal(recs[0].id, "agy-0a1b2c3d");
  assert.equal(recs[0].cwd, cwd);
  assert.deepEqual(recs.at(-1), { type: "native", ts: new Date(NOW - 2 * MIN).toISOString(), actor: { tool: "agy" }, id: "0a1b2c3d-0000-4000-8000-000000000001", kind: "session" });
  assert.equal(validateSession(recs).ok, true, JSON.stringify(validateSession(recs)));
  assert.equal(recs.unknownRecords.count, 0);
  assert.equal(agyAsk(file), "Show the delivery date at checkout.");
  assert.deepEqual(readdirSync(dirname(file)), ["0a1b2c3d-0000-4000-8000-000000000001.db"], "reading it leaves nothing behind next to it");
});

test("it stopped at its limit when that is its last step; with the time it resets and the model", () => {
  const { home, cwd, env } = place(), until = NOW + 108 * HOUR;
  const one = (o) => agySessions(env).find((s) => s.id === o.id);
  const stopped = { id: "a", cwd, app: true, steps: [{ at: NOW - 9 * MIN, asked: "go" }, { at: NOW - 8 * MIN, limit: until, model: "claude-opus-4-6-thinking" }] };
  addConversation(home, stopped);
  const w = agyWall(one(stopped));
  assert.deepEqual([w.tool, w.until, w.ts, w.cwd, w.sessionId, w.model], ["agy", until, NOW - 8 * MIN, cwd, "a", "claude-opus-4-6-thinking"]);
  // It went on after the reset: no longer stopped.
  addConversation(home, { id: "a", cwd, app: true, steps: [{ at: NOW - MIN, said: "Carrying on." }] });
  assert.equal(agyWall(one(stopped)), null);
  for (const [id, last] of [["b", { error: "Our servers are experiencing high traffic right now, please try again in a minute." }], ["c", { asked: 'why does it say "Individual quota reached. Resets in 3h0m0s."?' }], ["d", { said: "All done." }]]) {
    addConversation(home, { id, cwd, app: true, steps: [{ at: NOW - 2 * MIN, asked: "go" }, { at: NOW - MIN, ...last }] });
    assert.equal(agyWall(one({ id })), null, id);
  }
});

test("read while Antigravity has it open, and files in another format are no sessions, not a crash", () => {
  const { home, cwd, env } = place();
  const live = addConversation(home, { id: "open-1", app: true, cwd, keepOpen: true, steps: [{ at: NOW, asked: "still going" }] });
  try { assert.equal(agyAsk(agySessions(env)[0].file), "still going"); } finally { live.close(); }
  const other = place(), dir = join(other.home, ".gemini", "antigravity");
  mkdirSync(join(dir, "conversations"), { recursive: true });
  writeFileSync(join(dir, "conversation_summaries.db"), "not a database");
  assert.deepEqual(agySessions(other.env), []);
  writeFileSync(join(dir, "conversations", "x.db"), "not one either");
  assert.equal(agyWall({ id: "x", file: join(dir, "conversations", "x.db"), cwd }), null);
  assert.deepEqual(agyRecords(join(dir, "conversations", "x.db"), { cwd }), []);
  rmSync(other.home, { recursive: true, force: true });
});

test("doctor says whether cli-baton still reads Antigravity's files, and what changed in them", () => {
  const { home, cwd, env } = place(), line = (e) => logHealthLines(logHealth(e).filter((x) => x.tool === "agy"))[0];
  addConversation(home, { id: "app-1", app: true, cwd, steps: [{ at: NOW - MIN, asked: "Show the delivery date" }, { at: NOW, said: "Done." }] });
  assert.match(line(env), /^✓ Antigravity log, .*: cli-baton knows every kind of record in it \(2 turns read\)$/);
  addConversation(home, { id: "app-1", app: true, cwd, steps: [{ at: NOW, kind: 777 }] });
  assert.match(line(env), /^! Antigravity log, .*step 777.*Its format may have changed; handoffs still use the 2 turns it could read\.$/);
  // Another version's list, or steps written in another way: said, since a limit there can't be noticed either.
  const list = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(join(home, ".gemini", "antigravity", "conversation_summaries.db"));
  list.exec("ALTER TABLE conversation_summaries RENAME COLUMN workspace_uris TO folders"); list.close();
  assert.match(line(env), /^! Antigravity log, .*: cli-baton couldn't read it: .*workspace_uris/);
  const p = place();
  addConversation(p.home, { id: "app-2", app: true, cwd: p.cwd, steps: [{ at: NOW, kind: 14 }] });
  assert.match(line(p.env), /^! Antigravity log, .*: cli-baton couldn't read it: nothing in its newest session could be read/);
});

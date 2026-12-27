// Coming back (D-270): when you return to the first agent, it sees in a few lines what the other one did and
// what is left; and undo can go back to a chosen checkpoint, not only the start. Temp folders, the hidden
// history of a folder without git, and relay records written as a relay writes them. No agent runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { backNote, restartAnswer, undoneHere } from "../src/restart-check.js";
import { startJob, endJob, projectStateDir } from "../src/plain-folder.js";
import { runProcess } from "../src/process.js";
import { writeRelay } from "../src/relay.js";
import { checkpointsOf, prepareUndoTo, runUndoTo, renderCheckpoints, renderUndoToPlan, prepareUndo, runUndo } from "../src/changes.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const shared = mkdtempSync(join(tmpdir(), "back-shared-"));
process.env.CLI_BATON_STATE_DIR = shared;
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const T = Date.parse("2026-12-27T10:00:00Z");

test("the note: who worked, how many turns, the tests, how it ended, what is left, where the work is", () => {
  const st = { pickedUp: { tool: "claude" }, branch: "baton/relay-7", status: "stuck", summary: "Two tests still fail in the parser. Details follow.", stillOpen: ["fix the parser's escape handling", "add the CSV export", "update the docs", "a fourth"], turns: [{ target: "codex", tests: { passed: 10, failed: 2 } }, { target: "codex" }] };
  const n = backNote(st);
  assert.match(n, /^While you were at your usage limit, Codex worked on this task on branch baton\/relay-7: 2 turns, 2 tests failing\. It stopped before it was finished\./);
  assert.match(n, /Its last word: Two tests still fail in the parser\.\n/);
  assert.match(n, /Still open: fix the parser's escape handling; add the CSV export; update the docs; …/);
  assert.match(n, /git log --oneline -2 baton\/relay-7/);
  assert.ok(n.split("\n").length <= 6, "a few lines");
  const plain = backNote({ plain: "/home/me/recipes", status: "done", verification: { ok: true }, turns: [{ target: "claude-opus", tests: { passed: 3, failed: 0 } }] });
  assert.match(plain, /Claude Code worked on this task in recipes: 1 turn, tests passing\. It finished, and the check found everything you asked for\./);
  assert.match(plain, /cli-baton undo --list/);
});

function session(relay) {
  const cwd = tmp("back-session-"), transcript_path = join(cwd, "log.jsonl");
  mkdirSync(join(cwd, ".git")); mkdirSync(join(cwd, ".clibaton"));
  writeFileSync(transcript_path, JSON.stringify({ type: "assistant", error: "rate_limit", quotaLimits: { status: "rejected", resetsAt: Math.floor(T / 1000) + 3600 }, timestamp: new Date(T).toISOString(), cwd, sessionId: "s1", message: { content: [{ type: "text", text: "limit" }] } }) + "\n");
  writeFileSync(join(cwd, ".clibaton", "relay.json"), JSON.stringify({ status: "done", pid: 1, branch: "baton/relay-1", startedAt: T + 5000, pickedUp: { tool: "claude", nativeId: "s1" }, summary: "All tests pass.", turns: [{ target: "codex", tests: { passed: 4, failed: 0 } }], ...relay }));
  return { cwd, input: { hook_event_name: "UserPromptSubmit", prompt: "ok, where are we?", session_id: "s1", cwd, transcript_path } };
}

test("Claude Code, back in the session a relay took over: your first prompt goes through, with the note, once", () => {
  const s = session();
  const r = restartAnswer(s.input);
  assert.equal(r.decision, undefined, "your prompt is never stopped");
  assert.match(r.hookSpecificOutput.additionalContext, /Codex worked on this task on branch baton\/relay-1: 1 turn, tests passing/);
  assert.equal(restartAnswer(s.input), null, "once per relay");
  // While the relay is still at work, nothing is added: it hasn't finished.
  const busy = session({ status: "running", pid: process.pid });
  assert.equal(restartAnswer(busy.input), null);
  // A relay from before this limit says nothing about this one.
  const old = session({ startedAt: T - 60000 });
  assert.equal(restartAnswer(old.input), null);
});

async function relayedFolder() {
  const root = join(tmp("back-folder-"), "notes");
  mkdirSync(root);
  writeFileSync(join(root, "a.txt"), "start\n");
  writeFileSync(join(root, "keep.txt"), "mine\n");
  await startJob(root);
  const git = async (...args) => { const r = await runProcess({ bin: "git", args, cwd: root, timeoutMs: 30000 }); assert.equal(r.code, 0, String(r.stderr)); return String(r.stdout).trim(); };
  const turn = async (n, files) => { for (const [f, b] of Object.entries(files)) { if (b == null) rmSync(join(root, f)); else writeFileSync(join(root, f), b); } await git("add", "-A"); await git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", `turn ${n}`); return git("rev-parse", "HEAD"); };
  const c1 = await turn(1, { "a.txt": "turn one\n", "b.txt": "added in one\n" });
  const c2 = await turn(2, { "a.txt": "turn two\n", "c.txt": "added in two\n", "b.txt": null });
  await endJob(root);
  writeRelay({ stateDir: projectStateDir(root) }, { version: 1, plain: root, status: "done", startedAt: T, branch: "main", turns: [{ n: 1, target: "codex", commit: c1, at: T + 60000, tests: { passed: 1, failed: 1 } }, { n: 2, target: "claude-sonnet", commit: c2, at: T + 120000, tests: { passed: 2, failed: 0 } }] });
  return root;
}
const files = (root) => Object.fromEntries(["a.txt", "b.txt", "c.txt", "keep.txt"].map((f) => [f, existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : null]));

test("undo to a chosen checkpoint: after any turn, or before the start, and forward again", async () => {
  const root = await relayedFolder();
  const c = checkpointsOf(root);
  assert.deepEqual(c.list.map((x) => x.n), [0, 1, 2]);
  assert.match(renderCheckpoints(c), / 1 {2}after turn 1 by Codex, .*tests 1 passing, 1 failing/);
  assert.match(renderCheckpoints(c), / 2 {2}after turn 2 by Claude Code, .*\(where it stopped\)/);
  let p = await prepareUndoTo(root, 1);
  assert.match(renderUndoToPlan(p), /back as it was after turn 1 by Codex/);
  await runUndoTo(p);
  assert.deepEqual(files(root), { "a.txt": "turn one\n", "b.txt": "added in one\n", "c.txt": null, "keep.txt": "mine\n" });
  await runUndoTo(await prepareUndoTo(root, 2));
  assert.deepEqual(files(root), { "a.txt": "turn two\n", "b.txt": null, "c.txt": "added in two\n", "keep.txt": "mine\n" }, "the last checkpoint brings the work back");
  await runUndoTo(await prepareUndoTo(root, 0));
  assert.deepEqual(files(root), { "a.txt": "start\n", "b.txt": null, "c.txt": null, "keep.txt": "mine\n" });
  await assert.rejects(prepareUndoTo(root, 9), /no checkpoint 9/);
});

test("a file you changed since the relay ended is kept at a checkpoint too, unless you say to replace it; plain undo still goes all the way", async () => {
  const root = await relayedFolder();
  writeFileSync(join(root, "a.txt"), "my own edit\n");
  const p = await prepareUndoTo(root, 1);
  assert.deepEqual(p.kept, ["a.txt"]);
  await runUndoTo(p);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "my own edit\n");
  assert.equal(readFileSync(join(root, "b.txt"), "utf8"), "added in one\n");
  await runUndoTo(await prepareUndoTo(root, 1, { replace: true }), { replace: true });
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "turn one\n");
  // `undo` alone, after a checkpoint: back to the start.
  const all = await prepareUndo(root);
  await runUndo(all.root);
  assert.deepEqual(files(root), { "a.txt": "start\n", "b.txt": null, "c.txt": null, "keep.txt": "mine\n" });
});

test("an edit of yours kept at one checkpoint is still yours at the next one, and at a plain undo", async () => {
  const root = tmp("back-kept-"), put = (f, t) => writeFileSync(join(root, f), t), read = (f) => readFileSync(join(root, f), "utf8");
  put("notes.txt", "start\n"); put("plan.txt", "start\n");
  await startJob(root);
  put("notes.txt", "relay\n"); put("plan.txt", "relay\n");
  await endJob(root);
  writeRelay({ stateDir: projectStateDir(root) }, { version: 1, id: "k", status: "done", plain: root, startedAt: T, turns: [] });
  put("notes.txt", "my own words\n");                       // yours, after the relay
  const first = await prepareUndoTo(root, 0);
  assert.deepEqual(first.kept, ["notes.txt"]);
  await runUndoTo(first);
  assert.equal(read("plan.txt"), "start\n");
  // Asked again: the edit that was kept a moment ago is not cli-baton's now.
  const again = await prepareUndoTo(root, 0);
  assert.deepEqual([again.kept, again.files.map((f) => f.path)], [["notes.txt"], []]);
  await runUndoTo(again);
  assert.equal(read("notes.txt"), "my own words\n", "never overwritten without being asked");
  const plain = await prepareUndo(root);
  assert.deepEqual(plain.kept, ["notes.txt"]);
  await runUndo(root);
  assert.equal(read("notes.txt"), "my own words\n");
});

test("after undo the note says the work isn't there, not to build on it", async () => {
  const st = { plain: "/x/recipes", status: "done", turns: [{ target: "codex" }], summary: "Added two recipes." };
  const n = backNote(st, { undone: true });
  assert.match(n, /worked on this task in recipes: 1 turn\. You undid its work with `cli-baton undo`, so none of it is in the folder now\./);
  assert.match(n, /`cli-baton undo` again brings it back/);
  assert.doesNotMatch(n, /Build on what it did|It finished/);
  // The same from the folder's own record, for `back` and for Claude's first prompt.
  const root = await relayedFolder();
  assert.equal(undoneHere(root), false);
  await runUndo(root);
  assert.equal(undoneHere(root), true);
  const r = spawnSync(process.execPath, [CLI, "back"], { cwd: root, encoding: "utf8", timeout: 60000 });
  assert.match(r.stdout, /You undid its work/, r.stdout + r.stderr);
  await runUndo(root);
  assert.equal(undoneHere(root), false);
});

test("the note doesn't claim a relay is still working when it was cut off, nor a limit nobody hit", () => {
  const st = { branch: "baton/relay-9", status: "running", turns: [{ target: "codex" }] };
  assert.match(backNote(st), /It stopped before it was finished/);
  assert.match(backNote(st, { busy: true }), /It is still working on it/);
  assert.doesNotMatch(backNote(st), /usage limit/, "started by hand: nothing was picked up from a limit");
  assert.match(backNote({ ...st, pickedUp: { tool: "claude" } }), /^While you were at your usage limit, Codex worked/);
});

test("cli: undo --list, undo --to <n> --yes, and back", async () => {
  const root = await relayedFolder();
  const env = { ...process.env, CLI_BATON_STATE_DIR: shared, CLI_BATON_NO_TIP: "1" };
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, env, encoding: "utf8", timeout: 60000 });
  let r = run("undo", "--list");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Checkpoints of the last relay in notes:/);
  r = run("undo", "--to", "1");
  assert.equal(r.status, 1, "asks first; without a terminal, nothing is changed");
  assert.match(r.stdout, /Nothing was changed: add --yes/);
  assert.equal(files(root)["a.txt"], "turn two\n");
  r = run("undo", "--to", "1", "--yes");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /back as it was after turn 1 by Codex/);
  assert.equal(files(root)["a.txt"], "turn one\n");
  r = run("back");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Codex and Claude Code worked on this task in notes: 2 turns, tests passing/);
});

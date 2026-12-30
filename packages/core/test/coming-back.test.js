// Coming back (D-270): when you return to the first agent, it sees in a few lines what the other one did and
// what is left. Temp folders and relay records written as a relay writes them. No agent runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { backNote, restartAnswer } from "../src/restart-check.js";
import { writeRelay } from "../src/relay.js";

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
  const done = backNote({ branch: "baton/relay-8", status: "done", verification: { ok: true }, turns: [{ target: "claude-opus", tests: { passed: 3, failed: 0 } }] });
  assert.match(done, /Claude Code worked on this task on branch baton\/relay-8: 1 turn, tests passing\. It finished, and the check found everything you asked for\./);
  // No tests: only the stand-in ran, and nobody checked anything with it (D-296).
  assert.doesNotMatch(backNote({ branch: "b", verifyFrom: "none", status: "done", turns: [{ target: "codex", tests: { passed: 1, failed: 0 } }] }), /tests/);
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

test("the note doesn't claim a relay is still working when it was cut off, nor a limit nobody hit", () => {
  const st = { branch: "baton/relay-9", status: "running", turns: [{ target: "codex" }] };
  assert.match(backNote(st), /It stopped before it was finished/);
  assert.match(backNote(st, { busy: true }), /It is still working on it/);
  assert.doesNotMatch(backNote(st), /usage limit/, "started by hand: nothing was picked up from a limit");
  assert.match(backNote({ ...st, pickedUp: { tool: "claude" } }), /^While you were at your usage limit, Codex worked/);
});

test("cli: back", () => {
  const root = tmp("back-cli-");
  writeRelay({ stateDir: join(root, ".clibaton") }, { version: 1, status: "done", startedAt: T, branch: "baton/relay-3", turns: [{ n: 1, target: "codex", tests: { passed: 1, failed: 1 } }, { n: 2, target: "claude-sonnet", tests: { passed: 2, failed: 0 } }] });
  const r = spawnSync(process.execPath, [CLI, "back"], { cwd: root, env: { ...process.env, CLI_BATON_STATE_DIR: shared, CLI_BATON_NO_TIP: "1" }, encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Codex and Claude Code worked on this task on branch baton\/relay-3: 2 turns, tests passing/);
});

test("coming back to a relay that asks a question: the question, and how to answer it (D-355)", () => {
  const n = backNote({ branch: "baton/relay-9", status: "stuck", turns: [{ target: "claude", tests: { passed: 9, failed: 0 } }], question: { kind: "test-changes", tests: 4, changes: [] }, summary: "`npm test` passes, and the work is ready, with a question: it changed what 4 existing tests expect." });
  assert.match(n, /It is ready, with a question: it changed what 4 existing tests expect\./);
  assert.match(n, /cli-baton relay --resume --allow-test-changes/);
  assert.doesNotMatch(n, /stopped before it was finished/);
});

test("cli: status names a relay that is ready, with a question, and how to answer it (D-355)", async () => {
  const { registerRelay } = await import("../src/supervise.js");
  const root = tmp("status-q-"), sh = tmp("status-q-shared-"), h = tmp("status-q-home-");
  writeRelay({ stateDir: join(root, ".clibaton") }, { version: 1, status: "stuck", startedAt: Date.now() - 60000, endedAt: Date.now(), goal: "Show zero without a sign", branch: "baton/relay-4", turns: [{ n: 1, target: "codex" }], question: { kind: "test-changes", tests: 4, changes: [] } });
  registerRelay(sh, root);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_API_KEY$|^OPENAI_|^ANTHROPIC_|^CLI_BATON|^CLIBATON/.test(k))), HOME: h, USERPROFILE: h, APPDATA: join(h, "a"), LOCALAPPDATA: join(h, "l"), XDG_CONFIG_HOME: join(h, "c"), XDG_STATE_HOME: join(h, "s"),
    CLI_BATON_STATE_DIR: sh, CODEX_HOME: join(h, ".codex"), CLAUDE_CONFIG_DIR: join(h, ".claude"), CLAUDE_BIN: join(h, "none"), CODEX_BIN: join(h, "none"), CLI_BATON_NO_TIP: "1", CLIBATON_NO_SERVICE_START: "1", CLIBATON_NO_SYSTEMD: "1" };
  const r = spawnSync(process.execPath, [CLI, "status"], { cwd: h, env, encoding: "utf8", timeout: 60000 });
  assert.match(r.stdout, /"Show zero without a sign" is ready, with a question: it changed what 4 existing tests expect\./);
  assert.match(r.stdout, /cli-baton relay --resume --allow-test-changes/);
  assert.ok(r.stdout.includes(root), "it says in which folder");
});

// `cli-baton watch`: wall records in the shapes Claude Code and Codex write (taken from real logs,
// values changed), the live tailer on temp folders, and what a wall triggers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { claudeWall, codexLine, watchWalls, actOnWall } from "../src/watch.js";
import { createGateway } from "../src/index.js";

const NOW = Date.now();
const claudeRec = (over = {}) => JSON.stringify({ type: "assistant", timestamp: new Date(NOW).toISOString(), cwd: "/work/app", sessionId: "s-1", error: "rate_limit", isApiErrorMessage: true, apiErrorStatus: 429,
  quotaLimits: { status: "rejected", resetsAt: Math.floor(NOW / 1000) + 3600, rateLimitType: "five_hour" }, message: { content: [{ type: "text", text: "You've hit your session limit · resets 9:40pm" }] }, ...over });
const codexTok = (pct, over = {}) => JSON.stringify({ timestamp: new Date(NOW).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: pct, window_minutes: 300, resets_at: Math.floor(NOW / 1000) + 7200 }, secondary: { used_percent: 40, window_minutes: 10080, resets_at: Math.floor(NOW / 1000) + 86400 } }, ...over } });
const codexMeta = (cwd, id = "thread-9") => JSON.stringify({ timestamp: new Date(NOW).toISOString(), type: "session_meta", payload: { id, cwd } });

test("wall records: Claude's rejected quotaLimits and Codex's used-up rate-limit window; nothing else", () => {
  const c = claudeWall(claudeRec());
  assert.equal(c.tool, "claude");
  assert.equal(c.until, (Math.floor(NOW / 1000) + 3600) * 1000);
  assert.equal(c.cwd, "/work/app");
  assert.match(c.reason, /session limit/);
  assert.equal(claudeWall(claudeRec({ quotaLimits: { status: "allowed_warning" } })), null);
  assert.equal(claudeWall(JSON.stringify({ type: "assistant", message: { content: "the rate_limit flag" } })), null);
  assert.equal(claudeWall('{"type":"user","text":"hello"}'), null);
  const x = codexLine(codexTok(100));
  assert.equal(x.tool, "codex");
  assert.equal(x.until, (Math.floor(NOW / 1000) + 7200) * 1000);
  assert.match(x.reason, /5-hour limit/);
  assert.equal(codexLine(codexTok(99.5)), null);
  assert.deepEqual(codexLine(codexMeta("/w")).meta, { cwd: "/w", sessionId: "thread-9" });
  assert.equal(codexLine("not json but has \"rate_limits\""), null);
});

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return fn();
}

test("watchWalls: tails new lines only, once per wall, ignores old history; Codex walls carry the rollout's folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "watch-"));
  const claude = join(root, "claude"), codex = join(root, "codex");
  mkdirSync(join(claude, "proj"), { recursive: true });
  mkdirSync(join(codex, "2026", "12", "16"), { recursive: true });
  // An old file with an old wall: history, not news.
  const old = join(claude, "proj", "old.jsonl");
  writeFileSync(old, claudeRec({ timestamp: new Date(NOW - 86400000).toISOString() }) + "\n");
  const walls = [];
  const w = watchWalls({ dirs: { claude, codex }, onWall: (x) => walls.push(x), now: () => NOW });
  try {
    assert.equal(w.watching, 2);
    appendFileSync(old, '{"type":"assistant","message":{"content":"ok"}}\n');
    const live = join(claude, "proj", "live.jsonl");
    writeFileSync(live, '{"type":"user"}\n');
    appendFileSync(live, claudeRec() + "\n");
    assert.ok(await waitFor(() => walls.length >= 1), "Claude wall seen");
    appendFileSync(live, claudeRec() + "\n"); // the same wall again: no second notification
    const roll = join(codex, "2026", "12", "16", "rollout-x.jsonl");
    writeFileSync(roll, codexMeta("/work/api") + "\n" + codexTok(30) + "\n");
    appendFileSync(roll, codexTok(100) + "\n");
    assert.ok(await waitFor(() => walls.length >= 2), "Codex wall seen");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(walls.length, 2, "one notification per wall; the old file's history is ignored");
    assert.equal(walls[0].tool, "claude");
    assert.equal(walls[0].file, live);
    assert.equal(walls[1].tool, "codex");
    assert.equal(walls[1].file, roll);
    assert.equal(walls[1].cwd, "/work/api");
    // A line split across two writes is put back together.
    const split = claudeRec({ quotaLimits: { status: "rejected", resetsAt: Math.floor(NOW / 1000) + 99, rateLimitType: "weekly" } });
    appendFileSync(live, split.slice(0, 40));
    await new Promise((r) => setTimeout(r, 200));
    appendFileSync(live, split.slice(40) + "\n");
    assert.ok(await waitFor(() => walls.length === 3), "a wall written in two pieces is still seen");
  } finally { w.close(); }
});

test("watch --relay pins each pickup to the file that hit the wall despite a newer log for the same folder", () => {
  const cwd = mkdtempSync(join(tmpdir(), "watch task-"));
  const noDir = join(cwd, "none");
  const walls = [];
  const w = watchWalls({ dirs: { claude: noDir, codex: noDir }, now: () => NOW, onWall: (wall) => walls.push(wall) });
  try {
    for (const tool of ["claude", "codex"]) {
      const file = join(cwd, tool === "claude" ? "s-1.jsonl" : "rollout-thread-9.jsonl");
      writeFileSync(file, (tool === "claude" ? claudeRec({ cwd }) : codexMeta(cwd) + "\n" + codexTok(100)) + "\n");
      w.scan(relative(process.cwd(), file), tool);
      const other = join(cwd, tool === "claude" ? "s-2.jsonl" : "rollout-other.jsonl");
      writeFileSync(other, (tool === "claude" ? claudeRec({ cwd, sessionId: "s-2", error: null }) : codexMeta(cwd, "other")) + "\n");
      utimesSync(other, new Date(NOW + 10000), new Date(NOW + 10000));
      const wall = walls.shift();
      const starts = [];
      const result = actOnWall({ config: { targets: {} } }, wall, {
        startRelay: (event, args) => starts.push({ cwd: event.cwd, args })
      });
      assert.equal(result.relay, "started");
      assert.deepEqual(starts, [{ cwd, args: ["relay", "--pickup", "--from", tool, "--file", file] }]);
      renameSync(file, `${file}.old`);
      renameSync(other, file);
      const stale = actOnWall({ config: { targets: {} } }, wall, { startRelay: () => assert.fail("log replaced") });
      assert.equal(stale.relay, "skipped");
    }
  } finally { w.close(); }
});

test("a truncated rollout cannot inherit the last working folder or session ID at that path", () => {
  const cwd = mkdtempSync(join(tmpdir(), "watch-truncate-"));
  const file = join(cwd, "rollout-reused.jsonl");
  const walls = [];
  const w = watchWalls({ dirs: { claude: join(cwd, "none"), codex: join(cwd, "none") }, now: () => NOW, onWall: (wall) => walls.push(wall) });
  try {
    writeFileSync(file, codexMeta(cwd) + "\n" + codexTok(50) + "\n");
    w.scan(file, "codex");
    writeFileSync(file, codexTok(100) + "\n");
    w.scan(file, "codex");
    assert.equal(walls.length, 1);
    assert.equal(walls[0].cwd, null);
    assert.equal(walls[0].sessionId, null);
    const r = actOnWall({ config: { targets: {} } }, walls[0], { startRelay: () => assert.fail("no working folder") });
    assert.equal(r.relay, "skipped");
  } finally { w.close(); }
});

test("watch cost: scanning a burst of ordinary log lines is cheap (substring test before any JSON parse)", () => {
  const root = mkdtempSync(join(tmpdir(), "watch-cost-"));
  const f = join(root, "big.jsonl");
  const line = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(400) }] } });
  writeFileSync(f, "");
  const walls = [];
  const w = watchWalls({ dirs: { claude: join(root, "none"), codex: join(root, "none") }, onWall: (x) => walls.push(x) });
  try {
    w.scan(f, "claude");
    appendFileSync(f, `${line}\n`.repeat(20000)); // ~9 MB, more than one read: the tail is kept
    const t0 = performance.now();
    w.scan(f, "claude");
    const ms = performance.now() - t0;
    assert.equal(walls.length, 0);
    assert.ok(ms < 250, `scan took ${ms.toFixed(1)} ms`);
  } finally { w.close(); }
});

test("actOnWall: cools that agent until the reset, notifies, and starts a relay unless one is running", async () => {
  const stand = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async () => ({ text: "ok" }) });
  const gw = await createGateway({ adapters: [stand("claude"), stand("codex")], detect: false, stateDir: false, sharedStateDir: false,
    config: { targets: { "claude-a": { adapter: "claude", provider: "anthropic" }, cx: { adapter: "codex", provider: "openai" } } } });
  try {
    const notes = [], started = [];
    const cwd = mkdtempSync(join(tmpdir(), "watch-act-"));
    const until = Date.now() + 3600000;
    const file = join(cwd, "s-1.jsonl");
    writeFileSync(file, claudeRec({ cwd }) + "\n");
    const r = actOnWall(gw, { tool: "claude", until, cwd, file, reason: "limit" }, { notify: (n) => notes.push(n), startRelay: (w) => { started.push(w.file); return true; } });
    assert.deepEqual(r.cooled, ["claude-a"]);
    assert.equal(gw.status().targets.find((t) => t.target === "claude-a").state !== "ready", true);
    assert.equal(gw.status().targets.find((t) => t.target === "cx").state, "ready");
    assert.equal(r.relay, "started");
    assert.deepEqual(started, [file]);
    assert.match(notes[0].message, /relay is finishing the task/);
    // Missing source metadata must still trigger a cooldown and a notification, never discovery.
    for (const invalidFile of [undefined, "relative.jsonl", join(cwd, "gone.jsonl")]) {
      const missing = actOnWall(gw, { tool: "codex", until, cwd, file: invalidFile, reason: "limit" }, {
        startRelay: () => assert.fail("no exact source"), notify: (n) => notes.push(n)
      });
      assert.equal(missing.relay, "skipped");
      assert.match(notes.at(-1).message, /Auto-relay skipped/);
      assert.notEqual(gw.status().targets.find((t) => t.target === "cx").state, "ready");
    }
    // A live relay in that folder: don't start another one.
    const rollout = join(cwd, "rollout-thread-9.jsonl");
    writeFileSync(rollout, codexMeta(cwd) + "\n" + codexTok(100) + "\n");
    mkdirSync(join(cwd, ".clibaton"), { recursive: true });
    writeFileSync(join(cwd, ".clibaton", "relay.json"), JSON.stringify({ status: "running", pid: process.pid, turns: [] }));
    assert.equal(actOnWall(gw, { tool: "codex", until, cwd, file: rollout, reason: "limit" }, { startRelay: () => assert.fail("not twice") }).relay, "running");
    // A dead one (stale file) doesn't block a new relay.
    writeFileSync(join(cwd, ".clibaton", "relay.json"), JSON.stringify({ status: "running", pid: 2 ** 22 + 12345, turns: [] }));
    assert.equal(actOnWall(gw, { tool: "codex", until, cwd, file: rollout, reason: "limit" }, { startRelay: () => true }).relay, "started");
    // Without --relay: just the hint.
    assert.match(actOnWall(gw, { tool: "codex", until, cwd: null, reason: "limit" }, { notify: (n) => notes.push(n) }).message, /relay --pickup/);
  } finally { await gw.close(); }
});

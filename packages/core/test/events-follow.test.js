// `cli-baton events --follow` (D-187): like tail -f, it prints the latest events, then each new
// one once, as it is appended, from its cursor. Runs the real CLI on a temp state folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { appendEvent, makeEvent } from "../src/events.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));

test("events --follow prints what is there, then each new event once, as it comes", async () => {
  const home = mkdtempSync(join(tmpdir(), "follow-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "state"), LOCALAPPDATA: join(home, "local") };
  const dir = process.platform === "win32" ? join(home, ".cli-baton", "state") : process.platform === "darwin" ? join(home, "Library", "Caches", "cli-baton") : join(home, "state", "cli-baton");
  const t0 = Date.now() - 60000;
  appendEvent(dir, makeEvent("relay-started", { relay: "1", project: "widget", goal: "Fix it" }, t0));
  const child = spawn(process.execPath, [CLI, "events", "--follow", "--json"], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (c) => { buf += c; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const until = async (n, ms = 15000) => { const end = Date.now() + ms; while (lines.length < n && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); };
  try {
    await until(1);
    assert.deepEqual(lines.map((e) => e.type), ["relay-started"], "the latest events first");
    appendEvent(dir, makeEvent("turn-finished", { relay: "1", project: "widget", turn: 1, agent: "claude" }, t0 + 1000));
    appendEvent(dir, makeEvent("done", { relay: "1", project: "widget", verified: true, turns: 1 }, t0 + 2000));
    await until(3);
    assert.deepEqual(lines.map((e) => e.type), ["relay-started", "turn-finished", "done"]);
    // Nothing new: nothing printed again.
    await new Promise((r) => setTimeout(r, 4500));
    assert.equal(lines.length, 3, "no event is printed twice");
    appendEvent(dir, makeEvent("needs-you", { relay: "1", project: "widget", reason: "done-not-merged" }, t0 + 3000));
    await until(4);
    assert.equal(lines.at(-1).reason, "done-not-merged");
  } finally { child.kill(); }
});

test("followEvents reads the log only when it changed, and moves its cursor", async () => {
  const { followEvents, eventsSince } = await import("../src/events.js");
  const dir = mkdtempSync(join(tmpdir(), "follow-unit-"));
  const a = appendEvent(dir, makeEvent("relay-started", { relay: "1", project: "w" }, 1000));
  let reads = 0, ticks = 0;
  const ac = new AbortController();
  const got = [];
  const sleep = async () => {
    ticks++;
    if (ticks === 3) appendEvent(dir, makeEvent("done", { relay: "1", project: "w", verified: true, turns: 1 }, 2000));
    if (ticks === 6) ac.abort();
  };
  const end = await followEvents(dir, a.id, { onEvents: (e) => got.push(...e), signal: ac.signal, sleep, since: (...x) => { reads++; return eventsSince(...x); } });
  assert.deepEqual(got.map((e) => e.type), ["done"]);
  assert.equal(reads, 2, "one read at the start, then only after the file changed");
  assert.equal(end, got[0].id);
});

test("followEvents prints what was appended after the caller's last read and before it started", async () => {
  const { followEvents } = await import("../src/events.js");
  const dir = mkdtempSync(join(tmpdir(), "follow-race-"));
  const a = appendEvent(dir, makeEvent("relay-started", { relay: "1", project: "w" }, 1000));
  // The caller printed up to `a`; then, before following began, the log grew.
  appendEvent(dir, makeEvent("turn-finished", { relay: "1", project: "w", turn: 1, agent: "claude" }, 1500));
  const ac = new AbortController();
  const got = [];
  let ticks = 0;
  await followEvents(dir, a.id, { onEvents: (e) => got.push(...e), signal: ac.signal, sleep: async () => { if (++ticks === 3) ac.abort(); } });
  assert.deepEqual(got.map((e) => e.type), ["turn-finished"], "printed once");
});

// Finding processes a relay's turn left running: only orphans that carry this relay's marker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { findStrays, orphans, stopStrays, describeStrays, MARKER_VAR, sameProcess } from "../src/strays.js";

const checked = ["linux", "darwin", "win32"].includes(process.platform);

test("strays: nothing to look for without a marker, and an unknown platform isn't checked", () => {
  assert.deepEqual(findStrays(""), []);
  assert.equal(findStrays("abc", { platform: "aix" }), null);
  // On Windows the marker goes into a PowerShell script, so anything but cli-baton's own hex is refused.
  if (process.platform === "win32") assert.equal(findStrays("a'b", { platform: "win32" }), null);
});

test("strays: an orphan with the marker is found and stopped; cli-baton's own children and unmarked processes are not", { skip: !checked && "not checked on this platform" }, async () => {
  const marker = `t${process.pid}x${Date.now()}`;
  const env = { ...process.env, [MARKER_VAR]: marker };
  // An orphan: started by a shell that has exited, like `npm run dev &`.
  const out = spawnSync(process.execPath, ["-e", "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); console.log(c.pid); c.unref();"], { env, encoding: "utf8" });
  const orphan = Number(out.stdout.trim());
  // Still cli-baton's: a child of this process (a long-lived agent server), with the marker.
  const own = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env, stdio: "ignore" });
  // Not the relay's: no marker.
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const found = findStrays(marker);
    assert.deepEqual(found.map((p) => p.pid), [orphan]);
    assert.match(found[0].command, /setInterval/);
    assert.deepEqual(findStrays(marker, { exclude: [orphan] }), []);
    const [r] = await stopStrays(found, { graceMs: 1000 });
    assert.equal(r.stopped, true);
    assert.deepEqual(findStrays(marker), []);
  } finally { for (const p of [orphan, own.pid, other.pid]) { try { process.kill(p, "SIGKILL"); } catch {} } }
});

test("strays: an orphan whose ended parent's number went to one of cli-baton's own processes is still an orphan", () => {
  const self = 10;
  // The agent's shell (number 20) started the dev server (30) and ended. Windows then gave 20 to a
  // process cli-baton started itself, later than the dev server.
  const listed = [
    { pid: 30, ppid: 20, started: 1000, command: "npm run dev" },
    { pid: 20, ppid: self, started: 2000, command: "codex app-server" },
  ];
  assert.deepEqual(orphans(listed, self).map((p) => p.pid), [30]);
  // A real parent started first, so its child is cli-baton's own.
  assert.deepEqual(orphans([{ ...listed[0], started: 3000 }, listed[1]], self).map((p) => p.pid), []);
  // Where start times aren't known, the parent's number is taken as it is.
  assert.deepEqual(orphans(listed.map(({ started, ...p }) => p), self).map((p) => p.pid), []);
});

test("strays: a process that ignores SIGTERM is stopped with SIGKILL", { skip: !checked && "not checked on this platform" }, async () => {
  const p = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
  await new Promise((r) => setTimeout(r, 300));
  const [r] = await stopStrays([{ pid: p.pid, command: "stubborn" }], { graceMs: 200 });
  assert.equal(r.stopped, true);
});

test("strays: a short description for a note", () => {
  const long = `node ${"x".repeat(100)}`;
  assert.equal(describeStrays([{ pid: 1, command: "npm  run\ndev" }]), "npm run dev (pid 1)");
  assert.match(describeStrays([{ pid: 2, command: long }]), /^node x+… \(pid 2\)$/);
  assert.equal(describeStrays([1, 2, 3, 4, 5].map((pid) => ({ pid, command: "a" })), 2), "a (pid 1), a (pid 2), and 3 more");
});

test("strays: a process left alone since before the turn is known by when it started too, not only by its number", () => {
  assert.ok(sameProcess({ pid: 5 }, { pid: 5, started: 1 }), "a number alone is enough where the start time isn't known");
  assert.ok(sameProcess({ pid: 5, started: 1 }, { pid: 5, started: 1 }));
  assert.ok(!sameProcess({ pid: 5, started: 1 }, { pid: 5, started: 2 }));
});

test("strays: on Windows a number is signalled once, since it can be another program's a moment later", async () => {
  const sent = [], kill = (pid, sig) => { if (sig) sent.push([pid, sig]); if (pid === 8 && sig) throw Object.assign(new Error("no"), { code: "EPERM" }); }; // both numbers stay in use
  const done = await stopStrays([{ pid: 7, command: "a" }, { pid: 8, command: "b" }], { graceMs: 100, platform: "win32", kill });
  assert.deepEqual(sent, [[7, "SIGTERM"], [8, "SIGTERM"]]);
  assert.deepEqual(done.map((p) => p.stopped), [true, false]);
});

test("strays: on Linux a number that now belongs to another process is left alone", { skip: process.platform !== "linux" && "reads /proc" }, async () => {
  const p = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const sent = [];
    const [r] = await stopStrays([{ pid: p.pid, started: 1, command: "one before it" }], { graceMs: 100, kill: (pid, sig) => { if (sig) sent.push(sig); else process.kill(pid, 0); } });
    assert.equal(r.stopped, true);
    assert.deepEqual(sent, ["SIGTERM"]);
  } finally { p.kill("SIGKILL"); }
});

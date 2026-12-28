// Keep awake (D-322): while a relay works the computer doesn't go to sleep by itself; the helper ends with the
// relay, also when it is killed; not while it waits for a reset; plugged-in only on mains power; off is off; and
// when it can't, it says so once. Stand-in spawns and folders; nothing here holds this computer awake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { awakeCommand, keepAwake, onMains } from "../src/keep-awake.js";
import { createGateway } from "../src/index.js";
import { relay } from "../src/relay.js";
import { GatewayError } from "../src/errors.js";
import { resolveSettings } from "../src/settings.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));

test("the helper on each system: SetThreadExecutionState on Windows, caffeinate on a Mac, systemd-inhibit on Linux, each ending with the relay", () => {
  const w = awakeCommand({ platform: "win32", pid: 4242 });
  assert.equal(w.bin, "powershell.exe");
  assert.ok(w.args.includes("Hidden"));
  const script = w.args.at(-1);
  assert.match(script, /SetThreadExecutionState\(\[uint32\]2147483649\)/, "ES_CONTINUOUS | ES_SYSTEM_REQUIRED");
  assert.match(script, /Wait-Process -Id 4242/);
  assert.match(script, /^\$ErrorActionPreference = 'Stop'.*-eq 0\) \{ exit 3 \}/, "where it can't hold, it ends with an error and is told");
  assert.deepEqual(awakeCommand({ platform: "darwin", pid: 7, has: () => true }), { bin: "caffeinate", args: ["-i", "-w", "7"], how: "caffeinate" });
  assert.equal(awakeCommand({ platform: "darwin", has: () => false }), null);
  const l = awakeCommand({ platform: "linux", pid: 9, node: "/n", has: (c) => c === "systemd-inhibit" });
  assert.equal(l.bin, "systemd-inhibit");
  assert.ok(l.args.includes("--what=idle:sleep"), "sleep, not the screen");
  assert.equal(awakeCommand({ platform: "linux", has: () => false }), null, "none where it doesn't exist");
  assert.equal(resolveSettings({ user: {}, env: {} }).find((r) => r.name === "keep-awake").value, "on");
});

test("the Linux helper's wait ends when the relay's process does, also when it is killed", { timeout: 30000 }, async () => {
  const target = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  const cmd = awakeCommand({ platform: "linux", pid: target.pid, has: () => true });
  const i = cmd.args.indexOf(process.execPath);
  const waiter = spawn(cmd.args[i], cmd.args.slice(i + 1), { stdio: "ignore" });
  const ended = new Promise((r) => waiter.on("exit", r));
  await new Promise((r) => setTimeout(r, 300));
  target.kill("SIGKILL");
  const t0 = Date.now();
  await ended;
  assert.ok(Date.now() - t0 < 12000, "ended soon after");
});

function fakeSpawn() {
  const made = [];
  const fn = (bin, args) => { const c = new EventEmitter(); c.killed = false; c.kill = () => { c.killed = true; c.emit("exit", null); }; c.unref = () => {}; made.push({ bin, args, c }); return c; };
  return { fn, made };
}

test("hold, release for a long wait, hold again, close; off never; plugged-in only on mains; can't: said once", async () => {
  const cmd = { bin: "x", args: [], how: "x" };
  const s = fakeSpawn();
  const a = keepAwake({ command: cmd, spawn: s.fn });
  assert.equal(await a.hold(), true);
  assert.equal(await a.hold(), true, "already holding");
  assert.equal(s.made.length, 1);
  a.release();
  assert.equal(s.made[0].c.killed, true);
  await a.hold();
  assert.equal(s.made.length, 2);
  a.close();
  assert.equal(await a.hold(), false, "closed for good");
  const off = fakeSpawn();
  assert.equal(await keepAwake({ mode: "off", command: cmd, spawn: off.fn }).hold(), false);
  assert.equal(off.made.length, 0);
  const pb = fakeSpawn();
  assert.equal(await keepAwake({ mode: "plugged-in", command: cmd, spawn: pb.fn, mains: async () => false }).hold(), false, "on battery");
  assert.equal(await keepAwake({ mode: "plugged-in", command: cmd, spawn: pb.fn, mains: async () => true }).hold(), true);
  const said = [];
  const none = keepAwake({ command: null, say: (m) => said.push(m) });
  await none.hold(); await none.hold();
  assert.equal(said.length, 1);
  assert.match(said[0], /may go to sleep.*carries on/);
});

test("mains power on Linux, from the system's own files", async () => {
  const d = tmp("awake-power-");
  const supply = (name, type, online) => { mkdirSync(join(d, name)); writeFileSync(join(d, name, "type"), type); if (online != null) writeFileSync(join(d, name, "online"), online); };
  supply("AC", "Mains", "1"); supply("BAT0", "Battery");
  assert.equal(await onMains({ platform: "linux", sysDir: d }), true);
  writeFileSync(join(d, "AC", "online"), "0");
  assert.equal(await onMains({ platform: "linux", sysDir: d }), false);
  assert.equal(await onMains({ platform: "linux", sysDir: join(d, "none") }), true, "no power supplies listed: a desktop");
});

test("a relay lets the computer sleep while it waits for a reset, and holds it again after", async () => {
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const dir = tmp("awake-relay-");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nif (n >= 2) console.log('# pass 1\\n# fail 0'); else { console.log('# pass 0\\n# fail 1'); process.exit(1); }\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "init");
  const clock = { t: Date.parse("2026-12-16T10:00:00Z") }, events = [];
  let walled = true;
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), async invoke(req) {
    if (walled && readFileSync(join(req.cwd, "steps.txt"), "utf8")) throw new GatewayError("usage limit reached", { code: "QUOTA_LIMIT", untilMs: clock.t + 3600000 });
    writeFileSync(join(req.cwd, "steps.txt"), `${readFileSync(join(req.cwd, "steps.txt"), "utf8")}step ${clock.t}\n`);
    return { text: "a step", usage: { input: 1, output: 1 } };
  } };
  const gw = await createGateway({ adapters: [a], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  try {
    const awake = { hold: async () => events.push("hold"), release: () => events.push("release") };
    const r = await relay(gw, { verifyRequirements: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Write two steps.", verify: "node check.js", now: () => clock.t, awake, sleep: async (ms) => { events.push(`sleep ${Math.round(ms / 60000)}m`); clock.t += ms; walled = false; } });
    assert.equal(r.status, "done");
    const i = events.findIndex((e) => e.startsWith("sleep"));
    assert.ok(i > 0, events.join(","));
    assert.equal(events[i - 1], "release");
    assert.equal(events[i + 1], "hold");
  } finally { await gw.close(); }
});

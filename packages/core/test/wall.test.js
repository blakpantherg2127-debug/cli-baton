// Wall notice: the Claude Code StopFailure hook, recording the wall, and the desktop notification.
// A real usage limit can't be triggered on demand; the event shape follows Claude Code's hooks docs.
// Verified for real: Claude Code runs project hooks in headless mode and `cli-baton wall` records
// the event; the Windows toast is shown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { handleWall, installHook, uninstallHook, hookStatus, hookCommand, settingsPath, desktopNotify, ownApp } from "../src/wall.js";
import { createGateway, defineAdapter } from "../src/index.js";

const agent = (id) => defineAdapter({ id, kind: "cli", capabilities: () => ({ contextWindow: 1000, maxOutput: 100, agentMode: true, tokenFamily: "generic", cost: { billing: "subscription" } }), async invoke() { return { text: "x", usage: { input: 1, output: 1 } }; } });

test("a rate_limit StopFailure records the wall until the parsed reset, notifies, and emits a terminal notification", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "wall-"));
  const gw = await createGateway({ stateDir: join(cwd, ".clibaton"), sharedStateDir: false, detect: false, env: {}, adapters: [agent("claude"), agent("codex")], config: { targets: { "claude-opus": { adapter: "claude", provider: "anthropic" }, codex: { adapter: "codex", provider: "openai" } }, aliases: { best: ["claude-opus", "codex"] } } });
  const notes = [];
  try {
    // The gateway judges cooldowns by the real clock, so the reset must be in the real future
    // (a fixed date here broke on the day it named, once that hour had passed).
    const now = Date.now();
    const hour = (new Date(now).getHours() + 2) % 24;
    const said = `${hour % 12 || 12}${hour < 12 ? "am" : "pm"}`;
    const r = await handleWall(gw, { hook_event_name: "StopFailure", error: "rate_limit", error_details: "429 Too Many Requests", last_assistant_message: `Claude usage limit reached. Your limit will reset at ${said}.` }, { notify: async (n) => notes.push(n), now });
    assert.equal(r.handled, true);
    assert.equal(new Date(r.until).getHours(), hour);
    assert.ok(r.until > now && r.until - now <= 3 * 3600_000, "next occurrence of that hour");
    assert.match(notes[0].message, /npx cli-baton continue/);
    assert.match(JSON.parse(r.output).terminalSequence, /^\u001b\]9;.*cli-baton continue/);
    const st = gw.status().targets;
    assert.equal(st.find((t) => t.target === "claude-opus").state, "cooling", "cli-baton routes around Claude until the reset");
    assert.equal(st.find((t) => t.target === "codex").state, "ready");
    assert.ok(existsSync(join(cwd, ".clibaton", "last-wall.json")));
    // Other API errors are recorded for diagnosis but are not a wall.
    const other = await handleWall(gw, { error: "server_error", last_assistant_message: "API Error: overloaded" }, { notify: async (n) => notes.push(n), now });
    assert.equal(other.handled, false);
    assert.equal(notes.length, 1);
  } finally { await gw.close(); }
});

test("hooks install is idempotent and uninstall removes only cli-baton's entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "hooks-"));
  const file = join(dir, ".claude", "settings.local.json");
  writeFileSync(join(dir, "x"), "");
  const cmd = hookCommand({ entry: "C:\\tools\\cli-baton\\bin\\cli-baton.js", node: "C:\\Program Files\\nodejs\\node.exe" });
  assert.equal(cmd, '"C:/Program Files/nodejs/node.exe" "C:/tools/cli-baton/bin/cli-baton.js" wall --from claude');
  assert.equal(hookCommand({ entry: "/home/u/.npm/_npx/abc/node_modules/cli-baton/bin/cli-baton.js" }), "npx -y cli-baton wall --from claude");
  assert.equal(installHook({ file, command: cmd }).added, true);
  assert.equal(installHook({ file, command: cmd }).added, false);
  const s = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(s.hooks.StopFailure.length, 1);
  assert.equal(s.hooks.StopFailure[0].matcher, "rate_limit");
  // Someone else's hooks and settings survive uninstall.
  s.permissions = { allow: ["Bash(npm test)"] };
  s.hooks.StopFailure[0].hooks.push({ type: "command", command: "my-own-script.sh" });
  s.hooks.Stop = [{ hooks: [{ type: "command", command: "echo done" }] }];
  writeFileSync(file, JSON.stringify(s));
  assert.equal(hookStatus({ file }), true);
  assert.equal(uninstallHook({ file }).removed, 1);
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(after.permissions, { allow: ["Bash(npm test)"] });
  assert.deepEqual(after.hooks.StopFailure[0].hooks, [{ type: "command", command: "my-own-script.sh" }]);
  assert.ok(after.hooks.Stop);
  assert.equal(hookStatus({ file }), false);
  assert.equal(uninstallHook({ file: join(dir, "missing.json") }).removed, 0);
  assert.match(settingsPath({ cwd: dir }), /\.claude[\\/]settings\.local\.json$/);
  assert.match(settingsPath({ user: true, env: { HOME: dir } }), /\.claude[\\/]settings\.json$/);
});

test("desktop notification uses each platform's own tool and never throws", async () => {
  const seen = [];
  const spawnFn = (cmd, args, o) => { seen.push({ cmd, args, env: o.env }); const p = new EventEmitter(); setTimeout(() => p.emit("close", 0), 1); return p; };
  for (const platform of ["win32", "darwin", "linux"]) assert.equal(await desktopNotify({ title: "t", message: "m$(rm -rf /)", platform, spawnFn }), true);
  assert.equal(seen[0].cmd, "powershell.exe");
  assert.equal(seen[0].env.BATON_TOAST_BODY, "m$(rm -rf /)", "text goes through env vars, not the script");
  assert.ok(!seen[0].args.join(" ").includes("rm -rf"));
  assert.equal(seen[1].cmd, "osascript");
  assert.equal(seen[1].args.at(-1), "m$(rm -rf /)", "macOS: text passed as an argument, not interpolated");
  assert.equal(seen[2].cmd, "notify-send");
  const failing = () => { const p = new EventEmitter(); setTimeout(() => p.emit("error", new Error("ENOENT")), 1); return p; };
  assert.equal(await desktopNotify({ title: "t", message: "m", platform: "linux", spawnFn: failing }), false);
  assert.equal(await desktopNotify({ title: "t", message: "m", platform: "linux", spawnFn: () => { throw new Error("boom"); } }), false);
});

test("with its Mac or Windows app, cli-baton's notification comes from the app, once, and as before when the app can't (D-396)", async () => {
  const mac = "/Applications/cli-baton.app/Contents/MacOS/cli-baton", win = "C:\\Users\\x\\AppData\\Local\\Programs\\cli-baton\\cli-baton.exe";
  const all = () => true;
  // Found from where the app says it is, or from the cli-baton inside it (the watcher it set up).
  assert.equal(ownApp({ platform: "darwin", env: { CLI_BATON_APP: mac }, entry: "/usr/local/lib/node_modules/cli-baton/bin/cli-baton.js", exists: all }), mac);
  assert.equal(ownApp({ platform: "darwin", env: {}, entry: "/Applications/cli-baton.app/Contents/Resources/engine/packages/core/bin/cli-baton.js", exists: all }), mac);
  assert.equal(ownApp({ platform: "win32", env: {}, entry: "C:\\Users\\x\\AppData\\Local\\Programs\\cli-baton\\engine\\packages\\core\\bin\\cli-baton.js", exists: all }), win);
  // From the terminal, with the app beside it where its installers put it: only one new enough to know --notify.
  const npm = "/usr/local/lib/node_modules/cli-baton/bin/cli-baton.js";
  const plist = (v) => `<plist><dict><key>CFBundleShortVersionString</key>\n  <string>${v}</string></dict></plist>`;
  const onMac = (where, v) => ({ platform: "darwin", env: { HOME: "/Users/x" }, entry: npm, exists: (f) => f.startsWith(where), read: () => plist(v) });
  assert.equal(ownApp(onMac("/Applications/cli-baton.app", "0.3.0")), mac);
  assert.equal(ownApp(onMac("/Users/x/Applications/cli-baton.app", "0.2.2")), "/Users/x/Applications/cli-baton.app/Contents/MacOS/cli-baton");
  assert.equal(ownApp(onMac("/Applications/cli-baton.app", "0.2.1")), null, "0.2.1 would open its window instead");
  const onWin = (v) => ({ platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local" }, entry: "C:\\npm\\node_modules\\cli-baton\\bin\\cli-baton.js", exists: all, read: () => JSON.stringify({ version: v }) });
  assert.equal(ownApp(onWin("0.2.2")), win);
  assert.equal(ownApp(onWin("0.2.1")), null);
  // Without the app, or with a name that isn't its program, or on Linux: none.
  assert.equal(ownApp({ platform: "darwin", env: {}, entry: npm, exists: () => false }), null);
  assert.equal(ownApp({ platform: "darwin", env: { CLI_BATON_APP: "/tmp/evil" }, entry: "", exists: all, read: () => "" }), null);
  assert.equal(ownApp({ platform: "darwin", env: { CLI_BATON_APP: mac }, entry: "", exists: () => false }), null, "an app that was moved or removed");
  assert.equal(ownApp({ platform: "linux", env: { CLI_BATON_APP: mac }, entry: "", exists: all }), null);

  const run = (codes) => { const seen = []; return { seen, spawnFn: (cmd, args) => { seen.push({ cmd, args }); const p = new EventEmitter(); const c = codes.shift(); setTimeout(() => (c === "error" ? p.emit("error", new Error("ENOENT")) : c === "hang" ? null : p.emit("close", c)), 1); p.kill = () => {}; return p; } }; };
  const env = { CLI_BATON_APP: mac };
  // Shown by the app: nothing else.
  let r = run([0]);
  assert.equal(await desktopNotify({ title: "cli-baton relay finished", message: "m", page: "finished", platform: "darwin", env, exists: all, spawnFn: r.spawnFn }), true);
  assert.deepEqual(r.seen, [{ cmd: mac, args: ["--notify", "cli-baton relay finished", "m", "finished"] }]);
  // Not allowed (3), a failure (4) or an app that won't start: shown as before, once.
  for (const c of [3, 4, "error"]) {
    r = run([c, 0]);
    assert.equal(await desktopNotify({ title: "t", message: "m", platform: "darwin", env, exists: all, spawnFn: r.spawnFn }), true);
    assert.deepEqual(r.seen.map((x) => x.cmd), [mac, "osascript"], `after ${c}`);
  }
  // Handed to the system without its answer (5), or no answer in time: maybe shown, so not shown again.
  r = run([5]);
  await desktopNotify({ title: "t", message: "m", platform: "darwin", env, exists: all, spawnFn: r.spawnFn });
  assert.equal(r.seen.length, 1);
  r = run(["hang"]);
  await desktopNotify({ title: "t", message: "m", platform: "darwin", env, exists: all, spawnFn: r.spawnFn, appTimeoutMs: 20 });
  assert.equal(r.seen.length, 1);
  // Only the pages a click may open; Windows the same, with PowerShell's old toast after it.
  r = run([0]);
  await desktopNotify({ title: "t", message: "m", page: "../../x", platform: "win32", env: { CLI_BATON_APP: win }, exists: all, spawnFn: r.spawnFn });
  assert.equal(r.seen[0].args.at(-1), "home");
  r = run([3, 0]);
  await desktopNotify({ title: "t", message: "m", platform: "win32", env: { CLI_BATON_APP: win }, exists: all, spawnFn: r.spawnFn });
  assert.deepEqual(r.seen.map((x) => x.cmd), [win, "powershell.exe"]);
});

test("cli-baton --version prints the package version", async () => {
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const bin = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  for (const f of ["--version", "-v", "version"]) assert.equal(execFileSync(process.execPath, [bin, f], { encoding: "utf8" }).trim(), pkg.version);
});

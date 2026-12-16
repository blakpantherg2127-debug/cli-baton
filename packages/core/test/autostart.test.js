// `watch --install`: the login item per platform, install/uninstall, and the one-watcher lock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loginItem, installLoginItem, uninstallLoginItem, loginItemStatus, takeWatchLock } from "../src/autostart.js";

const base = { node: "/opt/node bin/node", entry: "/opt/cli-baton/bin/cli-baton.js", args: ["--relay", 'npm test -- --grep "x"'] };

test("login item: Windows Startup launcher runs watch hidden, quoting paths with spaces", () => {
  const p = loginItem({ ...base, platform: "win32", env: { APPDATA: "C:\\Users\\u\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, home: "C:\\Users\\u" });
  assert.match(p.file, /Start Menu[\\/]Programs[\\/]Startup[\\/]cli-baton-watch\.vbs$/);
  assert.match(p.content, /\.Run "(?:""[^\r\n]*"")+[^\r\n]*", 0, False/, "window style 0, no wait");
  assert.ok(p.content.includes('""/opt/node bin/node""'), "node path quoted");
  assert.ok(p.content.includes('""npm test -- --grep """"x""""""'), "quotes in --relay are doubled twice (VBS string inside VBS string)");
  assert.ok(p.content.includes(`""--log"" ""${p.log}""`));
  assert.deepEqual(p.enable, []);
});

test("login item: macOS LaunchAgent and Linux systemd user unit or XDG autostart", () => {
  const mac = loginItem({ ...base, platform: "darwin", home: "/Users/u" });
  assert.equal(mac.file, join("/Users/u", "Library", "LaunchAgents", "dev.clibaton.watch.plist"));
  assert.match(mac.content, /<string>\/opt\/node bin\/node<\/string>[\s\S]*<string>watch<\/string>[\s\S]*<key>RunAtLoad<\/key><true\/>/);
  assert.match(mac.content, /<string>npm test -- --grep "x"<\/string>/);
  assert.deepEqual(mac.enable[0].slice(0, 3), ["launchctl", "load", "-w"]);
  const sd = loginItem({ ...base, platform: "linux", home: "/home/u", env: {}, systemd: true });
  assert.match(sd.file, /systemd[\\/]user[\\/]cli-baton-watch\.service$/);
  assert.match(sd.content, /ExecStart='\/opt\/node bin\/node' \/opt\/cli-baton\/bin\/cli-baton\.js watch --relay 'npm test -- --grep "x"' --log /);
  assert.deepEqual(sd.enable.at(-1), ["systemctl", "--user", "enable", "--now", "cli-baton-watch.service"]);
  const xdg = loginItem({ ...base, platform: "linux", home: "/home/u", env: {}, systemd: false });
  assert.match(xdg.file, /autostart[\\/]cli-baton-watch\.desktop$/);
  assert.match(xdg.content, /^Exec='\/opt\/node bin\/node' /m);
});

test("install writes one file and runs the enable commands; uninstall reverses it", () => {
  const dir = mkdtempSync(join(tmpdir(), "autostart-"));
  const plan = { file: join(dir, "a", "item.desktop"), log: join(dir, "logs", "w.log"), content: "x", enable: [["en", "1"]], disable: [["dis", "1"]] };
  const ran = [];
  const run = (c) => { ran.push(c.join(" ")); return { status: 0 }; };
  assert.equal(loginItemStatus(plan).installed, false);
  assert.equal(installLoginItem(plan, { run }).warning, null);
  assert.equal(readFileSync(plan.file, "utf8"), "x");
  assert.equal(loginItemStatus(plan).installed, true);
  assert.equal(uninstallLoginItem(plan, { run }).removed, true);
  assert.equal(existsSync(plan.file), false);
  assert.deepEqual(ran, ["en 1", "dis 1"]);
  assert.equal(uninstallLoginItem(plan, { run }).removed, false);
});

test("one watcher per user: a live holder wins, a stale lock is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "watchlock-"));
  const mine = takeWatchLock(dir, process.pid);
  assert.equal(mine.ok, true);
  const second = takeWatchLock(dir, 999999);
  assert.deepEqual(second, { ok: false, pid: process.pid });
  mine.release();
  writeFileSync(join(dir, "watch.pid"), String(2 ** 22 + 4321)); // a process that doesn't exist
  const after = takeWatchLock(dir, process.pid);
  assert.equal(after.ok, true);
  after.release();
  assert.equal(existsSync(join(dir, "watch.pid")), false);
});

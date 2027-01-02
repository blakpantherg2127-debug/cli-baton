// D-234: `upgrade` does the whole job. The watcher that is running restarts itself on the new version
// (never in the middle of a relay), the hook an older install lacks is added, and it says what's new.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { freshWatcher, answerRestarts, runningWatcher, takeWatchLock, startCommand, loginItem, describeWatcher } from "../src/autostart.js";
import { commitOf, whatsNew } from "../src/install.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const until = async (f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return f(); };
const item = () => { const d = mkdtempSync(join(tmpdir(), "fresh-")), file = join(d, "item.desktop"); writeFileSync(file, "Exec=node x watch\n"); return { d, plan: { platform: "linux", file, enable: [], disable: [] } }; };

test("a watcher that is asked restarts once its relay is done, and says so meanwhile", async () => {
  const { d, plan } = item(), lock = takeWatchLock(d);
  let busy = true, restarted = 0;
  const a = answerRestarts(d, { idle: () => !busy, restart: () => { restarted++; }, everyMs: 20 });
  assert.deepEqual(await freshWatcher(plan, d, { waitMs: 3000, everyMs: 20 }), { state: "later", pid: process.pid });
  assert.equal(restarted, 0, "not while a relay runs");
  busy = false;
  assert.ok(await until(() => restarted === 1), "it restarts by itself afterwards");
  a.close(); lock.release();
});

test("an older watcher can't answer: the user is told to restart once; a request from before it started is not for it", async () => {
  const { d, plan } = item(), lock = takeWatchLock(d);
  const r = await freshWatcher(plan, d, { waitMs: 200, everyMs: 20 });
  assert.equal(r.state, "old");
  assert.match(describeWatcher(r), /Restart your computer once/);
  let restarted = 0;
  const a = answerRestarts(d, { idle: () => true, restart: () => { restarted++; }, since: Date.now() + 1, everyMs: 20 });
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(restarted, 0);
  a.close(); lock.release();
});

test("with none running it is started from its login item; without a login item nothing is", async () => {
  const { d, plan } = item(), ran = [];
  let lock;
  const r = await freshWatcher(plan, d, { waitMs: 3000, everyMs: 20, launch: (c) => { ran.push(c); lock = takeWatchLock(d); } });
  assert.equal(r.state, "started");
  assert.deepEqual(ran, [["sh", "-c", "exec node x watch"]]);
  lock.release();
  assert.equal((await freshWatcher({ ...plan, file: join(d, "none") }, d)).state, "off");
  const win = loginItem({ platform: "win32", env: { APPDATA: "C:\\A", LOCALAPPDATA: "C:\\L" }, home: "C:\\U" });
  assert.deepEqual(startCommand(win), ["wscript.exe", "//B", win.file]);
  assert.equal(startCommand(loginItem({ platform: "darwin", home: "/U" })), null, "launchd starts it");
});

test("what's new is the changes since the old commit, without their numbers", () => {
  const d = mkdtempSync(join(tmpdir(), "news-")), git = (...a) => execFileSync("git", ["-C", d, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" });
  git("init", "-q");
  const commit = (m) => { git("commit", "-q", "--allow-empty", "-m", m); return commitOf(d); };
  const a = commit("One"), b = (commit("A numbered list (D-229) (#233)"), commit("Two fixes (D-231, D-232) (#235)"));
  assert.deepEqual(whatsNew(d, a, b), ["Two fixes", "A numbered list"]);
  assert.deepEqual(whatsNew(d, b, b), []);
  assert.equal(commitOf(mkdtempSync(join(tmpdir(), "norepo-"))), null);
});

test("for real, where no agent was used yet: watch --install starts a watcher, --refresh replaces it and adds the missing hook, and it ends when told to", { skip: process.platform === "darwin" ? "launchd would load a real agent" : false, timeout: 110000 }, async () => {
  const h = mkdtempSync(join(tmpdir(), "refresh-")), dir = join(h, "state"), claude = join(h, ".claude");
  mkdirSync(claude, { recursive: true }); // no projects/ in it: Claude Code was never run (D-236)
  const env = { ...process.env, HOME: h, USERPROFILE: h, APPDATA: join(h, "roaming"), LOCALAPPDATA: join(h, "local"), XDG_CONFIG_HOME: join(h, "config"), XDG_STATE_HOME: join(h, "xstate"),
    CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(h, ".codex"), CLI_BATON_STATE_DIR: dir, CLIBATON_NO_SYSTEMD: "1", CLI_BATON_NO_TIP: "1" };
  delete env.CLIBATON_NO_SERVICE_START;
  const cli = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: h, env, encoding: "utf8", timeout: 50000 });
  let last = null;
  try {
    const one = cli("watch", "--install", "--relay", "auto");
    assert.match(one.stdout, /✓ the watcher is running/, one.stdout + one.stderr);
    const first = last = runningWatcher(dir);
    const settings = join(claude, "settings.json");
    assert.match(readFileSync(settings, "utf8"), /cli-baton-restart\.js/);
    writeFileSync(settings, "{}"); // an install from before the hook
    const two = cli("watch", "--refresh");
    assert.match(two.stdout, /added a hook[\s\S]*✓ the watcher restarted on this version/, two.stdout + two.stderr);
    last = runningWatcher(dir);
    assert.ok(last && last !== first, `${first} → ${last}`);
    assert.match(cli("watch", "--status").stdout, new RegExp(`running now \\(pid ${last}\\)`));
    assert.match(readFileSync(settings, "utf8"), /cli-baton-restart\.js/);
    assert.ok(await until(() => { try { process.kill(first, 0); return false; } catch { return true; } }), "the old one is gone");
    process.kill(last);
    assert.ok(await until(() => { try { process.kill(last, 0); return false; } catch { return true; } }), "a stopped watcher ends, instead of staying behind without watching (D-236)");
    assert.match(cli("watch", "--status").stdout, /not running now; the end of its log:[\s\S]*None of them has been used on this computer yet/);
    last = null;
  } finally {
    if (last) { try { process.kill(last); } catch { /* gone */ } }
  }
  assert.ok(existsSync(dir));
});

test("uninstalled, the running watcher stops too: it went on until the next logout, and could still start work (D-291)", { skip: process.platform === "darwin" ? "launchd would load a real agent" : false, timeout: 110000 }, async () => {
  const h = mkdtempSync(join(tmpdir(), "unwatch-")), dir = join(h, "state"), claude = join(h, ".claude");
  mkdirSync(claude, { recursive: true });
  const env = { ...process.env, HOME: h, USERPROFILE: h, APPDATA: join(h, "roaming"), LOCALAPPDATA: join(h, "local"), XDG_CONFIG_HOME: join(h, "config"), XDG_STATE_HOME: join(h, "xstate"),
    CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(h, ".codex"), CLI_BATON_STATE_DIR: dir, CLIBATON_NO_SYSTEMD: "1", CLI_BATON_NO_TIP: "1" };
  delete env.CLIBATON_NO_SERVICE_START;
  const cli = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: h, env, encoding: "utf8", timeout: 50000 });
  const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
  let pid = null;
  try {
    cli("watch", "--install");
    pid = await until(() => runningWatcher(dir));
    assert.ok(pid, "it runs");
    const r = cli("watch", "--uninstall");
    assert.match(r.stdout, /The watcher has stopped\./, r.stdout + r.stderr);
    assert.ok(await until(() => gone(pid), 5000), "and it has");
    assert.equal(runningWatcher(dir), null, "and no new one took its place");
    pid = null;
  } finally { if (pid) { try { process.kill(pid); } catch { /* gone */ } } }
});

test("a watcher in the middle of a relay stops after it, also when the state folder is gone by then", async () => {
  const { stopWatcher } = await import("../src/autostart.js");
  const { d } = item(), lock = takeWatchLock(d);
  let busy = true, left = 0;
  const a = answerRestarts(d, { idle: () => !busy, restart: () => { left++; }, everyMs: 20 });
  assert.deepEqual(await stopWatcher(d, { waitMs: 3000, everyMs: 20 }), { state: "later", pid: process.pid });
  const { rmSync } = await import("node:fs");
  rmSync(join(d, "watch-restart.json"), { force: true });
  busy = false;
  assert.ok(await until(() => left === 1, 3000));
  a.close(); lock.release();
  assert.deepEqual(await stopWatcher(d, { waitMs: 100 }), { state: "none" });
});

test("after a restart that didn't start the watcher, `status` says it isn't running and how to start it (D-317)", { timeout: 60000 }, () => {
  const h = mkdtempSync(join(tmpdir(), "down-")), shared = join(h, "shared");
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_API_KEY$|^OPENAI_|^ANTHROPIC_|^CLI_BATON|^CLIBATON/.test(k))), HOME: h, USERPROFILE: h, APPDATA: join(h, "a"), LOCALAPPDATA: join(h, "l"), XDG_CONFIG_HOME: join(h, "c"), XDG_STATE_HOME: join(h, "s"),
    CLI_BATON_STATE_DIR: shared, CODEX_HOME: join(h, ".codex"), CLAUDE_CONFIG_DIR: join(h, ".claude"), CLAUDE_BIN: join(h, "none"), CODEX_BIN: join(h, "none"), CLI_BATON_NO_TIP: "1", CLIBATON_NO_SERVICE_START: "1", CLIBATON_NO_SYSTEMD: "1" };
  const status = () => spawnSync(process.execPath, [CLI, "status"], { cwd: h, env, encoding: "utf8", timeout: 30000 });
  assert.doesNotMatch(status().stdout, /watcher/i, "nothing installed: nothing said");
  const plan = loginItem({ env, home: h });
  mkdirSync(join(plan.file, ".."), { recursive: true });
  writeFileSync(plan.file, plan.content);
  const down = status();
  assert.equal(down.status, 0, down.stderr);
  assert.match(down.stdout, /! The watcher isn't running, so a usage limit isn't noticed/);
  assert.match(down.stdout, /cli-baton watch --install/);
  const lock = takeWatchLock(shared);
  try { assert.doesNotMatch(status().stdout, /watcher isn't running/, "running: nothing said"); } finally { lock.release(); }
});

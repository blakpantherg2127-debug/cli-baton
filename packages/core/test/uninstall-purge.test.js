// D-212: a tester who leaves can remove all of cli-baton. Everything is installed into a temporary home
// through the real CLI (setup --yes with the fake Claude Code, watch --install, install-skill), then
// `uninstall --purge --yes` runs, and every file and folder left under that home that wasn't there
// before is listed: the list must be empty. Without --purge the state stays and is named. No service
// manager is touched (CLIBATON_NO_SERVICE_START), and no real agent runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, statSync, writeFileSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FAKE_CLI_PATH } from "../src/testing/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));

/** Every file and folder under `root`, relative, sorted. */
function tree(root) {
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d)) { const p = join(d, e); out.push(relative(root, p)); if (statSync(p).isDirectory()) walk(p); } };
  walk(root);
  return out.sort();
}

/** A home with the folders a real one already has, and Claude Code and Codex set up. */
function home() {
  const h = realpathSync.native(mkdtempSync(join(tmpdir(), "uninstall-home-")));
  for (const d of [".claude", ".codex", join(".codex", "skills", ".system"), ".config", join(".config", "autostart"), join(".local", "state"), join("Library", "LaunchAgents"), join("Library", "Logs"), join("Library", "Caches"),
    join("AppData", "Local"), join("AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup")]) mkdirSync(join(h, d), { recursive: true });
  writeFileSync(join(h, ".claude", "settings.json"), JSON.stringify({ theme: "dark" }));
  const env = { ...process.env, HOME: h, USERPROFILE: h, APPDATA: join(h, "AppData", "Roaming"), LOCALAPPDATA: join(h, "AppData", "Local"),
    CLAUDE_CONFIG_DIR: join(h, ".claude"), CODEX_HOME: join(h, ".codex"), CLIBATON_NO_SYSTEMD: "1", CLIBATON_NO_SERVICE_START: "1",
    CLAUDE_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "claude", CLI_BATON_NO_TIP: "1" };
  for (const k of ["XDG_STATE_HOME", "XDG_CONFIG_HOME", "CLI_BATON_STATE_DIR"]) delete env[k];
  return { h, env };
}
const baton = (env, cwd, ...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8", timeout: 120000 }); return { status: r.status, out: `${r.stdout}${r.stderr}` }; };

function installEverything({ h, env }) {
  const before = tree(h);
  const setup = baton(env, h, "setup", "--yes");
  assert.equal(setup.status, 0, setup.out);
  assert.equal(baton(env, h, "watch", "--install").status, 0);
  const sk = baton(env, h, "install-skill");
  assert.equal(sk.status, 0, sk.out);
  // The hook cli-baton offers for Claude Code, beside the user's own settings.
  const hook = baton(env, h, "hooks", "install", "--user");
  assert.equal(hook.status, 0, hook.out);
  const made = tree(h).filter((p) => !before.includes(p));
  assert.ok(made.some((p) => /SKILL\.md$/.test(p)), `the skill was installed: ${made.join(", ")}`);
  // Windows and Linux name the login item cli-baton-watch…; macOS names its LaunchAgent dev.clibaton.watch.plist.
  assert.ok(made.some((p) => /cli-baton-watch|dev\.clibaton\.watch/.test(p)), `the watcher was installed: ${made.join(", ")}`);
  return { before, hook };
}

test("uninstall --purge leaves nothing cli-baton made in the home", () => {
  const s = home();
  const { before } = installEverything(s);
  const u = baton(s.env, s.h, "uninstall", "--purge", "--yes");
  assert.equal(u.status, 0, u.out);
  assert.match(u.out, /each project's \.clibaton\/ folder/, "the projects' own folders are named as kept");
  const left = tree(s.h).filter((p) => !before.includes(p));
  assert.deepEqual(left, [], `left behind:\n${left.join("\n")}\n\n${u.out}`);
  assert.equal(JSON.parse(readFileSync(join(s.h, ".claude", "settings.json"), "utf8")).theme, "dark", "the user's own settings stay");
});

test("without --purge the state stays, and uninstall names it", () => {
  const s = home();
  const { before } = installEverything(s);
  const u = baton(s.env, s.h, "uninstall", "--yes");
  assert.equal(u.status, 0, u.out);
  assert.match(u.out, /the shared state in .+ \(add --purge to delete it\)/);
  const left = tree(s.h).filter((p) => !before.includes(p));
  assert.ok(left.length > 0, "the state is still there");
  assert.ok(!left.some((p) => /SKILL\.md$|baton\.md$|cli-baton-watch|dev\.clibaton\.watch/.test(p)), `the skill, the command and the watcher are gone: ${left.join(", ")}`);
});

test("the old Windows state from before D-192: deleted with --purge once its marker is there, named otherwise", async () => {
  const { uninstallPlan } = await import("../src/install.js");
  const h = realpathSync.native(mkdtempSync(join(tmpdir(), "uninstall-legacy-")));
  const legacy = join(h, "AppData", "Local", "cli-baton"), shared = join(h, ".cli-baton", "state");
  mkdirSync(legacy, { recursive: true });
  mkdirSync(shared, { recursive: true });
  const env = { LOCALAPPDATA: join(h, "AppData", "Local"), CLIBATON_TEST_LEGACY: "1" };
  const info = { method: "npm" };
  // No marker: it wasn't moved by cli-baton, so it isn't touched.
  assert.ok(!uninstallPlan(info, { purge: true, env, sharedDir: shared }).steps.some((s) => s.path === legacy));
  writeFileSync(join(legacy, "state.json"), "{}");
  assert.ok(!uninstallPlan(info, { purge: true, env, sharedDir: shared }).steps.some((s) => s.path === legacy), "nor with state in it");
  writeFileSync(join(legacy, "moved.json"), "{}");
  const purge = uninstallPlan(info, { purge: true, env, sharedDir: shared });
  assert.ok(purge.steps.some((s) => s.kind === "dir" && s.path === legacy), "deleted with --purge");
  assert.ok(purge.steps.find((s) => s.path === shared).thenEmptyParent, "and the empty .cli-baton folder after the state");
  const keep = uninstallPlan(info, { purge: false, env, sharedDir: shared });
  assert.ok(!keep.steps.some((s) => s.path === legacy));
  assert.ok(keep.kept.some((k) => k.includes(legacy) && /add --purge to delete it/.test(k)), "named, with how to delete it");
  // When the old folder holds the app the install script made, it is named, not deleted.
  const app = uninstallPlan({ method: "script", appDir: join(legacy, "app") }, { purge: true, env, sharedDir: shared });
  assert.ok(!app.steps.some((s) => s.path === legacy));
  assert.ok(app.kept.some((k) => /holds the app folder/.test(k)));
});

test("--purge deletes your settings and the saved phone-message keys, which it left behind without a word; without it they are named (D-291)", async () => {
  const { uninstallPlan, runStep } = await import("../src/install.js");
  const h = realpathSync.native(mkdtempSync(join(tmpdir(), "uninstall-keys-"))), base = join(h, ".cli-baton"), config = join(base, "config"), shared = join(base, "state");
  mkdirSync(config, { recursive: true }); mkdirSync(shared);
  writeFileSync(join(config, "settings.json"), "{}"); writeFileSync(join(config, "notify.json"), '{"telegram":"x"}');
  const env = { CLI_BATON_CONFIG_DIR: config, HOME: h, USERPROFILE: h }, plan = (purge) => uninstallPlan({ method: "npm" }, { purge, env, sharedDir: shared });
  assert.ok(plan(false).kept.some((k) => k.includes(config) && /phone-message keys/.test(k) && /--purge/.test(k)), plan(false).kept.join("\n"));
  const steps = plan(true).steps.filter((s) => !s.cmd);
  assert.ok(steps.some((s) => /phone-message keys/.test(s.why)));
  for (const s of steps) assert.equal(runStep(s).ok, true, s.why);
  assert.equal(existsSync(base), false, "nothing of cli-baton is left");
  // A folder you chose that holds other things keeps them.
  mkdirSync(config, { recursive: true }); mkdirSync(shared);
  writeFileSync(join(config, "notify.json"), "{}"); writeFileSync(join(config, "mine.txt"), "x");
  for (const s of plan(true).steps.filter((s) => !s.cmd)) runStep(s);
  assert.equal(existsSync(join(config, "notify.json")), false);
  assert.equal(existsSync(join(config, "mine.txt")), true);
});

// D-332: the copy of cli-baton inside the Windows app is an install of its own kind. `upgrade` sends
// you to the app (which replaces the whole folder), and `uninstall` removes what cli-baton added on
// this computer (the watcher at login, hooks, skills, with --purge the state) but never runs npm and
// never deletes the app's folder: the app's own uninstaller does that, after it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installInfo, upgradePlan, uninstallPlan, APP_MARKER } from "../src/install.js";

function appCopy(app = "windows") {
  const engine = realpathSync(mkdtempSync(join(tmpdir(), "app-engine-")));
  mkdirSync(join(engine, "packages", "core"), { recursive: true });
  writeFileSync(join(engine, "packages", "core", "package.json"), JSON.stringify({ name: "cli-baton", version: "0.2.0" }));
  writeFileSync(join(engine, APP_MARKER), JSON.stringify({ app, version: "0.2.0" }));
  return engine;
}

test("the app's copy is told apart from npm, a checkout and a script install", () => {
  const engine = appCopy();
  const i = installInfo({ pkgDir: join(engine, "packages", "core") });
  assert.equal(i.method, "app");
  assert.equal(i.appDir, engine);
  assert.equal(i.version, "0.2.0");
});

test("upgrade sends you to the app instead of running npm or git", () => {
  const i = installInfo({ pkgDir: join(appCopy(), "packages", "core") });
  const p = upgradePlan(i);
  assert.deepEqual(p.steps, []);
  assert.match(p.note, /cli-baton app/);
});

test("uninstall removes cli-baton's own traces but not the app's folder, and runs no npm", () => {
  const i = installInfo({ pkgDir: join(appCopy(), "packages", "core") });
  const shared = realpathSync(mkdtempSync(join(tmpdir(), "app-shared-")));
  const login = join(shared, "login.cmd"); writeFileSync(login, "x");
  const p = uninstallPlan(i, { purge: true, sharedDir: shared, loginItemFile: login, env: { CLI_BATON_CONFIG_DIR: join(shared, "cfg") } });
  assert.ok(p.steps.some((s) => s.kind === "login-item"));
  assert.ok(p.steps.some((s) => s.kind === "dir" && s.path === shared), "--purge still deletes the state");
  assert.ok(!p.steps.some((s) => s.cmd), "no npm");
  assert.ok(!p.steps.some((s) => s.path === i.appDir), "the app's folder is the app uninstaller's");
  assert.ok(p.kept.some((k) => /app's own uninstaller/.test(k)));
});

test("the Mac app's copy says Mac, not Windows, in upgrade and uninstall (D-383)", () => {
  const i = installInfo({ pkgDir: join(appCopy("mac"), "packages", "core") });
  assert.equal(i.method, "app");
  assert.match(upgradePlan(i).note, /cli-baton app for Mac/);
  const shared = realpathSync(mkdtempSync(join(tmpdir(), "app-shared-")));
  const p = uninstallPlan(i, { sharedDir: shared, env: { CLI_BATON_CONFIG_DIR: join(shared, "cfg") } });
  assert.ok(!p.steps.some((s) => s.path === i.appDir), "the app's folder is the app's to remove");
  assert.ok(p.kept.some((k) => /Uninstall in the app's Settings/.test(k)), p.kept.join("\n"));
  assert.ok(!p.kept.some((k) => /Windows/.test(k)), p.kept.join("\n"));
  assert.match(upgradePlan(installInfo({ pkgDir: join(appCopy(), "packages", "core") })).note, /app for Windows/);
});

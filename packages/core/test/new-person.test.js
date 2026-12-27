// What a person who isn't a programmer ran into with only the README (D-290): no words for getting a first
// agent, a missing git that only a relay noticed, an "old state" on a new install, and help that wasn't.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { firstRunLines } from "../src/first-run.js";
import { setupReport, uninstallPlan } from "../src/install.js";
import { moveLegacyStateOnce, stateLocation } from "../src/state.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

test("no agent yet: the desktop apps first on Windows, what npm is, whose account, and that cli-baton is free", () => {
  const win = firstRunLines([], { platform: "win32" }).join("\n");
  assert.match(win, /Claude app \(https:\/\/claude\.com\/download[^)]*\) or the Codex app[\s\S]*Claude Code: npm i -g/);
  for (const p of ["win32", "linux"]) assert.match(firstRunLines([], { platform: p }).join("\n"), /npm comes with Node[\s\S]*your own account[\s\S]*cli-baton is free/, p);
  assert.doesNotMatch(firstRunLines([], { platform: "linux" }).join("\n"), /Claude app/, "not tried there");
});

test("git missing is said by setup and doctor, with how to get it, not first by a failing relay", () => {
  const claude = { adapter: "claude", found: true, signedIn: true, targets: ["claude-opus"] };
  const r = setupReport({ detected: [claude], git: false, watcherInstalled: true });
  assert.equal(r.ready, false);
  assert.match(r.lines.join("\n"), /✗ git isn't installed: .*https:\/\/git-scm\.com\/downloads/);
  assert.equal(setupReport({ detected: [claude], git: true, watcherInstalled: true }).ready, true);
  const empty = tmp("new-person-path-"), env = { ...process.env, CLI_BATON_NO_TIP: "1" };
  for (const k of Object.keys(env)) if (k.toUpperCase() === "PATH") env[k] = empty;
  const d = spawnSync(process.execPath, [CLI, "doctor"], { cwd: tmp("new-person-"), env, encoding: "utf8", timeout: 60000 });
  assert.match(d.stdout, /✗ git isn't installed/, d.stdout + d.stderr);
});

test("a folder with only the watcher's log isn't an old state; one with state still is", () => {
  const home = tmp("new-person-home-"), local = join(home, "local"), old = join(local, "cli-baton"), env = { USERPROFILE: home, LOCALAPPDATA: local, CLIBATON_TEST_LEGACY: "1" };
  mkdirSync(old, { recursive: true }); writeFileSync(join(old, "watch.log"), "x");
  const to = join(home, ".cli-baton", "state");
  assert.equal(moveLegacyStateOnce(old, to), null);
  assert.equal(existsSync(join(old, "moved.json")), false);
  assert.equal(stateLocation({ env, platform: "win32" }).legacy, null);
  const plan = (purge) => uninstallPlan({ method: "script", appDir: null }, { env, sharedDir: to, purge });
  assert.doesNotMatch(JSON.stringify(plan(false)), /old state/);
  assert.ok(plan(true).steps.some((s) => s.path === old && /log/.test(s.why)), "--purge still removes the log");
  writeFileSync(join(old, "state.json"), "{}");
  assert.ok(stateLocation({ env, platform: "win32" }).legacy);
  const home2 = tmp("new-person-home2-"), old2 = join(home2, "old"); mkdirSync(old2); writeFileSync(join(old2, "state.json"), "{}"); writeFileSync(join(old2, "watch.log"), "x");
  assert.deepEqual(moveLegacyStateOnce(old2, join(home2, "to")).copied, ["state.json"]);
});

test("help <command> is that command's help", () => {
  const help = (...a) => spawnSync(process.execPath, [CLI, "help", ...a], { encoding: "utf8", timeout: 60000 }).stdout;
  assert.match(help("status"), /^ {2}status /);
  assert.doesNotMatch(help("status"), /relay --pickup/);
  assert.match(help(), /The main path/);
});

test("the README says what it costs and where your files go", () => {
  const t = readFileSync(new URL("../../../README.md", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.match(t, /cli-baton is free/i);
  assert.match(t, /agents send .* to (?:their|its) (?:own )?compan/i);
});

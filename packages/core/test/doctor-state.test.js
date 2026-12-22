// D-195: `cli-baton doctor` says where state lives, and on Windows whether the old folder's state
// was copied (D-192) and whether a watcher an older cli-baton started there is still running.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stateLocation, stateLocationLines, LEGACY_MARKER } from "../src/state.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), "doctor-state-"));

test("the folder, and whether CLI_BATON_STATE_DIR chose it; no old-folder lines off Windows or without one", () => {
  const h = tmp();
  const linux = stateLocation({ env: { XDG_STATE_HOME: join(h, "s") }, platform: "linux" });
  assert.deepEqual(linux, { dir: join(h, "s", "cli-baton"), fromEnv: false, legacy: null });
  const set = stateLocation({ env: { CLI_BATON_STATE_DIR: join(h, "x"), USERPROFILE: h }, platform: "win32" });
  assert.equal(set.dir, join(h, "x"));
  const lines = stateLocationLines(set);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^✓ cli-baton's state .* is in .*x \(set by CLI_BATON_STATE_DIR\); each project's sessions/);
  assert.equal(stateLocation({ env: { USERPROFILE: h, LOCALAPPDATA: join(h, "none") }, platform: "win32" }).legacy, null);
});

test("Windows: the old folder copied, and a watcher still running from it", () => {
  const h = tmp(), local = join(h, "AppData", "Local");
  mkdirSync(join(local, "cli-baton"), { recursive: true });
  writeFileSync(join(local, "cli-baton", "state.json"), "{}");
  const env = { USERPROFILE: h, LOCALAPPDATA: local };
  // Asking for the folder copies the old state (D-192), so the marker is there.
  const loc = stateLocation({ env, platform: "win32", alive: () => false });
  assert.equal(loc.dir, join(h, ".cli-baton", "state"));
  assert.equal(loc.legacy.dir, join(local, "cli-baton"));
  assert.ok(Number.isFinite(loc.legacy.copiedAt));
  assert.equal(loc.legacy.watcher, null);
  assert.match(stateLocationLines(loc)[1], /^✓ the old state in .* was copied here on .*; relays started before that keep their worktrees there$/);
  writeFileSync(join(local, "cli-baton", "watch.pid"), "4242");
  const running = stateLocation({ env, platform: "win32", alive: (pid) => pid === 4242 });
  assert.equal(running.legacy.watcher, 4242);
  assert.match(stateLocationLines(running)[2], /^! a watcher started by an older cli-baton is still running \(PID 4242\) and still uses .*: stop it and run `cli-baton watch` again/);
  // Not copied yet (a marker missing): says the next command copies it.
  const lines = stateLocationLines({ dir: "D", fromEnv: false, legacy: { dir: "L", copiedAt: null, watcher: null } });
  assert.match(lines[1], /^! the old state in L hasn't been copied here yet; any cli-baton command copies it$/);
  assert.ok(LEGACY_MARKER);
});

test("cli: doctor prints the State section", () => {
  const h = tmp();
  const env = { ...process.env, HOME: h, USERPROFILE: h, XDG_STATE_HOME: join(h, "s"), LOCALAPPDATA: join(h, "l"), CLI_BATON_STATE_DIR: join(h, "state-here"), CLI_BATON_NO_TIP: "1" };
  const r = spawnSync(process.execPath, [CLI, "doctor"], { cwd: h, encoding: "utf8", env, timeout: 120000 });
  assert.match(r.stdout, /\nState:\n✓ cli-baton's state .* is in .*state-here \(set by CLI_BATON_STATE_DIR\)/, r.stdout + r.stderr);
});

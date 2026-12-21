// D-192: Windows state lives in %USERPROFILE%\.cli-baton\state, and the old %LOCALAPPDATA% state
// comes across once per copy of the old folder, merged with what is already there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSharedDir, legacySharedDir, moveLegacyStateOnce, LEGACY_MARKER } from "../src/state.js";

const tmp = () => mkdtempSync(join(tmpdir(), "cb-state-home-"));
const ev = (id, at) => JSON.stringify({ id, at, type: "relay-started" });

test("state folder: %USERPROFILE%\\.cli-baton\\state on Windows; CLI_BATON_STATE_DIR wins everywhere", () => {
  const h = tmp();
  assert.equal(defaultSharedDir({ USERPROFILE: h, LOCALAPPDATA: join(h, "nothing-here") }, "win32"), join(h, ".cli-baton", "state"));
  assert.equal(defaultSharedDir({ CLI_BATON_STATE_DIR: join(h, "x"), USERPROFILE: h }, "win32"), join(h, "x"));
  assert.equal(defaultSharedDir({ CLI_BATON_STATE_DIR: join(h, "x") }, "linux"), join(h, "x"));
  assert.equal(defaultSharedDir({ XDG_STATE_HOME: join(h, "s") }, "linux"), join(h, "s", "cli-baton"));
  assert.equal(legacySharedDir({ LOCALAPPDATA: "L" }), join("L", "cli-baton"));
});

test("old state comes across once: files copied, worktrees and the app folder left, the old folder untouched but for a marker", () => {
  const h = tmp(), from = join(h, "old"), to = join(h, "new");
  mkdirSync(join(from, "worktrees", "proj-abc123"), { recursive: true });
  mkdirSync(join(from, "app"), { recursive: true });
  mkdirSync(join(from, "tasks"), { recursive: true });
  writeFileSync(join(from, "server.token"), "tok\n");
  writeFileSync(join(from, "state.json"), "{\"version\":1}");
  writeFileSync(join(from, "tasks", "tasks.sqlite"), "db");
  const r = moveLegacyStateOnce(from, to, 5);
  assert.deepEqual(r.copied.sort(), ["server.token", "state.json", "tasks"]);
  assert.equal(readFileSync(join(to, "server.token"), "utf8"), "tok\n");
  assert.equal(readFileSync(join(to, "tasks", "tasks.sqlite"), "utf8"), "db");
  assert.ok(!existsSync(join(to, "worktrees")) && !existsSync(join(to, "app")));
  assert.ok(existsSync(join(from, "server.token")), "the old folder keeps its files");
  assert.equal(JSON.parse(readFileSync(join(from, LEGACY_MARKER), "utf8")).to, to);
  // Once is once: a change in the old folder after the move doesn't come across again.
  writeFileSync(join(from, "learned.json"), "{}");
  assert.equal(moveLegacyStateOnce(from, to), null);
  assert.ok(!existsSync(join(to, "learned.json")));
});

test("two copies of the old folder (a Store app's and the real one) meet in the new folder: registry and events merged, the rest first-come", () => {
  const h = tmp(), to = join(h, "new"), app = join(h, "app-copy"), real = join(h, "real");
  for (const d of [app, real]) mkdirSync(d, { recursive: true });
  writeFileSync(join(app, "relays.json"), JSON.stringify({ relays: { "a#1": { id: "1" } } }));
  writeFileSync(join(app, "events.jsonl"), [ev("e1", 1), ev("e3", 3)].join("\n") + "\n");
  writeFileSync(join(app, "server.token"), "app-token\n");
  writeFileSync(join(real, "relays.json"), JSON.stringify({ relays: { "b#2": { id: "2" }, "a#1": { id: "1" } } }));
  writeFileSync(join(real, "events.jsonl"), [ev("e2", 2), ev("e3", 3), "not json"].join("\n") + "\n");
  writeFileSync(join(real, "server.token"), "real-token\n");
  moveLegacyStateOnce(app, to);
  const r = moveLegacyStateOnce(real, to);
  assert.deepEqual(r.copied.sort(), ["events.jsonl", "relays.json"]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(to, "relays.json"), "utf8")).relays).sort(), ["a#1", "b#2"]);
  const ids = readFileSync(join(to, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).id);
  assert.deepEqual(ids, ["e1", "e2", "e3"], "events merged once each, oldest first");
  assert.equal(readFileSync(join(to, "server.token"), "utf8"), "app-token\n", "a file already there wins");
});

test("defaultSharedDir on Windows moves the old state the first time, and nothing when there is none", () => {
  const h = tmp(), local = join(h, "AppData", "Local");
  mkdirSync(join(local, "cli-baton"), { recursive: true });
  writeFileSync(join(local, "cli-baton", "learned.json"), "{\"x\":1}");
  const dir = defaultSharedDir({ USERPROFILE: h, LOCALAPPDATA: local }, "win32");
  assert.equal(readFileSync(join(dir, "learned.json"), "utf8"), "{\"x\":1}");
  const h2 = tmp();
  assert.equal(defaultSharedDir({ USERPROFILE: h2 }, "win32"), join(h2, ".cli-baton", "state"));
  assert.ok(!existsSync(join(h2, ".cli-baton")), "no old state, no folder made just by asking");
});

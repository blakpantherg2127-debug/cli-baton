// The agents' folders are looked for where the agents have them: on Windows in USERPROFILE, whatever HOME says.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homeOf } from "../src/home.js";
import { geminiTrusts } from "../src/adapters/gemini-cli.js";
import { agyDirs } from "../src/agy-store.js";
import { geminiProjectsDir } from "../src/gemini-sessions.js";
import { claudeProjectsDir, codexSessionsDir, piSessionsRoot } from "../src/locate.js";
import { openCodeDbPath } from "../src/opencode-db.js";
import { claudeDir, codexDir } from "../src/skill-install.js";
import { codexHooksPath } from "../src/wall.js";

test("your home folder: USERPROFILE on Windows, HOME elsewhere, the other one when it is all there is", () => {
  const both = { HOME: "/home/a", USERPROFILE: "C:\\Users\\a" };
  assert.deepEqual(["win32", "linux", "darwin"].map((p) => homeOf(both, p)), ["C:\\Users\\a", "/home/a", "/home/a"]);
  assert.equal(homeOf({ HOME: "/home/a" }, "win32"), "/home/a");
  assert.equal(homeOf({ USERPROFILE: "C:\\Users\\a" }, "linux"), "C:\\Users\\a");
});

test("on Windows a HOME on another drive hides no agent", { skip: process.platform !== "win32" && "Windows only" }, () => {
  const home = mkdtempSync(join(tmpdir(), "home-")), env = { USERPROFILE: home, HOME: "H:\\" };
  for (const at of [claudeProjectsDir(env), codexSessionsDir(env), piSessionsRoot(env), geminiProjectsDir(env), openCodeDbPath(env), ...agyDirs(env), claudeDir(env), codexDir(env), codexHooksPath(env)]) assert.ok(at.startsWith(home), at);
  mkdirSync(join(home, ".gemini"));
  writeFileSync(join(home, ".gemini", "trustedFolders.json"), JSON.stringify({ "c:\\work": "TRUST_FOLDER" }));
  assert.equal(geminiTrusts("C:\\work\\shop", env), true);
});

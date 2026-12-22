// README and BETA say where cli-baton keeps things (D-192, D-196): the table there matches the folders
// the code uses on each system, and no doc names the old Windows folder as the current place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultAppDir } from "../src/install.js";
import { defaultSharedDir } from "../src/state.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8");

test("README and BETA list the folders the code uses, per system, and the two settings", () => {
  // The code's own answers, with a made-up home on each system.
  const win = defaultAppDir({ USERPROFILE: "C:\\U" }, "win32");
  const nix = defaultAppDir({ HOME: "/h" }, "linux");
  assert.equal(win, join("C:\\U", ".cli-baton", "app"));
  assert.equal(nix, join("/h", ".cli-baton", "app"));
  assert.equal(defaultSharedDir({ CLI_BATON_STATE_DIR: "/x/y" }, "linux"), "/x/y");
  assert.equal(defaultSharedDir({ XDG_STATE_HOME: "/s" }, "linux"), join("/s", "cli-baton"));
  for (const doc of ["README.md", "docs/BETA.md"]) {
    const s = read(doc);
    for (const p of ["`%USERPROFILE%\\.cli-baton\\app`", "`~/.cli-baton/app`", "`%USERPROFILE%\\.cli-baton\\state`", "`~/Library/Caches/cli-baton`", "`$XDG_STATE_HOME/cli-baton`", "`~/.local/state/cli-baton`", "`.clibaton/`"]) {
      assert.ok(s.includes(p), `${doc} names ${p}`);
    }
    assert.match(s, /`CLI_BATON_HOME` sets the app folder and `CLI_BATON_STATE_DIR` the shared state folder/, doc);
    assert.match(s, /copies it to the new folder once/, `${doc} says the old Windows state is copied once`);
  }
  assert.match(read("README.md"), /\[Where it keeps things\]\(#where-cli-baton-keeps-things\)/, "the install paragraph links the table");
  assert.match(read("README.md"), /^## Where cli-baton keeps things$/m);
});

test("no doc names %LOCALAPPDATA%\\cli-baton as where things are now", () => {
  const docs = ["README.md", ...readdirSync(join(ROOT, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
  // DECISIONS and CHANGELOG are history.
  for (const doc of docs.filter((d) => !/DECISIONS|CHANGELOG/.test(d))) {
    for (const line of read(doc).split("\n")) {
      if (!/%LOCALAPPDATA%\\cli-baton/i.test(line)) continue;
      // A mention is fine when the same line says it's the old place.
      assert.match(line, /before 0\.2\.0|used to|old|then in|was in|before D-19/i, `${doc}: ${line.trim().slice(0, 160)}`);
    }
  }
});

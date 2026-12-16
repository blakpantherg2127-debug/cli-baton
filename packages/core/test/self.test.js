// The command cli-baton tells you to run next matches how you started it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { selfCommand } from "../src/self.js";

test("selfCommand: global install → cli-baton; npx cache or a project dependency → npx cli-baton; a library → npx cli-baton", () => {
  const proj = join("/", "work", "app");
  assert.equal(selfCommand(join("/", "usr", "lib", "node_modules", "cli-baton", "bin", "cli-baton.js"), proj), "cli-baton");
  assert.equal(selfCommand(join("C:", "Users", "u", "AppData", "Roaming", "npm", "node_modules", "cli-baton", "bin", "cli-baton.js"), proj), "cli-baton");
  assert.equal(selfCommand(join("/", "home", "u", ".npm", "_npx", "abc123", "node_modules", "cli-baton", "bin", "cli-baton.js"), proj), "npx cli-baton");
  assert.equal(selfCommand(join(proj, "node_modules", "cli-baton", "bin", "cli-baton.js"), proj), "npx cli-baton");
  assert.equal(selfCommand(join("/", "src", "cli-baton", "packages", "core", "bin", "cli-baton.js"), proj), "cli-baton", "a git checkout linked with npm install -g");
  assert.equal(selfCommand(join(proj, "scripts", "my-tool.mjs"), proj), "npx cli-baton");
});

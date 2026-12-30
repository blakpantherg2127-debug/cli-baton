// `cli-baton uninstall --purge` deletes cli-baton's state folder, and the relays' worktrees in it. A worktree's
// setup may link a project's own folders into it (a junction on Windows): the link goes, never what it points to (D-361).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uninstallPlan, runStep } from "../src/install.js";

test("purge removes the relays' worktrees and leaves what their links point to", () => {
  const root = mkdtempSync(join(tmpdir(), "purge-links-"));
  const project = join(root, "shop"), shared = join(root, "home", ".cli-baton", "state");
  mkdirSync(join(project, "node_modules", "left-pad"), { recursive: true });
  writeFileSync(join(project, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
  writeFileSync(join(project, "notes.txt"), "mine\n");
  const wt = join(shared, "worktrees", "shop-abc123", "r1");
  mkdirSync(wt, { recursive: true });
  symlinkSync(join(project, "node_modules"), join(wt, "node_modules"), "junction");
  symlinkSync(project, join(wt, "the-project"), "junction");
  const step = uninstallPlan({ kind: "script", app: null }, { purge: true, env: { HOME: join(root, "home"), USERPROFILE: join(root, "home") }, sharedDir: shared }).steps.find((s) => s.kind === "dir" && s.path === shared);
  assert.ok(step, "purge deletes the state folder");
  assert.equal(runStep(step).ok, true);
  assert.ok(!existsSync(shared), "the state folder is gone");
  assert.equal(readFileSync(join(project, "node_modules", "left-pad", "index.js"), "utf8"), "module.exports = 1;\n", "the project's packages are untouched");
  assert.equal(readFileSync(join(project, "notes.txt"), "utf8"), "mine\n", "and so is the project");
});

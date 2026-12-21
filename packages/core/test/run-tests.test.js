// `npm test` runs the suite through scripts/run-tests.mjs, which points cli-baton's machine-wide
// state folder at a temp folder: the tests must never write relay events, the relay registry,
// cooldowns or what was learned into the developer's own state folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const RUNNER = fileURLToPath(new URL("../scripts/run-tests.mjs", import.meta.url));
const STATE = fileURLToPath(new URL("../src/state.js", import.meta.url));

test("the test runner gives the suite a state folder of its own, in the temp folder, and removes it after", () => {
  const dir = mkdtempSync(join(tmpdir(), "runner-"));
  const out = join(dir, "seen.txt");
  writeFileSync(join(dir, "probe.test.mjs"), `
import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const { defaultSharedDir } = await import(pathToFileURL(${JSON.stringify(STATE)}).href);
test("where state goes", () => { writeFileSync(${JSON.stringify(out)}, defaultSharedDir()); });
`);
  const r = spawnSync(process.execPath, [RUNNER, join(dir, "probe.test.mjs")], { encoding: "utf8", env: process.env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const seen = readFileSync(out, "utf8");
  assert.match(seen, /cli-baton-test-state-[^\\/]+[\\/].*(?:cli-baton|\.cli-baton[\\/]state)$/, "a folder the runner made");
  assert.ok(realpathSync(tmpdir()) && (seen.startsWith(tmpdir()) || seen.startsWith(realpathSync(tmpdir()))), `${seen} is in the temp folder`);
  const root = seen.slice(0, seen.search(/cli-baton-test-state-[^\\/]+/) + seen.match(/cli-baton-test-state-[^\\/]+/)[0].length);
  assert.equal(existsSync(root), false, "removed when the run ends");
  // A failing suite fails the run.
  writeFileSync(join(dir, "fails.test.mjs"), 'import { test } from "node:test"; test("no", () => { throw new Error("x"); });');
  assert.notEqual(spawnSync(process.execPath, [RUNNER, join(dir, "fails.test.mjs")], { encoding: "utf8" }).status, 0);
});

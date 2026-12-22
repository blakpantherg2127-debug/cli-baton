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

test("the test runner keeps every real agent out of reach: agent folders off PATH, overrides and API keys dropped (D-209)", () => {
  const dir = mkdtempSync(join(tmpdir(), "runner-agents-"));
  const agents = mkdtempSync(join(tmpdir(), "runner-fake-real-agent-"));
  // A stand-in for a real Codex on the developer's PATH.
  writeFileSync(join(agents, process.platform === "win32" ? "codex.cmd" : "codex"), process.platform === "win32" ? "@exit /b 1\r\n" : "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const out = join(dir, "seen.json");
  writeFileSync(join(dir, "probe.test.mjs"), `
import { test } from "node:test";
import { writeFileSync } from "node:fs";
test("what a test sees", () => {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH");
  writeFileSync(${JSON.stringify(out)}, JSON.stringify({ path: process.env[key], codexBin: process.env.CODEX_BIN ?? null, key: process.env.OPENAI_API_KEY ?? null }));
});
`);
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const env = { ...process.env, [pathKey]: `${agents}${process.platform === "win32" ? ";" : ":"}${process.env[pathKey]}`, CODEX_BIN: join(agents, "codex"), OPENAI_API_KEY: "sk-test-not-real" };
  const r = spawnSync(process.execPath, [RUNNER, join(dir, "probe.test.mjs")], { encoding: "utf8", env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const seen = JSON.parse(readFileSync(out, "utf8"));
  assert.ok(!seen.path.split(process.platform === "win32" ? ";" : ":").includes(agents), "the folder with an agent CLI is off PATH");
  assert.equal(seen.codexBin, null, "the developer's agent override is dropped");
  assert.equal(seen.key, null, "API keys are dropped");
  assert.match(r.stdout, /folder\(s\) with an agent CLI left off PATH/);
});

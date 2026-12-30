// A test runner that prints in colour (vitest does on CI, which the relay's CI=true makes it think it is) is read
// like one that doesn't: the counts and the names of the failing tests.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTestOutput, runVerify } from "../src/workspace.js";

const E = "\x1b[";
const COLOURED = [
  `${E}31m⎯⎯⎯⎯⎯⎯⎯${E}39m${E}1m${E}41m Failed Tests 1 ${E}49m${E}22m${E}31m⎯⎯⎯⎯⎯⎯⎯${E}39m`,
  "",
  `${E}41m${E}1m FAIL ${E}22m${E}49m src/cart.test.js${E}2m > ${E}22mcart${E}2m > ${E}22madds up the total`,
  `${E}31m${E}1mAssertionError${E}22m: expected 3 to be 4${E}39m`,
  "",
  `${E}2m Test Files ${E}22m ${E}1m${E}31m1 failed${E}39m${E}22m${E}2m | ${E}22m${E}1m${E}32m3 passed${E}39m${E}22m${E}90m (4)${E}39m`,
  `${E}2m      Tests ${E}22m ${E}1m${E}31m1 failed${E}39m${E}22m${E}2m | ${E}22m${E}1m${E}32m358 passed${E}39m${E}22m${E}90m (359)${E}39m`,
].join("\n");

test("coloured test output gives the counts and the failing test's name", () => {
  const p = parseTestOutput(COLOURED);
  assert.equal(p?.failed, 1);
  assert.equal(p?.passed, 358);
  assert.ok(p.failures.some((f) => f.name.endsWith("cart > adds up the total")), JSON.stringify(p.failures));
});

test("what a check run keeps has no colour codes in it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "coloured-"));
  try {
    writeFileSync(join(dir, "t.mjs"), `console.log(${JSON.stringify(COLOURED)}); process.exit(1);`);
    const r = await runVerify("node t.mjs", dir);
    assert.equal(r.counted, true);
    assert.equal(r.passed, 358);
    assert.ok(r.output.includes("358 passed") && !r.output.includes("\x1b"), r.output);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

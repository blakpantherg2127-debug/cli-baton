import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

test("findings.json, if present, is valid JSON", () => {
  if (existsSync("findings.json")) JSON.parse(readFileSync("findings.json", "utf8"));
  assert.ok(true);
});

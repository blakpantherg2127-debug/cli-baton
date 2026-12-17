// docs/DONE-AT-A-GLANCE.md is generated from docs/DONE.md: every check there has its line here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));

test("the at-a-glance page is current and lists every check in DONE.md", () => {
  assert.match(execFileSync(process.execPath, ["scripts/gen-docs.mjs", "--check"], { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" }), /docs up to date/);
  const done = readFileSync(`${root}docs/DONE.md`, "utf8"), glance = readFileSync(`${root}docs/DONE-AT-A-GLANCE.md`, "utf8");
  const short = done.slice(done.indexOf("## The short version"), done.indexOf("## What it puts right"));
  const checks = [...short.matchAll(/^\d+\. \*\*(.+?)\*\*/gm)].map((m) => m[1].replace(/[.:,]$/, ""));
  assert.ok(checks.length >= 10);
  for (const c of checks) assert.ok(glance.includes(c.slice(1)), c);
});

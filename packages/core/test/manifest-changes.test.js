// Manifest fields the work changes that decide what ships and who can install it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { manifestChanges, describeManifestChanges } from "../src/manifest-changes.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("manifest changes: package.json, pyproject.toml and go.mod fields that ship; not scripts, dependencies, new or vendored manifests", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manifest-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
  mkdirSync(join(dir, "py")); mkdirSync(join(dir, "go")); mkdirSync(join(dir, "vendor", "x"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", files: ["lib"], scripts: { test: "t" }, dependencies: { a: "1" } }));
  writeFileSync(join(dir, "py", "pyproject.toml"), "[build-system]\nrequires = [\"setuptools\"]\nversion = \"9\"\n\n[project]\nname = \"p\"\nversion = \"0.1.0\"\nrequires-python = \">=3.8\"\n");
  writeFileSync(join(dir, "go", "go.mod"), "module example.com/m\n\ngo 1.21\n");
  writeFileSync(join(dir, "vendor", "x", "package.json"), JSON.stringify({ version: "1.0.0" }));
  writeFileSync(join(dir, "broken.json"), "{}");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "one");
  const from = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", files: ["lib", "dist", "a-very-long-list-of-files-that-goes-on-and-on-and-on-and-on"], scripts: { test: "u" }, dependencies: { a: "2" } }));
  writeFileSync(join(dir, "py", "pyproject.toml"), "[build-system]\nrequires = [\"setuptools\"]\nversion = \"10\"\n\n[project]\nname = \"p\"\nversion = \"0.2.0\"\nrequires-python = '>=3.10'\n");
  writeFileSync(join(dir, "go", "go.mod"), "module example.com/m\n\ngo 1.22\n");
  writeFileSync(join(dir, "vendor", "x", "package.json"), JSON.stringify({ version: "2.0.0" }));
  mkdirSync(join(dir, "new")); writeFileSync(join(dir, "new", "package.json"), JSON.stringify({ version: "1.0.0" }));
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "two");
  const got = await manifestChanges(dir, from, "HEAD");
  assert.deepEqual(got.map((c) => `${c.file} ${c.field} ${c.from} → ${c.to}`), [
    "go/go.mod go 1.21 → 1.22",
    "package.json files [\"lib\"] → [\"lib\",\"dist\",\"a-very-long-list-of-files-that-goes-on-and...",
    "py/pyproject.toml version 0.1.0 → 0.2.0",
    "py/pyproject.toml requires-python >=3.8 → >=3.10",
  ]);
  assert.equal(describeManifestChanges(got, 2), "go/go.mod go 1.21 → 1.22, package.json files [\"lib\"] → [\"lib\",\"dist\",\"a-very-long-list-of-files-that-goes-on-and..., and 2 more");
  writeFileSync(join(dir, "package.json"), "{ not json");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "three");
  assert.deepEqual(await manifestChanges(dir, "HEAD~1", "HEAD"), []);
});

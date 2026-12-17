// Dependencies a relay's work adds, read from manifests at two commits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { packageJson, requirements, goMod, cargoToml, pyprojectToml, pipfile, gemfile, dependencyChanges, describeDependencies, isManifest } from "../src/deps.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("deps: each manifest's dependencies are read, and nothing else", () => {
  assert.deepEqual([...packageJson(JSON.stringify({ name: "x", version: "1.0.0", dependencies: { a: "^1" }, devDependencies: { b: "~2" }, scripts: { test: "t" } }))], [["a", "^1"], ["b", "~2"]]);
  assert.deepEqual([...packageJson("{ not json")], []);
  assert.deepEqual([...requirements("# pinned\nRequests[socks]>=2.31  # http\n-r base.txt\n\nflask\nzope.interface==6.1\n")], [["requests", ">=2.31"], ["flask", "any version"], ["zope-interface", "==6.1"]]);
  assert.deepEqual([...goMod("module m\n\ngo 1.22\n\nrequire golang.org/x/net v0.20.0\nrequire (\n\tgithub.com/a/b v1.2.3 // indirect\n)\n")], [["golang.org/x/net", "v0.20.0"], ["github.com/a/b", "v1.2.3"]]);
  assert.deepEqual([...cargoToml("[package]\nname = \"x\"\nversion = \"0.1.0\"\n\n[dependencies]\nserde = { version = \"1.0\", features = [\"derive\"] }\nrand = \"0.8\"\nlocal = { path = \"../local\" }\n\n[dev-dependencies]\nproptest = \"1\"\n")], [["serde", "1.0"], ["rand", "0.8"], ["local", "a local path"], ["proptest", "1"]]);
  assert.ok(isManifest("pkg/package.json") && isManifest("requirements-dev.txt") && !isManifest("node_modules/a/package.json") && !isManifest("README.md"));
});

test("deps: what a commit adds or changes against another, by manifest; removals aren't listed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "deps-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { a: "^1.0.0", gone: "1" } }, null, 2));
  mkdirSync(join(dir, "py"));
  writeFileSync(join(dir, "py", "requirements.txt"), "flask==3.0\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "one");
  const from = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { a: "^2.0.0" }, devDependencies: { "left-pad": "^1.3.0" } }, null, 2));
  writeFileSync(join(dir, "py", "requirements.txt"), "flask==3.0\nrequests>=2.31\n");
  writeFileSync(join(dir, "notes.md"), "not a manifest\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "two");
  const changes = await dependencyChanges(dir, from, "HEAD");
  assert.deepEqual(changes, [
    { file: "package.json", name: "a", from: "^1.0.0", to: "^2.0.0" },
    { file: "package.json", name: "left-pad", from: null, to: "^1.3.0" },
    { file: "py/requirements.txt", name: "requests", from: null, to: ">=2.31" }
  ]);
  assert.equal(describeDependencies(changes), "a ^1.0.0 → ^2.0.0 (package.json), left-pad ^1.3.0 (package.json), requests >=2.31 (py/requirements.txt)");
  assert.equal(describeDependencies(changes, 1), "a ^1.0.0 → ^2.0.0 (package.json) and 2 more");
  assert.deepEqual(await dependencyChanges(dir, from, from), []);
  assert.deepEqual(await dependencyChanges(dir, null, "HEAD"), []);
});

test("deps: pyproject.toml (PEP 621, PEP 735, Poetry), Pipfile, Gemfile and gemspec", () => {
  const py = [
    "[build-system]", "requires = [\"setuptools>=61\"]", "",
    "[project]", "name = \"x\"", "authors = [", "  { name=\"A\", email=\"a@example.invalid\" },", "]",
    "dependencies = [\"packaging>=24.0\",", "  \"Requests[socks] >= 2.31 ; python_version > '3.8'\",  # http", "]",
    "classifiers = [\"Programming Language :: Python\"]", "",
    "[project.optional-dependencies]", "dev = [\"pytest\", 'ruff==0.5']", "",
    "[dependency-groups]", "test = [\"coverage>=7\", {include-group = \"dev\"}]", "",
    "[tool.poetry.dependencies]", "python = \"^3.10\"", "flask = \"^3.0\"", "local = { path = \"../x\" }", "",
    "[tool.poetry.group.dev.dependencies]", "Black = { version = \"24.1\" }", "",
    "[tool.ruff]", "line-length = 100"
  ].join("\n");
  assert.deepEqual([...pyprojectToml(py)], [["packaging", ">=24.0"], ["requests", ">= 2.31"], ["pytest", "any version"], ["ruff", "==0.5"], ["coverage", ">=7"], ["flask", "^3.0"], ["local", "a local path"], ["black", "24.1"]]);
  assert.deepEqual([...pipfile("[[source]]\nurl = \"x\"\n\n[packages]\nrequests = \"*\"\nflask = {version = \">=3.0\"}\n\n[dev-packages]\npytest = \"==8.0\"\n\n[requires]\npython_version = \"3.12\"\n")], [["requests", "any version"], ["flask", ">=3.0"], ["pytest", "==8.0"]]);
  assert.deepEqual([...gemfile("source \"https://rubygems.org\"\ngem \"rails\", \"~> 7.1\"\ngem 'puma', \">= 5.0\", \"< 7\"\ngem \"debug\" # dev\n# gem \"old\"\n  spec.add_development_dependency \"thor\", \"~> 1.2\"\n")], [["rails", "~> 7.1"], ["puma", ">= 5.0, < 7"], ["debug", "any version"], ["thor", "~> 1.2"]]);
  assert.ok(isManifest("pyproject.toml") && isManifest("sub/Pipfile") && isManifest("Gemfile") && isManifest("x.gemspec") && !isManifest("Pipfile.lock") && !isManifest("Gemfile.lock"));
});

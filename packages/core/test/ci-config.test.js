import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { CI_FILE, CI_LOOSENS, CI_CHECK, ciChanges, describeCiChanges } from "../src/ci-config.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

test("CI_FILE, CI_LOOSENS and CI_CHECK know the usual CI files and the lines that matter", () => {
  for (const f of [".github/workflows/ci.yml", ".github/workflows/test.yaml", ".gitlab-ci.yml", ".circleci/config.yml", ".travis.yml", "azure-pipelines.yml", "Jenkinsfile", ".buildkite/pipeline.yml"]) assert.ok(CI_FILE.test(f), f);
  for (const f of [".github/dependabot.yml", "docs/ci.yml", "src/workflows/a.yml", ".github/workflows/README.md"]) assert.ok(!CI_FILE.test(f), f);
  for (const l of ["    continue-on-error: true", "      - run: npm test || true", "    if: false", "  allow_failure: true", "  allow_failures:", "run: npx jest --passWithNoTests", "run: flake8 --exit-zero", 'script: "make || true"']) assert.ok(CI_LOOSENS.test(l), l);
  for (const l of ["    continue-on-error: false", "      - run: npm test", "    if: github.event_name == 'push'", "  name: allow failure reporting"]) assert.ok(!CI_LOOSENS.test(l), l);
  for (const l of ["      - run: npm test", "      - run: npm run lint", "      - run: go vet ./...", "    - pytest -q", "  script: make check", "      - run: python -m unittest discover"]) assert.ok(CI_CHECK.test(l), l);
  for (const l of ["      - run: npm ci", "      - uses: actions/checkout@v4", "      - run: go build ./..."]) assert.ok(!CI_CHECK.test(l), l);
});

test("ciChanges names each CI file the work changed, with lines that let failures through or stop a check", async () => {
  const d = mkdtempSync(join(tmpdir(), "ci-"));
  git(d, "init", "-q", "-b", "main"); git(d, "config", "user.name", "T"); git(d, "config", "user.email", "t@example.invalid");
  mkdirSync(join(d, ".github", "workflows"), { recursive: true });
  writeFileSync(join(d, ".github/workflows/ci.yml"), "jobs:\n  test:\n    steps:\n      - run: npm ci\n      - run: npm run lint\n      - run: npm test\n");
  writeFileSync(join(d, ".github/workflows/release.yml"), "jobs:\n  release:\n    steps:\n      - run: npm publish\n");
  writeFileSync(join(d, ".travis.yml"), "language: node_js\n");
  writeFileSync(join(d, "lib.js"), "1\n");
  git(d, "add", "-A"); git(d, "commit", "-q", "-m", "init");
  const base = git(d, "rev-parse", "HEAD");
  writeFileSync(join(d, "lib.js"), "2\n");
  assert.deepEqual(await ciChanges(d, base, "HEAD"), [], "no CI file changed in the working tree is reported until committed");
  writeFileSync(join(d, ".github/workflows/ci.yml"), "jobs:\n  test:\n    continue-on-error: true\n    steps:\n      - run: npm ci\n      - run: npm test || true\n");
  writeFileSync(join(d, ".github/workflows/release.yml"), "jobs:\n  release:\n    steps:\n      - run: npm publish --tag next\n");
  rmSync(join(d, ".travis.yml"));
  git(d, "add", "-A"); git(d, "commit", "-q", "-m", "work");
  const found = await ciChanges(d, base, "HEAD");
  assert.deepEqual(found, [
    { file: ".github/workflows/ci.yml", status: "M", notes: ["adds `continue-on-error: true`", "removes `- run: npm run lint`", "adds `- run: npm test || true`"] },
    { file: ".github/workflows/release.yml", status: "M", notes: [] },
    { file: ".travis.yml", status: "D", notes: ["deletes it"] }
  ]);
  assert.equal(describeCiChanges(found), ".github/workflows/ci.yml (adds `continue-on-error: true`, removes `- run: npm run lint`, adds `- run: npm test || true`), .github/workflows/release.yml, .travis.yml (deletes it)");
});

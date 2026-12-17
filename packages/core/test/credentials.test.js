import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { credentialsIn, environmentSecrets, addedCredentials, describeCredentials } from "../src/credentials.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
// Built at run time, so no token-shaped string sits in the repository itself.
const GH = ["gh", "p_"].join("") + "Zq7".repeat(12);
const AWS = ["AK", "IA"].join("") + "Q4NR7TZB2KD5WM3H";
const ANT = ["sk", "-ant-api03-"].join("") + "Rt5vW9yB2nC8mQ4kL7pD1sF6gH3jK0aZ";
const KEY = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");

test("credentialsIn knows token formats and skips placeholders", () => {
  assert.deepEqual(credentialsIn(`const token = "${GH}";`), ["a GitHub token"]);
  assert.deepEqual(credentialsIn(`aws_access_key_id = ${AWS}`), ["an AWS access key"]);
  assert.deepEqual(credentialsIn(`ANTHROPIC_API_KEY=${ANT}`), ["an Anthropic or OpenAI API key"]);
  for (const l of [["AK", "IA"].join("") + "IOSFODNN7EXAMPLE", `token: ${["gh", "p_"].join("")}${"x".repeat(36)}`, "const key = process.env.GITHUB_TOKEN;", "sk-short", "a task about ghp_ prefixes"])
    assert.deepEqual(credentialsIn(l), [], l);
  assert.deepEqual(credentialsIn("url = 'https://api.test/?k=Hk29fLq0zPw8Ty'", ["Hk29fLq0zPw8Ty"]), ["the value of a secret in cli-baton's environment"]);
});

test("environmentSecrets takes long secret values and leaves paths and short ones out", () => {
  assert.deepEqual(environmentSecrets({ SERVICE_TOKEN: "Hk29fLq0zPw8Ty", SSH_AUTH_SOCK: "/tmp/ssh-abc/agent.12345", DEBUG_AUTH: "true", PATH: "/usr/bin:/bin", API_KEY: "short123" }), ["Hk29fLq0zPw8Ty"]);
});

test("addedCredentials reads added lines, and with log every commit, never printing the value", async () => {
  const d = mkdtempSync(join(tmpdir(), "cred-"));
  git(d, "init", "-q", "-b", "main"); git(d, "config", "user.name", "T"); git(d, "config", "user.email", "t@example.invalid");
  writeFileSync(join(d, "old.js"), `const t = "${GH}";\n`);
  git(d, "add", "-A"); git(d, "commit", "-q", "-m", "init");
  const base = git(d, "rev-parse", "HEAD");
  writeFileSync(join(d, "config.js"), `module.exports = {\n  token: "${GH}"\n};\n`);
  writeFileSync(join(d, "test-key.pem"), `${KEY}\nMIIBOgIBAAJBAK\n`);
  git(d, "add", "-A"); git(d, "commit", "-q", "-m", "work");
  const now = await addedCredentials(d, base, "HEAD", { env: {} });
  assert.deepEqual(now.refuse, [{ file: "config.js", line: 2, kind: "a GitHub token" }], "the token already on main isn't counted");
  assert.deepEqual(now.review, [{ file: "test-key.pem", line: 1, kind: "a private key" }]);
  writeFileSync(join(d, "config.js"), "module.exports = { token: process.env.TOKEN };\n");
  git(d, "add", "-A"); git(d, "commit", "-q", "-m", "take it out");
  assert.deepEqual((await addedCredentials(d, base, "HEAD", { env: {} })).refuse, []);
  assert.deepEqual((await addedCredentials(d, base, "HEAD", { env: {}, log: true })).refuse, [{ file: "config.js", line: 2, kind: "a GitHub token" }]);
  const text = describeCredentials(now.refuse);
  assert.equal(text, "config.js:2 (a GitHub token)");
  assert.ok(!text.includes(GH));
});

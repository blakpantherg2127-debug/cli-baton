// Environment variables the work starts reading in library code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { addedEnvReads, describeEnvReads, envNames } from "../src/env-vars.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("env names: JavaScript, Python, Go, Rust, Ruby and Deno reads, and destructuring", () => {
  assert.deepEqual(envNames("const u = process.env.API_URL ?? process.env['API_KEY'];"), ["API_URL", "API_KEY"]);
  assert.deepEqual(envNames("const { DB_HOST, DB_PORT: port = 5432, lower } = process.env;"), ["DB_HOST", "DB_PORT"]);
  assert.deepEqual(envNames("x = os.environ['A_B'] or os.environ.get(\"C_D\") or os.getenv('E_F')"), ["A_B", "C_D", "E_F"]);
  assert.deepEqual(envNames("v := os.Getenv(\"G_H\"); w, ok := os.LookupEnv(\"I_J\")"), ["G_H", "I_J"]);
  assert.deepEqual(envNames("let k = std::env::var(\"K_L\").unwrap(); ENV.fetch('M_N'); ENV[\"O_P\"]"), ["K_L", "M_N", "O_P"]);
  assert.deepEqual(envNames("Deno.env.get('Q_R'); import.meta.env.VITE_S"), ["Q_R"]);
  assert.deepEqual(envNames("process.env[name]; const env = process.env;"), []);
});

test("new env reads: library code only, names the project didn't mention, one per name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "env-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
  for (const d of ["src", "test", "scripts", "node_modules/x"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "src", "a.js"), "export const a = 1;\n");
  writeFileSync(join(dir, "README.md"), "Set KNOWN_URL to point at the server.\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "one");
  const from = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "src", "a.js"), "export const a = 1;\nconst url = process.env.KNOWN_URL;\nconst t = process.env.NEW_TOKEN;\n// process.env.IN_A_COMMENT\nconst h = process.env.HOME;\nconst again = process.env.NEW_TOKEN;\n");
  writeFileSync(join(dir, "src", "b.py"), "import os\nREGION = os.environ.get('NEW_REGION', 'eu')\n");
  writeFileSync(join(dir, "test", "a.test.js"), "process.env.TEST_ONLY;\n");
  writeFileSync(join(dir, "scripts", "x.js"), "process.env.SCRIPT_ONLY;\n");
  writeFileSync(join(dir, "node_modules", "x", "i.js"), "process.env.VENDORED;\n");
  git(dir, "add", "-A", "-f"); git(dir, "commit", "-q", "-m", "two");
  const got = await addedEnvReads(dir, from, "HEAD");
  assert.deepEqual(got.map((g) => `${g.name} ${g.file}:${g.line}`), ["NEW_TOKEN src/a.js:3", "NEW_REGION src/b.py:2"]);
  assert.equal(describeEnvReads(got), "NEW_TOKEN (src/a.js:3), NEW_REGION (src/b.py:2)");
  assert.match(describeEnvReads([...got, ...got, ...got], 4), /, and 2 more$/);
});

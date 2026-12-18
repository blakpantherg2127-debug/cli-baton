import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectChecks, describeProjectFailure, notInstalled, CHECK_CONFIG, LOOSENS, runProjectCheck } from "../src/project-checks.js";
import { execFileSync, spawnSync } from "node:child_process";

const hasGo = spawnSync("go", ["version"]).status === 0;

function dir(files) {
  const d = mkdtempSync(join(tmpdir(), "pc-"));
  for (const [f, body] of Object.entries(files)) writeFileSync(join(d, f), typeof body === "string" ? body : JSON.stringify(body));
  return d;
}
const pkg = (scripts) => ({ "package.json": { name: "p", scripts } });

test("projectChecks finds type checks and linters in package.json scripts, a Makefile and go.mod", () => {
  assert.deepEqual(projectChecks(dir(pkg({ test: "mocha", typescript: "tsc -p test/type", lint: "eslint ." })), "npx mocha"), ["npm run -s typescript", "npm run -s lint"]);
  assert.deepEqual(projectChecks(dir({ Makefile: "test:\n\tnode t\nlint: $(SRC)\n\teslint $^\n" }), "make test"), ["make lint"]);
  assert.deepEqual(projectChecks(dir({ "go.mod": "module x\n" }), "go test ./..."), ["go vet ./...", "gofmt -l ."]);
  assert.deepEqual(projectChecks(dir({ "go.mod": "module x\n", Makefile: "vet:\n\tgo vet ./...\n" }), "go test ./..."), ["make vet", "gofmt -l ."]);
  assert.deepEqual(projectChecks(dir({ "pyproject.toml": "[project]\nname='x'\n" }), "pytest"), [], "nothing is guessed for Python");
});

test("projectChecks leaves out what the test command already runs, watchers and an empty script", () => {
  const scripts = { test: "mocha && npm run typescript", typescript: "tsc -p t", lint: "eslint .", posttest: "npm run -s lint" };
  assert.deepEqual(projectChecks(dir(pkg(scripts)), "npm test"), []);
  assert.deepEqual(projectChecks(dir(pkg(scripts)), "npx mocha"), ["npm run -s typescript", "npm run -s lint"]);
  assert.deepEqual(projectChecks(dir(pkg({ test: "run-s lint unit", lint: "eslint .", unit: "mocha" })), "npm t"), []);
  assert.deepEqual(projectChecks(dir(pkg({ test: "eslint . && mocha", lint: "eslint ." })), "pnpm test"), [], "the same command written out");
  assert.deepEqual(projectChecks(dir(pkg({ typecheck: "tsc --watch", lint: "" })), "npm test"), []);
  assert.deepEqual(projectChecks(dir({ Makefile: "lint:\n\teslint .\n" }), "make lint test"), []);
  assert.deepEqual(projectChecks(dir({ "go.mod": "module x\n" }), "go vet ./... && gofmt -l . && go test ./..."), []);
  assert.deepEqual(projectChecks(dir({ ...pkg({ typecheck: "tsc", lint: "eslint ." }), Makefile: "typecheck:\n\ttsc\n" }), "npm test"), ["npm run -s typecheck", "npm run -s lint"]);
});

test("projectChecks takes one type check, so a Makefile's doesn't repeat the package.json script", () => {
  const d = dir({ ...pkg({ "type-check": "tsc --noEmit" }), Makefile: "typecheck:\n\ttsc\nlint:\n\teslint .\n" });
  assert.deepEqual(projectChecks(d, "npm test"), ["npm run -s type-check", "make lint"]);
});

test("describeProjectFailure tells the agent it isn't a test, with the end of the output", () => {
  const s = describeProjectFailure("npm run -s lint", { exitCode: 1, output: "a\nb\nlib.js:3 'x' is unused" });
  assert.match(s, /^`npm run -s lint` passed before any change and fails now \(exit 1\)/);
  assert.match(s, /It isn't a test/);
  assert.match(s, /lib\.js:3 'x' is unused$/);
});

test("projectChecks takes the Python linters and type checker a project configures", () => {
  assert.deepEqual(projectChecks(dir({ "pyproject.toml": "[project]\nname='x'\n[tool.ruff]\nline-length = 88\n[tool.ruff.lint]\nselect = ['E']\n" }), "pytest"), ["ruff check"]);
  assert.deepEqual(projectChecks(dir({ "ruff.toml": "line-length = 88\n", ".flake8": "[flake8]\n" }), "pytest"), ["ruff check", "flake8"]);
  assert.deepEqual(projectChecks(dir({ "setup.cfg": "[metadata]\nname=x\n[flake8]\nmax-line-length=100\n[mypy]\nfiles = src\n" }), "pytest"), ["flake8", "mypy"]);
  assert.deepEqual(projectChecks(dir({ "pyproject.toml": "[tool.mypy]\nstrict = true\n" }), "pytest"), [], "mypy with no files named would check nothing");
  assert.deepEqual(projectChecks(dir({ "pyproject.toml": "[tool.mypy]\nfiles = ['src']\n[tool.ruff]\n" }), "ruff check && mypy && pytest"), [], "the test command runs both");
  assert.deepEqual(projectChecks(dir({ "pyproject.toml": "[tool.ruff]\n", Makefile: "lint:\n\truff check\n" }), "pytest"), ["make lint"], "the Makefile's lint stands for the linter");
});

test("notInstalled tells a missing tool from a failing check", () => {
  assert.ok(notInstalled({ exitCode: 127, output: "" }));
  assert.ok(notInstalled({ exitCode: 1, output: "sh: 1: ruff: command not found" }));
  assert.ok(notInstalled({ exitCode: 1, output: "'ruff' is not recognized as an internal or external command," }));
  assert.ok(!notInstalled({ exitCode: 1, output: "Found 2 errors." }));
});

test("a build that is only the TypeScript compiler counts as the type check, where there is no other", () => {
  assert.deepEqual(projectChecks(dir(pkg({ build: "tsc", test: "vitest run" })), "npx vitest run"), ["npm run -s build"]);
  assert.deepEqual(projectChecks(dir(pkg({ build: "tsc -p tsconfig.build.json" })), "npm test"), ["npm run -s build"]);
  assert.deepEqual(projectChecks(dir(pkg({ build: "tsc && vite build" })), "npm test"), [], "a build that does more is left alone");
  assert.deepEqual(projectChecks(dir(pkg({ build: "tsc", typecheck: "tsc --noEmit" })), "npm test"), ["npm run -s typecheck"]);
  assert.deepEqual(projectChecks(dir(pkg({ build: "tsc", test: "npm run build && node --test" })), "npm test"), []);
});

test("CHECK_CONFIG knows the checks' configuration files, and LOOSENS the lines that turn a check off", () => {
  for (const f of [".eslintrc.json", ".eslintrc", "eslint.config.mjs", "test/type/tsconfig.json", "tsconfig.build.json", "pyproject.toml", "setup.cfg", ".flake8", "ruff.toml", ".golangci.yml", "package.json", "sub/package.json", "Makefile", "biome.json"])
    assert.ok(CHECK_CONFIG.test(f), f);
  for (const f of ["src/eslint.js", "tsconfig.md", "package-lock.json", "config.json"]) assert.ok(!CHECK_CONFIG.test(f), f);
  for (const l of ['    "no-undef": "off",', '      "no-unused-vars": 0', '    "skipLibCheck": true,', '    "strict": false,', 'extend-ignore = E501', 'ignore = ["F401"]', '  "ignorePatterns": ["lib/utils.js"],', 'ignore_errors = True', '    "no-console": "warn"', "exclude = ['pylib/gyp']"])
    assert.ok(LOOSENS.test(l), l);
  for (const l of ['    "left-pad": "^1.3.0",', '    "lib": ["es2022"],', 'line-length = 100', '    "test": "mocha"', '"no-var": "error"'])
    assert.ok(!LOOSENS.test(l), l);
});

test("projectChecks takes a format check: one script, a Makefile target, gofmt in a Go module, black or ruff format", () => {
  assert.deepEqual(projectChecks(dir(pkg({ format: "prettier --write .", "format:check": "prettier --check .", "prettier:check": "prettier -c ." })), "npm test"), ["npm run -s format:check"]);
  assert.deepEqual(projectChecks(dir(pkg({ "lint:format": "prettier --write ." })), "npm test"), [], "a script that rewrites files isn't a check");
  assert.deepEqual(projectChecks(dir({ Makefile: "fmt-check:\n\tgofmt -l .\n", "go.mod": "module x\n" }), "go test ./..."), ["make fmt-check", "go vet ./..."]);
  assert.deepEqual(projectChecks(dir({ "go.mod": "module x\n" }), "test -z \"$(gofmt -l .)\" && go test ./..."), ["go vet ./..."]);
  assert.deepEqual(projectChecks(dir({ "pyproject.toml": "[tool.black]\nline-length = 100\n" }), "pytest"), ["black --check ."]);
  assert.deepEqual(projectChecks(dir({ "pyproject.toml": "[tool.ruff]\n[tool.ruff.format]\nquote-style = 'single'\n" }), "pytest"), ["ruff check", "ruff format --check"]);
});

test("gofmt -l fails the check when it lists a file", { skip: !hasGo }, async () => {
  const d = dir({ "go.mod": "module x\n\ngo 1.21\n", "a.go": "package x\n\nfunc A() int { return 1 }\n" });
  execFileSync("git", ["init", "-q"], { cwd: d });
  assert.equal((await runProjectCheck("gofmt -l .", d)).exitCode, 0);
  writeFileSync(join(d, "a.go"), "package x\n\nfunc A() int {return 1}\n");
  const r = await runProjectCheck("gofmt -l .", d);
  assert.equal(r.exitCode, 1);
  assert.match(r.summary, /1 file isn't formatted: a\.go/);
});

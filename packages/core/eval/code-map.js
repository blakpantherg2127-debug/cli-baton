// Code map measurement (D-164): a git repo holding every file the eval's tasks name, each with a few
// top-level symbols in its language, so the handoff's code map has something real to list. Offline.
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";

const STUBS = {
  js: (n) => `export function load${n}() {}\n\nexport class ${n}Runner {\n  run() {}\n}\n\nexport const ${n.toUpperCase()}_LIMIT = 3;\n`,
  ts: (n) => `export interface ${n}Options {\n  limit: number;\n}\n\nexport function parse${n}(input: string) {\n  return input;\n}\n\nexport class ${n}Service {}\n`,
  py: (n) => `import os\n\n\nclass ${n}Job:\n    def run(self):\n        pass\n\n\ndef main():\n    ${n}Job().run()\n`,
  go: (n) => `package main\n\ntype ${n}Config struct {\n\tLimit int\n}\n\nfunc New${n}() *${n}Config { return &${n}Config{} }\n\nfunc (c *${n}Config) Run() error { return nil }\n`,
  rb: () => `class Middleware\n  def call(env)\n  end\nend\n`,
  other: () => `# placeholder\n`
};

/** A git repo with every path in `files`, committed. */
export function codeMapRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), "cligw-codemap-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  git("init", "-q");
  git("config", "user.name", "eval");
  git("config", "user.email", "eval@example.invalid");
  files.forEach((f, i) => {
    const ext = f.split(".").at(-1).replace(/^mjs$/, "js");
    const name = `Thing${i}`;
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), (STUBS[ext] ?? STUBS.other)(name));
  });
  git("add", "-A");
  git("commit", "-q", "-m", "eval files");
  return dir;
}

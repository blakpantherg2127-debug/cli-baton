// A compact repo map in the handoff (D-164): the files the session touched or named, most-touched
// first, with their top-level symbols and line numbers at the current commit; at most 2% of the
// handoff budget; off outside git, when no file was touched, or with --no-code-map.
// Temporary folders only; never the real home folder or the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { symbolsOf, buildCodeMap, rankFiles, codeMapTokens } from "../src/code-map.js";
import { createGateway, defineAdapter, estimateTokens } from "../src/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "codemap-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), text); }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const JS = `import fs from "node:fs";\nconst SECRET = "do-not-copy-this-value";\n\nexport function exportCsv(rows) {\n  function inner() {}\n  return rows;\n}\n\nexport class Exporter {\n  run() {}\n}\n\nexport const STREAM_THRESHOLD = 100000;\nasync function helper() {}\n`;

test("symbolsOf: top-level functions, classes and exports in JS/TS, Python, Go and Rust, with line numbers", () => {
  assert.deepEqual(symbolsOf("src/export.js", JS), [{ name: "exportCsv", line: 4 }, { name: "Exporter", line: 9 }, { name: "STREAM_THRESHOLD", line: 13 }, { name: "helper", line: 14 }]);
  assert.deepEqual(symbolsOf("a.ts", "export interface Opts {\n  a: number;\n}\nexport type Id = string;\nexport default function main() {}\n"), [{ name: "Opts", line: 1 }, { name: "Id", line: 4 }, { name: "main", line: 5 }]);
  assert.deepEqual(symbolsOf("job.py", "import os\n\nclass Job:\n    def run(self):\n        pass\n\nasync def main():\n    pass\n"), [{ name: "Job", line: 3 }, { name: "main", line: 7 }]);
  assert.deepEqual(symbolsOf("x.go", "package x\n\ntype Config struct {\n}\n\nfunc New() *Config { return nil }\nfunc (c *Config) Run() error { return nil }\n"), [{ name: "Config", line: 3 }, { name: "New", line: 6 }, { name: "Run", line: 7 }]);
  assert.deepEqual(symbolsOf("lib.rs", "pub struct Queue;\nimpl Queue {\n    pub fn push(&self) {}\n}\npub(crate) async fn drain() {}\nenum State { A }\n"), [{ name: "Queue", line: 1 }, { name: "drain", line: 5 }, { name: "State", line: 6 }]);
  assert.deepEqual(symbolsOf("README.md", "# Title\nfunction notCode() {}\n"), [], "other languages get the file name only");
});

test("buildCodeMap: most-touched first, symbols from the current commit, never file contents", async () => {
  const dir = repo({ "src/export.js": JS, "src/routes/reports.py": "def report():\n    pass\n", "README.md": "# Widget\n", "docs/notes.txt": "x\n" });
  // A change after the commit is not what the map shows.
  writeFileSync(join(dir, "src/export.js"), `${JS}export function uncommitted() {}\n`);
  const files = rankFiles({ named: ["README.md", "reports.py", "src/export.js", "gone.js"], changed: ["src/export.js"], mentions: new Map([["README.md", 1], ["reports.py", 4]]) });
  assert.deepEqual(files, ["src/export.js", "reports.py", "README.md", "gone.js"]);
  const map = await buildCodeMap({ cwd: join(dir, "src"), files, maxTokens: 400 });
  assert.equal(map, [
    "### Code map (files this session touched or named, top-level symbols at the current commit)",
    "- src/export.js: exportCsv:4, Exporter:9, STREAM_THRESHOLD:13, helper:14",
    "- src/routes/reports.py: report:1",
    "- README.md"
  ].join("\n"));
  assert.doesNotMatch(map, /do-not-copy|uncommitted|gone\.js|rows/);
});

test("buildCodeMap stays within its budget, listing how many files it left out", async () => {
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`src/mod${i}.js`, `export function f${i}() {}\nexport function g${i}() {}\n`]));
  const dir = repo(many);
  const map = await buildCodeMap({ cwd: dir, files: Object.keys(many), maxTokens: 120 });
  assert.ok(estimateTokens(map) <= 120, `${estimateTokens(map)} tokens`);
  assert.match(map, /^- src\/mod0\.js: f0:1, g0:2$/m);
  assert.match(map, /- and \d+ more files$/);
  assert.equal(codeMapTokens(10000), 200, "2% of the budget");
  assert.equal(codeMapTokens(1_000_000), 800, "never more than 800 tokens");
});

test("off outside a git repo, with no files, or when nothing named is in the commit", async () => {
  assert.equal(await buildCodeMap({ cwd: mkdtempSync(join(tmpdir(), "nogit-")), files: ["a.js"], maxTokens: 400 }), null);
  const dir = repo({ "a.js": "export function a() {}\n" });
  assert.equal(await buildCodeMap({ cwd: dir, files: [], maxTokens: 400 }), null);
  assert.equal(await buildCodeMap({ cwd: dir, files: ["other.js"], maxTokens: 400 }), null);
  assert.equal(await buildCodeMap({ cwd: dir, files: ["a.js"], maxTokens: 10 }), null, "no room at all");
});

/** A gateway whose one backend records the prompt it gets. */
async function recorder(opts = {}) {
  const prompts = [];
  const rec = defineAdapter({ id: "rec", kind: "http", capabilities: () => ({ contextWindow: 200000, maxOutput: 2048, tokenFamily: "generic", cost: { billing: "free" } }), async invoke(req) { prompts.push(req.prompt); return { text: "ok", usage: { input: 1, output: 1 } }; } });
  const gw = await createGateway({ stateDir: false, sharedStateDir: false, detect: false, adapters: [rec], config: { targets: { rec: { adapter: "rec" } } }, env: {}, ...opts });
  return { gw, prompts };
}
function load(gw, id, turns) {
  gw.sessionStore.append(id, { type: "meta", id, createdAt: Date.now(), mode: "completion" }, ...turns.map(([role, text]) => ({ type: "turn", role, text, ...(role === "assistant" ? { target: "elsewhere" } : {}) })));
}

test("the handoff carries the code map within 2% of the budget; --no-code-map and non-git leave it out", async () => {
  const dir = repo({ "src/export.js": JS, "src/ExportButton.tsx": "export function ExportButton() {}\n" });
  const turns = [["user", "Add a progress bar to the export button in src/ExportButton.tsx."], ["assistant", "The stream lives in src/export.js; I changed src/export.js to send X-Total-Rows."], ["user", "Keep redraws under 250 ms."]];
  {
    const { gw, prompts } = await recorder();
    try {
      load(gw, "s1", turns);
      await gw.run("@rec", "Continue.", { sessionId: "s1", cwd: dir, budget: { inputTokens: 20000 }, checkpoint: false });
      const map = prompts[0].match(/### Code map[^\n]*\n(?:- [^\n]*\n?)+/)?.[0] ?? "";
      assert.match(map, /- src\/export\.js: exportCsv:4, Exporter:9, STREAM_THRESHOLD:13, helper:14\n- src\/ExportButton\.tsx: ExportButton:1/, prompts[0]);
      assert.ok(estimateTokens(map) <= 20000 * 0.02, "within 2% of the budget");
      const h = await gw.sessions.handoff("s1", { cwd: dir });
      assert.match(h.text, /### Code map/);
      // Outside a git repo there is no map.
      prompts.length = 0;
      await gw.run("@rec", "Continue.", { sessionId: "s1", cwd: mkdtempSync(join(tmpdir(), "nogit-")), budget: { inputTokens: 20000 }, checkpoint: false });
      assert.doesNotMatch(prompts[0], /### Code map/);
    } finally { await gw.close(); }
  }
  {
    const { gw, prompts } = await recorder({ codeMap: false });
    try {
      load(gw, "s2", turns);
      await gw.run("@rec", "Continue.", { sessionId: "s2", cwd: dir, budget: { inputTokens: 20000 }, checkpoint: false });
      assert.doesNotMatch(prompts[0], /### Code map/);
      assert.doesNotMatch((await gw.sessions.handoff("s2", { cwd: dir })).text, /### Code map/);
    } finally { await gw.close(); }
  }
  {
    const { gw, prompts } = await recorder();
    try {
      load(gw, "s3", [["user", "Explain how compaction works in general."], ["assistant", "It summarizes the earlier conversation."]]);
      await gw.run("@rec", "Continue.", { sessionId: "s3", cwd: dir, budget: { inputTokens: 20000 }, checkpoint: false });
      assert.doesNotMatch(prompts[0], /### Code map/, "a session that touched no files gets no map");
    } finally { await gw.close(); }
  }
});

test("cli: continue --show prints the code map, and --no-code-map leaves it out", () => {
  const dir = repo({ "src/export.js": JS });
  const home = mkdtempSync(join(tmpdir(), "codemap-home-"));
  const ts = "2026-12-18T10:00:00.000Z";
  // The child's working folder can come back as the folder's real path (macOS: /var is /private/var),
  // so the log goes under both spellings of the project folder.
  const log = [
    { type: "user", timestamp: ts, sessionId: "s-1", cwd: dir, message: { role: "user", content: "Make src/export.js stream rows." } },
    { type: "assistant", timestamp: ts, sessionId: "s-1", cwd: dir, message: { role: "assistant", content: [{ type: "text", text: "Changed src/export.js to use pipeline()." }] } }
  ].map((r) => JSON.stringify(r)).join("\n") + "\n";
  for (const d of new Set([dir, realpathSync(dir), realpathSync.native(dir)])) {
    const slug = d.replace(/[^a-zA-Z0-9]/g, "-");
    mkdirSync(join(home, ".claude", "projects", slug), { recursive: true });
    writeFileSync(join(home, ".claude", "projects", slug, "s.jsonl"), log);
  }
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), NODE_TEST_CONTEXT: "" };
  const on = spawnSync(process.execPath, [CLI, "continue", "--show", "--from", "claude"], { cwd: dir, encoding: "utf8", env });
  assert.match(on.stdout, /### Code map[^\n]*\n- src\/export\.js: exportCsv:4/, on.stdout + on.stderr);
  const off = spawnSync(process.execPath, [CLI, "continue", "--show", "--from", "claude", "--fresh", "--no-code-map"], { cwd: dir, encoding: "utf8", env });
  assert.equal(off.status, 0, off.stderr);
  assert.doesNotMatch(off.stdout, /### Code map/);
});

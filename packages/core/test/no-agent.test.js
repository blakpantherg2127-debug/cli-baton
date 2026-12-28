// D-281: the first commands of someone who has no coding agent yet, or hasn't signed in: what to do, at once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "no-agent-")), none = join(home, "no-such-agent"), root = join(home, "recipes");
mkdirSync(root); writeFileSync(join(root, "notes.md"), "# Recipes\n");
for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-qm", "start"]]) spawnSync("git", a, { cwd: root });
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_API_KEY$|^OPENAI_|^ANTHROPIC_|^OLLAMA/.test(k))), HOME: home, USERPROFILE: home, APPDATA: join(home, "a"), LOCALAPPDATA: join(home, "l"), XDG_CONFIG_HOME: join(home, "c"), XDG_STATE_HOME: join(home, "s"), CLI_BATON_STATE_DIR: join(home, "shared"), CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
  CLAUDE_BIN: none, CODEX_BIN: none, GEMINI_CLI_BIN: none, AGY_BIN: none, OPENCODE_BIN: none, PI_BIN: none, OLLAMA_HOST: "http://127.0.0.1:9", CLI_BATON_NO_APP_COPIES: "1", CLI_BATON_NO_TIP: "1", CLIBATON_NO_SERVICE_START: "1" };
const cli = (...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd: root, env, encoding: "utf8", timeout: 60000 }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
const NEXT = /No coding agent found\. Install one and sign in to it[\s\S]*Claude Code: npm i -g @anthropic-ai\/claude-code/;

test("no agent: relay says so before it starts anything", () => {
  const r = cli("relay", "add a shopping list");
  assert.equal(r.code, 1);
  assert.match(r.out, NEXT);
  assert.doesNotMatch(r.out, /Relay started|What was asked/);
  assert.deepEqual(readdirSync(root).filter((f) => f !== ".git"), ["notes.md"]);
  assert.match(cli("report").out, /0 relay\(s\) started/, "nothing started, so nothing is stuck or needs you");
});

test("no agent: status and models say what to do instead of nothing", () => {
  for (const c of ["status", "models"]) { const r = cli(c); assert.equal(r.code, 0); assert.match(r.out, NEXT, c); }
});

test("no agent: setup and doctor name the main four, the rest in one line", () => {
  for (const c of [["setup", "--no-watch", "--no-skill"], ["doctor"]]) {
    const { out } = cli(...c);
    for (const a of ["claude", "codex", "agy", "gemini-cli"]) assert.match(out, new RegExp(`^· ${a} +not installed`, "m"));
    assert.match(out, /^· also looked for: .*deepseek/m);
    assert.doesNotMatch(out, /^· (deepseek|openai-compatible|ollama) /m);
  }
});

test("relay without a goal shows one to copy", () => {
  const r = cli("relay");
  assert.equal(r.code, 1);
  assert.match(r.out, /cli-baton relay "add a search box to the page"/);
  assert.doesNotMatch(r.out, /the message names the field/);
});

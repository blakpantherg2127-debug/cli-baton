// A new user's agents that are installed but were never signed in: `doctor` and `status` used to show
// them with ✓ and "ready" (found by a new user on a clean machine). They now ask each CLI's own sign-in
// status (`claude auth status`, `codex login status`: local, no model call) and say so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FAKE_CLI_PATH } from "../src/testing/index.js";
import { signInStatus } from "../src/probe.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const run = (env, ...args) => { const home = mkdtempSync(join(tmpdir(), "sign-in-")); const r = spawnSync(process.execPath, [CLI, ...args], { cwd: home, encoding: "utf8", timeout: 120000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_NO_TIP: "1", CLAUDE_BIN: FAKE_CLI_PATH, CODEX_JS: FAKE_CLI_PATH, ...env } }); return `${r.stdout}${r.stderr}`; };

test("an agent that was never signed in isn't shown as ready by status or doctor", () => {
  const out = run({ FAKE_CLI_SIGNED_OUT: "1" }, "status");
  assert.match(out, /✗ claude-opus +opus +not signed in/, out);
  assert.match(out, /✗ codex +\(default\) +not signed in/, out);
  assert.doesNotMatch(out, /✓ claude-opus/);
  const doc = run({ FAKE_CLI_SIGNED_OUT: "1" }, "doctor");
  assert.match(doc, /! claude +installed, but not signed in: run `claude auth login`/, doc);
  assert.match(doc, /! codex +installed, but not signed in: run `codex login`/, doc);
});

test("after a try, a signed-out agent still reads as not signed in: no time it becomes ready (found following the README)", () => {
  // On a clean machine, a first relay with Claude Code signed out; then status said "not signed in until 5:52 AM"
  // and "none ready; next at 5:52 AM", as if it were a limit that ends.
  const home = mkdtempSync(join(tmpdir(), "sign-in-tried-")), proj = join(home, "shop");
  mkdirSync(proj);
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_NO_TIP: "1", CLAUDE_BIN: FAKE_CLI_PATH, CODEX_JS: FAKE_CLI_PATH, FAKE_CLI_SIGNED_OUT: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  const sh = (cmd, ...a) => spawnSync(cmd, a, { cwd: proj, encoding: "utf8", timeout: 120000, env });
  sh("git", "init", "-q"); writeFileSync(join(proj, "index.html"), "<h1>Shop</h1>\n"); sh("git", "add", "-A"); sh("git", "commit", "-qm", "start");
  sh(process.execPath, CLI, "relay", "Add our opening hours to the page", "--on", "claude-opus");
  const r = sh(process.execPath, CLI, "status"), out = `${r.stdout}${r.stderr}`;
  assert.match(out, /✗ claude-opus +opus +not signed in\n/, out);
  assert.doesNotMatch(out, /not signed in until|AUTH_REQUIRED/, out);
  assert.doesNotMatch(out, /next at/, out);
  assert.match(out, /best +none ready: sign in to an agent first \(cli-baton doctor says how\)/, out);
});

test("signed in, they are ready as before", () => {
  const out = run({}, "status");
  assert.match(out, /✓ claude-opus +opus +ready/, out);
  assert.match(out, /✓ codex +\(default\) +ready/, out);
  assert.match(run({}, "doctor"), /✓ claude +claude-opus, claude-sonnet, claude-haiku/);
});

test("what each CLI says about its sign-in, and an older one that can't say", async () => {
  const env = (e = {}) => ({ PATH: process.env.PATH, ...e });
  assert.equal((await signInStatus("claude", FAKE_CLI_PATH, env({ FAKE_CLI_KIND: "claude" }))).signedIn, true);
  assert.equal((await signInStatus("claude", FAKE_CLI_PATH, env({ FAKE_CLI_KIND: "claude", FAKE_CLI_SIGNED_OUT: "1" }))).signedIn, false);
  assert.equal((await signInStatus("codex", FAKE_CLI_PATH, env({ FAKE_CLI_KIND: "codex", FAKE_CLI_SIGNED_OUT: "1" }))).signedIn, false);
  assert.equal((await signInStatus("claude", FAKE_CLI_PATH, env({ FAKE_CLI_KIND: "claude", FAKE_CLI_LEGACY: "1" }))).signedIn, null, "no auth command: unknown, not signed out");
  assert.equal((await signInStatus("codex", FAKE_CLI_PATH, env({ FAKE_CLI_KIND: "codex", FAKE_CLI_SIGNED_OUT: "1", CODEX_API_KEY: "k" }))).signedIn, null, "a key in the environment signs codex exec in");
  assert.equal((await signInStatus("gemini-cli", FAKE_CLI_PATH, env())).signedIn, null);
});

test("doctor names the model behind each agent, and the others you used in OpenCode (D-254)", async () => {
  const data = mkdtempSync(join(tmpdir(), "oc-models-")); mkdirSync(join(data, "opencode"), { recursive: true });
  const { DatabaseSync } = await import("node:sqlite"), { openCodeDbPath } = await import("../src/opencode-db.js");
  const db = new DatabaseSync(openCodeDbPath({ XDG_DATA_HOME: data }));
  db.exec("CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT); CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT); INSERT INTO session VALUES ('s', 'mine')");
  for (const [i, providerID, modelID] of [[1, "opencode", "big-pickle"], [2, "deepseek", "deepseek-v4-pro"]]) db.prepare("INSERT INTO message VALUES (?,?,?,?)").run(`m${i}`, "s", i, JSON.stringify({ role: "assistant", providerID, modelID, finish: "stop" }));
  db.close();
  const out = run({ XDG_DATA_HOME: data, OPENCODE_BIN: FAKE_CLI_PATH }, "doctor");
  assert.match(out, /✓ opencode +opencode \(deepseek\/deepseek-v4-pro\)/, out);
  assert.match(out, /also used there: opencode\/big-pickle/, out);
  assert.match(out, /✓ codex +codex \(its default model\)/, out);
});

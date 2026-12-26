// D-262: people who only use the Claude and Codex desktop apps have both programs, inside the apps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { appCopy, isAppCopy, howToRun } from "../src/app-copies.js";
import { claudeBin } from "../src/adapters/claude.js";
import { codexBin } from "../src/adapters/codex.js";
import { signInStatus } from "../src/probe.js";

const isWin = process.platform === "win32";
const put = (f, age = 0) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, ""); const t = Date.now() / 1000 - age; utimesSync(f, t, t); return f; };
const person = () => { const home = mkdtempSync(join(tmpdir(), "app-only-")); return { home, env: { USERPROFILE: home, HOME: home, LOCALAPPDATA: join(home, "L"), APPDATA: join(home, "R"), PATH: "", Path: "" } }; };

test("Windows: the newest copy in each app, wherever the update put it", () => {
  const { home, env } = person(), o = { env, platform: "win32", home };
  assert.equal(appCopy("codex", o), null); assert.equal(appCopy("claude", o), null);
  put(join(env.LOCALAPPDATA, "OpenAI", "Codex", "bin", "codex.exe"), 1000);
  const codex = put(join(env.LOCALAPPDATA, "OpenAI", "Codex", "bin", "f71a", "codex.exe"), 10);
  put(join(env.LOCALAPPDATA, "OpenAI", "Codex", "bin", "0abc", "codex.exe"), 500);
  assert.equal(appCopy("codex", o), codex);
  put(join(env.APPDATA, "Claude", "claude-code", "2.1.9", "claude.exe"), 1000);
  const claude = put(join(env.APPDATA, "Claude", "claude-code", "2.1.10", "3a05", "claude.exe"), 10);
  assert.equal(appCopy("claude", o), claude);
  assert.equal(appCopy("gemini", o), null);
  assert.equal(appCopy("claude", { ...o, env: { ...env, CLI_BATON_NO_APP_COPIES: "1" } }), null);
});

test("Mac: the Codex app's own, and Claude's in Application Support; Linux has none", () => {
  const { home, env } = person(), o = { env, platform: "darwin", home };
  const codex = put(join(home, "Applications", "Codex.app", "Contents", "Resources", "codex"), -1000);
  const claude = put(join(home, "Library", "Application Support", "Claude", "claude-code", "2.1.10", "claude.app", "Contents", "MacOS", "claude"));
  assert.equal(appCopy("codex", o), codex);
  assert.equal(appCopy("claude", o), claude);
  assert.equal(appCopy("claude", { ...o, platform: "linux" }), null);
});

test("an installed command comes first; the app's copy is used when there is none, and an override wins", { skip: !isWin }, () => {
  const { env } = person(), dir = join(env.USERPROFILE, "bin");
  const e = { ...env }; delete e.CLI_BATON_NO_APP_COPIES;
  const claude = put(join(env.APPDATA, "Claude", "claude-code", "2.1.10", "x", "claude.exe")), codex = put(join(env.LOCALAPPDATA, "OpenAI", "Codex", "bin", "codex.exe"));
  assert.equal(claudeBin(e), claude); assert.equal(codexBin(e), codex);
  const own = put(join(dir, "codex.exe"));
  assert.equal(codexBin({ ...e, PATH: dir, Path: dir }).toLowerCase(), own.toLowerCase());
  assert.equal(codexBin({ ...e, CODEX_BIN: join(dir, "nothing.exe") }), null);
});

test("signing in: the whole path is given when typing the name wouldn't start it", async () => {
  const { env } = person();
  assert.equal(howToRun("/usr/bin/claude", "claude"), "claude");
  const bin = join(env.APPDATA, "Claude", "claude-code", "2.1.10", isWin ? "claude.exe" : "claude");
  assert.equal(isAppCopy(bin), true);
  assert.equal(howToRun(bin, "claude", "win32"), `& "${bin}"`);
  // A stand-in that says it isn't signed in: node itself, printing what `claude auth status` does.
  mkdirSync(dirname(bin), { recursive: true });
  if (isWin) return; // node.exe can't be told what to print by a file name there
  writeFileSync(bin, "#!/bin/sh\necho '{\"loggedIn\": false}'\nexit 1\n"); chmodSync(bin, 0o755);
  assert.deepEqual(await signInStatus("claude", bin, process.env), { signedIn: false, fix: `"${bin}" auth login` });
});

// D-205: one folder spelled two ways (a link, or a Windows 8.3 short name like C:\Users\RUNNER~1) is the
// same folder: `continue` finds the agent's sessions whichever spelling the agent or the user had.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { claudeSessions, codexSessions, claudeSlug, pathSpellings } from "../src/locate.js";

function setup() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "short-paths-")));
  const real = join(root, "a project with a long name");
  mkdirSync(real);
  const link = join(root, "link");
  symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
  const home = join(root, "home");
  return { root, real, link, env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex") } };
}

test("Claude Code sessions recorded under one spelling are found from the other (a link)", () => {
  const { real, link, env } = setup();
  const dir = join(env.CLAUDE_CONFIG_DIR, "projects", claudeSlug(real));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "s1.jsonl"), "{}\n");
  assert.deepEqual(claudeSessions(link, env).map((s) => s.id), ["s1"], "from the link");
  assert.deepEqual(claudeSessions(real, env).map((s) => s.id), ["s1"], "from the real path, once");
  assert.ok(pathSpellings(link).includes(real));

});

test("a Codex session whose cwd is the other spelling is the same folder", () => {
  const { real, link, env } = setup();
  const now = Date.parse("2026-12-22T10:00:00Z");
  const t = new Date(now);
  const dir = join(env.CODEX_HOME, "sessions", String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, "0"), String(t.getDate()).padStart(2, "0"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "rollout-1.jsonl"), JSON.stringify({ type: "session_meta", payload: { id: "c1", cwd: link } }) + "\n");
  assert.deepEqual(codexSessions(real, env, { now }).map((s) => s.id), ["c1"]);
});

test("Windows 8.3 short names: a session under the long name is found from the short one (found on CI)", (t) => {
  if (process.platform !== "win32") return t.skip("Windows only");
  const { real, env } = setup();
  let short = "";
  // Verbatim: Node's own quoting would wrap the quotes cmd needs in backslashes.
  try { short = execFileSync("cmd", ["/d", "/s", "/c", `"for %I in ("${real}") do @echo %~sI"`], { encoding: "utf8", windowsVerbatimArguments: true }).trim(); } catch { /* no cmd */ }
  if (!short || short.toLowerCase() === real.toLowerCase()) return t.skip("this drive has no 8.3 short names");
  const dir = join(env.CLAUDE_CONFIG_DIR, "projects", claudeSlug(real));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "s2.jsonl"), "{}\n");
  assert.deepEqual(claudeSessions(short, env).map((s) => s.id), ["s2"]);
});

test("on a Mac, a folder whose accents the log writes another way, or through /var, is the same folder (D-385)", () => {
  const { root, env } = setup();
  const composed = join(root, "Caf\u00e9"), decomposed = join(root, "Cafe\u0301");
  // Claude Code wrote the name with its accent composed; the folder is asked for with it decomposed, and the other way.
  const dir = join(env.CLAUDE_CONFIG_DIR, "projects", claudeSlug(composed));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "s1.jsonl"), "{}\n");
  assert.deepEqual(claudeSessions(decomposed, env, "darwin").map((s) => s.id), ["s1"]);
  assert.deepEqual(claudeSessions(decomposed, env, "linux").map((s) => s.id), [], "on Linux they are two folders");
  // /var is a link into /private on a Mac: a log written either way is found from the other.
  const viaVar = "/var/folders/xy/T/shop", real = "/private/var/folders/xy/T/shop";
  mkdirSync(join(env.CLAUDE_CONFIG_DIR, "projects", claudeSlug(viaVar)), { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, "projects", claudeSlug(viaVar), "s2.jsonl"), "{}\n");
  assert.deepEqual(claudeSessions(real, env, "darwin").map((s) => s.id), ["s2"]);
  assert.ok(pathSpellings("/private/tmp/x", "darwin").includes("/tmp/x") && pathSpellings("/tmp/x", "darwin").includes("/private/tmp/x"));
  assert.equal(pathSpellings("/private/tmp/x", "linux").length, 1, "on Linux, /private is a folder like any other");
});

test("on a Mac, a Codex session whose cwd differs in case or in how its accents are written is the same folder (D-385)", () => {
  const { root, env } = setup();
  const now = Date.parse("2026-12-22T10:00:00Z"), t = new Date(now);
  const dir = join(env.CODEX_HOME, "sessions", String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, "0"), String(t.getDate()).padStart(2, "0"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "rollout-1.jsonl"), JSON.stringify({ type: "session_meta", payload: { id: "c1", cwd: join(root, "SHOP Caf\u00e9") } }) + "\n");
  assert.deepEqual(codexSessions(join(root, "shop Cafe\u0301"), env, { now, platform: "darwin" }).map((s) => s.id), ["c1"]);
  assert.deepEqual(codexSessions(join(root, "shop Cafe\u0301"), env, { now, platform: "linux" }).map((s) => s.id), []);
});

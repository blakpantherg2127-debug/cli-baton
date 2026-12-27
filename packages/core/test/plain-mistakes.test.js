// A mistyped port, number or file name is the person's slip, not a crash (D-286): each of these ended in
// "cli-baton hit a bug it didn't expect", with a request to file an issue. Found by trying every command.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readCrashes } from "../src/crash.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const run = (args, extra = {}) => new Promise((done) => {
  const dir = mkdtempSync(join(tmpdir(), "slip-")), state = mkdtempSync(join(tmpdir(), "slip-state-"));
  writeFileSync(join(dir, "notes.txt"), "just some notes\n");
  const p = spawn(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, CLI_BATON_STATE_DIR: state, ...extra }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let out = ""; for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d));
  const t = setTimeout(() => p.kill(), 30000);
  p.on("close", (code) => { clearTimeout(t); done({ code, out, crashes: readCrashes(state) }); });
});
const slip = (r, words, code) => { assert.match(r.out, words); assert.equal(r.code, code, r.out); assert.doesNotMatch(r.out, /didn't expect/); assert.deepEqual(r.crashes, []); };

test("a port that isn't one", async () => {
  const all = await Promise.all([["dashboard", "--port", "abc"], ["serve", "--port", "70000"], ["quota", "--serve", "--port", "1.5"]].map(run));
  for (const [i, bad] of ["abc", "70000", "1.5"].entries()) slip(all[i], new RegExp(`--port takes a number from 0 to 65535, not "${bad.replace(".", "\\.")}"`), 2);
});

test("a port something else uses", async () => {
  const srv = createServer(); await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = String(srv.address().port);
  try {
    for (const r of await Promise.all([["serve", "--port", port], ["quota", "--serve", "--port", port]].map(run))) slip(r, new RegExp(`[Pp]ort ${port} .*already in use.*--port`, "s"), 1);
  } finally { srv.close(); }
});

test("a file that isn't there, and a folder instead of a file", async () => {
  const all = await Promise.all([["sessions", "import", "nofile.json"], ["sessions", "validate", "nofile.json"], ["relay", "--queue", "nofile.json"], ["sessions", "import", "."]].map(run));
  for (const r of all.slice(0, 3)) slip(r, /there is no file nofile\.json/, 1);
  slip(all[3], /\. is a folder, not a file/, 1);
});

test("a number that isn't one never means 'no limit'", async () => {
  const all = await Promise.all([["relay", "do x", "--max-turns", "abc"], ["relay", "do x", "--max-hours", "soon"], ["relay", "do x", "--max-turns", "-3"]].map(run));
  slip(all[0], /--max-turns takes a number, not "abc"/, 2);
  slip(all[1], /--max-hours takes a number, not "soon"/, 2);
  slip(all[2], /--max-turns takes a number, not "-3"/, 2);
});

test("a file that is no session", async () => {
  const all = await Promise.all([["sessions", "import", "notes.txt"], ["sessions", "validate", "notes.txt"]].map(run));
  for (const r of all) { assert.notEqual(r.code, 0); assert.doesNotMatch(r.out, /didn't expect/, r.out); }
});

test("nothing to show says so, and a wrong word isn't taken for a right one", async () => {
  const none = join(tmpdir(), "no-such-agent"), bare = { PATH: dirname(process.execPath), Path: dirname(process.execPath), CLAUDE_BIN: none, CODEX_BIN: none, AGY_BIN: none, GEMINI_CLI_BIN: none, OPENCODE_BIN: none, PI_BIN: none };
  const all = await Promise.all([run(["quota", "--cached"], bare), run(["sessions", "list"]), run(["cooldowns", "clear", "nobody"]), run(["hooks", "bogus"])]);
  slip(all[0], /No coding agent found/, 0);
  slip(all[1], /No sessions here yet/, 0);
  slip(all[2], /no agent called nobody/i, 1);
  slip(all[3], /unknown hooks command bogus/, 2);
});

// D-204: every error a new user can hit in the first hour says what happened and what to do. Each one
// is triggered through the real CLI on temp folders with the fake Claude Code, and the message and its
// fix line are checked. A static check fails when relay.js gains an INVALID_REQUEST error with no hint.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FAKE_CLI_PATH } from "../src/testing/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const posix = process.platform === "win32" && "a sealed PATH (node and git only) is set up with POSIX symlinks";

// Only the fake Claude Code may answer: a real codex, gemini, agy or opencode on the developer's PATH, or
// an API key in their environment, would otherwise be called (found on a Windows machine with the real
// CLIs: "every agent at its usage limit" ran real Codex and Gemini turns). A *_BIN that names no file
// reads as not installed.
const NOWHERE = join(tmpdir(), "cli-baton-no-such-agent");
const OTHER_AGENTS = { CODEX_BIN: NOWHERE, GEMINI_CLI_BIN: NOWHERE, AGY_BIN: NOWHERE, OPENCODE_BIN: NOWHERE, PI_BIN: NOWHERE };
const withoutKeys = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !/_API_KEY$|^ANTHROPIC_|^OPENAI_|^DEEPSEEK_|^GEMINI_API/.test(k)));
function envFor(extra = {}) {
  const home = tmp("errors-home-");
  return { ...withoutKeys(process.env), ...OTHER_AGENTS, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "s"), LOCALAPPDATA: join(home, "l"), CLI_BATON_STATE_DIR: join(home, "state"), CLAUDE_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: join(home, "fake"), CLI_BATON_NO_TIP: "1", ...extra };
}
function repo({ commit = true, files = { "package.json": JSON.stringify({ name: "p", scripts: { test: "node t.js" } }), "t.js": "process.exit(1)\n" } } = {}) {
  const dir = tmp("errors-repo-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
  if (commit) { git("add", "-A"); git("commit", "-qm", "init"); }
  return dir;
}
const baton = (cwd, env, ...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8", timeout: 90000 }); return { status: r.status, out: `${r.stdout}${r.stderr}` }; };
/** Runs until `until` shows in the output, then stops the process. */
function until(cwd, env, re, ...args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env });
    let out = "";
    const end = () => { clearTimeout(t); child.kill(); done(out); };
    const t = setTimeout(end, 60000);
    const on = (d) => { out += d; if (re.test(out)) end(); };
    child.stdout.on("data", on);
    child.stderr.on("data", on);
    child.on("close", end);
  });
}
/** A PATH holding only node and git. */
function sealedPath(root) {
  const bin = join(root, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  symlinkSync(spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim(), join(bin, "git"));
  return bin;
}

test("not a git repository: the three commands that make it one (D-295)", () => {
  const dir = tmp("errors-plain-");
  for (const more of [[], ["--pr"], ["--in-place"]]) {
    const r = baton(dir, envFor(), "relay", "do x", "--verify", "node t.js", ...more);
    assert.equal(r.status, 1);
    assert.match(r.out, /isn't a git project, and a relay needs one: .*\nhint: Make it one, once .*`git init`, then `git add -A`, then `git commit -m start`/);
  }
});

test("a repository git won't open isn't taken for a folder without git (D-260)", () => {
  const dir = tmp("errors-broken-");
  mkdirSync(join(dir, ".git"));
  const r = baton(dir, envFor(), "relay", "do x", "--verify", "node t.js");
  assert.equal(r.status, 1);
  assert.match(r.out, /git can't open the repository in .*\nhint: Run `git status` there/);
});

test("a repository with no commits yet", () => {
  const r = baton(repo({ commit: false }), envFor(), "relay", "do x", "--verify", "node t.js");
  assert.equal(r.status, 1);
  assert.match(r.out, /the repository has no commits yet, so a relay has nothing to branch from\nhint: Commit what's there first \(`git add -A` then `git commit -m start`\), then run the relay again\./);
});

test("no test command found: not an error, the work is checked against what you asked (D-296)", () => {
  const r = baton(repo({ files: { "a.txt": "hi\n" } }), envFor(), "relay", "do x");
  assert.doesNotMatch(r.out, /needs --verify/);
  assert.match(r.out, /no test command found, so the work is checked against what you asked/);
  assert.doesNotMatch(r.out, /exit 0/, "the stand-in is nobody's business: neither yours nor the agent's");
});

test("uncommitted changes in the way (in place)", () => {
  const dir = repo();
  writeFileSync(join(dir, "t.js"), "process.exit(0)\n");
  const r = baton(dir, envFor(), "relay", "do x", "--in-place", "--setup", "none");
  assert.equal(r.status, 1);
  assert.match(r.out, /the working tree has uncommitted changes\nhint: Commit or stash them first/);
});

test("no agent ready", { skip: posix }, () => {
  const dir = repo();
  const env = envFor({ PATH: sealedPath(tmp("errors-path-")) });
  delete env.CLAUDE_BIN;
  const r = baton(dir, env, "relay", "do x", "--setup", "none");
  assert.match(r.out, /nothing was started\. No coding agent found\. Install one and sign in to it[\s\S]*Claude Code: npm i -g/);
});

test("every agent at its usage limit", async () => {
  const dir = repo(), env = envFor();
  const sc = join(tmp("errors-sc-"), "s.json");
  writeFileSync(sc, JSON.stringify({ claude: { default: "quota" } }));
  const out = await until(dir, { ...env, FAKE_CLI_SCENARIO: sc }, /Waiting until .* then continuing\./, "relay", "do x", "--setup", "none");
  assert.match(out, /Every agent is at its usage limit\. Waiting until .* \(the earliest reset\), then continuing\./);
  assert.match(out, /Stop any time with Ctrl-C; `cli-baton relay --resume --id [\w-]+` carries on\./, "and how to stop and carry on later");
});

test("a --verify that never exits", () => {
  const dir = repo({ files: { "package.json": JSON.stringify({ name: "p" }), "hang.js": "setInterval(function () {}, 1000)\n" } });
  const r = baton(dir, envFor(), "relay", "do x", "--verify", "node hang.js", "--verify-timeout", "0.05", "--setup", "none");
  assert.equal(r.status, 1);
  assert.match(r.out, /`node hang\.js` did not finish within 3 seconds before any change.*\nhint: If the command watches for changes, give one that runs once and exits .* pass --verify-timeout <minutes>\./);
});

test("a pull request that can't be opened (no gh here)", { skip: posix }, () => {
  const dir = repo();
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("switch", "-q", "-c", "baton/relay-r1");
  writeFileSync(join(dir, "t.js"), "process.exit(0)\n");
  git("commit", "-qam", "work");
  git("switch", "-q", "main");
  mkdirSync(join(dir, ".clibaton", "relays"), { recursive: true });
  writeFileSync(join(dir, ".clibaton", "relays", "r1.json"), JSON.stringify({ version: 1, id: "r1", repo: dir, goal: "do x", branch: "baton/relay-r1", into: "main", base: git("rev-parse", "main").trim(), status: "done", turns: [{ n: 1, target: "claude-opus" }], startedAt: Date.now() - 60000, endedAt: Date.now() }));
  const r = baton(dir, envFor({ PATH: sealedPath(tmp("errors-path-")) }), "relay", "--open-pr", "--id", "r1");
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /No pull request: .+\nWhen that's fixed, run this again in .*: cli-baton relay --open-pr --id r1/);
});

test("a relay already running in this folder", async () => {
  const dir = repo();
  mkdirSync(join(dir, ".clibaton"), { recursive: true });
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
  try {
    writeFileSync(join(dir, ".clibaton", "relay.lock"), String(sleeper.pid));
    const r = baton(dir, envFor(), "relay", "do x", "--in-place", "--setup", "none", "--verify", "node t.js");
    assert.equal(r.status, 1);
    assert.match(r.out, new RegExp(`a relay in this folder is already running \\(pid ${sleeper.pid}\\)\\nhint: Wait for it to finish, or stop it with Ctrl-C in its terminal`));
  } finally { sleeper.kill(); }
});

test("an unknown option, and an unknown command", () => {
  const dir = repo();
  const r = baton(dir, envFor(), "relay", "do x", "--verfy", "node t.js");
  assert.equal(r.status, 2);
  assert.match(r.out, /^unknown option --verfy for relay \(did you mean --verify\?\)\n`cli-baton help relay` lists every option\. Nothing was started\./m);
  assert.equal(execFileSync("git", ["branch", "--list"], { cwd: dir, encoding: "utf8" }).trim(), "* main", "no relay started");
  const c = baton(dir, envFor(), "teleport");
  assert.equal(c.status, 2);
  assert.match(c.out, /^There is no command "teleport"\.\n`cli-baton help` shows the commands\. Nothing was started\./);
});

/** Each `new GatewayError(...)` call in `src`, as its full text, read with a small scanner that skips strings. */
function gatewayErrors(src) {
  const out = [];
  let at = 0;
  while ((at = src.indexOf("new GatewayError(", at)) >= 0) {
    let i = at + "new GatewayError(".length, depth = 1, quote = null;
    for (; i < src.length && depth; i++) {
      const c = src[i];
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; continue; }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    out.push(src.slice(at, i));
    at = i;
  }
  return out;
}

test("every INVALID_REQUEST error relay can throw carries a hint (or is a usage line)", () => {
  const src = readFileSync(new URL("../src/relay.js", import.meta.url), "utf8");
  const calls = gatewayErrors(src).filter((c) => /code: "INVALID_REQUEST"/.test(c));
  assert.ok(calls.length >= 10, `${calls.length} found`);
  const bare = calls.filter((c) => !/hint:/.test(c) && !/'usage: /.test(c));
  assert.deepEqual(bare, [], "add a hint: what the user should do next");
  // The scanner itself: a call without a hint is caught.
  assert.equal(gatewayErrors('x; throw new GatewayError(`a (b)`, { code: "INVALID_REQUEST" }); y').filter((c) => !/hint:/.test(c)).length, 1);
});

test("every option `help relay` names is one relay accepts", async () => {
  const { unknownOptions, optionsIn } = await import("../src/cli-args.js");
  const help = baton(tmp("errors-help-"), envFor(), "help", "relay").out;
  const named = [...new Set(help.match(/--[a-z][a-z0-9-]*/g))];
  assert.ok(named.length >= 15, `${named.length} options in the help`);
  assert.equal(unknownOptions(named, optionsIn(readFileSync(CLI, "utf8")), "relay"), null);
});

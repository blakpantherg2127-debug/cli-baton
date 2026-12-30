// A project that isn't in git yet, set up from the app (found reading the README as someone who only uses the
// desktop apps): a session stopped in such a folder could only be told to run `git init` in a terminal. The app
// now offers "Set it up": `git init` and a first commit, shown before it is pressed, with secrets and built or
// downloaded folders left out, and the person's own git settings left as they are.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { execFileSync } from "node:child_process";
import { gitSetupPlan, gitSetup } from "../src/git-setup.js";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const put = (dir, files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), body); } };
// No git identity anywhere: a fresh home and no system or global settings.
const bare = (home) => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, "no-gitconfig") };
  for (const k of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"]) delete env[k];
  return env;
};
const TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
// Made up, and put together here so that the repository's own secret scan doesn't take this file for a key.
const KEY_TEXT = ["-----BEGIN", "PRIVATE KEY-----\nabc\n-----END", "PRIVATE KEY-----\n"].join(" ");

function project() {
  const dir = tmp("git-setup-");
  put(dir, {
    "index.html": "<h1>Shop</h1>\n", "src/app.js": "console.log('hi');\n",
    ".env": "API_KEY=12345\n", "config.js": `export const token = "${TOKEN}";\n`, "server.pem": "x\n", "deploy-notes.txt": KEY_TEXT,
    "node_modules/left-pad/index.js": "module.exports = 1;\n", "dist/app.min.js": "x\n", "packages/web/node_modules/x/i.js": "1\n"
  });
  return dir;
}

test("before it is pressed: how many files and how large, and what is left out and why", async () => {
  const dir = project();
  const p = await gitSetupPlan(dir);
  assert.equal(p.refuse, null);
  assert.equal(p.git, true);
  assert.deepEqual(p.files, ["index.html", "src/app.js"]);
  assert.equal(p.bytes, "<h1>Shop</h1>\n".length + "console.log('hi');\n".length);
  const out = Object.fromEntries(p.leftOut.map((x) => [x.path, x.why]));
  assert.match(out[".env"], /secret/);
  assert.match(out["config.js"], /GitHub token/);
  assert.match(out["server.pem"], /secret/, "by its name");
  assert.match(out["deploy-notes.txt"], /private key/, "by what it holds");
  assert.match(out["node_modules/"], /downloaded/);
  assert.match(out["dist/"], /built/);
  assert.match(out["packages/web/node_modules/"], /downloaded/);
  // No .gitignore yet: one is proposed for what is left out.
  assert.ok(p.gitignore.includes("node_modules/") && p.gitignore.includes("dist/") && p.gitignore.includes(".env") && p.gitignore.includes("config.js"), p.gitignore.join(","));
});

test("a .gitignore that is there is used and never changed", async () => {
  const dir = project();
  put(dir, { ".gitignore": "*.log\n", "debug.log": "x\n" });
  const p = await gitSetupPlan(dir);
  assert.equal(p.gitignore, null, "nothing proposed: theirs stays as it is");
  assert.ok(p.files.includes(".gitignore") && !p.files.includes("debug.log"), p.files.join(","));
  assert.ok(p.leftOut.some((x) => x.path === ".env"), "a secret is still left out");
  const home = tmp("git-setup-home-");
  await gitSetup(dir, { env: bare(home) });
  assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), "*.log\n");
  // Left out for good, without touching their .gitignore: git's own list for this copy only.
  assert.match(readFileSync(join(dir, ".git", "info", "exclude"), "utf8"), /^\/\.env$/m);
});

test("Set it up: git init and one first commit of exactly the files shown, with a neutral name for that commit only", async () => {
  const dir = project(), home = tmp("git-setup-home-"), env = bare(home);
  const r = await gitSetup(dir, { env });
  assert.equal(r.ok, true);
  assert.equal(r.files, 3, "the two files and the proposed .gitignore");
  const g = (...a) => execFileSync("git", a, { cwd: dir, env, encoding: "utf8" }).trim();
  assert.deepEqual(g("ls-files").split("\n").sort(), [".gitignore", "index.html", "src/app.js"]);
  assert.equal(g("log", "--format=%an <%ae>"), "cli-baton <cli-baton@localhost>");
  assert.equal(spawnOk("git", ["config", "user.name"], dir, env), false, "the person's git settings are left as they were");
  assert.equal(g("status", "--porcelain"), "", "nothing left over: what is left out is ignored");
  // Someone who has a name and email keeps theirs.
  const mine = project(), env2 = { ...env, GIT_AUTHOR_NAME: "Sam", GIT_AUTHOR_EMAIL: "sam@example.invalid", GIT_COMMITTER_NAME: "Sam", GIT_COMMITTER_EMAIL: "sam@example.invalid" };
  await gitSetup(mine, { env: env2 });
  assert.equal(execFileSync("git", ["log", "--format=%an"], { cwd: mine, env: env2, encoding: "utf8" }).trim(), "Sam");
});

test("refused: a whole drive, a folder already in git, and never a second time", async () => {
  assert.match((await gitSetupPlan(parse(tmpdir()).root)).refuse, /whole drive/);
  const dir = project(), home = tmp("git-setup-home-");
  await gitSetup(dir, { env: bare(home) });
  assert.match((await gitSetupPlan(dir)).refuse, /already a git project/);
  await assert.rejects(gitSetup(dir, { env: bare(home) }), /already a git project/);
  assert.ok(existsSync(join(dir, ".git")));
});

test("without git on the computer: where to get it, and no button", async () => {
  const p = await gitSetupPlan(project(), { env: { PATH: tmp("no-git-path-") } });
  assert.equal(p.git, false);
  assert.match(p.refuse, /Git isn't on this computer/);
});

function spawnOk(cmd, args, cwd, env) { try { execFileSync(cmd, args, { cwd, env, stdio: "pipe" }); return true; } catch { return false; } }

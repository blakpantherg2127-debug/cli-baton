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
import { gitSetupPlan, gitSetup, summarize } from "../src/git-setup.js";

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

test("names git reads as patterns are escaped, so what is left out stays out of the next git add -A too", async () => {
  // Found by trying it: a token in pages/[id].js was left out of the first commit, and the next `git add -A` took it.
  const dir = tmp("git-setup-names-"), home = tmp("git-setup-home-"), env = bare(home);
  put(dir, { "index.html": "x\n", "pages/[id].js": `const t = "${TOKEN}";\n`, "#notes.js": `const t = "${TOKEN}";\n`, "!keep.js": `const t = "${TOKEN}";\n`, ...(process.platform === "win32" ? {} : { "a*b?.js": `const t = "${TOKEN}";\n` }) }); // Windows has no * or ? in names
  await gitSetup(dir, { env });
  const g = (...a) => execFileSync("git", a, { cwd: dir, env, encoding: "utf8" });
  g("add", "-A");
  assert.deepEqual(g("ls-files").trim().split("\n").sort(), [".gitignore", "index.html"]);
});

test("a folder inside with its own git is left out and said why; only such folders: open one of them", async () => {
  const dir = tmp("git-setup-nested-");
  put(dir, { "index.html": "x\n", "site/index.html": "y\n" });
  execFileSync("git", ["init", "-q"], { cwd: join(dir, "site") });
  const p = await gitSetupPlan(dir);
  assert.deepEqual(p.files, ["index.html"]);
  assert.deepEqual(p.leftOut.find((x) => x.path === "site/"), { path: "site/", why: "it is a git project of its own" });
  const only = tmp("git-setup-only-");
  put(only, { "a/x.js": "1\n", "b/y.js": "2\n" });
  for (const d of ["a", "b"]) execFileSync("git", ["init", "-q"], { cwd: join(only, d) });
  assert.match((await gitSetupPlan(only)).refuse, /only git projects of their own \(a\/, b\/\)\. Open one of them/);
});

test("a failed step takes away what the press made, and nothing else; the commit is never signed", async () => {
  const dir = project(), home = tmp("git-setup-home-"), env = bare(home);
  writeFileSync(env.GIT_CONFIG_GLOBAL, "[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n");
  assert.equal((await gitSetup(dir, { env })).ok, true, "made without signing, though signing is on and can't work");
  const broken = project();
  await assert.rejects(gitSetup(broken, { env: { ...env, GIT_AUTHOR_DATE: "not a date" } }), /first commit/);
  assert.ok(!existsSync(join(broken, ".git")) && !existsSync(join(broken, ".gitignore")), "no half-made project");
  assert.ok(existsSync(join(broken, "index.html")) && existsSync(join(broken, ".env")), "their files are as they were");
  // A .gitignore that was there before stays.
  put(broken, { ".gitignore": "*.log\n" });
  await assert.rejects(gitSetup(broken, { env: { ...env, GIT_AUTHOR_DATE: "not a date" } }), /first commit/);
  assert.equal(readFileSync(join(broken, ".gitignore"), "utf8"), "*.log\n");
});

test("size: a file over the limit is left out and said why; over the total, set it up yourself", async () => {
  const dir = tmp("git-setup-size-");
  put(dir, { "small.txt": "x".repeat(10), "video.mp4": "y".repeat(500) });
  const p = await gitSetupPlan(dir, { maxFile: 100, maxTotal: 1000 });
  assert.deepEqual(p.files, ["small.txt"]);
  assert.match(p.leftOut.find((x) => x.path === "video.mp4").why, /over 100 bytes, more than GitHub takes/, "100 MB unless asked for less");
  put(dir, { "more.txt": "z".repeat(99), "more2.txt": "z".repeat(99) });
  assert.match((await gitSetupPlan(dir, { maxFile: 1000, maxTotal: 300 })).refuse, /more than 300 bytes, .*yourself in a terminal/, "1 GB unless asked for less");
});

test("at the press, a folder that changed since it was shown is shown again, not committed", async () => {
  const dir = project(), home = tmp("git-setup-home-"), env = bare(home);
  const shown = await gitSetupPlan(dir, { env });
  put(dir, { "new.js": "1\n" });
  await assert.rejects(gitSetup(dir, { env, expect: { files: shown.files.length, leftOut: shown.leftOut.map((x) => x.path) } }), (e) => e.changed === true && /changed since it was shown/.test(e.message));
  assert.ok(!existsSync(join(dir, ".git")));
});

test("what the page is sent: counts and at most 30 of what is left out, never the list of files", async () => {
  const dir = project();
  for (let i = 0; i < 40; i++) put(dir, { [`keys/k${i}.pem`]: "x\n" });
  const s = summarize(await gitSetupPlan(dir));
  assert.equal(s.files, 2);
  assert.equal(s.leftOut.length, 30);
  assert.equal(s.leftOutMore, (await gitSetupPlan(dir)).leftOut.length - 30);
  assert.equal(s.gitignore, true);
  assert.ok(!JSON.stringify(s).includes("index.html"));
});

test("two presses at once, or a git init of the person's own meanwhile: a .git this press didn't make is never taken away", async () => {
  const dir = tmp("git-setup-twice-");
  put(dir, { "index.html": "<h1>Shop</h1>\n" });
  const both = await Promise.allSettled([gitSetup(dir), gitSetup(dir)]);
  assert.deepEqual(both.map((x) => x.status).sort(), ["fulfilled", "rejected"], both.map((x) => String(x.reason ?? "ok")).join(" | "));
  assert.equal(execFileSync("git", ["-C", dir, "log", "--format=%s"], { encoding: "utf8" }).trim(), "start");
  // Their own `git init` after the look and before the press goes through: theirs stays.
  const own = tmp("git-setup-own-");
  put(own, { "index.html": "<h1>Shop</h1>\n" });
  await assert.rejects(gitSetup(own, { beforeInit: () => execFileSync("git", ["-C", own, "init", "-q"]) }), /already a git project/);
  assert.ok(existsSync(join(own, ".git", "HEAD")), "their .git is still there");
});

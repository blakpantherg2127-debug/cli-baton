// D-393: on a Mac without Apple's command line tools, /usr/bin/git opens Apple's install window at every call.
// cli-baton then puts a git of its own first on the PATH, which opens nothing, says what to do, and counts as no git.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { appleToolsMissing, guardAppleGit, realGit } from "../src/mac-git.js";

const xcode = (status) => (bin, args) => { assert.equal(bin, "/usr/bin/xcode-select"); assert.deepEqual(args, ["-p"]); return { status }; };

test("only a Mac whose git is Apple's stand-in, without the tools, counts as having no git", () => {
  assert.equal(appleToolsMissing({ env: { PATH: "/usr/bin:/bin" }, platform: "linux", run: xcode(2) }), false);
  // On a Mac, /usr/bin/git is there on every machine: whether it is real depends on xcode-select.
  const root = mkdtempSync(join(tmpdir(), "mac-git-"));
  const usr = join(root, "usr", "bin"); mkdirSync(usr, { recursive: true });
  writeFileSync(join(usr, "git"), ""); chmodSync(join(usr, "git"), 0o755);
  assert.equal(appleToolsMissing({ env: { PATH: usr }, platform: "darwin", run: xcode(2) }), false, "a git elsewhere (here a test folder) isn't Apple's stand-in");
  // Homebrew's or the installer's git first on the PATH: it is real, xcode-select isn't asked.
  const brew = join(root, "brew"); mkdirSync(brew); writeFileSync(join(brew, "git"), ""); chmodSync(join(brew, "git"), 0o755);
  assert.equal(appleToolsMissing({ env: { PATH: `${brew}:/usr/bin` }, platform: "darwin", run: () => assert.fail("asked xcode-select") }), false);
});

test("its own git goes first on the PATH, opens nothing, says what to do, and fails like a missing git", { skip: process.platform === "win32" && "a shell script" }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mac-git-"));
  const env = { PATH: "/usr/bin:/bin", CLI_BATON_STATE_DIR: join(root, "state") };
  // Pretend git resolves to Apple's stand-in and the tools are missing.
  const proc = await import("../src/process.js");
  const at = guardAppleGit({ env, platform: "darwin", run: xcode(2), dir: join(root, "no-git") });
  // findExecutable found /usr/bin/git only on a real Mac; here the guard is tried through its parts.
  if (proc.findExecutable("git", { PATH: "/usr/bin:/bin" }) !== "/usr/bin/git") { assert.equal(at, null); return; }
  assert.ok(env.PATH.startsWith(at + ":"));
  // The tools missing, as xcode-select says (a real Mac runner has them, and the stand-in would run their git).
  const no = join(root, "xcode-no"); writeFileSync(no, "#!/bin/sh\nexit 2\n"); chmodSync(no, 0o755);
  const r = spawnSync("git", ["--version"], { env: { ...env, CLI_BATON_TEST_XCODE_SELECT: no }, encoding: "utf8" });
  assert.equal(r.status, 127);
  assert.match(r.stderr, /xcode-select --install/);
  assert.equal(guardAppleGit({ env: { PATH: "/usr/bin:/bin" }, platform: "darwin", run: xcode(0), dir: join(root, "x") }), null, "with the tools there, nothing changes");
});

test("once the tools are installed, the stand-in runs their git, in a cli-baton that was already running", { skip: process.platform === "win32" && "a shell script" }, () => {
  const root = mkdtempSync(join(tmpdir(), "mac-git-"));
  const env = { PATH: "/usr/bin:/bin" };
  const at = guardAppleGit({ env, platform: "darwin", run: xcode(2), dir: join(root, "no-git") });
  if (!at) return; // this machine's git isn't at /usr/bin/git
  // Before: xcode-select says no.
  const no = join(root, "xcode-no"); writeFileSync(no, "#!/bin/sh\nexit 2\n"); chmodSync(no, 0o755);
  assert.equal(spawnSync("git", ["--version"], { env: { ...env, CLI_BATON_TEST_XCODE_SELECT: no }, encoding: "utf8" }).status, 127);
  assert.equal(realGit({ env: { ...env, CLI_BATON_TEST_XCODE_SELECT: no }, platform: "darwin", run: spawnSync }), null, "the stand-in isn't a git");
  // After Install Git: xcode-select names a folder with usr/bin/git.
  const tools = join(root, "CommandLineTools"); mkdirSync(join(tools, "usr", "bin"), { recursive: true });
  writeFileSync(join(tools, "usr", "bin", "git"), "#!/bin/sh\necho 'git version 2.99.0 (tools)'\n"); chmodSync(join(tools, "usr", "bin", "git"), 0o755);
  const yes = join(root, "xcode-yes"); writeFileSync(yes, `#!/bin/sh\necho ${tools}\n`); chmodSync(yes, 0o755);
  const r = spawnSync("git", ["--version"], { env: { ...env, CLI_BATON_TEST_XCODE_SELECT: yes }, encoding: "utf8" });
  assert.equal(r.status, 0); assert.match(r.stdout, /2\.99\.0 \(tools\)/);
  assert.equal(realGit({ env: { ...env, CLI_BATON_TEST_XCODE_SELECT: yes }, platform: "darwin", run: spawnSync }), join(tools, "usr", "bin", "git"));
});

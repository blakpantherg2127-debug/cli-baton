#!/usr/bin/env node
// End-to-end check of the one-command install, upgrade, reinstall and uninstall, as a user would
// run them, on this OS: scripts/install.sh on macOS and Linux, scripts/install.ps1 on Windows.
//   node scripts/install-check.mjs
// It installs from a local clone of this repo (committed work only) into temporary folders: a
// temporary home, app folder, npm global prefix and state folder, so nothing on the machine
// changes. The watcher is never started (setup runs without a terminal and without --yes).
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
const tmp = mkdtempSync(join(tmpdir(), "baton-install-"));
const home = join(tmp, "home"), app = join(tmp, "app"), prefix = join(tmp, "npm-global"), src = join(tmp, "src");
for (const d of [home, prefix]) mkdirSync(d, { recursive: true });
let failed = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "✓" : "✗"} ${what}${ok || !detail ? "" : `\n${String(detail).trim().slice(-3000)}`}`); if (!ok) failed++; return ok; };

const binDir = isWin ? prefix : join(prefix, "bin");
const env = {
  ...process.env,
  HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "AppData", "Local"), XDG_STATE_HOME: join(home, ".state"),
  CLI_BATON_HOME: app, CLI_BATON_REPO: src, CLI_BATON_REF: "main",
  npm_config_prefix: prefix, NPM_CONFIG_PREFIX: prefix, CLIBATON_NO_SYSTEMD: "1",
  PATH: `${binDir}${delimiter}${process.env.PATH}`
};
delete env.CLI_BATON_YES;
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { env, encoding: "utf8", timeout: 600000, shell: false, ...opts });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}` };
};
const git = (cwd, ...a) => run("git", ["-c", "user.name=check", "-c", "user.email=check@example.invalid", ...a], { cwd });
const install = () => isWin
  ? run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts", "install.ps1")])
  : run("sh", [join(ROOT, "scripts", "install.sh")]);
const baton = (...a) => run(isWin ? "cmd.exe" : join(binDir, "cli-baton"), isWin ? ["/d", "/s", "/c", "cli-baton", ...a] : a);
const version = JSON.parse(readFileSync(join(ROOT, "packages", "core", "package.json"), "utf8")).version;

// The source: a clone of this repo on a branch called main, as GitHub would serve it.
check(git(tmp, "clone", "--quiet", "--no-hardlinks", ROOT, src).status === 0, "a local clone to install from");
git(src, "checkout", "--quiet", "-B", "main");

// 1. Install.
let r = install();
check(r.status === 0, `install script (${isWin ? "install.ps1" : "install.sh"}) exits 0`, r.out);
check(/installed/.test(r.out) && /Node /.test(r.out), "it installs and runs the first-run setup", r.out);
check(existsSync(join(app, ".cli-baton-install.json")), "it records how it installed");
r = baton("version");
check(r.status === 0 && r.out.trim().endsWith(version), `the cli-baton command works from the npm global folder (${version})`, r.out);
r = baton("upgrade", "--check");
check(r.status === 0 && /installed by the install script/.test(r.out), "upgrade knows it was installed by the script", r.out);

// 2. Upgrade to a newer commit on main.
writeFileSync(join(src, "UPGRADE-CHECK.txt"), "new\n");
git(src, "add", "-A"); git(src, "commit", "--quiet", "-m", "a newer commit");
r = baton("upgrade");
check(r.status === 0, "upgrade exits 0", r.out);
check(git(app, "rev-parse", "HEAD").out.trim() === git(src, "rev-parse", "HEAD").out.trim(), "upgrade moved the app to the newest commit", r.out);
check(baton("version").status === 0, "the command still works after the upgrade");

// 3. Running the install again updates in place.
writeFileSync(join(src, "UPGRADE-CHECK.txt"), "newer\n");
git(src, "commit", "--quiet", "-am", "another commit");
r = install();
check(r.status === 0 && /Updating cli-baton/.test(r.out), "running the installer again updates the install", r.out);
check(git(app, "rev-parse", "HEAD").out.trim() === git(src, "rev-parse", "HEAD").out.trim(), "and moves it to the newest commit");

// 4. A folder the installer didn't make is never overwritten.
const other = join(tmp, "not-ours"); mkdirSync(other); writeFileSync(join(other, "keep.txt"), "mine\n");
r = isWin ? run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts", "install.ps1")], { env: { ...env, CLI_BATON_HOME: other } })
  : run("sh", [join(ROOT, "scripts", "install.sh")], { env: { ...env, CLI_BATON_HOME: other } });
check(r.status !== 0 && /wasn't made by this installer/.test(r.out) && existsSync(join(other, "keep.txt")), "the installer refuses a folder it didn't make", r.out);

// 5. Uninstall removes the command and the app folder, and nothing else.
r = baton("uninstall", "--dry-run");
check(r.status === 0 && /delete the app folder/.test(r.out) && existsSync(app), "uninstall --dry-run lists the steps and removes nothing", r.out);
r = baton("uninstall", "--yes");
check(r.status === 0, "uninstall exits 0", r.out);
// On Windows the command's shim, then the app folder, go a moment after uninstall exits.
const shim = join(binDir, isWin ? "cli-baton.cmd" : "cli-baton");
for (let i = 0; i < 60 && (existsSync(shim) || existsSync(app)); i++) await new Promise((ok) => setTimeout(ok, 500));
const laterLog = join(env.TEMP || tmpdir(), "cli-baton-uninstall.log");
const why = `${r.out}${isWin && existsSync(laterLog) ? `\n--- the deferred removal's log ---\n${readFileSync(laterLog, "utf8")}` : ""}`;
check(!existsSync(app), "the app folder is gone", why);
check(!existsSync(shim), "the command is gone", why);
check(existsSync(join(other, "keep.txt")) && existsSync(src), "other folders are untouched");

console.log(failed ? `\n${failed} check(s) failed` : "\nAll install checks passed.");
process.exitCode = failed ? 1 : 0;

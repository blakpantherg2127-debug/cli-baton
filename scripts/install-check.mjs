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
// No cli-baton of yours may be reachable: with the test install broken, `cli-baton upgrade` and
// `cli-baton uninstall --yes` below once ran the real one, and took its start-at-login entry away (D-261).
const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
const others = String(process.env[pathKey] ?? "").split(delimiter).filter((d) => d && !["cli-baton", "cli-baton.cmd", "cli-baton.ps1"].some((f) => existsSync(join(d, f))));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== pathKey && !/^(CLI_BATON|CLIBATON)_/.test(k))),
  HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), XDG_CONFIG_HOME: join(home, ".config"), CLIBATON_NO_SERVICE_START: "1", LOCALAPPDATA: join(home, "AppData", "Local"), XDG_STATE_HOME: join(home, ".state"),
  CLI_BATON_HOME: app, CLI_BATON_REPO: src, CLI_BATON_REF: "main",
  npm_config_prefix: prefix, NPM_CONFIG_PREFIX: prefix, CLIBATON_NO_SYSTEMD: "1",
  PATH: [binDir, ...others].join(delimiter)
};
for (const d of [env.APPDATA, env.LOCALAPPDATA]) mkdirSync(d, { recursive: true });
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { env, encoding: "utf8", timeout: 600000, shell: false, ...opts });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}` };
};
const git = (cwd, ...a) => run("git", ["-c", "user.name=check", "-c", "user.email=check@example.invalid", ...a], { cwd });
// As the README's one-liner runs it on a Windows PC as it comes: PowerShell there runs typed and piped
// commands, but no script files. With "-ExecutionPolicy Bypass", as before, this check couldn't see
// that npm and cli-baton both start through a script file (D-261).
const FRESH = ["-NoProfile", "-ExecutionPolicy", "Restricted", "-Command"];
const PS = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const install = (opts = {}) => isWin
  ? run(PS, [...FRESH, `Get-Content -Raw -Encoding UTF8 '${join(ROOT, "scripts", "install.ps1")}' | iex; if (-not $?) { exit 1 }`], opts)
  : run("sh", [join(ROOT, "scripts", "install.sh")], opts);
const baton = (...a) => run(isWin ? "cmd.exe" : join(binDir, "cli-baton"), isWin ? ["/d", "/s", "/c", "cli-baton", ...a] : a);
const version = JSON.parse(readFileSync(join(ROOT, "packages", "core", "package.json"), "utf8")).version;

// The source: a clone of this repo on a branch called main, as GitHub would serve it.
check(git(tmp, "clone", "--quiet", "--no-hardlinks", ROOT, src).status === 0, "a local clone to install from");
git(src, "checkout", "--quiet", "-B", "main");

// 1. Install.
let r = install();
// Everything after this works on what was installed here: with nothing there, there is nothing to check.
if (!check(r.status === 0 && existsSync(join(app, ".cli-baton-install.json")) && existsSync(join(binDir, isWin ? "cli-baton.cmd" : "cli-baton")), `install script (${isWin ? "install.ps1" : "install.sh"}) exits 0`, r.out)) process.exit(1);
check(/installed/.test(r.out) && /Node /.test(r.out), "it installs and runs the first-run setup", r.out);
check(existsSync(join(app, ".cli-baton-install.json")), "it records how it installed");
r = baton("version");
check(r.status === 0 && r.out.trim().endsWith(version), `the cli-baton command works from the npm global folder (${version})`, r.out);
if (isWin) {
  r = run(PS, [...FRESH, "cli-baton version"]);
  check(r.status === 0 && r.out.trim().endsWith(version), "and in PowerShell with its settings as they come", r.out);
}
r = baton("upgrade", "--check");
check(r.status === 0 && /installed by the install script/.test(r.out), "upgrade knows it was installed by the script", r.out);

// 2. Upgrade to a newer commit on main. It changes the command's own file, as nearly every real update does:
// npm marks that file executable in the app folder, and git once took that for a change of the user's (D-310).
writeFileSync(join(src, "UPGRADE-CHECK.txt"), "new\n");
const cmdFile = join(src, "packages", "core", "bin", "cli-baton.js");
writeFileSync(cmdFile, `${readFileSync(cmdFile, "utf8")}\n// a newer commit\n`);
git(src, "add", "-A"); git(src, "commit", "--quiet", "-m", "a newer commit");
r = baton("upgrade");
check(r.status === 0, "upgrade exits 0", r.out);
check(git(app, "rev-parse", "HEAD").out.trim() === git(src, "rev-parse", "HEAD").out.trim(), "upgrade moved the app to the newest commit", r.out);
check(baton("version").status === 0, "the command still works after the upgrade");

// 3. Running the install again updates in place.
writeFileSync(join(src, "UPGRADE-CHECK.txt"), "newer\n");
git(src, "commit", "--quiet", "-am", "another commit");
// On Windows this time from a terminal opened inside PowerShell 7, whose modules Windows PowerShell finds
// first and can't load (found on CI, D-261).
const seven = join(tmp, "ps7", "Microsoft.PowerShell.Security");
if (isWin) { mkdirSync(seven, { recursive: true }); writeFileSync(join(seven, "Microsoft.PowerShell.Security.psd1"), "@{ ModuleVersion='7.0.0.0'; CompatiblePSEditions=@('Core'); PowerShellVersion='7.0'; CmdletsToExport=@('Get-ExecutionPolicy'); NestedModules='Microsoft.PowerShell.Security.dll' }"); }
r = install(isWin ? { env: { ...Object.fromEntries(Object.entries(env).filter(([k]) => k.toUpperCase() !== "PSMODULEPATH")), PSModulePath: [dirname(seven), join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "Modules")].join(delimiter) } } : {});
check(r.status === 0 && /Updating cli-baton/.test(r.out), "running the installer again updates the install", r.out);
check(git(app, "rev-parse", "HEAD").out.trim() === git(src, "rev-parse", "HEAD").out.trim(), "and moves it to the newest commit");
if (isWin) check(run(PS, [...FRESH, "cli-baton version"]).status === 0, "and the command still works in PowerShell with its settings as they come");

// 4. A folder the installer didn't make is never overwritten.
const other = join(tmp, "not-ours"); mkdirSync(other); writeFileSync(join(other, "keep.txt"), "mine\n");
r = install({ env: { ...env, CLI_BATON_HOME: other } });
check(r.status !== 0 && /wasn't made by this installer/.test(r.out) && existsSync(join(other, "keep.txt")), "the installer refuses a folder it didn't make", r.out);

// 5. A computer without Node or git (Windows): it asks, and only a yes installs them, with winget.
if (isWin) {
  const bare = join(tmp, "bare"), log = join(bare, "winget.log"); mkdirSync(bare);
  writeFileSync(join(bare, "winget.cmd"), `@echo %*>>"${log}"\r\n`); // a stand-in: nothing is really installed
  const win = process.env.SystemRoot ?? "C:\\Windows";
  const none = { ...Object.fromEntries(Object.entries(env).filter(([k]) => k.toUpperCase() !== "PATH")), PATH: [bare, join(win, "System32"), win].join(delimiter), CLI_BATON_HOME: join(tmp, "app2"), CLI_BATON_REPO: join(tmp, "no-such-repo") };
  for (const [answer, what] of [["n\n", "a no"], ["\n", "just Enter"]]) {
    r = install({ env: none, input: answer });
    check(r.status !== 0 && /Node\.js/.test(r.out) && /git/.test(r.out) && /nodejs\.org/.test(r.out) && !existsSync(log), `without Node and git, ${what} installs nothing and says how to get them`, r.out);
  }
  r = install({ env: none, input: "y\n" });
  const asked = existsSync(log) ? readFileSync(log, "utf8") : "";
  check(/install --id OpenJS\.NodeJS\.LTS -e --source winget/.test(asked) && /install --id Git\.Git -e --source winget/.test(asked) && !/--accept/.test(asked), "a yes asks winget for both, and accepts no terms for you", `${asked}\n${r.out}`);
  // The stand-in installs nothing: it goes on only if this computer has them outside the bare PATH.
  check(r.status !== 0 && /could not clone|open a new terminal/i.test(r.out), "then it goes on with what is there now, or says to open a new terminal", r.out);
}

// 6. Uninstall removes the command and the app folder, and nothing else.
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

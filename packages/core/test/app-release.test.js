// D-336: the Windows installer for a release is built by a workflow that is started by hand only, can't
// write to the repository or publish anything, and refuses a version the app doesn't carry: the app's
// update check compares the release's tag with its own version, so the two must agree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");

test("the app, its installer and cli-baton carry one version", () => {
  const version = JSON.parse(read("packages/core/package.json")).version;
  for (const f of ["windows/app/CliBatonApp.cs", "windows/setup/Setup.cs"]) {
    for (const what of ["AssemblyVersion", "AssemblyFileVersion"]) {
      // The file version is what Windows shows in the file's properties: the release guide changes both.
      const m = read(f).match(new RegExp(`${what}\\("(\\d+\\.\\d+\\.\\d+)\\.0"\\)`));
      assert.ok(m, `${f} has an ${what}`);
      assert.equal(m[1], version, `${f}'s ${what} is ${m[1]}, cli-baton is ${version}`);
    }
  }
  for (const f of ["windows/app/app.manifest", "windows/setup/setup.manifest"]) {
    assert.equal(read(f).match(/<assemblyIdentity version="([\d.]+)" name="cli-baton/)?.[1], `${version}.0`, f);
  }
  const lock = JSON.parse(read("package-lock.json")).packages["packages/core"].version;
  assert.equal(lock, version, "package-lock.json");
});

// The Mac app's version is never typed: mac/build.sh writes package.json's into its Info.plist, where its update
// check and the install line read it, and into the engine's marker.
test("the Mac app takes its version from package.json when it is built", () => {
  const plist = read("mac/app/Info.plist");
  for (const key of ["CFBundleShortVersionString", "CFBundleVersion"]) {
    assert.match(plist, new RegExp(`<key>${key}</key><string>@VERSION@</string>`), `${key} is filled in by the build`);
  }
  assert.doesNotMatch(plist, /<string>\d+\.\d+\.\d+<\/string>/, "no version typed in Info.plist");
  const build = read("mac/build.sh");
  assert.match(build, /version=\$\(node -p 'require\(process\.argv\[1\]\)\.version' "\$ROOT\/packages\/core\/package\.json"\)/);
  assert.match(build, /sed "s\/@VERSION@\/\$version\/g" "\$ROOT\/mac\/app\/Info\.plist"/);
});

// The version was typed by hand in five files, which a release that changes package.json would have left behind:
// a problem report would then name the version before it.
test("reports, sessions and programs that ask are told the version in package.json", async () => {
  const typed = [];
  for (const f of readdirSync(root + "packages/core/src", { recursive: true }).filter((f) => f.endsWith(".js"))) {
    if (/\bversion\s*[:=]\s*["']\d+\.\d+\.\d+["']/.test(readFileSync(join(root, "packages/core/src", f), "utf8"))) typed.push(f);
  }
  assert.deepEqual(typed, [], "a version typed by hand");
  // The release build runs this file before any package is installed, so it imports nothing that needs one.
  const { VERSION } = await import("../src/version.js");
  assert.equal(VERSION, JSON.parse(read("packages/core/package.json")).version);
});

test("the release workflow starts only by hand, reads only, and publishes nothing", () => {
  const w = read(".github/workflows/release.yml");
  const on = w.slice(w.indexOf("\non:"), w.indexOf("\npermissions:"));
  assert.match(on, /workflow_dispatch:/);
  assert.doesNotMatch(on, /\b(push|pull_request|schedule|release|workflow_run):/, "no other trigger");
  assert.match(w, /\npermissions:\n  contents: read\n/);
  assert.doesNotMatch(w, /: write\b/, "no write permission anywhere");
  assert.doesNotMatch(w, /gh release|releases\/|softprops|action-gh-release|upload-release-asset/, "nothing is published");
  // What someone types when starting it reaches a script only through an environment variable.
  for (const line of w.split("\n").filter((l) => /\$\{\{\s*(github\.event\.)?inputs\./.test(l))) assert.match(line, /^\s+(VERSION: \$\{\{ inputs\.version \}\}|TRY: \$\{\{ inputs\.try \}\})$/, line);
  assert.match(w, /actions\/upload-artifact@/, "the installer is kept as an artifact");
  // RELEASING.md says to run it from the version's tag; started from main it would build whatever main holds
  // under that version's name (found reading the release steps as a newcomer).
  assert.match(w, /\$env:TRY -ne "true" -and \$env:GITHUB_REF -ne "refs\/tags\/v\$env:VERSION"/, "it checks that it runs from the tag vX.Y.Z, unless it is only a try");
  // A try (before the tag) names what it keeps -try, so it is never taken for the release's files.
  assert.match(w, /try:\n\s+description: .*\n\s+type: boolean\n\s+default: false/);
  for (const m of w.matchAll(/\n\s+name: (cli-baton-[^\n]+)/g)) assert.match(m[1], /-try' \|\| '' \}\}$/, m[1]);
});

// D-391: one workflow, one tag, both apps. The Mac app for both kinds of Mac checks the same tag and version, and
// the files it keeps are the ones the install line and the app's own update ask for by name.
test("the same release run builds the Mac app for Apple silicon and Intel, from the same tag", () => {
  const w = read(".github/workflows/release.yml");
  assert.match(w, /\n  installer:\n/, "the Windows installer");
  const mac = w.slice(w.indexOf("\n  mac:\n"));
  assert.ok(mac.length > 10, "a Mac job");
  assert.match(mac, /arch: arm64/);
  assert.match(mac, /arch: x64/);
  assert.match(mac, /\[ "\$TRY" = true \] \|\| \[ "\$GITHUB_REF" = "refs\/tags\/v\$VERSION" \]/, "it checks that it runs from the tag vX.Y.Z, unless it is only a try");
  assert.match(mac, /bash mac\/package\.sh/);
  assert.match(mac, /actions\/upload-artifact@/);
  const install = read("scripts/install-app.sh");
  assert.match(install, /cli-baton-mac-\$ARCH\.zip/, "the install line asks for the file package.sh makes");
  assert.match(read("mac/package.sh"), /cli-baton-mac-\$ARCH\.zip/);
});

// A disabled WinForms control draws its text in the system's grey, which is almost black on the setup
// window's dark blue. While it installs, the window keeps its text as it was and only stops the clicks.
test("the setup window greys out no text while it installs", () => {
  const src = read("windows/setup/Setup.cs");
  const off = [...src.matchAll(/(\w+)\.Enabled\s*=\s*false/g)].map((m) => m[1]);
  const kinds = Object.fromEntries([...src.matchAll(/readonly (\w+) (\w+(?:, \w+)*) =/g)].flatMap((m) => m[2].split(", ").map((n) => [n, m[1]])));
  for (const name of off) assert.equal(kinds[name], "Button", `${name} (${kinds[name]}) is disabled, so its text turns grey on dark blue`);
});

// macOS's hdiutil now and then answers "Resource busy" and works a moment later. One such answer ended the Mac app's
// check on GitHub, without a word about why, and a release is packaged by the same script.
test("the .dmg is tried again when macOS is busy, and when it can't be made it says why", { skip: process.platform === "win32" && "a script for a Mac" }, () => {
  const pack = (busy) => {
    const t = mkdtempSync(join(tmpdir(), "mac-package-")), bin = join(t, "bin"), app = join(t, "cli-baton.app"), out = join(t, "out");
    mkdirSync(bin); mkdirSync(app); writeFileSync(join(app, "program"), "x");
    const tool = (name, body) => writeFileSync(join(bin, name), `#!/bin/bash\nfor last in "$@"; do :; done\n${body}\n`, { mode: 0o755 });
    tool("ditto", `if [ "$1" = -c ]; then echo zip > "$last"; else cp -R "$1" "$last"; fi`);
    tool("hdiutil", `echo try >> "${t}/tries"; if [ "$(grep -c . "${t}/tries")" -gt ${busy} ]; then echo dmg > "$last"; else echo "hdiutil: create failed - Resource busy" >&2; exit 1; fi`);
    tool("shasum", `echo "0123  $last"`);
    tool("sleep", "exit 0");
    const r = spawnSync("bash", [join(root, "mac/package.sh"), "--app", app, "--arch", "arm64", "--out", out], { encoding: "utf8", timeout: 20000, env: { ...process.env, PATH: bin + delimiter + process.env.PATH, TMPDIR: t } });
    const left = readdirSync(t).filter((f) => !["bin", "cli-baton.app", "out", "tries"].includes(f));
    return { status: r.status, said: r.stderr, tries: readFileSync(join(t, "tries"), "utf8").trim().split("\n").length, made: existsSync(out) ? readdirSync(out).sort() : [], left };
  };
  const files = ["cli-baton-mac-arm64.dmg", "cli-baton-mac-arm64.dmg.sha256", "cli-baton-mac-arm64.zip", "cli-baton-mac-arm64.zip.sha256"];
  const busy = pack(2);
  assert.equal(busy.status, 0, busy.said);
  assert.equal(busy.tries, 3);
  assert.deepEqual(busy.made, files);
  const broken = pack(99);
  assert.equal(broken.status, 1);
  assert.match(broken.said, /Resource busy/, "what hdiutil said");
  assert.match(broken.said, /couldn't make the \.dmg/);
  for (const r of [busy, broken]) assert.deepEqual(r.left, [], "the copy it was made from is gone");
});

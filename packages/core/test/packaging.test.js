// The winget manifest and the Homebrew formula in packaging/ (D-350) say what the installer and the release are.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import YAML from "yaml";

const root = new URL("../../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const version = JSON.parse(read("packages/core/package.json")).version;

test("the winget manifest is this version's installer, with the switches and the Installed apps entry it has", () => {
  const files = readdirSync(new URL("packaging/winget/", root)).filter((f) => f.endsWith(".yaml"));
  const all = files.map((f) => YAML.parse(read(`packaging/winget/${f}`)));
  for (const m of all) { assert.equal(m.PackageVersion, version, "every file is this version"); assert.equal(m.PackageIdentifier, "CliBaton.CliBaton"); }
  const inst = all.find((m) => m.ManifestType === "installer");
  assert.equal(inst.InstallerSwitches.Silent, "--silent");
  assert.equal(inst.Scope, "user", "a per-user install, as the installer does");
  assert.equal(inst.Installers[0].InstallerUrl, `https://github.com/blakpantherg2127-debug/cli-baton/releases/download/v${version}/cli-baton-setup.exe`);
  assert.match(inst.Installers[0].InstallerSha256, /^[0-9A-Fa-f]{64}$/);
  const setup = read("windows/setup/Setup.cs");
  assert.match(setup, /"--silent"/, "the installer takes --silent");
  for (const [k, v] of Object.entries(inst.AppsAndFeaturesEntries[0])) assert.ok(setup.includes(`SetValue("${k}", "${v}")`), `the installer writes ${k} = ${v}`);
});

test("the Homebrew formula is this version's source archive, run by Node, and its test asks for the version", () => {
  const f = read("packaging/homebrew/cli-baton.rb");
  assert.ok(f.includes(`url "https://github.com/blakpantherg2127-debug/cli-baton/archive/refs/tags/v${version}.tar.gz"`));
  assert.match(f, /sha256 "[0-9a-f]{64}"/);
  assert.match(f, /depends_on "node"/);
  assert.match(f, /cli-baton --version/);
});

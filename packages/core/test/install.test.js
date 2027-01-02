// Install, setup, upgrade and uninstall: how a copy was installed decides what upgrade runs and
// what uninstall removes. The end-to-end run of the install scripts is scripts/install-check.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync as mkdtempRaw, mkdirSync, writeFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
// The install code resolves symlinks (macOS keeps temporary folders under /var -> /private/var).
const mkdtempSync = (p) => realpathSync(mkdtempRaw(p));
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import { installInfo, upgradePlan, uninstallPlan, runStep, setupReport, writeMarker, MARKER, defaultAppDir, markSetupDone, setupDone } from "../src/install.js";

function fakeRepo({ marker = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "install-app-"));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "cli-baton-monorepo" }));
  mkdirSync(join(root, "packages", "core"), { recursive: true });
  writeFileSync(join(root, "packages", "core", "package.json"), JSON.stringify({ name: "cli-baton", version: "9.9.9" }));
  if (marker) writeMarker(root, { ref: "main", repo: "https://example.invalid/cli-baton.git", prefix: null }, 1000);
  return root;
}

test("installInfo tells a script install, a checkout, an npm install and an npx copy apart", () => {
  const script = fakeRepo({ marker: true });
  let i = installInfo({ pkgDir: join(script, "packages", "core") });
  assert.equal(i.method, "script");
  assert.equal(i.version, "9.9.9");
  assert.equal(i.marker.ref, "main");
  assert.equal(installInfo({ pkgDir: join(fakeRepo(), "packages", "core") }).method, "git");
  const npmDir = mkdtempSync(join(tmpdir(), "install-npm-"));
  writeFileSync(join(npmDir, "package.json"), JSON.stringify({ name: "cli-baton", version: "1.2.3" }));
  i = installInfo({ pkgDir: npmDir });
  assert.deepEqual([i.method, i.version], ["npm", "1.2.3"]);
  const npx = join(mkdtempSync(join(tmpdir(), "install-npx-")), "_npx", "abc", "node_modules", "cli-baton");
  mkdirSync(npx, { recursive: true });
  assert.equal(installInfo({ pkgDir: npx }).method, "npx");
  // The real copy under test is this checkout.
  assert.equal(installInfo().method === "git" || installInfo().method === "script", true);
});

test("writeMarker keeps the first install time and updates the rest", () => {
  const root = fakeRepo({ marker: true });
  writeMarker(root, { ref: "beta" }, 5000);
  const m = JSON.parse(readFileSync(join(root, MARKER), "utf8"));
  assert.deepEqual([m.installedAt, m.updatedAt, m.ref, m.repo], [1000, 5000, "beta", "https://example.invalid/cli-baton.git"]);
});

test("upgradePlan: a script install fast-forwards its branch and reinstalls only what runs; npm reinstalls; npx has nothing to do", () => {
  const root = fakeRepo({ marker: true });
  const p = upgradePlan(installInfo({ pkgDir: join(root, "packages", "core") }));
  assert.deepEqual(p.steps.map((s) => s.cmd.join(" ")), ["git config core.fileMode false", "git fetch --quiet origin", "git checkout --quiet main", "git merge --ff-only --quiet origin/main", "npm ci --omit=dev --no-audit --no-fund"]);
  assert.ok(p.steps.every((s) => s.cwd === root));
  assert.equal(p.note, null);
  const g = upgradePlan(installInfo({ pkgDir: join(fakeRepo(), "packages", "core") }));
  assert.match(g.note, /fast-forwards it; uncommitted edits or local commits stop the upgrade/);
  assert.deepEqual(g.steps.map((s) => s.cmd[1]), ["fetch", "merge", "install"], "a contributor's checkout keeps its dev tools and its branch");
  assert.deepEqual(upgradePlan({ method: "npm" }).steps[0].cmd, ["npm", "install", "-g", "cli-baton@latest"]);
  assert.deepEqual(upgradePlan({ method: "npx" }).steps, []);
  assert.deepEqual(upgradePlan(installInfo({ pkgDir: join(root, "packages", "core") }), { ref: "beta" }).steps[2].cmd, ["git", "checkout", "--quiet", "beta"]);
});

test("uninstallPlan removes only what cli-baton put there", () => {
  const shared = mkdtempSync(join(tmpdir(), "install-shared-"));
  const login = join(mkdtempSync(join(tmpdir(), "install-login-")), "dev.clibaton.watch.plist");
  writeFileSync(login, "x");
  const script = fakeRepo({ marker: true });
  const p = uninstallPlan(installInfo({ pkgDir: join(script, "packages", "core") }), { sharedDir: shared, loginItemFile: login, hookFile: "/h/settings.json" });
  assert.deepEqual(p.steps.map((s) => s.kind), ["login-item", "hook", "command", "dir"]);
  assert.equal(p.steps[3].path, script);
  // The hand-over hook in Codex's file goes too: left behind, it would run a deleted file after every step (D-319).
  assert.deepEqual(uninstallPlan(installInfo({ pkgDir: join(script, "packages", "core") }), { sharedDir: shared, hookFile: "/h/settings.json", codexHookFile: "/h/hooks.json" }).steps.filter((s) => s.kind === "hook").map((s) => s.path), ["/h/settings.json", "/h/hooks.json"]);
  assert.ok(p.kept.some((k) => k.includes(shared) && k.includes("--purge")));
  assert.ok(p.kept.some((k) => k.includes(".clibaton/")));
  // --purge adds the shared state; a separate prefix is uninstalled from there.
  writeMarker(script, { prefix: "/opt/me" });
  const q = uninstallPlan(installInfo({ pkgDir: join(script, "packages", "core") }), { purge: true, sharedDir: shared });
  assert.deepEqual(q.steps.find((s) => s.kind === "command").cmd, ["npm", "uninstall", "-g", "--prefix", "/opt/me", "cli-baton"]);
  assert.equal(q.steps.at(-1).path, shared);
  // A contributor's checkout is never deleted, and its link is theirs to remove.
  const g = uninstallPlan(installInfo({ pkgDir: join(fakeRepo(), "packages", "core") }), { sharedDir: shared });
  assert.deepEqual(g.steps, []);
  assert.ok(g.kept[0].includes("git checkout"));
});

test("runStep refuses to delete a home folder or a shallow path, and defers the command's own removal on Windows", () => {
  const removed = [];
  assert.equal(runStep({ kind: "dir", path: homedir() }, { remove: (p) => removed.push(p) }).ok, false);
  assert.equal(runStep({ kind: "dir", path: "/tmp" }, { remove: (p) => removed.push(p) }).ok, false);
  assert.deepEqual(removed, []);
  const d = mkdtempSync(join(tmpdir(), "install-del-"));
  assert.equal(runStep({ kind: "dir", path: d }).ok, true);
  assert.equal(existsSync(d), false);
  const later = [];
  const r = runStep({ cmd: ["npm", "uninstall", "-g", "cli-baton"], afterExit: true }, { platform: "win32", later: (c, dirs) => later.push([c, dirs]), run: () => assert.fail("not now"), thenRemove: [d, homedir()] });
  assert.deepEqual([r.ok, r.later, later.length], [true, true, 1]);
  // The app folder goes after the command (npm can't unlink a package whose folder is gone), never a home folder.
  assert.deepEqual(later[0][1], [d]);
  const ran = runStep({ cmd: ["git", "x"] }, { run: () => ({ status: 1, stderr: "fatal: no\n" }) });
  assert.deepEqual(ran, { ok: false, detail: "fatal: no" });
});

test("setupReport: Node, the agents found, and what to do next", () => {
  const two = setupReport({ nodeVersion: "22.13.0", detected: [{ adapter: "claude", found: true, targets: ["claude-opus"] }, { adapter: "codex", found: true, targets: ["codex"] }, { adapter: "ollama", found: false, reason: "not installed" }] });
  assert.equal(two.ready, true);
  assert.deepEqual(two.agents, ["claude", "codex"]);
  assert.ok(two.next.some((n) => n.includes("watch --install")));
  assert.ok(!two.lines.some((n) => n.includes("A second agent")));
  const one = setupReport({ nodeVersion: "24.1.0", detected: [{ adapter: "claude", found: true, targets: ["claude-opus"] }], watcherInstalled: true });
  assert.ok(one.lines.some((n) => n.startsWith("A second agent lets it switch at a limit instead: Codex") && !n.includes("Claude Code (")), "the agent already found isn't suggested as the second");
  // The Gemini CLI's adapter is "gemini-cli": it counts as an agent (D-200).
  assert.deepEqual(setupReport({ nodeVersion: "24.1.0", detected: [{ adapter: "gemini-cli", found: true, targets: ["gemini"] }] }).agents, ["gemini-cli"]);
  assert.ok(!one.next.some((n) => n.includes("watch --install")));
  const none = setupReport({ nodeVersion: "22.12.0", detected: [] });
  assert.deepEqual([none.ready, none.nodeOk], [false, false]);
  assert.match(none.lines[0], /needs 22\.13 or newer/);
  assert.equal(none.next[0], "Install a coding agent and sign in to it: the commands are above.");
  assert.ok(none.lines.some((l) => l.startsWith("No coding agent found.")));
});

test("setup doesn't call an agent that isn't signed in ready, and gives the command that signs in (D-262)", () => {
  const claude = { adapter: "claude", found: true, targets: ["claude-opus"], signedIn: false, fix: '& "C:\\x\\claude.exe" auth login' }, codex = { adapter: "codex", found: true, targets: ["codex"], signedIn: true };
  const both = setupReport({ nodeVersion: "24.1.0", detected: [claude, codex] });
  assert.equal(both.ready, true); assert.deepEqual(both.agents, ["codex"]);
  assert.match(both.lines.join("\n"), /! claude +installed, but not signed in\n✓ codex/);
  assert.doesNotMatch(both.lines.join("\n"), /npm i -g/, "nothing to install: it is there");
  assert.match(both.next[0], /Sign in to Claude Code, so a relay can use it too\. Paste this here: & "C:/);
  const one = setupReport({ nodeVersion: "24.1.0", detected: [claude] });
  assert.equal(one.ready, false);
  assert.match(one.next[0], /^Sign in to Claude Code\. Paste/);
  assert.doesNotMatch(one.next.join("\n"), /Install a coding agent/);
});

test("first-run tip state and the default app folder", () => {
  const shared = join(mkdtempSync(join(tmpdir(), "install-tip-")), "state");
  assert.equal(setupDone(shared), false);
  markSetupDone(shared);
  assert.equal(setupDone(shared), true);
  assert.equal(defaultAppDir({ CLI_BATON_HOME: "/x/app" }), resolve("/x/app"));
  assert.equal(defaultAppDir({ HOME: "/home/r" }, "linux"), join("/home/r", ".cli-baton", "app"));
  assert.equal(defaultAppDir({ LOCALAPPDATA: "C:\\L", USERPROFILE: "C:\\U" }, "win32"), join("C:\\U", ".cli-baton", "app"), "not %LOCALAPPDATA%, which Store apps redirect (D-196)");
});

test("setup knows OpenCode and Pi: installed, and how to add them; in the order, they count as agents", () => {
  const detected = [{ adapter: "claude", found: false, reason: "not found" }, { adapter: "opencode", found: true, targets: ["opencode"] }, { adapter: "pi", found: true, targets: ["pi"] }];
  const waiting = setupReport({ nodeVersion: "24.1.0", detected }), said = [...waiting.lines, ...waiting.next].join("\n");
  assert.match(said, /OpenCode and Pi are installed, and get tasks once you add them: `cli-baton models`/);
  assert.doesNotMatch(said, /No coding agent found|Install a coding agent/);
  assert.match(waiting.next[0], /^Add OpenCode and Pi to the agents that get tasks: `cli-baton models`\.$/);
  assert.equal(waiting.ready, false);
  const added = setupReport({ nodeVersion: "24.1.0", detected, order: { order: ["glm", "pi"], skip: [], opencode: { glm: "opencode/glm-5" } }, targets: { pi: { adapter: "pi" } } });
  assert.deepEqual([added.agents, added.ready], [["opencode", "pi"], true]);
  // With one agent that works, the one to add comes before any to install.
  const one = setupReport({ nodeVersion: "24.1.0", detected: [{ adapter: "claude", found: true, targets: ["claude-opus"] }, detected[1]] }).lines.join("\n");
  assert.match(one, /OpenCode is installed too: add it with `cli-baton models`, and it carries on at a limit instead\./);
});

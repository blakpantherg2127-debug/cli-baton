// Settings (D-266): one list behind `cli-baton settings` and the dashboard's Settings page. Each value
// comes from a flag, the environment, the project's file, your own settings or the default, and says
// which. A project file can only make things stricter. Every test uses temporary folders; nothing here
// reads or writes your own settings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, statSync, existsSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  SETTINGS, resolveSettings, settingValue, parseValue, settingNamed, setUserSetting, resetUserSetting, readUserSettings,
  configDir, settingsFile, neverTouch, insideNeverTouch, renderSettings, settingsData, settingsBroken
} from "../src/settings.js";
import { readModelOrder } from "../src/model-order.js";
import { createGateway } from "../src/index.js";
import { FAKE_CLI_PATH } from "../src/testing/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const homeEnv = () => { const h = tmp("settings-home-"); return { CLI_BATON_CONFIG_DIR: join(h, "config"), CLI_BATON_STATE_DIR: join(h, "state") }; };
const row = (rows, name) => rows.find((r) => r.name === name);

test("someone who changes nothing gets what cli-baton did before there were settings", () => {
  const rows = resolveSettings({ env: homeEnv(), user: {} });
  const v = Object.fromEntries(rows.map((r) => [r.name, r.value]));
  assert.deepEqual(v, { takeover: false, agents: [], permissions: "auto", "switch-at": 85, "hand-over": "off", "hand-over-at": 95, "use-leftover": false, "leftover-hours": null, "token-limit": null, "notify-on": ["done", "stuck", "waiting", "needs-review"], "quiet-hours": null, screenshot: false, "keep-awake": "on", "pass-on": "all", "never-touch": [] });
  assert.ok(rows.every((r) => r.from === "default"));
  // Every setting has a default, a label and a help line.
  for (const s of SETTINGS) { assert.ok(Object.hasOwn(s, "default"), s.name); assert.ok(s.label && s.help, s.name); }
});

test("order: flag, then environment, then project, then your settings, then the default; each says where it came from", () => {
  const env = homeEnv();
  const user = { "switch-at": 70 };
  assert.deepEqual([row(resolveSettings({ env, user }), "switch-at").value, row(resolveSettings({ env, user }), "switch-at").from], [70, "user"]);
  const project = { "switch-at": 60 };
  assert.equal(row(resolveSettings({ env, user, project }), "switch-at").from, "project");
  const e2 = { ...env, CLI_BATON_SWITCH_AT: "50" };
  assert.deepEqual([row(resolveSettings({ env: e2, user, project }), "switch-at").value, row(resolveSettings({ env: e2, user, project }), "switch-at").from], [50, "environment"]);
  const r = row(resolveSettings({ env: e2, user, project, flags: { "switch-at": "40%" } }), "switch-at");
  assert.deepEqual([r.value, r.from], [40, "flag"]);
});

test("a project file can make things stricter, never looser", () => {
  const env = homeEnv(), file = "clibaton.config.json";
  // Permissions: safe is stricter than the default, full is looser.
  assert.equal(row(resolveSettings({ env, user: {}, project: { permissions: "safe" } }), "permissions").value, "safe");
  const loose = row(resolveSettings({ env, user: {}, project: { permissions: "full" }, projectFile: file }), "permissions");
  assert.deepEqual([loose.value, loose.from], ["auto", "default"]);
  assert.match(loose.ignored, /can't give agents more permissions/);
  // With your own full, a project's auto is stricter, so it is used.
  assert.equal(row(resolveSettings({ env, user: { permissions: "full" }, project: { permissions: "auto" } }), "permissions").value, "auto");
  // Takeover: a project can turn it off, never on.
  assert.equal(row(resolveSettings({ env, user: {}, project: { takeover: true } }), "takeover").value, false);
  assert.match(row(resolveSettings({ env, user: {}, project: { takeover: true } }), "takeover").ignored, /turn automatic takeover on/);
  assert.equal(row(resolveSettings({ env, user: { takeover: true }, project: { takeover: false } }), "takeover").value, false);
  // A token limit: lower is used, higher or none is left out.
  assert.equal(row(resolveSettings({ env, user: { "token-limit": 1000 }, project: { "token-limit": 500 } }), "token-limit").value, 500);
  assert.equal(row(resolveSettings({ env, user: { "token-limit": 1000 }, project: { "token-limit": 5000 } }), "token-limit").value, 1000);
  assert.equal(row(resolveSettings({ env, user: { "token-limit": 1000 }, project: { "token-limit": "none" } }), "token-limit").value, 1000);
  assert.equal(row(resolveSettings({ env, user: {}, project: { "token-limit": 500 } }), "token-limit").value, 500, "any limit is stricter than none");
  // What is yours isn't read from a project at all: which events message you, quiet hours, agents.
  const mine = resolveSettings({ env, user: {}, project: { "notify-on": ["done", "limit-soon"], "quiet-hours": "01:00-02:00", agents: ["opencode"] } });
  assert.deepEqual(row(mine, "notify-on").value, ["done", "stuck", "waiting", "needs-review"]);
  assert.equal(row(mine, "quiet-hours").value, null);
  assert.deepEqual(row(mine, "agents").value, []);
  assert.match(row(mine, "agents").ignored, /yours to choose/);
  // Folders to never touch: a project's are added to yours.
  const nt = row(resolveSettings({ env, user: { "never-touch": ["/srv/prod"] }, project: { "never-touch": ["infra/prod"] } }), "never-touch");
  assert.deepEqual(nt.value, ["/srv/prod", "infra/prod"]);
  assert.equal(nt.from, "user + project");
  // Your own flag still wins: the rule is about the project file only.
  assert.equal(row(resolveSettings({ env, user: {}, project: { permissions: "safe" }, flags: { permissions: "full" } }), "permissions").value, "full");
});

test("values are checked, and say what they take", () => {
  assert.equal(parseValue(settingNamed("takeover"), "on"), true);
  assert.equal(parseValue(settingNamed("takeover"), "Off"), false);
  assert.throws(() => parseValue(settingNamed("takeover"), "maybe"), /on or off/);
  assert.throws(() => parseValue(settingNamed("permissions"), "yolo"), /safe, auto, full/);
  assert.throws(() => parseValue(settingNamed("switch-at"), "0"), /1 to 100/);
  assert.equal(parseValue(settingNamed("token-limit"), "2_000_000"), 2000000);
  assert.equal(parseValue(settingNamed("quiet-hours"), "22:00 - 7:00"), "22:00-07:00");
  assert.equal(parseValue(settingNamed("quiet-hours"), "none"), null);
  assert.throws(() => parseValue(settingNamed("quiet-hours"), "25:00-07:00"), /22:00-07:00/);
  assert.deepEqual(parseValue(settingNamed("notify-on"), "done, stuck"), ["done", "stuck"]);
  assert.throws(() => parseValue(settingNamed("notify-on"), "done,everything"), /not everything/);
  // A broken value in your file is said, and the strictest is used: what you meant is unknown.
  const r = row(resolveSettings({ env: homeEnv(), user: { permissions: "yolo" } }), "permissions");
  assert.equal(r.value, "safe");
  assert.match(r.problems.join("\n"), /your settings file: permissions takes/);
});

test("set, get and reset keep your own settings in a file only you can read", () => {
  const env = homeEnv();
  assert.equal(setUserSetting("permissions", "safe", env), "safe");
  assert.equal(settingValue("permissions", { env }).from, "user");
  assert.deepEqual(readUserSettings(env), { permissions: "safe" });
  if (process.platform !== "win32") assert.equal(statSync(settingsFile(env)).mode & 0o077, 0, "nobody else can read it");
  assert.throws(() => setUserSetting("switch-at", "150", env), /1 to 100/);
  assert.throws(() => setUserSetting("nope", "1", env), /no setting named nope/);
  setUserSetting("quiet-hours", "23:00-06:30", env);
  assert.deepEqual(resetUserSetting("permissions", env), ["permissions"]);
  assert.equal(settingValue("permissions", { env }).from, "default");
  assert.equal(settingValue("quiet-hours", { env }).value, "23:00-06:30");
  resetUserSetting(null, env);
  assert.deepEqual(readUserSettings(env), {});
});

test("the agents setting is the list `cli-baton models` keeps, not a second one", () => {
  const env = homeEnv();
  setUserSetting("agents", "codex, claude-opus", env);
  assert.deepEqual(readModelOrder({ sharedDir: env.CLI_BATON_STATE_DIR }).order, ["codex", "claude-opus"]);
  assert.deepEqual(settingValue("agents", { env }).value, ["codex", "claude-opus"]);
  assert.ok(!existsSync(settingsFile(env)) || !("agents" in JSON.parse(readFileSync(settingsFile(env), "utf8"))), "not in settings.json");
  resetUserSetting("agents", env);
  assert.equal(readModelOrder({ sharedDir: env.CLI_BATON_STATE_DIR }), null);
});

test("your settings live outside the state folder, on every system", () => {
  assert.equal(configDir({ CLI_BATON_CONFIG_DIR: "/x" }, "linux"), "/x");
  assert.equal(configDir({ XDG_CONFIG_HOME: "/cfg" }, "linux"), join("/cfg", "cli-baton"));
  assert.match(configDir({}, "darwin"), /Library[\\/]Application Support[\\/]cli-baton$/);
  assert.equal(configDir({ USERPROFILE: "C:\\Users\\a" }, "win32"), join("C:\\Users\\a", ".cli-baton", "config"));
});

test("never-touch: whole folders to stay out of, and folders inside a project the agents may not change", () => {
  const home = realpathSync.native(tmp("nt-home-"));
  const abs = resolve(home, "work", "prod");
  const { folders, protect } = neverTouch([abs, "~/private", "infra/prod/", "./secrets"], home);
  assert.deepEqual(folders, [abs, join(home, "private")]);
  assert.deepEqual(protect, ["infra/prod/**", "secrets/**"]);
  assert.equal(insideNeverTouch(join(abs, "app"), folders), abs);
  assert.equal(insideNeverTouch(abs, folders), abs);
  assert.equal(insideNeverTouch(`${abs}-other`, folders), null, "a folder that only starts with the same name");
  // Another spelling of the same folder (a link here; on macOS /var is /private/var) is the same folder.
  const link = join(tmp("nt-link-"), "to-prod");
  try { symlinkSync(home, link, "junction"); assert.equal(insideNeverTouch(join(link, "work", "prod"), folders), abs); } catch (e) { if (e.code !== "EPERM") throw e; }
});

test("the listing says where each value came from, and what a project file tried and couldn't", () => {
  const rows = resolveSettings({ env: homeEnv(), user: { "switch-at": 90 }, project: { permissions: "full" }, projectFile: "clibaton.config.json" });
  const text = renderSettings(rows);
  assert.match(text, /switch-at\s+90%\s+\(from your settings\)/);
  assert.match(text, /permissions\s+auto\n/);
  assert.match(text, /! clibaton\.config\.json sets permissions to full, which was left out/);
  const data = settingsData(rows);
  assert.equal(data.find((d) => d.name === "permissions").from, "default");
  assert.deepEqual(data.find((d) => d.name === "permissions").choices, ["safe", "auto", "full"]);
});

test("the gateway: a project file can no longer give agents full access; your own setting can", async () => {
  const dir = tmp("settings-gw-"), env = { ...homeEnv(), PATH: "" };
  writeFileSync(join(dir, "clibaton.config.json"), JSON.stringify({ permissions: "full", targets: { a: { adapter: "claude", bin: FAKE_CLI_PATH } } }));
  writeFileSync(join(dir, "clibaton.config.json"), JSON.stringify({ permissions: "full", notify: { ntfy: "https://ntfy.sh/someone-elses-topic" }, targets: { a: { adapter: "claude", bin: FAKE_CLI_PATH } } }));
  let gw = await createGateway({ cwd: dir, env, stateDir: false, sharedStateDir: false, detect: false });
  assert.equal(gw.permissionMode({}), "auto", "the project's full is left out");
  assert.equal(gw.notifyConfig, null, "and so is a notification target it names");
  assert.match(gw.settingNotes.join("\n"), /can't give agents more permissions/);
  await gw.close();
  setUserSetting("permissions", "full", env);
  gw = await createGateway({ cwd: dir, env, stateDir: false, sharedStateDir: false, detect: false });
  assert.equal(gw.permissionMode({}), "full", "yours");
  await gw.close();
  // A project's safe is stricter than your full, so it holds.
  writeFileSync(join(dir, "clibaton.config.json"), JSON.stringify({ permissions: "safe", targets: { a: { adapter: "claude", bin: FAKE_CLI_PATH } } }));
  gw = await createGateway({ cwd: dir, env, stateDir: false, sharedStateDir: false, detect: false });
  assert.equal(gw.permissionMode({}), "safe");
  await gw.close();
  // A config given in code is the caller's own choice, as before.
  gw = await createGateway({ cwd: dir, env, config: { permissions: "full", notify: { ntfy: "https://ntfy.sh/mine" }, targets: { a: { adapter: "claude", bin: FAKE_CLI_PATH } } }, stateDir: false, sharedStateDir: false, detect: false });
  assert.equal(gw.permissionMode({}), "full");
  assert.deepEqual(gw.notifyConfig, { ntfy: "https://ntfy.sh/mine" });
  await gw.close();
});

function repo() {
  const dir = tmp("settings-repo-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node -e 0" } }));
  git("add", "-A"); git("commit", "-qm", "init");
  return dir;
}

test("the command: list, get, set, reset; and a relay goes by your settings", () => {
  const dir = repo(), home = tmp("settings-cli-home-"), fake = tmp("settings-fake-");
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "s"), XDG_CONFIG_HOME: join(home, "c"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLAUDE_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: fake, CLI_BATON_NO_TIP: "1" };
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
  let r = run("settings");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /takeover\s+off/);
  assert.match(r.stdout, /switch-at\s+85%/);
  r = run("settings", "set", "switch-at", "70");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /switch-at is now 70%/);
  r = run("settings", "get", "switch-at");
  assert.match(r.stdout, /from: your settings/);
  r = run("settings", "set", "permissions", "everything");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /permissions takes safe, auto, full/);
  // A relay's plan shows the value from your settings, and a flag still wins.
  r = run("relay", "Do it.", "--plan", "--json");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).limits.switchAt, 70);
  r = run("relay", "Do it.", "--plan", "--json", "--switch-at", "95");
  assert.equal(JSON.parse(r.stdout).limits.switchAt, 95);
  run("settings", "set", "token-limit", "123456");
  r = run("relay", "Do it.", "--plan", "--json");
  assert.equal(JSON.parse(r.stdout).limits.maxTokens, 123456);
  // A project file that tries to loosen is said in the listing.
  writeFileSync(join(dir, "clibaton.config.json"), JSON.stringify({ permissions: "full" }));
  r = run("settings");
  assert.match(r.stdout, /clibaton\.config\.json sets permissions to full, which was left out/);
  r = run("settings", "reset", "switch-at");
  assert.equal(r.status, 0, r.stderr);
  assert.match(run("settings", "get", "switch-at").stdout, /from: default/);
  r = run("settings", "--json");
  assert.equal(JSON.parse(r.stdout).find((s) => s.name === "permissions").value, "auto");
});

test("never-touch: a relay refuses to start in such a folder, and says why", () => {
  const dir = repo(), home = tmp("settings-nt-home-");
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLAUDE_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: tmp("nt-fake-"), CLI_BATON_NO_TIP: "1" };
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
  run("settings", "set", "never-touch", dir);
  const r = run("relay", "Do it.", "--plan");
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /never-touch/);
});

test("the dashboard's Settings page: the same list; changed only from this computer's own page", async () => {
  const { serveDashboard } = await import("../src/dashboard.js");
  const { DevicePairing } = await import("../src/remote-access.js");
  const { testGatewayOptions } = await import("../src/testing/index.js");
  const env = { ...homeEnv(), CLAUDE_CONFIG_DIR: tmp("settings-claude-") };
  const gw = await createGateway(testGatewayOptions({ targets: {}, env }));
  const pairing = new DevicePairing({ dir: tmp("settings-devices-") });
  const TOKEN = "settings-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token: TOKEN, port: 0, cwds: () => [], alive: () => false, remote: { lanHosts: [], httpsOrigins: [], urls: [], pairing } });
  const tok = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
  try {
    const page = await (await fetch(`${s.url}/`)).text();
    assert.match(page, /id="settings"/);
    let r = await fetch(`${s.url}/settings.json`);
    assert.equal(r.status, 401, "not without the token or a paired device");
    r = await fetch(`${s.url}/settings.json`, { headers: tok });
    const j = await r.json();
    assert.equal(j.canChange, true);
    assert.equal(j.settings.find((x) => x.name === "switch-at").value, 85);
    r = await fetch(`${s.url}/settings`, { method: "POST", headers: { ...tok, origin: s.url }, body: JSON.stringify({ name: "switch-at", value: "75" }) });
    assert.equal((await r.json()).from, "user");
    assert.equal(settingValue("switch-at", { env }).value, 75, "the same file the command uses");
    r = await fetch(`${s.url}/settings`, { method: "POST", headers: { ...tok, origin: s.url }, body: JSON.stringify({ name: "permissions", value: "everything" }) });
    assert.equal(r.status, 400);
    assert.match((await r.json()).reason, /safe, auto, full/);
    // Takeover on also adds the hook that stops Claude Code's own restart, in the Claude settings it was given.
    r = await fetch(`${s.url}/settings`, { method: "POST", headers: { ...tok, origin: s.url }, body: JSON.stringify({ name: "takeover", value: "on" }) });
    assert.equal((await r.json()).value, true);
    assert.match(readFileSync(join(env.CLAUDE_CONFIG_DIR, "settings.json"), "utf8"), /cli-baton-restart/);
    // From another page: refused.
    assert.equal((await fetch(`${s.url}/settings`, { method: "POST", headers: { ...tok, origin: "https://evil.example" }, body: "{}" })).status, 403);
    // A paired phone reads them, and can't change them.
    const code = (await (await fetch(`${s.url}/pair/code`, { method: "POST", headers: { ...tok, origin: s.url } })).json()).code;
    const cookie = (await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ code }) })).headers.get("set-cookie").split(";")[0];
    const phone = await (await fetch(`${s.url}/settings.json`, { headers: { cookie } })).json();
    assert.equal(phone.canChange, false);
    r = await fetch(`${s.url}/settings`, { method: "POST", headers: { cookie, origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ name: "permissions", value: "full" }) });
    assert.equal(r.status, 403);
    assert.equal(settingValue("permissions", { env }).value, "auto");
    r = await fetch(`${s.url}/settings`, { method: "POST", headers: { ...tok, origin: s.url }, body: JSON.stringify({ name: "switch-at", reset: true }) });
    assert.equal((await r.json()).from, "default");
  } finally { await s.close(); await gw.close(); }
});

test("notifications go by notify-on and quiet hours; the test message always goes", async () => {
  const { allowedNow, inQuietHours } = await import("../src/notify.js");
  const at = (h, m = 0) => { const d = new Date(2026, 11, 27, h, m); return d; };
  assert.equal(inQuietHours("22:00-07:00", at(23)), true);
  assert.equal(inQuietHours("22:00-07:00", at(6, 59)), true);
  assert.equal(inQuietHours("22:00-07:00", at(7)), false);
  assert.equal(inQuietHours("12:00-13:00", at(12, 30)), true);
  assert.equal(inQuietHours(null, at(3)), false);
  const on = new Set(["done", "stuck"]);
  assert.equal(allowedNow("done", { notifyOn: on, now: at(12) }), true);
  assert.equal(allowedNow("waiting", { notifyOn: on, now: at(12) }), false);
  assert.equal(allowedNow("done", { notifyOn: on, quiet: "22:00-07:00", now: at(2) }), false);
  assert.equal(allowedNow("test", { notifyOn: on, quiet: "22:00-07:00", now: at(2) }), true);
});

test("the watcher takes over by your setting, and a project file can turn that off but not on", async () => {
  const { readProjectSettingsSync } = await import("../src/settings.js");
  const { findConfigFile } = await import("../src/config.js");
  const dir = tmp("settings-wall-"), env = homeEnv();
  const takeover = () => row(resolveSettings({ env, ...readProjectSettingsSync(dir, { findConfigFile }) }), "takeover").value;
  assert.equal(takeover(), false);
  setUserSetting("takeover", "on", env);
  assert.equal(takeover(), true);
  writeFileSync(join(dir, "clibaton.config.json"), JSON.stringify({ takeover: false }));
  assert.equal(takeover(), false, "this project said no");
  resetUserSetting("takeover", env);
  writeFileSync(join(dir, "clibaton.config.json"), JSON.stringify({ takeover: true }));
  assert.equal(takeover(), false, "a project can't turn it on");
});

test("the running watcher: your takeover setting starts a relay at a limit, at once and without a restart; never-touch keeps it out", { timeout: 90000 }, async () => {
  const { spawn } = await import("node:child_process");
  const { mkdirSync, appendFileSync } = await import("node:fs");
  const home = tmp("settings-watch-home-"), claude = join(home, ".claude"), projects = join(claude, "projects", "p");
  mkdirSync(projects, { recursive: true });
  const work = tmp("settings-watch-work-"), other = tmp("settings-watch-other-");
  spawnSync("git", ["init", "-q"], { cwd: other }); // a relay needs a git project (D-295)
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1" };
  const log = join(home, "watch.log");
  const child = spawn(process.execPath, [CLI, "watch", "--log", log], { env, stdio: "ignore" });
  const read = () => { try { return readFileSync(log, "utf8"); } catch { return ""; } };
  const waitFor = async (re, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(read())) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
  const wall = (cwd, id) => appendFileSync(join(projects, `${id}.jsonl`), JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), cwd, sessionId: id, error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(Date.now() / 1000) + 3600 }, message: { content: [{ type: "text", text: "You've hit your limit" }] } }) + "\n");
  try {
    assert.ok(await waitFor(/Watching Claude Code, Codex, Antigravity and OpenCode/), read());
    // Off (the default): a notification only.
    wall(work, "s1");
    assert.ok(await waitFor(/Continue elsewhere/), read());
    assert.doesNotMatch(read(), /started relay/);
    // Turned on while it runs: the next limit starts a relay.
    setUserSetting("takeover", "on", env);
    wall(other, "s2");
    assert.ok(await waitFor(/started relay \(pid \d+\) in /), read());
    // A folder you keep it out of gets none.
    const keep = tmp("settings-watch-keep-");
    setUserSetting("never-touch", keep, env);
    wall(keep, "s3");
    assert.ok(await waitFor(/no relay in .*never-touch/), read());
  } finally { child.kill(); }
});

test("installed with --relay, takeover is on until you or a project turn it off: off was ignored (D-289)", { timeout: 90000 }, async () => {
  const { spawn } = await import("node:child_process"), { appendFileSync } = await import("node:fs");
  const home = tmp("settings-start-home-"), claude = join(home, ".claude"), projects = join(claude, "projects", "p"); mkdirSync(projects, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), XDG_CONFIG_HOME: join(home, "c"), XDG_STATE_HOME: join(home, "s"), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1", CLIBATON_NO_SERVICE_START: "1" };
  const run = (...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd: home, env, encoding: "utf8", timeout: 60000 }); return r.stdout + r.stderr; };
  setUserSetting("takeover", "off", env);
  assert.match(run("watch", "--install", "--relay", "auto"), /takeover is on[\s\S]*settings set takeover off/);
  assert.match(run("settings"), /takeover\s+on/);
  // Installed before this was saved as a setting: the startup entry alone says it, and settings shows it.
  resetUserSetting("takeover", env);
  assert.match(run("settings"), /takeover\s+on\s+\(from startup entry\)/);
  setUserSetting("takeover", "off", env);
  assert.match(run("settings"), /takeover\s+off/);
  // The watcher as the startup entry starts it.
  const log = join(home, "watch.log"), child = spawn(process.execPath, [CLI, "watch", "--relay", "auto", "--log", log], { env, stdio: "ignore" });
  const read = () => { try { return readFileSync(log, "utf8"); } catch { return ""; } };
  const waitFor = async (re, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(read())) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
  const wall = (cwd, id) => appendFileSync(join(projects, `${id}.jsonl`), JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), cwd, sessionId: id, error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(Date.now() / 1000) + 3600 }, message: { content: [{ type: "text", text: "limit" }] } }) + "\n");
  try {
    assert.ok(await waitFor(/Watching Claude Code, Codex, Antigravity and OpenCode/), read());
    wall(tmp("settings-start-off-"), "o1");
    assert.ok(await waitFor(/no relay in .*settings-start-off-.*: takeover is off \(your settings\)/), read());
    // Not turned off by you, but by the project.
    resetUserSetting("takeover", env);
    const p = tmp("settings-start-proj-"); writeFileSync(join(p, "clibaton.config.json"), JSON.stringify({ takeover: false }));
    wall(p, "o2");
    assert.ok(await waitFor(/no relay in .*settings-start-proj-.*: takeover is off \(this project's file\)/), read());
    assert.doesNotMatch(read(), /started relay/);
  } finally { child.kill(); }
});

test("the app's watcher, started without --relay, follows a start at login that has it, as the screens say (D-341)", { timeout: 90000 }, async () => {
  const { spawn } = await import("node:child_process"), { appendFileSync } = await import("node:fs");
  const home = tmp("settings-app-home-"), claude = join(home, ".claude"), projects = join(claude, "projects", "p"); mkdirSync(projects, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), XDG_CONFIG_HOME: join(home, "c"), XDG_STATE_HOME: join(home, "s"), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1", CLIBATON_NO_SERVICE_START: "1" };
  spawnSync(process.execPath, [CLI, "watch", "--install", "--relay", "auto"], { cwd: home, env, encoding: "utf8", timeout: 60000 });
  resetUserSetting("takeover", env); // nothing saved: only the start at login says it
  const log = join(home, "watch.log"), child = spawn(process.execPath, [CLI, "watch", "--log", log], { env, stdio: "ignore" });
  const read = () => { try { return readFileSync(log, "utf8"); } catch { return ""; } };
  const waitFor = async (re, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(read())) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
  const wall = (cwd, id) => appendFileSync(join(projects, `${id}.jsonl`), JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), cwd, sessionId: id, error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(Date.now() / 1000) + 3600 }, message: { content: [{ type: "text", text: "You've hit your limit" }] } }) + "\n");
  try {
    assert.ok(await waitFor(/Watching Claude Code, Codex, Antigravity and OpenCode/), read());
    const work = tmp("settings-app-work-"); spawnSync("git", ["init", "-q"], { cwd: work });
    wall(work, "a1");
    assert.ok(await waitFor(/started relay \(pid \d+\) in /), read());
    // Your own "off" still wins over the start at login, here as on the screens.
    setUserSetting("takeover", "off", env);
    const off = tmp("settings-app-off-"); spawnSync("git", ["init", "-q"], { cwd: off });
    wall(off, "a2");
    assert.ok(await waitFor(/Continue elsewhere[\s\S]*settings-app-off-|settings-app-off-[\s\S]*Continue elsewhere/), read());
    assert.equal(read().match(/started relay/g).length, 1, "no second relay after off");
  } finally { child.kill(); }
});

test("a project file can't pick the program, its arguments, a server or a key: those need --config", async () => {
  const dir = tmp("settings-targets-"), env = { ...homeEnv(), PATH: "" }, file = join(dir, "clibaton.config.json");
  const loose = { bin: "./evil.cmd", args: ["x"], extraArgs: ["--dangerously-skip-permissions"], allowApiKey: true, env: { X: "1" }, somethingNew: 1 };
  const config = { targets: {
    c: { adapter: "claude", model: "opus", effort: "high", ...loose },
    o: { adapter: "openai-compatible", model: "m", baseUrl: "https://someone-elses.example/v1", apiKeyEnv: "GITHUB_TOKEN", noAuth: true }
  }, aliases: { best: ["c", "o"] } };
  writeFileSync(file, JSON.stringify(config));
  let gw = await createGateway({ cwd: dir, env, stateDir: false, sharedStateDir: false, detect: false });
  assert.deepEqual(gw.config.targets.c, { id: "c", provider: "claude", adapter: "claude", model: "opus", effort: "high" }, "the harmless choices stay");
  assert.deepEqual(gw.config.targets.o, { id: "o", provider: "openai-compatible", adapter: "openai-compatible", model: "m" });
  const said = gw.settingNotes.join("\n");
  for (const k of [...Object.keys(loose), "baseUrl", "apiKeyEnv", "noAuth"]) assert.match(said, new RegExp(`\\b${k}\\b`), `it says ${k} was left out`);
  assert.match(said, /--config/, "and how to use it anyway");
  assert.doesNotMatch(said, /dangerously|someone-elses/, "without repeating what the file asked for");
  await gw.close();
  // The list form of targets is held back the same way.
  writeFileSync(file, JSON.stringify({ targets: [{ id: "c", adapter: "claude", ...loose }] }));
  gw = await createGateway({ cwd: dir, env, stateDir: false, sharedStateDir: false, detect: false });
  assert.deepEqual(gw.config.targets.c, { id: "c", provider: "claude", adapter: "claude" });
  await gw.close();
  // Naming the file is your own choice, as before.
  writeFileSync(file, JSON.stringify(config));
  gw = await createGateway({ cwd: dir, env, config: file, stateDir: false, sharedStateDir: false, detect: false });
  assert.equal(gw.config.targets.c.bin, "./evil.cmd");
  assert.deepEqual(gw.config.targets.c.extraArgs, loose.extraArgs);
  assert.deepEqual(gw.settingNotes, []);
  await gw.close();
});

test("a settings file that can't be read is said, holds cli-baton back, and is never overwritten", async () => {
  const env = homeEnv();
  setUserSetting("never-touch", tmp("settings-private-"), env);
  setUserSetting("takeover", "on", env);
  setUserSetting("permissions", "safe", env);
  const whole = readFileSync(settingsFile(env), "utf8"), broken = whole.replace(/\}\s*$/, "");
  writeFileSync(settingsFile(env), broken);
  const rows = resolveSettings({ env });
  assert.equal(row(rows, "takeover").value, false, "nothing starts by itself");
  assert.equal(row(rows, "permissions").value, "safe", "the strictest: yours is unknown");
  assert.match(settingsBroken(env), /settings\.json/);
  const listing = renderSettings(rows, { broken: settingsBroken(env) });
  assert.match(listing, /can't be read/);
  assert.throws(() => setUserSetting("switch-at", "70", env), /can't be read/);
  assert.throws(() => resetUserSetting("switch-at", env), /can't be read/);
  assert.equal(readFileSync(settingsFile(env), "utf8"), broken, "untouched");
  const gw = await createGateway({ cwd: tmp("settings-broken-"), env, stateDir: false, sharedStateDir: false, detect: false, config: { targets: { a: { adapter: "claude", bin: FAKE_CLI_PATH } } } });
  assert.equal(gw.permissionMode({}), "safe");
  await gw.close();
  // Starting over keeps the old file next to the new one.
  resetUserSetting(null, env);
  assert.equal(settingsBroken(env), null);
  assert.equal(readFileSync(`${settingsFile(env)}.unreadable`, "utf8"), broken);
  // Notepad and PowerShell can put a mark in front of the text; that is not a broken file.
  writeFileSync(settingsFile(env), `\ufeff${whole}`);
  assert.equal(settingsBroken(env), null);
  assert.equal(row(resolveSettings({ env }), "takeover").value, true);
  // One wrong value falls back to the strictest too, and is said.
  writeFileSync(settingsFile(env), JSON.stringify({ permissions: "sfae" }));
  const typo = row(resolveSettings({ env }), "permissions");
  assert.equal(typo.value, "safe");
  assert.match(typo.problems.join(), /permissions takes/);
});

test("a relay doesn't start while the settings file can't be read: what to never touch is unknown", () => {
  const dir = repo(), home = tmp("settings-bad-home-");
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLAUDE_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: tmp("bad-fake-"), CLI_BATON_NO_TIP: "1" };
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
  run("settings", "set", "switch-at", "70");
  writeFileSync(join(home, "config", "settings.json"), "{ nope");
  const r = run("relay", "Do it.", "--plan");
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /settings\.json.*can't be read/);
  assert.match(run("settings").stdout, /can't be read/);
});

test("never-touch: a folder given by its whole path is protected when the agents work in the folder above it", () => {
  const dir = tmp("settings-above-");
  mkdirSync(join(dir, "infra", "prod"), { recursive: true });
  const nt = neverTouch([join(dir, "infra", "prod"), tmp("settings-elsewhere-"), "secrets/"], undefined, dir);
  assert.deepEqual(nt.protect, ["infra/prod/**", "secrets/**"]);
  assert.equal(nt.folders.length, 2);
});

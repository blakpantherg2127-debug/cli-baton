// Someone who has never used a terminal (D-271): setup tells them about phone messages and settings, a
// scripted setup still changes nothing, and the dashboard says whether phone messages are set up and how,
// without showing a key. Temp folders and stand-ins only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setupReport } from "../src/install.js";
import { setUserSetting, settingValue, settingsFile } from "../src/settings.js";
import { saveChannel } from "../src/notify.js";
import { createGateway } from "../src/index.js";
import { serveDashboard } from "../src/dashboard.js";
import { testGatewayOptions } from "../src/testing/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

test("setup's next steps name phone messages and the settings, in words someone new can follow", () => {
  const r = setupReport({ detected: [{ adapter: "claude", found: true, signedIn: true, targets: ["claude-opus"] }], watcherInstalled: true });
  assert.ok(r.next.some((n) => /on your phone .*`cli-baton notify setup`/.test(n)), r.next.join("\n"));
  assert.ok(r.next.some((n) => /`cli-baton settings guide` \(four questions\), or the Settings part of the dashboard/.test(n)));
});

test("a setup without a terminal, or with --yes, doesn't turn takeover on: it does what it always did", () => {
  const home = tmp("first-home-");
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLAUDE_CONFIG_DIR: join(home, ".claude"), CLI_BATON_NO_TIP: "1" };
  for (const args of [["setup", "--no-watch", "--no-skill"], ["setup", "--yes", "--no-watch", "--no-skill"]]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: home, env, encoding: "utf8", timeout: 60000 });
    assert.doesNotMatch(r.stdout, /takeover is on/, r.stdout + r.stderr);
  }
  assert.equal(settingValue("takeover", { env }).value, false);
});

test("the dashboard's Settings say whether phone messages are set up, and the one command if not; never a key", async () => {
  const env = { CLI_BATON_CONFIG_DIR: join(tmp("first-dash-"), "config") };
  const gw = await createGateway(testGatewayOptions({ targets: {}, env }));
  const TOKEN = "first-time-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token: TOKEN, port: 0, cwds: () => [], alive: () => false });
  const get = async () => (await fetch(`${s.url}/settings.json`, { headers: { authorization: `Bearer ${TOKEN}` } })).json();
  try {
    assert.deepEqual((await get()).phone, []);
    assert.match(await (await fetch(`${s.url}/`)).text(), /Phone messages are not set up\. On this computer, open a terminal and run <code>cli-baton notify setup<\/code>/);
    const secret = ["https://hooks.slack.com/services", "T1", "B1", "first-time-secret"].join("/");
    saveChannel("slack", secret, env);
    const j = await get();
    assert.deepEqual(j.phone, ["Slack"]);
    assert.doesNotMatch(JSON.stringify(j), /first-time-secret/);
    // A damaged settings file is said on the page too, not shown as defaults you chose.
    assert.equal(j.broken, null);
    setUserSetting("switch-at", "70", env);
    writeFileSync(settingsFile(env), "{ nope");
    assert.match((await get()).broken, /can't be read/);
  } finally { await s.close(); await gw.close(); }
});

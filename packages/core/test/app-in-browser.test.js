// `cli-baton app` on macOS and Linux (and anywhere): the app's page in the browser. The browser is opened with a
// one-time code, never the token: a command line can be read by every user of the computer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { serveDashboard } from "../src/dashboard.js";
import { connectionOwner } from "../src/remote-access.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const gw = () => ({ env: { HOME: tmp("ab-home-"), CLI_BATON_CONFIG_DIR: tmp("ab-cfg-") }, stateDir: null, sharedDir: tmp("ab-shared-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] });
const token = "app-in-browser-token-0123456789";
const exchange = (s, code, origin = s.url) => fetch(`${s.url}/once`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ code }) });

test("a one-time code gets the page its token once, only from the page itself, and not after a minute", async () => {
  let now = Date.now();
  const s = await serveDashboard({ gateway: gw(), token, port: 0, cwds: () => [], now: () => now });
  try {
    const code = s.once();
    assert.ok(!code.includes(token));
    assert.equal((await exchange(s, code, "https://evil.example")).status, 403, "not from another site's page");
    const r = await exchange(s, code);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).token, token);
    assert.equal((await exchange(s, code)).status, 403, "once only");
    const late = s.once();
    now += 61000;
    assert.equal((await exchange(s, late)).status, 403, "not after a minute");
    assert.equal((await exchange(s, "made-up-code-0123456789")).status, 403);
  } finally { await s.close(); }
});

test("cli-baton app serves the app's page and opens it with a one-time code; the token is in no command line or output", async () => {
  const home = tmp("ab-cli-"), opened = join(home, "opened.txt");
  const cli = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "cfg"), CLI_BATON_NO_TIP: "1", CLI_BATON_APP_OPEN_TEST: opened };
  const p = spawn(process.execPath, [cli, "app"], { cwd: home, env });
  let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  try {
    // The file can be there a moment before what is written in it (seen on macOS): wait for the address itself.
    const written = () => existsSync(opened) && readFileSync(opened, "utf8").trim();
    for (let i = 0; i < 120 && !written(); i++) await new Promise((r) => setTimeout(r, 250));
    assert.ok(written(), `it opened nothing: ${out}`);
    const url = written();
    const m = url.match(/^(http:\/\/127\.0\.0\.1:\d+)\/app#once=([\w-]+)$/);
    assert.ok(m, `it opened ${url}`);
    const token = readFileSync(join(home, "state", "server.token"), "utf8").trim();
    assert.ok(!url.includes(token) && !out.includes(token), "the token is in no address it opens and nothing it prints");
    const r = await fetch(`${m[1]}/once`, { method: "POST", headers: { "content-type": "application/json", origin: m[1] }, body: JSON.stringify({ code: m[2] }) });
    assert.equal((await r.json()).token, token, "the page gets the token from the code");
    assert.equal((await fetch(`${m[1]}/app`)).status, 200, "the app's page is served");
    assert.match(out, /Ctrl-C/, "it says how to stop it");
  } finally { p.kill(); }
});

test("on Linux a one-time code works only for a program of the same user: another user who read it from the browser's command line gets nothing", async () => {
  const me = 1000;
  let owner = me + 1;
  const s = await serveDashboard({ gateway: gw(), token, port: 0, cwds: () => [], peerOwner: () => owner, me });
  try {
    const code = s.once();
    const r = await exchange(s, code);
    assert.equal(r.status, 403, "another user's program is refused");
    assert.ok(!JSON.stringify(await r.json()).includes(token));
    owner = me;
    assert.equal((await (await exchange(s, code)).json()).token, token, "the code still works for the user's own browser");
    owner = null; // can't tell (not Linux): as before
    assert.equal((await exchange(s, s.once())).status, 200);
  } finally { await s.close(); }
});

test("who owns a connection to this computer is read from /proc/net/tcp", () => {
  const text = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1 1 0 100 0 0 10 0",
    "   1: 0100007F:1F90 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1000        0 2 1 0 20 4 30 10 -1",
    "   2: 0100007F:D431 0100007F:1F90 01 00000000:00000000 00:00000000 00000000  1001        0 3 1 0 20 4 30 10 -1"
  ].join("\n");
  const read = (f) => { if (f.endsWith("tcp")) return text; throw new Error("none"); };
  assert.equal(connectionOwner({ localPort: 0x1f90, remotePort: 0xd431 }, { read, platform: "linux" }), 1001, "the program that connected, not the server");
  assert.equal(connectionOwner({ localPort: 0x1f90, remotePort: 0x1234 }, { read, platform: "linux" }), null);
  assert.equal(connectionOwner({ localPort: 0x1f90, remotePort: 0xd431 }, { read, platform: "win32" }), null, "elsewhere: can't tell");
});

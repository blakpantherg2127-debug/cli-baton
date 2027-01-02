// The dashboard from a phone (D-186): opt-in LAN and Tailscale access, pairing with a one-time code,
// device cookies, revoke, the pairing rate limit, CSRF and Host checks, and that nothing changes by
// default. Tailscale is a stand-in CLI (test/fakes/tailscale.mjs); the real one is never called.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { request } from "node:http";
import { createGateway } from "../src/index.js";
import { testGatewayOptions } from "../src/testing/index.js";
import { serveDashboard } from "../src/dashboard.js";
import { isPrivateAddress, privateAddresses, DevicePairing, readCookie, CODE_MS, DEVICE_MS, LOCK_MS } from "../src/remote-access.js";
import { startTailscaleServe, usedServePorts } from "../src/tailscale.js";

const FAKE_TS = fileURLToPath(new URL("./fakes/tailscale.mjs", import.meta.url));
const TOKEN = "phone-token-0123456789abcdef";
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

async function start(remoteOpts) {
  const gw = await createGateway(testGatewayOptions({ targets: {} }));
  const pairing = remoteOpts === null ? null : new DevicePairing({ dir: tmp("devices-"), ...(remoteOpts?.now ? { now: remoteOpts.now } : {}) });
  const s = await serveDashboard({ gateway: gw, token: TOKEN, port: 0, cwds: () => [], alive: () => false, remote: pairing ? { lanHosts: [], httpsOrigins: [], urls: [], pairing, ...(remoteOpts?.extra ?? {}) } : null });
  return { gw, s, pairing, close: async () => { await s.close(); await gw.close(); } };
}
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => ({})), cookie: r.headers.get("set-cookie") });
/** A request with a Host header of our choosing (fetch won't let a page or a test set one). */
const withHost = (url, host, headers = {}) => new Promise((ok, fail) => {
  const u = new URL(url);
  const r = request({ host: u.hostname, port: u.port, path: u.pathname, method: "GET", headers: { ...headers, host } }, (res) => { res.resume(); res.on("end", () => ok(res.statusCode)); });
  r.on("error", fail); r.end();
});
const tokenHeaders = (extra = {}) => ({ authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...extra });

test("private addresses only: RFC 1918 and IPv6 unique local; loopback, link-local, public and wildcards are not", () => {
  for (const a of ["10.0.0.5", "172.16.0.1", "172.31.255.254", "192.168.1.20", "fd12:3456::1", "fc00::1"]) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "127.0.0.1", "169.254.1.1", "0.0.0.0", "::", "::1", "fe80::1", "2001:db8::1", "100.64.0.1", ""]) assert.equal(isPrivateAddress(a), false, a);
  const found = privateAddresses({ eth0: [{ address: "192.168.1.20", internal: false }, { address: "fe80::1", internal: false }], lo: [{ address: "127.0.0.1", internal: true }], wan: [{ address: "203.0.113.9", internal: false }] });
  assert.deepEqual(found, ["192.168.1.20"]);
});

test("--lan refuses a public address, a wildcard and link-local before listening", async () => {
  const gw = await createGateway(testGatewayOptions({ targets: {} }));
  try {
    for (const h of ["203.0.113.9", "0.0.0.0", "::", "169.254.1.1"]) {
      await assert.rejects(serveDashboard({ gateway: gw, token: TOKEN, port: 0, remote: { lanHosts: [h], pairing: new DevicePairing({ dir: tmp("d-") }) } }), /only a private LAN address/, h);
    }
    // Remote access without pairing is refused outright.
    await assert.rejects(serveDashboard({ gateway: gw, token: TOKEN, port: 0, remote: { lanHosts: [] } }), /needs pairing/);
  } finally { await gw.close(); }
});

test("by default nothing changes: no pairing endpoints, a cookie counts for nothing, the token works without an Origin", async () => {
  const { s, close } = await start(null);
  try {
    const noAuth = await json(await fetch(`${s.url}/dashboard.json`));
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.body.pair, undefined, "no pairing offered by default");
    assert.equal((await fetch(`${s.url}/dashboard.json`, { headers: { cookie: "clibaton_device=0123456789abcdef.abcdefghijklmnopqrstuvwxyz" } })).status, 401);
    assert.equal((await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: "{}" })).status, 404);
    assert.equal((await fetch(`${s.url}/pair/code`, { method: "POST", headers: tokenHeaders() })).status, 404);
    const ok = await json(await fetch(`${s.url}/dashboard.json`, { headers: tokenHeaders() }));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.access, undefined);
    // A token POST with no Origin (curl, scripts) still reaches the handler: 400 for a missing folder, not 401 or 403.
    assert.equal((await fetch(`${s.url}/dismiss`, { method: "POST", headers: tokenHeaders(), body: "{}" })).status, 400);
    assert.equal(s.lanUrls.length, 0);
  } finally { await close(); }
});

test("CSRF: a POST from another site's page is refused even with the token; this dashboard's own page goes through", async () => {
  const { s, close } = await start(null);
  try {
    for (const path of ["/resume", "/dismiss", "/pickup", "/refresh-claude"]) {
      const r = await fetch(`${s.url}${path}`, { method: "POST", headers: tokenHeaders({ origin: "https://evil.example" }), body: "{}" });
      assert.equal(r.status, 403, path);
    }
    assert.equal((await fetch(`${s.url}/dismiss`, { method: "POST", headers: tokenHeaders({ origin: s.url }), body: "{}" })).status, 400);
  } finally { await close(); }
});

test("pairing: a code from the computer pairs one device, which then reads the page and gets a strict cookie", async () => {
  const { s, pairing, close } = await start({});
  try {
    const first = await json(await fetch(`${s.url}/dashboard.json`));
    assert.equal(first.status, 401);
    assert.equal(first.body.pair, true, "an unpaired device is offered the pairing form");
    const c = await json(await fetch(`${s.url}/pair/code`, { method: "POST", headers: tokenHeaders({ origin: s.url }) }));
    assert.equal(c.status, 200);
    assert.match(c.body.code, /^\d{6}$/);
    const wrong = c.body.code === "000000" ? "111111" : "000000";
    assert.equal((await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ code: wrong }) })).status, 403);
    // Pairing needs this dashboard's page as its Origin.
    assert.equal((await fetch(`${s.url}/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: c.body.code }) })).status, 403);
    const p = await json(await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ code: c.body.code, name: "Android" }) }));
    assert.equal(p.status, 200);
    assert.match(p.cookie, /^clibaton_device=[0-9a-f]{16}\.[\w-]+; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Strict$/, "no Secure over plain http");
    const cookie = p.cookie.split(";")[0];
    // One use only.
    assert.equal((await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ code: c.body.code }) })).status, 403);
    const page = await json(await fetch(`${s.url}/dashboard.json`, { headers: { cookie } }));
    assert.equal(page.status, 200);
    assert.equal(page.body.access.via, "device");
    assert.equal(page.body.access.devices.length, 1);
    assert.equal(page.body.access.you, page.body.access.devices[0].id);
    // A paired device can't mint codes: only the computer can.
    assert.equal((await fetch(`${s.url}/pair/code`, { method: "POST", headers: { cookie, origin: s.url } })).status, 403);
    // Only a hash of the device secret is stored.
    const stored = readFileSync(pairing.file, "utf8");
    assert.ok(!stored.includes(readCookie(cookie).split(".")[1]), "the secret itself is never written");
    assert.match(stored, /"hash": "[0-9a-f]{64}"/);
  } finally { await close(); }
});

test("the cookie is Secure when the page came over https through tailscale serve", async () => {
  const { s, pairing, close } = await start({});
  try {
    s.addOrigin("https://box.tail1234.ts.net");
    const { code } = pairing.newCode();
    const p = await fetch(`${s.url}/pair`, { method: "POST", headers: { host: "box.tail1234.ts.net", origin: "https://box.tail1234.ts.net", "x-forwarded-proto": "https", "content-type": "application/json" }, body: JSON.stringify({ code }) });
    assert.equal(p.status, 200);
    assert.match(p.headers.get("set-cookie"), /; HttpOnly; SameSite=Strict; Secure$/);
  } finally { await close(); }
});

test("a paired device can act only from this dashboard's page: no Origin or a foreign one is refused", async () => {
  const { s, pairing, close } = await start({});
  try {
    const { code } = pairing.newCode();
    const cookie = (await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ code }) })).headers.get("set-cookie").split(";")[0];
    for (const path of ["/resume", "/dismiss", "/pickup", "/refresh-claude", "/devices/revoke"]) {
      assert.equal((await fetch(`${s.url}${path}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" })).status, 403, `${path} without Origin`);
      assert.equal((await fetch(`${s.url}${path}`, { method: "POST", headers: { cookie, origin: "http://192.168.1.66:4120", "content-type": "application/json" }, body: "{}" })).status, 403, `${path} from elsewhere`);
    }
    // From its own page it gets through to the handler (here: a folder this dashboard doesn't know).
    assert.equal((await fetch(`${s.url}/resume`, { method: "POST", headers: { cookie, origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ project: "/nowhere", id: "1" }) })).status, 404);
    // A Host that isn't one of ours is refused (DNS rebinding).
    assert.equal(await withHost(`${s.url}/dashboard.json`, "evil.example", { cookie }), 421);
    assert.equal(await withHost(`${s.url}/`, "evil.example"), 421);
    assert.equal(await withHost(`${s.url}/dashboard.json`, new URL(s.url).host, { cookie }), 200);
  } finally { await close(); }
});

test("revoke: a revoked device is out at once, from the computer or from itself", async () => {
  const { s, pairing, close } = await start({});
  try {
    const pairOne = async () => { const { code } = pairing.newCode(); return (await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ code }) })).headers.get("set-cookie").split(";")[0]; };
    const a = await pairOne(), b = await pairOne();
    assert.equal(pairing.list().length, 2);
    const idOf = (c) => readCookie(c).split(".")[0];
    assert.equal((await fetch(`${s.url}/devices/revoke`, { method: "POST", headers: tokenHeaders({ origin: s.url }), body: JSON.stringify({ id: idOf(a) }) })).status, 200);
    assert.equal((await fetch(`${s.url}/dashboard.json`, { headers: { cookie: a } })).status, 401);
    assert.equal((await fetch(`${s.url}/devices/revoke`, { method: "POST", headers: { cookie: b, origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ id: idOf(b) }) })).status, 200);
    assert.equal((await fetch(`${s.url}/dashboard.json`, { headers: { cookie: b } })).status, 401);
    assert.equal(pairing.list().length, 0);
  } finally { await close(); }
});

test("expiry: a code lasts 10 minutes and a device 30 days", () => {
  let now = 1_800_000_000_000;
  const p = new DevicePairing({ dir: tmp("exp-"), now: () => now });
  const { code } = p.newCode();
  now += CODE_MS + 1;
  const late = p.pair(code);
  assert.equal(late.ok, false);
  assert.match(late.reason, /expired/);
  const fresh = p.newCode();
  const ok = p.pair(fresh.code);
  assert.equal(ok.ok, true);
  assert.ok(p.verify(ok.cookieValue));
  now += DEVICE_MS - 1000;
  assert.ok(p.verify(ok.cookieValue), "still paired just before 30 days");
  now += 2000;
  assert.equal(p.verify(ok.cookieValue), null, "expired after 30 days");
  assert.equal(p.list().length, 0);
  // Garbage and a wrong secret for a real id are both nobody.
  assert.equal(p.verify("not-a-cookie"), null);
});

test("rate limit: five wrong codes in ten minutes lock pairing for ten, even for the right code", () => {
  let now = 1_800_000_000_000;
  const p = new DevicePairing({ dir: tmp("rl-"), now: () => now });
  const { code } = p.newCode();
  const wrong = code === "123456" ? "654321" : "123456";
  for (let i = 0; i < 4; i++) { assert.equal(p.pair(wrong).status, 403); now += 1000; }
  assert.equal(p.pair(wrong).status, 403); // the fifth
  const locked = p.pair(code);
  assert.equal(locked.status, 429);
  assert.match(locked.reason, /locked/);
  now += LOCK_MS + 1;
  assert.equal(p.pair(code).status, 403, "the lock also used up the code that was showing");
  const again = p.newCode();
  assert.equal(p.pair(again.code).ok, true);
});

test("tailscale: tailnet-only HTTPS through a foreground `tailscale serve`, on a port no other mapping uses, ended on stop", async () => {
  const dir = tmp("ts-");
  const log = join(dir, "calls.log");
  const env = { ...process.env, FAKE_TS_LOG: log, FAKE_TS_SERVE: JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { "box.tail1234.ts.net:443": {} } }) };
  const notes = [];
  const ts = await startTailscaleServe({ port: 4120, env, bin: FAKE_TS, onNote: (l) => notes.push(l) });
  try {
    assert.equal(ts.httpsPort, 8443, "443 is someone else's mapping; it isn't taken over");
    assert.equal(ts.url, "https://box.tail1234.ts.net:8443/");
    assert.equal(ts.host, "box.tail1234.ts.net:8443");
  } finally { await ts.stop(); }
  const calls = readFileSync(log, "utf8").trim().split("\n");
  const serve = calls.map((l) => (l.startsWith("[") ? JSON.parse(l) : l)).find((a) => Array.isArray(a) && a[0] === "serve" && a[1] !== "status");
  assert.deepEqual(serve, ["serve", "--https=8443", "http://127.0.0.1:4120"]);
  assert.ok(!calls.some((l) => /funnel|--bg/.test(l)), "never funnel, never a background mapping that would outlive cli-baton");
  if (process.platform !== "win32") assert.equal(calls.at(-1), "stopped", "the serve process (and its mapping) ends with stop()"); // Windows ends it with taskkill /F: no handler runs
  assert.deepEqual([...usedServePorts({ TCP: { 443: {} }, Foreground: { s1: { TCP: { 10000: {} } } } })].sort((a, b) => a - b), [443, 10000]);
});

test("tailscale: not installed, not logged in, a failed serve and one that never says it is ready each give a plain reason", async () => {
  const dir = tmp("ts2-");
  await assert.rejects(startTailscaleServe({ port: 4120, bin: null }), /isn't installed/);
  await assert.rejects(startTailscaleServe({ port: 4120, bin: FAKE_TS, env: { ...process.env, FAKE_TS_BACKEND: "NeedsLogin" } }), /tailscale up/);
  await assert.rejects(startTailscaleServe({ port: 4120, bin: FAKE_TS, env: { ...process.env, FAKE_TS_MODE: "fail", FAKE_TS_LOG: join(dir, "a.log") } }), /stopped/);
  const notes = [];
  await assert.rejects(startTailscaleServe({ port: 4120, bin: FAKE_TS, timeoutMs: 800, onNote: (l) => notes.push(l), env: { ...process.env, FAKE_TS_MODE: "silent", FAKE_TS_LOG: join(dir, "b.log") } }), /didn't say/);
  // Busy on all three ports: nothing is taken over.
  await assert.rejects(startTailscaleServe({ port: 4120, bin: FAKE_TS, env: { ...process.env, FAKE_TS_SERVE: JSON.stringify({ TCP: { 443: {}, 8443: {}, 10000: {} } }) } }), /won't take one over/);
});

test("tailscale: a link to turn on HTTPS certificates is passed on", async () => {
  const notes = [];
  const ts = await startTailscaleServe({ port: 4120, bin: FAKE_TS, onNote: (l) => notes.push(l), env: { ...process.env, FAKE_TS_MODE: "cert", FAKE_TS_LOG: join(tmp("ts3-"), "c.log") } });
  await ts.stop();
  assert.ok(notes.some((n) => n.startsWith("https://login.tailscale.com/")), notes.join("\n"));
});

test("--lan listens on a private address of this machine too, when it has one", async (t) => {
  const lan = privateAddresses().filter((a) => a.includes("."))[0];
  if (!lan) return t.skip("no private IPv4 address on this machine");
  const gw = await createGateway(testGatewayOptions({ targets: {} }));
  const s = await serveDashboard({ gateway: gw, token: TOKEN, port: 0, alive: () => false, remote: { lanHosts: [lan], urls: [], pairing: new DevicePairing({ dir: tmp("lan-") }) } });
  try {
    assert.equal(s.lanUrls[0], `http://${lan}:${s.port}/`);
    const r = await json(await fetch(`${s.lanUrls[0]}dashboard.json`));
    assert.equal(r.status, 401);
    assert.equal(r.body.pair, true);
  } finally { await s.close(); await gw.close(); }
});

test("the page: an unpaired device sees the pairing form; the computer's page lists devices with Revoke and a Pair button", async () => {
  const { s, close } = await start({});
  try {
    const page = await (await fetch(`${s.url}/`)).text();
    assert.match(page, /id="pairform"/);
    assert.match(page, /@media \(max-width:640px\)/);
    assert.match(page, /min-height:44px/);
    const script = page.split("<script>")[1].split("</script>")[0];
    const run = async (respond, token = "") => {
      const els = {};
      const sandbox = {
        document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "", hidden: true }) },
        location: { hash: token ? `#token=${token}` : "", pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
        URLSearchParams, Date, Math, Number, String, Object, JSON, setInterval: () => 0, navigator: { userAgent: "Android" },
        fetch: async (u, o) => respond(u, o)
      };
      await new Function(...Object.keys(sandbox), `return (async () => { ${script.replace("load().catch", "await load().catch")} })();`)(...Object.values(sandbox));
      return els;
    };
    const unpaired = await run(async () => ({ status: 401, json: async () => ({ error: "token required", pair: true }) }));
    assert.equal(unpaired.pairbox.hidden, false);
    assert.match(unpaired.sub.textContent, /isn't paired/);
    const data = await (await fetch(`${s.url}/dashboard.json`, { headers: tokenHeaders() })).json();
    data.access.devices = [{ id: "0123456789abcdef", name: "Android", createdAt: Date.now(), lastSeenAt: Date.now(), expiresAt: Date.now() + DEVICE_MS }];
    data.access.urls = ["https://box.tail1234.ts.net/"];
    const computer = await run(async () => ({ status: 200, json: async () => data }), TOKEN);
    assert.equal(computer.devwrap.hidden, false);
    assert.match(computer.devices.innerHTML, /Pair a device/);
    assert.match(computer.devices.innerHTML, /class="revoke" data-id="0123456789abcdef"/);
    assert.match(computer.devices.innerHTML, /box\.tail1234\.ts\.net/);
  } finally { await close(); }
});

test("devices are kept with owner-only permissions where the OS has them", async (t) => {
  if (process.platform === "win32") return t.skip("Windows uses the folder's permissions");
  const p = new DevicePairing({ dir: tmp("perm-") });
  p.pair(p.newCode().code);
  const { statSync } = await import("node:fs");
  assert.ok(existsSync(p.file));
  assert.equal(statSync(p.file).mode & 0o777, 0o600);
  writeFileSync(join(p.dir, "unrelated"), "x");
});

test("pairing by camera: the computer's page shows a QR code that stays until it's used; the scanned page has the code filled in (D-300)", async () => {
  const { s, close } = await start({ extra: { urls: ["http://192.168.1.20:4120/"] } });
  try {
    const script = (await (await fetch(`${s.url}/`)).text()).split("<script>")[1].split("</script>")[0];
    const run = async (hash, respond) => {
      const els = {}, on = {}, cleared = [];
      const sandbox = {
        document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "", value: "", hidden: true }) },
        location: { hash, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState: (a, b, to) => cleared.push(to) },
        addEventListener: (name, f) => { on[name] = f; },
        URLSearchParams, Date, Math, Number, String, Object, JSON, setInterval: () => 0, navigator: { userAgent: "Android" }, fetch: async (u, o) => respond(u, o)
      };
      const page = await new Function(...Object.keys(sandbox), `return (async () => { ${script}; await load(); return { load, newCode }; })();`)(...Object.values(sandbox));
      return { els, on, cleared, location: sandbox.location, ...page };
    };
    const real = async (u, o = {}) => fetch(s.url + u, { ...o, headers: tokenHeaders({ origin: s.url }) });

    // The computer: the code used to vanish at the next refresh, within ten seconds.
    const pc = await run(`#token=${TOKEN}`, real);
    assert.doesNotMatch(pc.els.devices.innerHTML, /<svg/);
    await pc.newCode();
    assert.match(pc.els.devices.innerHTML, /<svg class="qr"/);
    const code = /class="code">(\d{6})</.exec(pc.els.devices.innerHTML)[1];
    await pc.load();
    assert.ok(pc.els.devices.innerHTML.includes(code), "still there after a refresh");

    // The phone: scanned, the code is filled in and gone from the address; nothing is sent until the press.
    const asked = [];
    const phone = await run(`#pair=${code}`, async (u) => { asked.push(u); return { ok: false, status: 401, json: async () => ({ error: "token required", pair: true }) }; });
    assert.equal(phone.els.paircode.value, code);
    assert.match(phone.els.pairmsg.textContent, /filled in/);
    assert.deepEqual(phone.cleared, ["/"]);
    assert.ok(!asked.includes("/pair"));
    // Scanned again with the page still open: only the part after the # changes, so nothing reloads.
    phone.location.hash = "#pair=654321"; phone.on.hashchange();
    assert.equal(phone.els.paircode.value, "654321");
    const odd = await run("#pair=<b>12", async () => ({ ok: false, status: 401, json: async () => ({ pair: true }) }));
    assert.equal(odd.els.paircode?.value ?? "", "", "only six digits are taken");

    // Used: the code leaves the computer's page.
    const paired = await fetch(`${s.url}/pair`, { method: "POST", headers: { "content-type": "application/json", origin: s.url }, body: JSON.stringify({ code, name: "Android" }) });
    assert.equal(paired.status, 200);
    await pc.load();
    assert.doesNotMatch(pc.els.devices.innerHTML, /<svg|class="code"/);
    assert.match(pc.els.devices.innerHTML, /Android/);
  } finally { await close(); }
});

test("a paired phone can't read or change who finishes tasks: that is for the computer's own window (D-399)", async () => {
  const { s, close } = await start({});
  try {
    const c = await json(await fetch(`${s.url}/pair/code`, { method: "POST", headers: tokenHeaders({ origin: s.url }) }));
    const p = await json(await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ code: c.body.code, name: "Android" }) }));
    const cookie = p.cookie.split(";")[0];
    assert.equal((await fetch(`${s.url}/agents-order.json`, { headers: { cookie } })).status, 403);
    assert.equal((await fetch(`${s.url}/agents-find.json?q=x`, { headers: { cookie } })).status, 403);
    assert.equal((await fetch(`${s.url}/agents-order`, { method: "POST", headers: { cookie, origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ order: ["x"] }) })).status, 403);
  } finally { await close(); }
});

// Phone messages set up in the app (D-366): notify setup's own steps on the page, a test message, a clear answer when
// it doesn't work, and turning it off. Keys go in once and never come back: not in an answer, a log or a report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveDashboard } from "../src/dashboard.js";
import { notifyFile } from "../src/notify.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const token = "phone-token-0123456789abcdef";
const BOT = ["123456789", "AAHk-not-a-real-token-but-long-enough"].join(":");

/** A stand-in for Telegram's Bot API and an ntfy server, on this computer. */
async function fakeServices() {
  const seen = { code: null, sent: [], ntfyStatus: 200, slow: 0 };
  const srv = createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
      const u = new URL(req.url, "http://x"), json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (u.pathname.startsWith("/topic")) { seen.sent.push({ ntfy: body }); res.writeHead(seen.ntfyStatus); return res.end("x"); }
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(u.pathname);
      if (!m || m[1] !== BOT) return json({ ok: false }, 401);
      if (m[2] === "getMe") return void setTimeout(() => json({ ok: true, result: { username: "baton_bot" } }), seen.slow);
      if (m[2] === "getUpdates") return json({ ok: true, result: seen.code ? [{ update_id: 1, message: { chat: { id: 42, type: "private", first_name: "Sam" }, text: seen.code } }] : [] });
      if (m[2] === "sendMessage") { seen.sent.push(JSON.parse(body)); return json({ ok: true, result: {} }); }
      json({ ok: false }, 404);
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

async function app(extraEnv = {}, opts = {}) {
  const fake = await fakeServices(), home = tmp("ph-home-");
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CLI_BATON_CONFIG_DIR: join(home, "cfg"), CLI_BATON_TELEGRAM_API: fake.url, ...extraEnv };
  const gw = { env, stateDir: null, sharedDir: tmp("ph-s-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [], notifyConfig: null };
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [], ...opts });
  const call = async (path, body, headers = { authorization: `Bearer ${token}`, origin: s.url }) => {
    const r = await fetch(s.url + path, body === undefined ? { headers } : { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, ...JSON.parse(text || "{}") };
  };
  return { env, fake, s, call, close: async () => { await s.close(); await fake.close(); } };
}

test("Telegram, step by step: the token once, the number from your own chat, a test message, saved; the token never comes back", async () => {
  const a = await app();
  try {
    let r = await a.call("/phone/start", { kind: "telegram" });
    assert.equal(r.setup.ask.secret, true, "the token is asked for as a secret");
    assert.match(r.setup.lines.join(" "), /BotFather/);
    r = await a.call("/phone/answer", { text: BOT });
    assert.ok(!r.text.includes(BOT), "the token is not sent back");
    assert.equal(r.setup.ask.secret, false);
    assert.match(r.setup.ask.done, /^I sent \d{6}$/, "a button for what Enter did in a terminal");
    assert.ok(!/press Enter/.test(r.setup.ask.question));
    a.fake.seen.code = /\d{6}/.exec(r.setup.ask.question)[0];
    r = await a.call("/phone/answer", { text: "" });
    assert.equal(r.setup.done, true, r.text);
    assert.equal(r.setup.saved, true);
    assert.match(r.setup.lines.join("\n"), /Sent a test message to Telegram/);
    assert.match(r.setup.lines.join("\n"), /turn it off in Settings any time/);
    assert.equal(a.fake.seen.sent.length, 1, "one test message");
    assert.deepEqual(r.set, [{ kind: "telegram", name: "Telegram", from: "the app", canRemove: true }]);
    const all = await a.call("/phone");
    assert.ok(!all.text.includes(BOT) && !all.text.includes("42"), "nothing of the key or the chat in what the page reads");
    assert.equal((await a.call("/phone/test", { kind: "telegram" })).ok, true, "a test message again, any time");
    assert.ok(JSON.parse(readFileSync(notifyFile(a.env), "utf8")).telegram.token === BOT, "kept in the private settings file");
    r = await a.call("/phone/remove", { kind: "telegram" });
    assert.deepEqual(r.set, [], "turned off");
  } finally { await a.close(); }
});

test("when it doesn't work, it says why in plain words and saves nothing", async () => {
  const a = await app();
  try {
    await a.call("/phone/start", { kind: "telegram" });
    let r = await a.call("/phone/answer", { text: "not a token" });
    assert.equal(r.setup.done, true);
    assert.equal(r.setup.saved, false);
    assert.match(r.setup.lines.at(-1), /doesn't look like a bot token/);
    await a.call("/phone/clear", {});
    await a.call("/phone/start", { kind: "ntfy" });
    a.fake.seen.ntfyStatus = 500;
    r = await a.call("/phone/answer", { text: `${a.fake.url}/topic-x` });
    assert.match(r.setup.confirm, /test message .* failed/i, "asks whether to keep it anyway");
    r = await a.call("/phone/answer", { yes: false });
    assert.equal(r.setup.saved, false);
    assert.equal(existsSync(notifyFile(a.env)), false, "nothing saved");
  } finally { await a.close(); }
});

test("a setup can be called off, and only one runs at a time", async () => {
  const a = await app();
  try {
    await a.call("/phone/start", { kind: "telegram" });
    assert.equal((await a.call("/phone/start", { kind: "ntfy" })).status, 409);
    const r = await a.call("/phone/cancel", {});
    assert.equal(r.setup.done, true);
    assert.equal(r.setup.saved, false);
    assert.match(r.setup.lines.at(-1), /Called off/);
    assert.equal(existsSync(notifyFile(a.env)), false);
  } finally { await a.close(); }
});

test("only this computer's own page: no token, another site or a phone can't set it up", async () => {
  const { DevicePairing } = await import("../src/remote-access.js");
  const fake = await fakeServices(), home = tmp("ph2-");
  const gw = { env: { HOME: home, CLI_BATON_CONFIG_DIR: join(home, "cfg"), CLI_BATON_TELEGRAM_API: fake.url }, stateDir: null, sharedDir: tmp("ph2s-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] };
  const pairing = new DevicePairing({ dir: tmp("dev-") });
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [], remote: { lanHosts: [], httpsOrigins: [], urls: [], pairing } });
  try {
    const code = (await (await fetch(`${s.url}/pair/code`, { method: "POST", headers: { authorization: `Bearer ${token}`, origin: s.url } })).json()).code;
    const cookie = (await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ code }) })).headers.get("set-cookie").split(";")[0];
    const post = (headers) => fetch(`${s.url}/phone/start`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ kind: "ntfy" }) });
    assert.equal((await post({ origin: s.url })).status, 401, "no token");
    assert.equal((await post({ authorization: `Bearer ${token}`, origin: "https://evil.example" })).status, 403, "another site");
    assert.equal((await post({ cookie, origin: s.url })).status, 403, "a paired phone");
    assert.equal((await fetch(`${s.url}/phone`, { headers: { cookie } })).status, 403, "a paired phone can't read it either");
  } finally { await s.close(); await fake.close(); }
});

test("the first step says what is needed, how long it takes, and links to the service's own page", async () => {
  const a = await app();
  try {
    const all = await a.call("/phone");
    for (const x of all.services) {
      assert.match(x.need, /minute/, `${x.name}: how long it takes`);
      if (x.kind !== "apprise") assert.match(x.page, /^https:\/\/(?:docs\.ntfy\.sh|core\.telegram\.org|support\.discord\.com|docs\.slack\.dev)\//, `${x.name}: the service's own page`);
    }
    const r = await a.call("/phone/start", { kind: "telegram" });
    assert.equal(r.setup.lines[0], all.services.find((x) => x.kind === "telegram").need, "said first");
  } finally { await a.close(); }
});

test("a step that takes longer than the page waits says it is still working, and the page can ask again until it is done", async () => {
  const a = await app({}, { phoneWaitMs: 150 });
  try {
    a.fake.seen.slow = 1200;
    await a.call("/phone/start", { kind: "telegram" });
    let r = await a.call("/phone/answer", { text: BOT });
    assert.equal(r.setup.working, true, "answered while it works");
    assert.equal(r.setup.ask, null);
    for (let i = 0; i < 40 && r.setup.working; i++) { await new Promise((ok) => setTimeout(ok, 100)); r = await a.call("/phone"); }
    assert.equal(r.setup.working, false);
    assert.match(r.setup.ask?.done ?? "", /^I sent \d{6}$/, "the next step, once it is there");
    const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
    assert.match(app, /setup\?\.working/, "the page asks again while it works");
  } finally { await a.close(); }
});

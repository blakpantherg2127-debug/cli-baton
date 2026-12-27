// D-283: a phone message is worth a second try. One dropped connection lost "done" after hours of work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sendNotification } from "../src/notify.js";

const saved = { ntfy: "https://ntfy.sh/a-topic" }, msg = { project: "shop", status: "done", summary: "x" };
const cut = (code) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`read ${code}`), { code }) });
const server = (...answers) => { const f = async () => { const a = answers[Math.min(f.n++, answers.length - 1)]; if (a instanceof Error) throw a; return { ok: a < 300, status: a }; }; f.n = 0; return f; };
const send = (fetch) => sendNotification(msg, { env: {}, saved, fetch, retryMs: [1, 1] });

test("a dropped connection or a busy server is tried again, three times in all", async () => {
  let f = server(cut("ECONNRESET"), 200);
  assert.deepEqual(await send(f), [{ channel: "ntfy (ntfy.sh)", ok: true }]);
  assert.equal(f.n, 2);
  f = server(503, 502, 200);
  assert.equal((await send(f))[0].ok, true);
  f = server(cut("ECONNRESET"));
  const [r] = await send(f);
  assert.equal(f.n, 3);
  assert.equal(r.ok, false);
  assert.equal(r.error, "the connection was cut off (ECONNRESET), 3 tries");
});

test("a refusal isn't repeated, and the reason is in words", async () => {
  const f = server(404);
  assert.equal((await send(f))[0].error, "HTTP 404");
  assert.equal(f.n, 1, "the address is wrong: asking again changes nothing");
  assert.match((await send(server(cut("ENOTFOUND"))))[0].error, /^no internet connection, or no such address \(ENOTFOUND\), 3 tries$/);
  const cert = server(cut("CERT_HAS_EXPIRED"));
  assert.match((await send(cert))[0].error, /CERT_HAS_EXPIRED/);
  assert.equal(cert.n, 1, "a certificate that isn't trusted isn't tried again");
});

test("setting up Telegram survives a dropped connection too", async () => {
  const { chatThatSent } = await import("../src/notify-setup.js");
  let n = 0;
  const f = async () => { if (n++ === 0) throw cut("ECONNRESET"); return { ok: true, status: 200, json: async () => ({ ok: true, result: [{ message: { text: "123456", chat: { type: "private", id: 7, first_name: "Sam" } } }] }) }; };
  assert.deepEqual(await chatThatSent("123456", {}, f, "1:x"), { id: "7", name: "Sam" });
});

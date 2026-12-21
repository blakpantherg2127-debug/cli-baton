// `cli-baton events --test-webhook <url>` (D-187): one signed sample event, sent now, to check a
// receiver. A receiver on 127.0.0.1 checks the signature the way TROUBLESHOOTING.md shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { addWebhook, sendTestEvent } from "../src/webhooks.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));

/** The receiver from TROUBLESHOOTING.md, on a free port: 204 for a good signature, 401 otherwise. */
async function receiver(secret) {
  const got = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const ts = req.headers["x-cli-baton-timestamp"] ?? "";
      const want = Buffer.from(`sha256=${createHmac("sha256", secret()).update(`${ts}.${body}`).digest("hex")}`);
      const have = Buffer.from(String(req.headers["x-cli-baton-signature"] ?? ""));
      const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300;
      const ok = fresh && have.length === want.length && timingSafeEqual(have, want);
      got.push({ ok, headers: req.headers, body: JSON.parse(body) });
      res.statusCode = ok ? 204 : 401;
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/hook`, got, close: () => new Promise((r) => server.close(r)) };
}

test("sendTestEvent signs one sample event the receiver accepts, and says plainly when it can't", async () => {
  const dir = mkdtempSync(join(tmpdir(), "twh-"));
  let secret = "";
  const rx = await receiver(() => secret);
  try {
    assert.match((await sendTestEvent(dir, rx.url)).error, /isn't a saved webhook; add it first with `cli-baton events --webhook http:\/\/127\.0\.0\.1:\d+\/hook`/);
    ({ secret } = addWebhook(dir, rx.url));
    const r = await sendTestEvent(dir, rx.url);
    assert.deepEqual([r.ok, r.status], [true, 204]);
    assert.equal(rx.got.length, 1);
    assert.equal(rx.got[0].ok, true, "the signature checks out");
    assert.equal(rx.got[0].headers["x-cli-baton-test"], "1");
    assert.equal(rx.got[0].body.type, "done");
    assert.equal(rx.got[0].body.relay, "test");
    // A receiver with another secret refuses it, and that is reported.
    secret = "not-the-secret";
    const bad = await sendTestEvent(dir, rx.url);
    assert.deepEqual([bad.ok, bad.error], [false, "the receiver answered HTTP 401"]);
  } finally { await rx.close(); }
  const gone = await sendTestEvent(dir, rx.url, { timeoutMs: 3000 });
  assert.equal(gone.ok, false);
  assert.match(gone.error, /no connection|no answer/);
});

test("cli: events --test-webhook sends it and prints the answer; exit 1 when it fails", async () => {
  const home = mkdtempSync(join(tmpdir(), "twh-cli-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "state"), LOCALAPPDATA: join(home, "local") };
  const dir = process.platform === "win32" ? join(home, ".cli-baton", "state") : process.platform === "darwin" ? join(home, "Library", "Caches", "cli-baton") : join(home, "state", "cli-baton");
  let secret = "";
  const rx = await receiver(() => secret);
  const run = (...a) => new Promise((res) => { const c = spawn(process.execPath, [CLI, "events", ...a], { cwd: home, env }); let out = "", err = ""; c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { err += d; }); c.on("close", (code) => res({ code, out, err })); });
  try {
    ({ secret } = addWebhook(dir, rx.url));
    const ok = await run("--test-webhook", rx.url);
    assert.equal(ok.code, 0, ok.err);
    assert.match(ok.out, /Sent a signed test event .*: HTTP 204/);
    assert.equal(rx.got.at(-1).ok, true);
    const unknown = await run("--test-webhook", "https://hooks.example.com/nope");
    assert.equal(unknown.code, 1);
    assert.match(unknown.err, /isn't a saved webhook/);
  } finally { await rx.close(); }
});

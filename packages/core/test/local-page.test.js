// The local page and its token: what a web page or another program on the same computer can reach.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { serveDashboard } from "../src/dashboard.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const gw = () => ({ env: { HOME: tmp("lp-home-"), CLI_BATON_CONFIG_DIR: tmp("lp-cfg-") }, stateDir: null, sharedDir: tmp("lp-shared-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] });
const token = "local-page-token-0123456789abcdef";
/** A request with the Host header a browser sends for the address it was given. */
function get(url, path, host, headers = {}) {
  const u = new URL(url);
  return new Promise((ok, no) => {
    const r = request({ host: u.hostname, port: u.port, path, method: "GET", headers: { host, ...headers } }, (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => ok({ status: res.statusCode, body: b, headers: res.headers })); });
    r.on("error", no); r.end();
  });
}

test("a web page that renames itself to 127.0.0.1 (DNS rebinding) gets nothing from the local page, even its files", async () => {
  const s = await serveDashboard({ gateway: gw(), token, port: 0, cwds: () => [] });
  const port = new URL(s.url).port;
  try {
    for (const path of ["/", "/app", "/dashboard.json"]) {
      const r = await get(s.url, path, `rebind.example:${port}`, path.endsWith(".json") ? { authorization: `Bearer ${token}` } : {});
      assert.equal(r.status, 421, `${path} with another site's name answered ${r.status}`);
    }
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) assert.equal((await get(s.url, "/app", host)).status, 200, `${host} is this computer`);
  } finally { await s.close(); }
});

test("without the token nothing is read or done, and no other site may read an answer", async () => {
  const s = await serveDashboard({ gateway: gw(), token, port: 0, cwds: () => [] });
  const host = new URL(s.url).host;
  try {
    for (const path of ["/dashboard.json", "/tray.json", "/settings.json", "/setup.json"]) {
      assert.equal((await get(s.url, path, host)).status, 401, `${path} without the token`);
      assert.equal((await get(s.url, path, host, { authorization: "Bearer wrong-token-0123456789abcdef00" })).status, 401, `${path} with a wrong token`);
    }
    const r = await get(s.url, "/dashboard.json", host, { authorization: `Bearer ${token}`, origin: "https://evil.example" });
    assert.equal(r.headers["access-control-allow-origin"], undefined, "no other site may read the answer");
    const post = await fetch(s.url + "/pause", { method: "POST", headers: { authorization: `Bearer ${token}`, origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ paused: true }) });
    assert.equal(post.status, 403, "an action from another site's page is refused");
  } finally { await s.close(); }
});

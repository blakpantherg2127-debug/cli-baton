import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createGateway, GatewayError } from "../src/index.js";
import { serve, tokenMatches, httpStatusFor, resolveToken } from "../src/server.js";
import { fakeAdapter } from "../src/testing/index.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOKEN = "test-token-0123456789abcdef";
const a = fakeAdapter({ id: "f", respond: (req) => (req.schema ? '{"answer":5}' : "hello from fake") });
const down = fakeAdapter({ id: "down", respond: () => { throw new GatewayError("usage limit reached, resets in 2h", { code: "QUOTA_LIMIT" }); } });
const gw = await createGateway({ config: { targets: { f: { adapter: "f" }, d: { adapter: "down" } }, aliases: { best: ["f"], dead: ["d"] } }, adapters: [a, down], detect: false, stateDir: false, sharedStateDir: false, env: {} });
const s = await serve({ gateway: gw, token: TOKEN, port: 0 });
after(async () => { await s.close(); await gw.close(); });
const call = (path, { method = "GET", body, token = TOKEN, headers = {} } = {}) => fetch(s.url + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });

test("health is open; everything else needs the token", async () => {
  assert.equal((await call("/health", { token: null })).status, 200);
  assert.equal((await call("/v1/models", { token: null })).status, 401);
  assert.equal((await call("/v1/models", { token: "wrong-token-0123456789abc" })).status, 401);
  const m = await (await call("/v1/models")).json();
  assert.deepEqual(m.data.map((x) => x.id).sort(), ["@d", "@f", "best", "dead"]);
});

test("chat completions, json schema, and x_ extensions", async () => {
  const r = await (await call("/v1/chat/completions", { method: "POST", body: { model: "best", messages: [{ role: "user", content: "hi" }] } })).json();
  assert.equal(r.choices[0].message.content, "hello from fake");
  assert.equal(r.x_gateway.target, "f");
  const j = await (await call("/v1/chat/completions", { method: "POST", body: { model: "best", messages: [{ role: "user", content: "2+3" }], response_format: { type: "json_schema", json_schema: { schema: { type: "object", properties: { answer: { type: "integer" } } } } } } })).json();
  assert.equal(JSON.parse(j.choices[0].message.content).answer, 5);
  const ss = await (await call("/v1/chat/completions", { method: "POST", body: { model: "best", x_session_id: "web-1", messages: [{ role: "user", content: "remember 7" }] } })).json();
  assert.equal(ss.x_gateway.session_id, "web-1");
  assert.equal((await (await call("/v1/sessions/web-1")).json()).turns.length, 2);
});

test("streaming returns OpenAI-style SSE chunks", async () => {
  const res = await call("/v1/chat/completions", { method: "POST", body: { model: "best", stream: true, messages: [{ role: "user", content: "hi" }] } });
  const text = await res.text();
  const content = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices[0]?.delta?.content ?? "").join("");
  assert.equal(content, "hello from fake");
  assert.match(text, /data: \[DONE\]/);
});

test("errors map to HTTP statuses with code, hint and Retry-After", async () => {
  const bad = await call("/v1/chat/completions", { method: "POST", body: { model: "nope", messages: [{ role: "user", content: "x" }] } });
  assert.equal(bad.status, 404);
  assert.equal((await bad.json()).error.code, "UNKNOWN_MODEL");
  const dead = await call("/v1/chat/completions", { method: "POST", body: { model: "dead", messages: [{ role: "user", content: "x" }] } });
  assert.equal(dead.status, 503);
  assert.ok(Number(dead.headers.get("retry-after")) > 0);
  const e = (await dead.json()).error;
  assert.equal(e.code, "ALL_TARGETS_COOLING");
  assert.ok(e.hint);
  assert.equal((await call("/v1/chat/completions", { method: "POST", body: { model: "best", tools: [], messages: [{ role: "user", content: "x" }] } })).status, 400);
  assert.equal((await call("/v1/chat/completions", { method: "POST", body: { model: "best", x_mode: "agent", messages: [{ role: "user", content: "x" }] } })).status, 400, "agent mode needs --allow-agent");
  assert.equal((await call("/v1/models", { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal(httpStatusFor(new Error("x")), 500);
  assert.equal(httpStatusFor(new GatewayError("t", { code: "TIMEOUT" })), 504);
});

test("refuses non-loopback hosts and short tokens; token helpers", async () => {
  await assert.rejects(serve({ gateway: gw, token: TOKEN, host: "0.0.0.0", port: 0 }), (e) => e.code === "CONFIG_INVALID");
  await assert.rejects(serve({ gateway: gw, token: "short", port: 0 }), (e) => e.code === "CONFIG_INVALID");
  assert.ok(tokenMatches(`Bearer ${TOKEN}`, TOKEN));
  assert.ok(!tokenMatches("Bearer nope", TOKEN));
  const dir = mkdtempSync(join(tmpdir(), "cligw-tok-"));
  const t1 = resolveToken({ env: {}, dir });
  assert.ok(t1.generated && t1.token.length >= 24);
  assert.equal(resolveToken({ env: {}, dir }).token, t1.token);
  assert.equal(resolveToken({ env: { CLI_BATON_TOKEN: "from-env-0123456789" }, dir }).token, "from-env-0123456789");
});

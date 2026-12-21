// The HTTP adapters' streaming paths and the shared helpers they use (src/adapters/http.js):
// SSE and NDJSON readers, error mapping, Retry-After; streaming through OpenAI-compatible, Gemini
// API and Ollama; DeepSeek's detection; and how a CLI path is resolved (src/process.js). These were
// the least-covered files in CI's coverage step. A local fake server stands in for every API.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSse, readNdjson, httpError, retryAfterMs, networkError, openStream, rateLimitSignal } from "../src/adapters/http.js";
import { createFakeHttp } from "../src/testing/fake-http.js";
import { createGateway, GatewayError } from "../src/index.js";
import deepseek from "../src/adapters/deepseek.js";
import { npmShimTarget, resolveCommand } from "../src/process.js";

/** A response whose body arrives in the given chunks (strings), like a real stream. */
const chunked = (parts) => ({ body: (async function* () { for (const p of parts) yield new TextEncoder().encode(p); })() });
const collect = async (it) => { const out = []; for await (const x of it) out.push(x); return out; };
const ctx = { redact: (s) => s, now: () => 1_000_000, signal: null };
const headers = (h) => ({ get: (k) => h[k.toLowerCase()] ?? null });

test("SSE: events split across chunks, CRLF, comments and bad lines are handled, and [DONE] ends it", async () => {
  const got = await collect(readSse(chunked(['data: {"a":', '1}\r\n\r\n: keep-alive\n', 'event: x\ndata: not json\n', 'data: {"b":2}\n', "data: [DONE]\n", 'data: {"c":3}\n'])));
  assert.deepEqual(got, [{ a: 1 }, { b: 2 }]);
});

test("NDJSON: lines split across chunks, blank and bad lines skipped, a last line without a newline kept", async () => {
  const got = await collect(readNdjson(chunked(['{"a":1}\n\n{"b"', ':2}\nnope\n', '{"done":true}'])));
  assert.deepEqual(got, [{ a: 1 }, { b: 2 }, { done: true }]);
});

test("HTTP errors map to the right codes, with Retry-After and a redacted message", () => {
  const err = (status, message, h = {}) => httpError({ status, headers: headers(h) }, { error: { message } }, "", "api", { ...ctx, redact: (s) => s.replace("sk-secret", "[redacted]") });
  assert.equal(err(401, "bad key").code, "AUTH_REQUIRED");
  assert.equal(err(403, "forbidden").code, "AUTH_REQUIRED");
  assert.equal(err(402, "pay up").code, "INSUFFICIENT_BALANCE");
  assert.equal(err(400, "insufficient_balance on your account").code, "INSUFFICIENT_BALANCE");
  assert.equal(err(404, "no such model").code, "MODEL_NOT_FOUND");
  assert.equal(err(408, "slow").code, "TIMEOUT");
  assert.equal(err(500, "boom").code, "BACKEND_UNAVAILABLE");
  assert.equal(err(400, "This model's maximum context length is 8192 tokens").code, "PROMPT_TOO_LARGE");
  assert.equal(err(400, "bad request").code, "BACKEND_ERROR");
  const q = err(429, "You exceeded your current quota", { "retry-after": "40" });
  assert.equal(q.code, "QUOTA_LIMIT");
  assert.equal(q.untilMs, 1_000_000 + 40_000);
  const r = err(429, "Too many requests", { "retry-after": "7" });
  assert.equal(r.code, "RATE_LIMITED");
  assert.equal(r.untilMs, 1_000_000 + 7_000);
  assert.match(r.message, /HTTP 429: Too many requests \(retry-after: 7\)/);
  assert.match(err(401, "key sk-secret is wrong").message, /\[redacted\]/);
  assert.match(httpError({ status: 500, headers: headers({}) }, null, "<html>down</html>", "api", ctx).message, /<html>down<\/html>/, "a non-JSON body is the message");
});

test("Retry-After: seconds, an HTTP date in the future, and nothing else", () => {
  const now = Date.parse("2026-12-21T08:00:00Z");
  assert.equal(retryAfterMs("2.5", now), now + 2500);
  assert.equal(retryAfterMs("Mon, 21 Dec 2026 08:01:00 GMT", now), now + 60000);
  assert.equal(retryAfterMs("Mon, 21 Dec 2026 07:59:00 GMT", now), null, "a date in the past");
  assert.equal(retryAfterMs("soon", now), null);
  assert.equal(retryAfterMs(null, now), null);
});

test("rate-limit headers warn under 10% and are critical under 3%", () => {
  assert.equal(rateLimitSignal(headers({ "x-ratelimit-remaining-requests": "50", "x-ratelimit-limit-requests": "100" })), null);
  assert.equal(rateLimitSignal(headers({ "x-ratelimit-remaining-requests": "5", "x-ratelimit-limit-requests": "100" })).level, "warn");
  assert.equal(rateLimitSignal(headers({ "x-ratelimit-remaining-requests": "5", "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-tokens": "100", "x-ratelimit-limit-tokens": "10000" })).level, "critical");
  assert.equal(rateLimitSignal(null), null);
});

test("network failures: cancelled, timed out, or the backend unreachable", () => {
  const ac = new AbortController(); ac.abort();
  assert.equal(networkError(new Error("x"), { ...ctx, signal: ac.signal }, "api").code, "CANCELLED");
  assert.equal(networkError(Object.assign(new Error("t"), { name: "TimeoutError" }), ctx, "api").code, "TIMEOUT");
  const down = networkError(Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }), ctx, "api");
  assert.equal(down.code, "BACKEND_UNAVAILABLE");
  assert.match(down.message, /ECONNREFUSED/);
  const own = new GatewayError("already", { code: "QUOTA_LIMIT" });
  assert.equal(networkError(own, ctx, "api"), own);
});

test("openStream: an error status before the stream is an error with its code; a refused connection too", async () => {
  const fetch = async () => ({ ok: false, status: 503, headers: headers({}), text: async () => JSON.stringify({ error: { message: "overloaded" } }) });
  await assert.rejects(openStream({ ...ctx, fetch }, "http://x", { body: {}, label: "api" }), (e) => e.code === "BACKEND_UNAVAILABLE" && /overloaded/.test(e.message));
  const refused = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };
  await assert.rejects(openStream({ ...ctx, fetch: refused }, "http://x", { body: {}, label: "api" }), (e) => e.code === "BACKEND_UNAVAILABLE");
});

const http = await createFakeHttp();
after(() => http.close());
const gateway = (targets) => createGateway({ detect: false, stateDir: false, sharedStateDir: false, env: { FAKE_KEY: "k" }, config: { targets } });

test("streaming through OpenAI-compatible, Gemini API and Ollama yields the text in parts, then the result", async () => {
  http.setMode("ok");
  const gw = await gateway({
    o: { adapter: "openai-compatible", baseUrl: `${http.url}/v1`, apiKeyEnv: "FAKE_KEY", model: "gpt-test" },
    g: { adapter: "gemini-api", baseUrl: `${http.url}/v1beta`, apiKeyEnv: "FAKE_KEY", model: "gemini-test" },
    l: { adapter: "ollama", baseUrl: http.url, model: "llama3.2:3b" }
  });
  try {
    for (const t of ["o", "g", "l"]) {
      let text = "", deltas = 0, result = null;
      for await (const ev of gw.stream(`@${t}`, "Say hello to the stream test")) {
        if (ev.type === "text") { deltas++; text += ev.delta; }
        if (ev.type === "done") result = ev.result;
      }
      assert.match(text, /^fake http: Say hello to the stream test/, `${t} streamed the text`);
      assert.ok(deltas >= 1, `${t} streamed in parts`);
      assert.equal(result?.text, text, `${t} ended with the whole text as its result`);
    }
    const sent = http.state.requests.slice(-3);
    assert.equal(sent[0].body.stream, true);
    assert.match(sent[1].url, /streamGenerateContent\?alt=sse/);
    assert.equal(sent[2].body.stream, true);
  } finally { await gw.close(); }
});

test("a stream that brings no text is EMPTY_OUTPUT, and a 429 before the stream is a quota wall", async () => {
  const gw = await gateway({ l: { adapter: "ollama", baseUrl: http.url, model: "llama3.2:3b" }, o: { adapter: "openai-compatible", baseUrl: `${http.url}/v1`, apiKeyEnv: "FAKE_KEY", model: "gpt-test" } });
  try {
    http.setMode("empty");
    await assert.rejects(collect(gw.stream("@l", "hi")), (e) => (e.attempts?.[0]?.code ?? e.code) === "EMPTY_OUTPUT");
    http.setMode("quota");
    await assert.rejects(collect(gw.stream("@o", "hi")), (e) => (e.attempts?.[0]?.code ?? e.code) === "QUOTA_LIMIT");
  } finally { http.setMode("ok"); await gw.close(); }
});

test("DeepSeek is offered only with its key, with both models, and its base URL when set", async () => {
  assert.deepEqual(await deepseek.detect({ env: {} }), []);
  const two = await deepseek.detect({ env: { DEEPSEEK_API_KEY: "k" } });
  assert.deepEqual(two.map((t) => [t.id, t.model, t.tier, t.baseUrl]), [["deepseek-chat", "deepseek-chat", "cheap", undefined], ["deepseek-reasoner", "deepseek-reasoner", "balanced", undefined]]);
  const custom = await deepseek.detect({ env: { DEEPSEEK_API_KEY: "k", DEEPSEEK_BASE_URL: "https://proxy.example/ds" } });
  assert.ok(custom.every((t) => t.baseUrl === "https://proxy.example/ds" && t.provider === "deepseek"));
});

test("a .js entry runs through this Node; an npm .cmd shim is followed to its .js or .exe; anything else is not", () => {
  assert.deepEqual(resolveCommand("/x/cli.mjs", ["a"]), { command: process.execPath, args: ["/x/cli.mjs", "a"] });
  assert.deepEqual(resolveCommand("/usr/bin/git", ["status"]), { command: "/usr/bin/git", args: ["status"] }, "a native program runs directly");
  const dir = mkdtempSync(join(tmpdir(), "shim-"));
  // A shim names its target with backslashes. On Windows that is a path; elsewhere it is one file
  // name, which is enough to read how the shim is parsed (the shim itself is only run on Windows).
  const place = (rel) => {
    const p = process.platform === "win32" ? join(dir, ...rel.split("\\")) : join(dir, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, "");
    return p;
  };
  const js = place("node_modules\\@openai\\codex\\bin\\codex.js");
  writeFileSync(join(dir, "codex.cmd"), '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  assert.equal(npmShimTarget(join(dir, "codex.cmd")), js, "the .js entry, not node.exe");
  const exe = place("node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe");
  writeFileSync(join(dir, "claude.cmd"), '@ECHO off\r\n"%~dp0\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n');
  assert.equal(npmShimTarget(join(dir, "claude.cmd")), exe, "a shim around a native .exe");
  writeFileSync(join(dir, "gone.cmd"), '"%dp0%\\node_modules\\missing\\cli.js" %*\r\n');
  assert.equal(npmShimTarget(join(dir, "gone.cmd")), null, "its target must exist");
  writeFileSync(join(dir, "other.cmd"), "@echo off\r\npython -m thing %*\r\n");
  assert.equal(npmShimTarget(join(dir, "other.cmd")), null, "not an npm shim");
  assert.equal(npmShimTarget(join(dir, "nope.cmd")), null, "no such file");
});

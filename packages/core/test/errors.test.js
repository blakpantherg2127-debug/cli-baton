import { test } from "node:test";
import assert from "node:assert/strict";
import { parseResetTime, classifyError, classifyText, parseDuration, GatewayError, ERROR_CODES, ERROR_CLASSES, describeError } from "../src/errors.js";

const NOW = new Date(2026, 9, 11, 13, 0, 0);

test("agy weekly reset text parses to an absolute time", () => {
  const t = parseResetTime("Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 163h20m53s.", NOW);
  assert.equal(t - NOW.getTime(), (163 * 3600 + 20 * 60 + 53) * 1000);
});

test("claude session limit clock time rolls to the next occurrence", () => {
  const t = new Date(parseResetTime("You've hit your session limit · resets 5:10am", NOW));
  assert.deepEqual([t.getDate(), t.getHours(), t.getMinutes()], [12, 5, 10]);
  const later = new Date(parseResetTime("You've hit your session limit · resets 3:15pm (Africa/Cairo)", NOW));
  assert.deepEqual([later.getDate(), later.getHours()], [11, 15]);
});

test("codex usage limit time parses, with and without a date", () => {
  const t = new Date(parseResetTime("You've hit your usage limit. Upgrade to Pro … or try again at 4:42 AM.", NOW));
  assert.deepEqual([t.getDate(), t.getHours(), t.getMinutes()], [12, 4, 42]);
  const d = new Date(parseResetTime("try again at Oct 14th, 2026 4:42 PM", NOW));
  assert.deepEqual([d.getMonth(), d.getDate(), d.getHours()], [9, 14, 16]);
  assert.equal(parseResetTime("try again at Oct 1st, 2026 4:42 PM", NOW), null, "explicit past date is not a future reset");
});

test("24h clocks, retry-after headers and Gemini RetryInfo parse", () => {
  const c = new Date(parseResetTime("limit reached, resets at 17:10", NOW));
  assert.deepEqual([c.getHours(), c.getMinutes()], [17, 10]);
  assert.equal(parseResetTime("retry-after: 20", NOW) - NOW.getTime(), 20000);
  assert.equal(parseResetTime('"retryDelay": "37s"', NOW) - NOW.getTime(), 37000);
  assert.equal(parseResetTime("nothing here", NOW), null);
  assert.equal(parseDuration("2 hours 5 minutes"), 125 * 60000);
  assert.equal(parseDuration("1d 30s"), 86400000 + 30000);
});

test("classification: classes, codes and cooldowns", () => {
  const now = NOW.getTime();
  const q = classifyError(new Error("You've hit your usage limit … try again at 4:42 AM"), { now });
  assert.deepEqual([q.cls, q.code, q.parsedReset], ["quota", "QUOTA_LIMIT", true]);
  const qf = classifyError(new Error("429 Too Many Requests"), { now });
  assert.deepEqual([qf.cls, qf.code, qf.untilMs - now], ["quota", "RATE_LIMITED", 1800000]);
  assert.equal(classifyError(new Error("HTTP 402: Insufficient Balance"), { now }).code, "INSUFFICIENT_BALANCE");
  assert.equal(classifyError(new Error("Not logged in · Please run /login"), { now }).code, "AUTH_REQUIRED");
  assert.equal(classifyError(new Error("model gpt-x does not exist"), { now }).code, "MODEL_NOT_FOUND");
  assert.equal(classifyError(new Error("spawn claude ENOENT"), { now }).code, "CLI_NOT_FOUND");
  const tr = classifyError(new Error("HTTP 503 UNAVAILABLE high demand"), { now });
  assert.deepEqual([tr.cls, tr.untilMs - now], ["transient", 300000]);
  const to = classifyError(new GatewayError("x timed out", { code: "TIMEOUT" }), { now });
  assert.deepEqual([to.cls, to.untilMs - now], ["timeout", 120000]);
  const odd = classifyError(new Error("something odd"), { now });
  assert.deepEqual([odd.cls, odd.code, odd.untilMs], ["other", "BACKEND_ERROR", null]);
  assert.equal(classifyError(new GatewayError("x", { code: "BAD_JSON" }), { now }).untilMs, null);
});

test("adapter parseReset hook wins, core parser is the fallback", () => {
  const now = NOW.getTime();
  const c = classifyError(new Error("quota exceeded; window ends T+90"), { now, parseReset: () => now + 90000 });
  assert.equal(c.untilMs - now, 90000);
  const f = classifyError(new Error("quota exceeded, resets in 2m"), { now, parseReset: () => null });
  assert.equal(f.untilMs - now, 120000);
});

test("every error code has a known class and a non-empty hint", () => {
  for (const [code, { cls, hint }] of Object.entries(ERROR_CODES)) {
    assert.ok(ERROR_CLASSES.includes(cls), `${code} class ${cls}`);
    assert.ok(hint && hint.length > 20, `${code} hint`);
    const e = new GatewayError("m", { code });
    assert.equal(e.cls, cls);
    assert.equal(e.hint, hint);
    assert.equal(JSON.parse(JSON.stringify(e)).code, code);
  }
  for (const t of ["429", "usage limit", "402 payment required", "401", "ETIMEDOUT", "503", "weird"]) assert.ok(ERROR_CODES[classifyText(t).code]);
});

test("docs/TROUBLESHOOTING.md lists every error code", async () => {
  const { readFileSync } = await import("node:fs");
  const doc = readFileSync(new URL("../../../docs/TROUBLESHOOTING.md", import.meta.url), "utf8");
  const { ERROR_CODES } = await import("../src/errors.js");
  for (const code of Object.keys(ERROR_CODES)) assert.ok(doc.includes(`\`${code}\``), code);
});

test("Gemini quota messages seen for real are QUOTA_LIMIT, not generic errors", async () => {
  const { classifyText } = await import("../src/errors.js");
  assert.equal(classifyText("acp agent session/prompt failed: You have exhausted your daily quota on this model.").code, "QUOTA_LIMIT");
  // What Google's work accounts get most, and an API key without credit (from the real Gemini CLI 0.74.0).
  assert.equal(classifyText("You have exhausted your capacity on this model. Your quota will reset after 3h12m5s.").code, "QUOTA_LIMIT");
  for (const t of ["Connection reset after 30 seconds of inactivity", "Stream reset after 3 retries"]) assert.notEqual(classifyText(t).code, "QUOTA_LIMIT", t);
  assert.equal(parseResetTime("You have exhausted your capacity on this model. Your quota will reset after 3h12m5s.", new Date(0)), (3 * 3600 + 12 * 60 + 5) * 1000);
  assert.equal(classifyText("Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing.").code, "INSUFFICIENT_BALANCE");
  assert.equal(classifyText("No capacity available for model gemini-3-pro on the server").cls, "transient");
  assert.equal(classifyText("An unexpected critical error occurred: Resource has been exhausted (e.g. check quota). (Status: 429)").code, "QUOTA_LIMIT");
});

test("a sign-in failure keeps the backend's own fix hint: shown per target, and still there while it is unavailable", async () => {
  const { createGateway, defineAdapter } = await import("../src/index.js");
  const FIX = "Run `gemini`, type /auth and choose \"Use Gemini API Key\".";
  const gem = defineAdapter({ id: "gem", kind: "cli", capabilities: () => ({ contextWindow: 1000, maxOutput: 100, tokenFamily: "generic", cost: { billing: "subscription" } }), async invoke() { throw new GatewayError("gemini: Google sign-in is no longer supported", { code: "AUTH_REQUIRED", hint: FIX }); } });
  const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, env: {}, adapters: [gem], config: { targets: { g: { adapter: "gem", provider: "google" } }, aliases: { x: ["g"] } } });
  try {
    for (const round of ["first call", "while unavailable"]) {
      const e = await gw.run("x", "hi").then(() => null, (err) => err);
      assert.equal(e.code, "ALL_TARGETS_UNAVAILABLE", `${round}: waiting does not fix a sign-in problem`);
      const text = describeError(e);
      assert.match(text, /^\[ALL_TARGETS_UNAVAILABLE\]/);
      assert.match(text, /\n {2}g: AUTH_REQUIRED: gemini: Google sign-in is no longer supported/, round);
      assert.ok(text.includes(`    hint: ${FIX}`), `${round}: the backend's fix is shown, not only "run doctor"`);
    }
  } finally { await gw.close(); }
  assert.equal(describeError(new GatewayError("plain", { code: "INVALID_REQUEST", hint: "do x" })), "[INVALID_REQUEST] plain\nhint: do x");
});

// What companies answer through OpenCode, Pi or an API key (D-412), from their own pages and OpenCode's source.
test("a limit in other companies' words is a limit, and a busy moment isn't", () => {
  for (const [code, t] of [
    ["QUOTA_LIMIT", "You exceeded your current quota, please check your plan and billing details."], ["QUOTA_LIMIT", "insufficient_quota"], ["QUOTA_LIMIT", "Free usage exceeded"], ["QUOTA_LIMIT", "You have exceeded your premium request allowance."],
    ["QUOTA_LIMIT", "Key limit exceeded (daily limit). Manage it using https://openrouter.ai/settings/keys"], ["QUOTA_LIMIT", "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day"],
    ["INSUFFICIENT_BALANCE", "Insufficient credits. Add more using https://openrouter.ai/settings/credits"], ["INSUFFICIENT_BALANCE", "Insufficient funds"],
    ["RATE_LIMITED", "Rate limit exceeded: free-models-per-min."], ["RATE_LIMITED", "Too Many Requests"], ["BACKEND_UNAVAILABLE", "Overloaded"], ["BACKEND_ERROR", "prompt is too long: 210000 tokens > 200000 maximum"], ["BACKEND_ERROR", "maximum context length exceeded"]
  ]) assert.equal(classifyText(t).code, code, t);
});

test("a reset in written-out units counts all of them", () => {
  for (const [minutes, t] of [[130, "It will reset in 2 hours 10 minutes."], [130, "resets in 2 hours and 10 minutes"], [1620, "Resets in 1 day 3 hours"], [120, "resets in 2 hours"], [130, "resets in 2h 10m"]]) assert.equal((parseResetTime(t, NOW) - NOW.getTime()) / 60000, minutes, t);
});

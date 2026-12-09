import { test } from "node:test";
import assert from "node:assert/strict";
import { createRedactor, redactDeep } from "../src/redact.js";

// Fake key shapes are assembled at runtime so the repo's secret scanner never sees a literal.
const G1 = "AI" + "za" + "FAKEFAKEFAKEFAKEFAKE0000001";
const G2 = "AI" + "za" + "FAKEFAKEFAKEFAKEFAKE0000002";
const SK = ["sk", "ant", "abcdefghijklmnopqrstu"].join("-");
const GH = ["ghp", "abcdefghijklmnopqrstuvwxyz0123"].join("_");
const env = { GEMINI_API_KEYS: `${G1},${G2}`, MY_SERVICE_TOKEN: "tok_live_abcdefgh12345678", HOME: "/home/u" };

test("known env secrets and common key shapes are redacted", () => {
  const redact = createRedactor({ env });
  const s = redact(`keys ${G2} and tok_live_abcdefgh12345678; ${SK}; Authorization: Bearer abcdefghijklmnopqrstuvwxyz; https://x/?key=zzzzzzzzzz&q=1; ${GH}; "api_key": "s3cr3tvalue99"`);
  for (const leak of ["AIzaFAKE", "tok_live", "sk-ant-abc", "abcdefghijklmnopqrstuvwxyz", "zzzzzzzzzz", "ghp_abc", "s3cr3tvalue99"]) assert.ok(!s.includes(leak), `${leak} leaked: ${s}`);
  assert.ok(s.includes("q=1"));
});

test("deep redaction covers nested strings and secret-named fields", () => {
  const redact = createRedactor({ env });
  const out = redactDeep({ a: ["x tok_live_abcdefgh12345678"], nested: { apiKey: "plainvalue123", tokensEst: 42, text: "ok" } }, redact);
  assert.equal(out.a[0], "x <redacted>");
  assert.equal(out.nested.apiKey, "<redacted>");
  assert.equal(out.nested.tokensEst, 42);
  assert.equal(out.nested.text, "ok");
});

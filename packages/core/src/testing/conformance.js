// Adapter conformance kit. Registers node:test cases that every adapter must pass:
//   capabilities are valid · invoke returns text + usage · schema requests yield valid JSON ·
//   quota / auth / transient failures classify correctly (and quota resets parse) ·
//   malformed output is a bad-output or backend error, never a crash · abort and timeout stop the
//   call (CLI adapters: the whole process tree, checked by pid) · secrets never leak into errors.
//
// Usage (third-party adapter):
//   import { runAdapterConformance } from "cli-baton/testing";
//   runAdapterConformance({ adapter, target: { id: "x", model: "m" }, setMode: (mode) => {...}, env, kind: "cli" | "http", pids? })
// `setMode(mode)` must make the next call behave as: ok | quota | auth | transient | garbage | hang.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createGateway } from "../gateway.js";
import { capabilitiesOf, DEFAULT_CAPABILITIES } from "../adapter.js";
import { pidAlive } from "../process.js";
import { ERROR_CODES } from "../errors.js";

const SECRET = ["sk", "conformance", "SECRETSECRET1234567890"].join("-");

export function runAdapterConformance({ adapter, target, setMode, env = {}, pids, name = adapter.id, skip = [] }) {
  const mk = async (extra = {}) => createGateway({
    config: { targets: { t: { adapter: adapter.id, ...target } }, aliases: { a: ["t"] }, ...extra },
    adapters: [adapter], detect: false, stateDir: false, sharedStateDir: false,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, CONFORMANCE_KEY: SECRET, ...env }
  });
  const t = (title, fn) => test(`[${name}] ${title}`, { skip: skip.includes(title) }, fn);

  t("capabilities are valid", () => {
    const c = capabilitiesOf(adapter, { id: "t", adapter: adapter.id, ...target });
    for (const k of Object.keys(DEFAULT_CAPABILITIES)) assert.ok(k in c, `capability ${k}`);
    assert.ok(Number.isInteger(c.contextWindow) && c.contextWindow > 0);
    assert.ok(["native", "prompt"].includes(c.structuredOutput));
    assert.ok(["metered", "subscription", "free"].includes(c.cost.billing));
    assert.ok(["target", "provider"].includes(c.quotaScope));
  });

  t("invoke returns text and usage", async () => {
    setMode("ok");
    const gw = await mk();
    const r = await gw.run("a", "Say something.");
    assert.ok(r.text.length > 0);
    assert.ok(r.usage.input > 0 && r.usage.output > 0);
    await gw.close();
  });

  t("schema requests return valid JSON", async () => {
    setMode("ok");
    const gw = await mk();
    const schema = { type: "object", additionalProperties: false, required: ["answer"], properties: { answer: { type: "integer" } } };
    const r = await gw.run("a", "What is 2+3?", { schema });
    assert.equal(typeof r.data.answer, "number");
    await gw.close();
  });

  for (const [mode, cls] of [["quota", "quota"], ["auth", "auth"], ["transient", "transient"]]) {
    t(`${mode} failures classify as ${cls} and cool the target`, async () => {
      setMode(mode);
      const gw = await mk();
      const err = await gw.run("a", "hi").then(() => null, (e) => e);
      assert.ok(err, "expected a failure");
      const a = err.attempts?.[0];
      assert.equal(a?.cls, cls, `got ${a?.cls} (${a?.code}): ${a?.reason}`);
      assert.ok(ERROR_CODES[a.code], `known code ${a.code}`);
      assert.ok(a.until > Date.now(), "cooldown set");
      if (cls === "quota") assert.equal(a.parsedReset, true, `reset text should parse: ${a.reason}`);
      assert.equal(gw.status().targets[0].state === "ready", false);
      await gw.close();
    });
  }

  t("malformed output is reported, not thrown raw", async () => {
    setMode("garbage");
    const gw = await mk();
    const err = await gw.run("a", "hi", { schema: { type: "object" } }).then(() => null, (e) => e);
    assert.ok(err?.attempts?.[0], "an attempt is recorded");
    assert.ok(["bad-output", "other", "transient"].includes(err.attempts[0].cls), `class ${err.attempts[0].cls}`);
    await gw.close();
  });

  t("abort stops the call (and the process tree)", async () => {
    setMode("hang");
    const gw = await mk();
    const ac = new AbortController();
    const p = gw.run("a", "hi", { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 700));
    ac.abort();
    const t0 = Date.now();
    const err = await p.then(() => null, (e) => e);
    assert.equal(err?.code, "CANCELLED");
    assert.ok(Date.now() - t0 < 6000, "stops promptly");
    for (const { parent, child } of pids?.() ?? []) {
      await waitFor(() => !pidAlive(parent) && !pidAlive(child));
      assert.ok(!pidAlive(parent) && !pidAlive(child), `orphan left: ${parent}/${child}`);
    }
    await gw.close();
  });

  t("timeout stops the call", async () => {
    setMode("hang");
    const gw = await mk();
    const err = await gw.run("a", "hi", { timeoutMs: 800 }).then(() => null, (e) => e);
    assert.equal(err?.attempts?.[0]?.cls, "timeout");
    await gw.close();
  });

  t("secrets in the environment never appear in errors", async () => {
    setMode("auth");
    const gw = await mk();
    const events = [];
    gw.on("*", (e) => events.push(e));
    const err = await gw.run("a", `my key is ${SECRET}`).then(() => null, (e) => e);
    const blob = JSON.stringify([err, err?.attempts, events]);
    assert.ok(!blob.includes(SECRET), "secret leaked");
    await gw.close();
  });
}

async function waitFor(fn, ms = 6000) { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); } }

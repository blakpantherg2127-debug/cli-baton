import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeConfig, defaultAliases, readConfigFile, findConfigFile } from "../src/config.js";
import { StateStore } from "../src/state.js";
import { builtinAdapters } from "../src/adapters/index.js";
import { defineAdapter, capabilitiesOf } from "../src/adapter.js";
import { createGateway } from "../src/index.js";
import { parseCodexEvents } from "../src/adapters/codex.js";
import { parseAgyModels } from "../src/adapters/agy.js";
import { buildGeminiBody } from "../src/adapters/gemini-api.js";
import { rateLimitSignal, retryAfterMs } from "../src/adapters/http.js";

const adapters = new Map(builtinAdapters.map((a) => [a.id, a]));

test("config validation errors are CONFIG_INVALID / ADAPTER_MISSING with the field named", () => {
  assert.throws(() => normalizeConfig({ targets: { x: {} } }, adapters), (e) => e.code === "CONFIG_INVALID" && /adapter/.test(e.message));
  assert.throws(() => normalizeConfig({ targets: { x: { adapter: "nope" } } }, adapters), (e) => e.code === "ADAPTER_MISSING");
  assert.throws(() => normalizeConfig({ targets: { x: { adapter: "claude" } }, aliases: { a: ["y"] } }, adapters), (e) => /unknown target "y"/.test(e.message));
  assert.throws(() => normalizeConfig({ targets: { "bad id!": { adapter: "claude" } } }, adapters), (e) => e.code === "CONFIG_INVALID");
  assert.throws(() => normalizeConfig({ aliases: { "@x": [] } }, adapters), (e) => e.code === "CONFIG_INVALID");
  const c = normalizeConfig({ targets: [{ id: "a", adapter: "codex" }], aliases: { x: { targets: ["a"], system: "Be brief." } }, timeouts: { cli_ms: 5 } }, adapters);
  assert.equal(c.settings.timeouts.cli_ms, 5);
  assert.equal(c.settings.timeouts.http_ms, 180000);
  assert.equal(c.aliases.x.system, "Be brief.");
});

test("default aliases put one target per provider first", () => {
  const a = defaultAliases({
    o: { id: "o", adapter: "claude", provider: "anthropic", tier: "best" }, h: { id: "h", adapter: "claude", provider: "anthropic", tier: "fast" },
    c: { id: "c", adapter: "codex", provider: "openai", tier: "best" }, g: { id: "g", adapter: "gemini-api", provider: "google", tier: "fast", tags: ["long-context"] }
  });
  assert.deepEqual(a.best.targets.slice(0, 3), ["o", "c", "g"]);
  assert.deepEqual(a.fast.targets.slice(0, 2), ["h", "g"]);
  assert.deepEqual(a["long-context"].targets, ["g"]);
});

test("config files: json and yaml, discovery", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-cfg-"));
  writeFileSync(join(dir, "clibaton.config.yaml"), "targets:\n  c:\n    adapter: codex\naliases:\n  x: [c]\n");
  assert.equal(findConfigFile(dir), join(dir, "clibaton.config.yaml"));
  const gw = await createGateway({ cwd: dir, stateDir: false, sharedStateDir: false, env: {} });
  assert.deepEqual(Object.keys(gw.config.targets), ["c"]);
  assert.deepEqual(gw.config.aliases.x.targets, ["c"]);
  writeFileSync(join(dir, "bad.json"), "{nope");
  await assert.rejects(readConfigFile(join(dir, "bad.json")), (e) => e.code === "CONFIG_INVALID");
  await assert.rejects(readConfigFile(join(dir, "missing.json")), (e) => e.code === "CONFIG_INVALID");
});

test("auto-detect with nothing installed gives NO_TARGETS on run", async () => {
  const gw = await createGateway({ stateDir: false, sharedStateDir: false, env: { PATH: "" }, adapters: [] });
  assert.ok(gw.detected.every((d) => d.found === false));
  await assert.rejects(gw.run("best", "x"), (e) => e.code === "NO_TARGETS");
});

test("state store: never shortens, persists, tracks walls and spend", () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-state-"));
  let now = 1_000_000;
  const s = new StateStore({ dir, now: () => now });
  s.setCooldown(["a"], { until: now + 5000, cls: "quota", code: "QUOTA_LIMIT", provider: "p" });
  s.setCooldown(["a"], { until: now + 1000, cls: "transient" });
  assert.equal(s.cooldown("a").until, now + 5000);
  const s2 = new StateStore({ dir, now: () => now });
  assert.equal(s2.cooldown("a").cls, "quota");
  now += 6000;
  assert.equal(s2.cooldown("a"), null);
  for (let w = 0; w < 3; w++) { for (let i = 0; i < 10; i++) s.recordUsage("p", 100); s.setCooldown(["a"], { until: now + 1, cls: "quota", provider: "p" }); now += 10; }
  for (let i = 0; i < 9; i++) s.recordUsage("p", 100);
  assert.ok(s.wallPressure("p") >= 0.85);
  s.addSpend("p", 0.5); s.addSpend("p", 0.25);
  assert.equal(s.spent("p", "day"), 0.75);
  assert.equal(s.spent("p", "month"), 0.75);
  s.clearCooldown();
  assert.equal(new StateStore({ dir: false }).cooldown("a"), null);
});

test("state store: another process's write is seen even when it lands in the same clock tick", () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-tick-"));
  const a = new StateStore({ dir });
  const b = new StateStore({ dir });
  b.setCooldown(["claude"], { until: Date.now() + 60_000, cls: "quota", code: "QUOTA_LIMIT", reason: "wall" });
  const file = join(dir, "state.json");
  const tick = Math.floor(Date.now() / 1000); // both writes get one timestamp, as on Windows within one tick
  utimesSync(file, tick, tick);
  assert.equal(a.cooldown("claude")?.code, "QUOTA_LIMIT");
  b.clearCooldown("claude");
  utimesSync(file, tick, tick);
  assert.equal(a.cooldown("claude"), null);
});

test("adapter helpers: parsers and contract validation", () => {
  const ev = parseCodexEvents('noise\n{"type":"thread.started","thread_id":"t1"}\n{"type":"item.completed","item":{"type":"agent_message","text":"hi"}}\n{"type":"turn.completed","usage":{"input_tokens":5,"output_tokens":2}}\n');
  assert.deepEqual([ev.threadId, ev.text, ev.usage.input_tokens], ["t1", "hi", 5]);
  assert.equal(parseCodexEvents('{"type":"turn.failed","error":{"message":"boom"}}').error, "boom");
  assert.deepEqual(parseAgyModels("Fetching available models...\ngemini-4-x-low\tGemini 4 X (Low)\n").map((m) => m.id), ["gemini-4-x-low"]);
  const body = buildGeminiBody({ target: {}, system: "sys", messages: [{ role: "user", content: "a" }, { role: "user", content: "b" }, { role: "assistant", content: "c" }], schema: { type: "object", additionalProperties: false, properties: { x: { type: "string" } } } });
  assert.equal(body.contents.length, 2, "consecutive same-role turns merge");
  assert.equal(body.generationConfig.responseSchema.type, "OBJECT");
  const h = new Headers({ "x-ratelimit-limit-tokens": "1000", "x-ratelimit-remaining-tokens": "20" });
  assert.equal(rateLimitSignal(h).level, "critical");
  assert.equal(rateLimitSignal(new Headers()), null);
  assert.equal(retryAfterMs("10", 0), 10000);
  assert.throws(() => defineAdapter({ id: "Bad Id", kind: "cli", invoke() {} }), (e) => e.code === "CONFIG_INVALID");
  assert.throws(() => defineAdapter({ id: "x", kind: "grpc", invoke() {} }), (e) => e.code === "CONFIG_INVALID");
  assert.equal(capabilitiesOf(adapters.get("claude"), { model: "haiku", contextWindow: 1234 }).contextWindow, 1234);
});

test("strict-schema conversion for codex keeps optional fields optional", async () => {
  const { toStrictSchema, stripStrictNulls, isStrictSchema, validateSchema } = await import("../src/schema.js");
  const s = { type: "object", required: ["primes"], properties: { primes: { type: "array", items: { type: "integer" } }, note: { type: "string" }, meta: { type: "object", properties: { a: { type: "integer" } } } } };
  const strict = toStrictSchema(s);
  assert.equal(strict.additionalProperties, false);
  assert.deepEqual(strict.required, ["primes", "note", "meta"]);
  assert.ok(isStrictSchema(strict));
  assert.ok(!isStrictSchema(s));
  const answer = stripStrictNulls({ primes: [2], note: null, meta: { a: null } }, s);
  assert.deepEqual(answer, { primes: [2], meta: {} });
  assert.deepEqual(validateSchema(answer, s), []);
});

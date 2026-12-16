// Gateway behavior: failover, cooldowns, validation, budgets, streaming, events, sessions,
// handoffs, checkpoints and chaos (kill mid-call, quota wall mid-session, malformed output).
// CI has no CLI logins, so these use the scripted fake CLI; the same flows are verified against
// the real CLIs by scripts/smoke.mjs, scripts/session-demo.mjs and scripts/wall-demo.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway, GatewayError } from "../src/index.js";
import { createFakeCli, fakeAdapter } from "../src/testing/index.js";
import { pidAlive, liveProcessCount } from "../src/process.js";
// Timing assertions are meaningless under coverage instrumentation; CI runs them uninstrumented.
const UNDER_COVERAGE = process.execArgv.some((a) => a.includes("coverage")) || Boolean(process.env.NODE_V8_COVERAGE);

const SCHEMA = { type: "object", additionalProperties: false, required: ["answer"], properties: { answer: { type: "integer" } } };

async function cliGateway(scenario = {}, extra = {}) {
  const fake = createFakeCli({ scenario });
  const gw = await createGateway({
    config: {
      targets: {
        claude: { adapter: "claude", model: "haiku", bin: fake.bin, provider: "anthropic" },
        "claude-big": { adapter: "claude", model: "opus", bin: fake.bin, provider: "anthropic" },
        codex: { adapter: "codex", bin: fake.bin, provider: "openai" },
        agy: { adapter: "agy", model: "gemini-test", bin: fake.bin, provider: "google" }
      },
      aliases: { best: ["claude", "codex"], all: ["agy", "claude", "codex"], solo: ["claude"] },
      ...extra.config
    },
    detect: false, stateDir: extra.stateDir ?? false, sharedStateDir: extra.sharedStateDir ?? false,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, ...extra.env }
  });
  return { gw, fake };
}

test("quota wall fails over, cools the whole provider until the parsed reset", async () => {
  const { gw } = await cliGateway({ claude: { sequence: ["quota"] } });
  const events = [];
  gw.on("cooldown", (e) => events.push(e));
  const r = await gw.run("best", "hello");
  assert.equal(r.target, "codex");
  assert.deepEqual(r.attempts.map((a) => [a.target, a.outcome, a.code]), [["claude", "error", "QUOTA_LIMIT"], ["codex", "ok", undefined]]);
  assert.equal(r.attempts[0].parsedReset, true);
  assert.deepEqual(events[0].scope.sort(), ["claude", "claude-big"], "account-wide wall");
  const st = Object.fromEntries(gw.status().targets.map((t) => [t.target, t.state]));
  assert.deepEqual([st.claude, st["claude-big"], st.codex], ["cooling", "cooling", "ready"]);
  const again = await gw.run("best", "hello again");
  assert.equal(again.attempts[0].outcome, "skipped");
  await gw.close();
});

test("everything cooling -> ALL_TARGETS_COOLING with retryAt and a hint", async () => {
  const { gw } = await cliGateway({ claude: { default: "quota" } });
  const err = await gw.run("solo", "x").then(() => null, (e) => e);
  assert.ok(err instanceof GatewayError);
  assert.equal(err.code, "ALL_TARGETS_COOLING");
  assert.ok(err.retryAt > Date.now() && err.hint);
  await gw.close();
});

test("auth on every target -> ALL_TARGETS_UNAVAILABLE", async () => {
  const { gw } = await cliGateway({ claude: { default: "auth" }, codex: { default: "auth" } });
  const err = await gw.run("best", "x").then(() => null, (e) => e);
  assert.equal(err.code, "ALL_TARGETS_UNAVAILABLE");
  await gw.close();
});

test("schema and validate rules: bad output moves to the next target", async () => {
  const { gw } = await cliGateway({ claude: { sequence: [{ mode: "ok", text: "{\"answer\":\"five\"}" }] } });
  const r = await gw.run("best", "2+3?", { schema: SCHEMA });
  assert.equal(r.target, "codex");
  assert.equal(r.attempts[0].code, "SCHEMA_MISMATCH");
  assert.equal(r.data.answer, 1);
  const v = await gw.run("@codex", "list", { schema: { type: "object", properties: { items: { type: "array", items: { type: "string" } } } }, validate: { rules: [{ path: "items", length: 3 }] } }).then(() => null, (e) => e);
  assert.equal(v.attempts[0].code, "VALIDATION_FAILED");
  await assert.rejects(gw.run("best", "x", { schema: { type: "nonsense" } }), (e) => e.code === "INVALID_SCHEMA");
  await gw.close();
});

test("invalid requests carry codes and hints", async () => {
  const { gw } = await cliGateway();
  await assert.rejects(gw.run("nope", "x"), (e) => e.code === "UNKNOWN_MODEL" && /best/.test(e.hint));
  await assert.rejects(gw.run("@ghost", "x"), (e) => e.code === "UNKNOWN_MODEL");
  await assert.rejects(gw.run("best", []), (e) => e.code === "INVALID_REQUEST");
  await assert.rejects(gw.run("best", "x", { timeoutMs: -1 }), (e) => e.code === "INVALID_REQUEST");
  await assert.rejects(gw.run("best", "x", { sessionId: "../etc" }), (e) => e.code === "INVALID_REQUEST");
  await gw.close();
});

test("chaos: caller abort mid-call kills the CLI tree; close() aborts in-flight calls", async () => {
  const { gw, fake } = await cliGateway({ claude: { default: "hang" } });
  const ac = new AbortController();
  const p = gw.run("solo", "x", { signal: ac.signal });
  await waitFor(() => fake.pids().length > 0);
  ac.abort();
  await assert.rejects(p, (e) => e.code === "CANCELLED");
  const [{ parent, child }] = fake.pids();
  await waitFor(() => !pidAlive(parent) && !pidAlive(child));
  assert.ok(!pidAlive(parent) && !pidAlive(child), "no orphans after abort");
  const p2 = gw.run("solo", "y");
  await waitFor(() => fake.pids().length > 1);
  await gw.close();
  await assert.rejects(p2, (e) => e.code === "GATEWAY_CLOSED");
  const second = fake.pids()[1];
  await waitFor(() => !pidAlive(second.parent) && !pidAlive(second.child));
  assert.ok(!pidAlive(second.child), "no orphans after close");
  assert.equal(liveProcessCount(), 0);
  await assert.rejects(gw.run("solo", "z"), (e) => e.code === "GATEWAY_CLOSED");
});

test("chaos: crashed and malformed CLI output fails over cleanly", async () => {
  for (const mode of ["crash", "garbage", "empty"]) {
    const { gw } = await cliGateway({ claude: { default: mode } });
    const r = await gw.run("best", "x", { schema: SCHEMA });
    assert.equal(r.target, "codex", mode);
    assert.ok(["bad-output", "other"].includes(r.attempts[0].cls), `${mode}: ${r.attempts[0].cls}`);
    await gw.close();
  }
});

test("budget: per-call usd cap skips metered targets that would exceed it", async () => {
  const a = fakeAdapter({ id: "paid", capabilities: { cost: { billing: "metered", inputPerM: 1000, outputPerM: 1000 } } });
  const b = fakeAdapter({ id: "free" });
  const gw = await createGateway({ config: { targets: { p: { adapter: "paid" }, f: { adapter: "free" } }, aliases: { x: ["p", "f"] } }, adapters: [a, b], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  const r = await gw.run("x", "hi", { budget: { usd: 0.001 } });
  assert.equal(r.target, "f");
  assert.equal(r.attempts[0].code, "BUDGET_EXCEEDED");
  await assert.rejects(gw.run("@p", "hi", { budget: { usd: 0.001 } }), (e) => e.code === "BUDGET_EXCEEDED");
  await gw.close();
});

test("provider budgets from config block a target until the next period", async () => {
  const a = fakeAdapter({ id: "paid", capabilities: { cost: { billing: "metered", inputPerM: 1e6, outputPerM: 1e6 } } });
  const gw = await createGateway({ config: { targets: { p: { adapter: "paid", provider: "acme" } }, budgets: { acme: { daily_usd: 1 } } }, adapters: [a], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  await gw.run("@p", "hi");
  const st = gw.status().targets[0];
  assert.equal(st.state, "over-budget");
  await assert.rejects(gw.run("@p", "again"), (e) => e.code === "BUDGET_EXCEEDED");
  await gw.close();
});

test("streaming: native deltas, emulation, and no failover after the first delta", async () => {
  let n = 0;
  const streamer = fakeAdapter({ id: "s", respond: () => "hello streaming world" });
  const flaky = fakeAdapter({ id: "flaky" });
  flaky.stream = async function* () { n++; yield { type: "text", delta: "partial " }; throw new GatewayError("boom 503", { code: "BACKEND_UNAVAILABLE" }); };
  const gw = await createGateway({ config: { targets: { s: { adapter: "s" }, f: { adapter: "flaky" } }, aliases: { a: ["f", "s"] } }, adapters: [streamer, flaky], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  let text = "";
  for await (const ev of gw.stream("@s", "go")) if (ev.type === "text") text += ev.delta;
  assert.equal(text, "hello streaming world");
  const s = gw.stream("a", "go");
  let got = "";
  await assert.rejects((async () => { for await (const ev of s) if (ev.type === "text") got += ev.delta; })(), (e) => e.code === "STREAM_INTERRUPTED");
  assert.equal(got, "partial ");
  assert.equal(n, 1);
  // A usage limit that lands mid-stream still cools the target (found with RelayBench), and is reported.
  assert.notEqual(gw.status().targets.find((t) => t.target === "f").state, "ready", "a mid-stream 503 cools the target briefly too");
  gw.clearCooldown("f");
  const errs = [];
  gw.on("error", (e) => errs.push(e));
  flaky.stream = async function* () { yield { type: "text", delta: "half a turn " }; throw new GatewayError("usage limit reached, resets in 3 hours", { code: "QUOTA_LIMIT" }); };
  await assert.rejects((async () => { for await (const ev of gw.stream("a", "go")) void ev; })(), (e) => e.code === "STREAM_INTERRUPTED" && e.attempts.at(-1).code === "QUOTA_LIMIT");
  assert.notEqual(gw.status().targets.find((t) => t.target === "f").state, "ready", "the walled target is cooling");
  assert.equal(errs.at(-1).code, "QUOTA_LIMIT");
  assert.equal(errs.at(-1).streamed, true);
  await gw.close();
  const { gw: cgw } = await cliGateway();
  let out = "";
  for await (const ev of cgw.stream("@codex", "emulated please")) if (ev.type === "text") out += ev.delta;
  assert.match(out, /fake codex: emulated please/);
  await cgw.close();
});

test("cache: temperature 0 repeats are served from memory", async () => {
  const a = fakeAdapter({ id: "f" });
  const gw = await createGateway({ config: { targets: { f: { adapter: "f" } } }, adapters: [a], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  const r1 = await gw.run("@f", "same", { temperature: 0 });
  const r2 = await gw.run("@f", "same", { temperature: 0 });
  assert.equal(r1.cached, false);
  assert.equal(r2.cached, true);
  assert.equal(a.requests.length, 1);
  await gw.close();
});

test("cooldowns are shared across gateways through the state dir", async () => {
  const shared = mkdtempSync(join(tmpdir(), "cligw-shared-"));
  const { gw: g1 } = await cliGateway({ claude: { default: "quota" } }, { sharedStateDir: shared });
  await g1.run("best", "x");
  const { gw: g2 } = await cliGateway({}, { sharedStateDir: shared });
  assert.equal(g2.status().targets.find((t) => t.target === "claude").state, "cooling");
  g2.clearCooldown("claude");
  assert.equal(g1.status().targets.find((t) => t.target === "claude").state, "ready");
  await g1.close(); await g2.close();
});

test("sessions: native resume on the same backend, rehydration on a switch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-sess-"));
  const { gw, fake } = await cliGateway({}, { stateDir: dir });
  const handoffs = [];
  gw.on("handoff", (e) => handoffs.push(e));
  await gw.run("@claude", "The database is Postgres 16 and the deadline is March 3.", { sessionId: "s1" });
  await gw.run("@claude", "Actually, the target is Postgres 17.", { sessionId: "s1" });
  const calls = fake.calls().filter((c) => c.kind === "claude");
  assert.ok(calls[0].args.includes("--session-id"), "first call starts a native session");
  assert.ok(calls[1].args.includes("--resume"), "second call resumes it");
  assert.equal(calls[1].prompt.trim(), "Actually, the target is Postgres 17.", "resume sends only the new turn");
  const r = await gw.run("@codex", "What version and deadline?", { sessionId: "s1" });
  assert.deepEqual(r.handoff && [r.handoff.from, r.handoff.to], ["claude", "codex"]);
  assert.equal(handoffs.length, 1);
  const prompt = fake.calls().filter((c) => c.kind === "codex").at(-1).prompt;
  assert.match(prompt, /## Session handoff/);
  assert.match(prompt, /Postgres 17/);
  assert.match(prompt, /March 3/);
  const s = gw.sessions.get("s1");
  assert.equal(s.turns.length, 6);
  assert.equal(s.lastTarget, "codex");
  assert.ok(s.natives.claude && s.natives.codex);
  assert.deepEqual(gw.sessions.list().map((x) => x.id), ["s1"]);
  await gw.close();
});

test("chaos: quota wall mid-session fails over with the context intact", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-wall-"));
  const { gw, fake } = await cliGateway({ claude: { sequence: ["ok", "ok", "quota"] } }, { stateDir: dir });
  await gw.run("best", "Files are up to 2 GB and the delimiter is a semicolon.", { sessionId: "w" });
  await gw.run("best", "Use a 64 KB buffer. Actually, make the buffer 256 KB.", { sessionId: "w" });
  const r = await gw.run("best", "Summarize the settings.", { sessionId: "w" });
  assert.equal(r.target, "codex");
  assert.equal(r.attempts[0].code, "QUOTA_LIMIT");
  assert.deepEqual([r.handoff.from, r.handoff.to], ["claude", "codex"]);
  const prompt = fake.calls().filter((c) => c.kind === "codex").at(-1).prompt;
  for (const f of ["2 GB", "semicolon", "256 KB"]) assert.ok(prompt.includes(f), `${f} carried over`);
  await gw.close();
});

test("notes are pinned into every rehydration; secrets are redacted in session files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-notes-"));
  const secret = ["sk", "proj", "abcdefghijklmnopqrstuvwx1234"].join("-");
  const { gw, fake } = await cliGateway({}, { stateDir: dir });
  await gw.run("@claude", `Start. My key is ${secret}`, { sessionId: "n" });
  gw.sessions.note("n", { kind: "decision", text: "Never touch the billing tables" });
  await gw.run("@codex", "Continue", { sessionId: "n" });
  const prompt = fake.calls().filter((c) => c.kind === "codex").at(-1).prompt;
  assert.match(prompt, /Never touch the billing tables/);
  const raw = readdirSync(join(dir, "sessions")).map((f) => readFileSync(join(dir, "sessions", f), "utf8")).join("");
  assert.ok(!raw.includes(secret), "secret written to session file");
  assert.ok(!prompt.includes(secret), "secret forwarded to the next backend");
  assert.throws(() => gw.sessions.note("n", { kind: "bogus", text: "x" }), (e) => e.code === "INVALID_REQUEST");
  const h = await gw.sessions.handoff("n");
  assert.match(h.text, /Never touch the billing tables/);
  await gw.close();
});

test("pre-wall checkpoint: a usage warning triggers an enriched handoff while the backend still works", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-cp-"));
  const { gw } = await cliGateway({ claude: { sequence: ["ok", "warn"] } }, { stateDir: dir });
  const cps = [];
  gw.on("checkpoint", (e) => cps.push(e));
  await gw.run("@claude", "We use Postgres 17.", { sessionId: "c" });
  await gw.run("@claude", "Deadline is March 3.", { sessionId: "c" });
  assert.equal(cps.length, 1);
  assert.match(cps[0].reason, /approaching/i);
  const s = gw.sessions.get("c");
  assert.equal(s.checkpoints.length, 1);
  assert.ok(s.checkpoints[0].sections, "enriched sections stored");
  await gw.close();
});

test("agent mode skips adapters without agent support; context overflow skips small windows", async () => {
  const a = fakeAdapter({ id: "noagent", capabilities: { agentMode: false } });
  const tiny = fakeAdapter({ id: "tiny", capabilities: { contextWindow: 300, maxOutput: 50 } });
  const big = fakeAdapter({ id: "big", capabilities: { agentMode: true } });
  const gw = await createGateway({ config: { targets: { n: { adapter: "noagent" }, t: { adapter: "tiny" }, b: { adapter: "big" } }, aliases: { x: ["n", "b"], y: ["t", "b"] } }, adapters: [a, tiny, big], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  const r = await gw.run("x", "edit files", { mode: "agent" });
  assert.equal(r.target, "b");
  assert.equal(r.attempts[0].state, "unsupported");
  const long = "word ".repeat(2000);
  const r2 = await gw.run("y", long);
  assert.equal(r2.target, "b");
  assert.equal(r2.attempts[0].code, "CONTEXT_OVERFLOW");
  await gw.close();
});

test("events are redacted and listeners can unsubscribe", async () => {
  const secret = ["sk", "abcdefghijklmnopqrstuvwxyz123456"].join("-");
  const a = fakeAdapter({ id: "f", respond: () => { throw new GatewayError(`HTTP 401 bad key ${secret}`, { code: "AUTH_REQUIRED" }); } });
  const gw = await createGateway({ config: { targets: { f: { adapter: "f" } } }, adapters: [a], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  const seen = [];
  const off = gw.on("*", (e) => seen.push(e));
  await gw.run("@f", "x").catch(() => {});
  off();
  await gw.run("@f", "x").catch(() => {});
  assert.ok(seen.length >= 2);
  assert.ok(!JSON.stringify(seen).includes(secret));
  await gw.close();
});

test("overhead: < 20 ms per call excluding the backend", { skip: UNDER_COVERAGE && "timing is not measured under coverage" }, async () => {
  const a = fakeAdapter({ id: "f" });
  const gw = await createGateway({ config: { targets: { f: { adapter: "f" } } }, adapters: [a], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  for (let i = 0; i < 50; i++) await gw.run("@f", `warm ${i}`);
  const times = [];
  for (let i = 0; i < 300; i++) { const t = performance.now(); await gw.run("@f", `call ${i} ${"context ".repeat(50)}`); times.push(performance.now() - t); }
  times.sort((x, y) => x - y);
  const p95 = times[Math.floor(times.length * 0.95)];
  assert.ok(p95 < 20, `p95 ${p95.toFixed(2)} ms`);
  await gw.close();
});

async function waitFor(fn, ms = 6000) { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 30)); } return fn(); }

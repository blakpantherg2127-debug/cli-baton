import { test } from "node:test";
import assert from "node:assert/strict";
import { compileContext } from "../src/context.js";
import { estimateTokens, countClasses, Calibration } from "../src/tokens.js";
// Timing assertions are meaningless under coverage instrumentation; CI runs them uninstrumented.
const UNDER_COVERAGE = process.execArgv.some((a) => a.includes("coverage")) || Boolean(process.env.NODE_V8_COVERAGE);

const para = (n, word = "lorem") => Array.from({ length: n }, (_, i) => `${word}${i % 7} ipsum, dolor.`).join(" ");

test("token estimates are deterministic, monotonic and class-aware", () => {
  const a = estimateTokens("The quick brown fox jumps over the lazy dog.");
  assert.equal(a, estimateTokens("The quick brown fox jumps over the lazy dog."));
  assert.ok(a >= 9 && a <= 16, `prose ${a}`);
  assert.ok(estimateTokens("你好世界你好世界") >= 8, "CJK ~1 token/char");
  assert.ok(estimateTokens(para(200)) > estimateTokens(para(100)));
  assert.equal(estimateTokens(""), 0);
  assert.equal(countClasses("a\n\nb").newlines, 2);
  const c = new Calibration();
  c.observe("t", 1000, 1500); assert.ok(c.factor("t") > 1 && c.factor("t") < 1.5);
  c.observe("t", 100, 9999); assert.ok(c.factor("t") < 1.5, "tiny samples ignored");
});

test("everything fits: kept in canonical order", async () => {
  const r = await compileContext({ budget: 10000, sources: [
    { id: "u", kind: "user", text: "Question?" },
    { id: "h1", kind: "history", role: "user", text: "first", recency: 1 },
    { id: "h2", kind: "history", role: "assistant", text: "second", recency: 2 },
    { id: "f", kind: "file", title: "src/a.js", text: "code();" },
    { id: "s", kind: "system", text: "Be brief." },
    { id: "m", kind: "memory", text: "We use Postgres 16." }
  ] });
  assert.equal(r.trace.dropped, 0);
  assert.match(r.system, /^Be brief\.\n\n## Project memory\nWe use Postgres 16\.\n\n## File: src\/a\.js/);
  assert.deepEqual(r.messages.map((m) => m.content), ["first", "second", "Question?"]);
  assert.equal(r.messages[1].role, "assistant");
  assert.ok(r.tokens <= r.budget);
});

test("pinned never dropped; low priority goes first; recent history wins", async () => {
  const hist = Array.from({ length: 20 }, (_, i) => ({ id: `h${i}`, kind: "history", role: i % 2 ? "assistant" : "user", text: para(40), recency: i }));
  const r = await compileContext({ budget: 1500, sources: [
    { id: "pin", kind: "note", text: "Deadline is March 3.", pinned: true },
    { id: "u", kind: "user", text: "next?" },
    { id: "big", kind: "tool-result", text: para(400), shrink: [] },
    ...hist
  ] });
  const t = Object.fromEntries(r.trace.sources.map((s) => [s.id, s]));
  assert.equal(t.pin.action, "kept");
  assert.equal(t.big.action, "dropped");
  assert.equal(t.h19.action, "kept");
  assert.equal(t.h0.action, "dropped");
  assert.ok(r.tokens <= 1500, `${r.tokens}`);
  assert.match(r.system, /earlier turns? omitted/);
  assert.ok(r.trace.sources.every((s) => s.reason));
});

test("degradations: truncate-middle and summary", async () => {
  const r = await compileContext({ budget: 700, sources: [
    { id: "u", kind: "user", text: "go" },
    { id: "file", kind: "file", text: "HEAD-MARK " + para(300) + " TAIL-MARK" },
    { id: "old", kind: "history", text: para(300), summary: "Earlier we chose plan B.", recency: 1, priority: 10 }
  ] });
  const t = Object.fromEntries(r.trace.sources.map((s) => [s.id, s]));
  assert.equal(t.file.action, "truncated");
  assert.ok(r.system.includes("HEAD-MARK") && r.system.includes("TAIL-MARK"));
  assert.ok(["summarized", "dropped"].includes(t.old.action));
  assert.ok(r.tokens <= 700);
});

test("pinned overflow is a CONTEXT_OVERFLOW with per-source sizes", async () => {
  await assert.rejects(compileContext({ budget: 50, sources: [{ id: "u", kind: "user", text: para(100) }] }), (e) => e.code === "CONTEXT_OVERFLOW" && e.details.pinned[0].id === "u" && Boolean(e.hint));
  await assert.rejects(compileContext({ budget: 50, sources: [{ kind: "bogus", text: "x" }] }), (e) => e.code === "INVALID_REQUEST");
});

test("lazy sources are resolved", async () => {
  const r = await compileContext({ budget: 1000, sources: [{ id: "u", kind: "user", text: async () => "lazy hi" }] });
  assert.equal(r.messages[0].content, "lazy hi");
});

test("perf: compiling ~200k tokens of context takes < 50 ms", { skip: UNDER_COVERAGE && "timing is not measured under coverage" }, async () => {
  const sources = Array.from({ length: 40 }, (_, i) => ({ id: `f${i}`, kind: i % 2 ? "file" : "history", text: para(1650, `w${i}`), recency: i }));
  sources.push({ id: "u", kind: "user", text: "summarize" });
  const total = sources.reduce((a, s) => a + estimateTokens(s.text), 0);
  assert.ok(total > 190000, `fixture is ${total} tokens`);
  await compileContext({ budget: 120000, sources }); // warm-up
  const times = [];
  for (let i = 0; i < 5; i++) { const t = performance.now(); await compileContext({ budget: 120000, sources }); times.push(performance.now() - t); }
  times.sort((a, b) => a - b);
  assert.ok(times[2] < 50, `median ${times[2].toFixed(1)} ms`);
});

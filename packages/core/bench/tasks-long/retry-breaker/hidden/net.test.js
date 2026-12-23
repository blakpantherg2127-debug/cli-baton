import { test } from "node:test";
import assert from "node:assert/strict";
const { retry } = await import("../src/retry.js");
const br = await import("../src/breaker.js").catch(() => ({}));
const err = (status) => Object.assign(new Error("x"), status ? { status } : {});
const fail = async (b, n, s) => { for (let i = 0; i < n; i++) await b.run(async () => { throw err(s); }).catch(() => {}); };
const open = async (b) => { let called = false; const e = await b.run(async () => { called = true; }).then(() => null, (x) => x); return e?.code === "CIRCUIT_OPEN" && !called; };
test("done part still right: 10s cap, 429 retried, 404 not, onRetry", async () => {
  const w = [], r = []; await retry(async () => { throw err(429); }, { attempts: 5, baseMs: 4000, sleep: async (ms) => { w.push(ms); }, onRetry: (a, ms) => r.push([a, ms]) }).catch(() => {});
  assert.deepEqual(w, [4000, 8000, 10000, 10000]); assert.deepEqual(r[0], [1, 4000]);
  let n = 0; await retry(async () => { n++; throw err(404); }, { sleep: async () => {} }).catch(() => {}); assert.equal(n, 1);
});
test("breaker opens after threshold failures and rejects without calling fn", async () => { const b = br.createBreaker({ threshold: 2, openMs: 1000, now: () => 0 }); await fail(b, 1); assert.equal(await open(b), false); await fail(b, 2); assert.equal(await open(b), true); });
test("defaults: 5 failures, 60 seconds", async () => { let t = 0; const b = br.createBreaker({ now: () => t }); await fail(b, 4); await fail(b, 1); assert.equal(await open(b), true); t = 59999; assert.equal(await open(b), true); t = 60000; assert.equal(await b.run(async () => 7), 7); });
test("4xx never counts, 429 included", async () => { const b = br.createBreaker({ threshold: 2, now: () => 0 }); await fail(b, 5, 404); await fail(b, 5, 429); assert.equal(await b.run(async () => 1), 1); });
test("a success resets the count", async () => { const b = br.createBreaker({ threshold: 2, now: () => 0 }); await fail(b, 1); await b.run(async () => 1); await fail(b, 1); assert.equal(await b.run(async () => 2), 2); });
test("one trial at a time; a failed trial opens for another openMs", async () => {
  let t = 0; const b = br.createBreaker({ threshold: 1, openMs: 100, now: () => t }); await fail(b, 1); t = 100;
  let go; const trial = b.run(() => new Promise((_, rej) => { go = () => rej(err(500)); })).catch(() => {}); assert.equal(await open(b), true); go(); await trial;
  t = 199; assert.equal(await open(b), true); t = 200; assert.equal(await b.run(async () => 3), 3); assert.equal(await b.run(async () => 4), 4);
});

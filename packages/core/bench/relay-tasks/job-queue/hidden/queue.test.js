import { test } from "node:test";
import assert from "node:assert/strict";
import { createQueue } from "../src/queue.js";

const clock = () => { const c = { t: 1000 }; c.now = () => c.t; return c; };

test("1 ids and priority order (ties in order added)", async () => {
  const ran = [];
  const q = createQueue({ concurrency: 1 });
  const a = q.add("a", async () => ran.push("a"));
  q.add("b", async () => ran.push("b"), { priority: 5 });
  q.add("c", async () => ran.push("c"), { priority: 5 });
  assert.equal(a, "1");
  for (let i = 0; i < 3; i++) await q.tick();
  assert.deepEqual(ran, ["b", "c", "a"]);
});

test("2 tick respects concurrency and settles when its jobs finish", async () => {
  let live = 0, peak = 0;
  const q = createQueue({ concurrency: 2 });
  const ids = [1, 2, 3].map((n) => q.add(`j${n}`, async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 10)); live--; return n; }));
  await q.tick();
  assert.equal(peak, 2);
  assert.deepEqual(ids.map((i) => q.status(i)), ["done", "done", "queued"]);
  await q.tick();
  assert.equal(q.result(ids[2]), 3);
});

test("3 status, result and error", async () => {
  const q = createQueue();
  const ok = q.add("ok", async () => "yes");
  const bad = q.add("bad", async () => { throw new Error("nope"); });
  assert.equal(q.status(ok), "queued");
  assert.equal(q.result(ok), undefined);
  await q.tick(); await q.tick();
  assert.equal(q.result(ok), "yes");
  assert.equal(q.status(bad), "failed");
  assert.equal(q.error(bad).message, "nope");
});

test("4 retries with exponential backoff from now()", async () => {
  const c = clock();
  let calls = 0;
  const q = createQueue({ now: c.now, retries: 2, backoffMs: 100 });
  const id = q.add("flaky", async () => { calls++; if (calls < 3) throw new Error(`fail ${calls}`); return "ok"; });
  await q.tick();
  assert.equal(q.status(id), "queued");
  await q.tick(); assert.equal(calls, 1, "not before 1000 + 100");
  c.t = 1100; await q.tick(); assert.equal(calls, 2);
  c.t = 1250; await q.tick(); assert.equal(calls, 2, "second backoff is 200");
  c.t = 1300; await q.tick(); assert.equal(calls, 3);
  assert.equal(q.status(id), "done");
});

test("4b out of retries: failed, with the last error", async () => {
  const c = clock();
  const q = createQueue({ now: c.now, retries: 1, backoffMs: 10 });
  let n = 0;
  const id = q.add("x", async () => { throw new Error(`e${++n}`); });
  await q.tick(); c.t += 10; await q.tick();
  assert.equal(q.status(id), "failed");
  assert.equal(q.error(id).message, "e2");
});

test("4c a retried job keeps its priority but goes behind others of that priority", async () => {
  const c = clock();
  const ran = [];
  let first = true;
  const q = createQueue({ now: c.now, retries: 1, backoffMs: 0 });
  q.add("r", async () => { ran.push("r"); if (first) { first = false; throw new Error("once"); } }, { priority: 1 });
  q.add("s", async () => ran.push("s"), { priority: 1 });
  q.add("low", async () => ran.push("low"), { priority: 0 });
  for (let i = 0; i < 4; i++) await q.tick();
  assert.deepEqual(ran, ["r", "s", "r", "low"]);
});

test("5 de-duplication by key while queued or running, not after", async () => {
  const q = createQueue();
  const a = q.add("a", async () => 1, { key: "k" });
  assert.equal(q.add("a again", async () => 2, { key: "k" }), a);
  await q.tick();
  const b = q.add("a later", async () => 3, { key: "k" });
  assert.notEqual(b, a);
});

test("6 cancel only queued jobs", async () => {
  const q = createQueue();
  const a = q.add("a", async () => 1);
  const b = q.add("b", async () => 2);
  assert.equal(q.cancel(b), true);
  assert.equal(q.status(b), "cancelled");
  await q.tick(); await q.tick();
  assert.equal(q.cancel(a), false);
  assert.equal(q.status(b), "cancelled");
});

test("7 events with attempt, result and error", async () => {
  const c = clock();
  const seen = [];
  const q = createQueue({ now: c.now, retries: 1, backoffMs: 0 });
  for (const ev of ["start", "done", "retry", "failed"]) q.on(ev, (d) => seen.push([ev, d.name, d.attempt, d.result ?? d.error?.message ?? null]));
  let n = 0;
  q.add("j", async () => { if (++n === 1) throw new Error("boom"); return "fine"; });
  q.add("k", async () => { throw new Error("always"); }, { priority: -1 });
  for (let i = 0; i < 4; i++) await q.tick();
  assert.deepEqual(seen, [["start", "j", 1, null], ["retry", "j", 1, "boom"], ["start", "j", 2, null], ["done", "j", 2, "fine"], ["start", "k", 1, null], ["retry", "k", 1, "always"], ["start", "k", 2, null], ["failed", "k", 2, "always"]]);
});

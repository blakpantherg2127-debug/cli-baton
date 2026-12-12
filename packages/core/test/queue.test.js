// Milestone 7: quota view, prediction, and the queue that waits out walls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway, GatewayError } from "../src/index.js";
import { fakeAdapter } from "../src/testing/index.js";
import { Queue, runQueue, readiness } from "../src/queue.js";
import { predictFromHistory } from "../src/quota.js";
import { serveQuotaView, quotaReport } from "../src/quota-view.js";

async function setup({ down = false } = {}) {
  let calls = 0;
  const a = fakeAdapter({ id: "fa", respond: () => { calls++; if (down) throw new GatewayError("usage limit reached, resets in 2h", { code: "QUOTA_LIMIT" }); return "42"; } });
  const gw = await createGateway({ config: { targets: { t: { adapter: "fa", provider: "acme" } } }, adapters: [a], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  return { gw, calls: () => calls };
}

test("readiness: cooling targets wait until the reset; usage above the threshold waits; ready runs", async () => {
  const { gw } = await setup();
  const q = new Queue(mkdtempSync(join(tmpdir(), "clibaton-q-")));
  const job = q.add({ model: "@t", prompt: "x", belowPercent: 80 });
  assert.deepEqual(readiness(gw, job), { ready: true, target: "t" });
  const until = Date.now() + 3600000;
  gw.state.recordQuota({ provider: "acme", source: "test", at: Date.now(), allowed: true, windows: [{ name: "5h", usedPercent: 85, resetsAt: until }] });
  const r = readiness(gw, job);
  assert.equal(r.ready, false);
  assert.equal(r.until, until);
  assert.match(r.reason, /85% \(threshold 80%\)/);
  gw.state.setCooldown(["t"], { until, cls: "quota", code: "QUOTA_LIMIT" });
  assert.match(readiness(gw, job).reason, /t cooling/);
  assert.equal(readiness(gw, q.add({ model: "nope", prompt: "x" })).fatal, true);
  assert.equal(readiness(gw, { ...job, notBefore: until }).until, until);
  await gw.close();
});

test("runQueue runs ready jobs, requeues on a wall, fails unknown models, waits when asked", async () => {
  const { gw, calls } = await setup();
  const q = new Queue(mkdtempSync(join(tmpdir(), "clibaton-q-")));
  const ok = q.add({ model: "@t", prompt: "6*7" });
  const bad = q.add({ model: "nope", prompt: "x" });
  const ran = await runQueue(gw, q, { refresh: false });
  assert.deepEqual(ran.map((r) => r.status), ["done"]);
  assert.equal(q.read().find((j) => j.id === ok.id).text, "42");
  assert.equal(q.read().find((j) => j.id === bad.id).status, "failed");
  assert.equal(calls(), 1);
  await gw.close();
  // A wall puts the job back; with wait, it sleeps until the reset and runs.
  const w = await setup({ down: true });
  const q2 = new Queue(mkdtempSync(join(tmpdir(), "clibaton-q-")));
  q2.add({ model: "@t", prompt: "x" });
  const r1 = await runQueue(w.gw, q2, { refresh: false });
  assert.deepEqual(r1.map((r) => r.status), ["requeued"]);
  assert.equal(q2.read()[0].status, "queued");
  let slept = 0;
  const r2 = await runQueue(w.gw, q2, { refresh: false, wait: true, sleep: async (ms) => { slept += ms; w.gw.clearCooldown("t"); throw new Error("stop"); } }).catch((e) => e);
  assert.equal(r2.message, "stop");
  assert.ok(slept > 0, "slept until the reset instead of hammering");
  await w.gw.close();
});

test("prediction from history: filling window -> a time; flat, refused or reset-crossing -> null", () => {
  const now = Date.now(), resetsAt = now + 10 * 3600000;
  const snap = (dt, used, allowed = true) => ({ at: now - dt, allowed, windows: [{ name: "5h", usedPercent: used, resetsAt }] });
  const p = predictFromHistory([snap(3600000, 40), snap(0, 60)], { now });
  assert.ok(Math.abs(p - (now + 2 * 3600000)) < 1000);
  assert.equal(predictFromHistory([snap(3600000, 60), snap(0, 60)], { now }), null);
  assert.equal(predictFromHistory([snap(3600000, 40), snap(0, 60, false)], { now }), null);
  assert.equal(predictFromHistory([snap(0, 60)], { now }), null);
  const soon = now + 600000;
  assert.equal(predictFromHistory([{ at: now - 3600000, allowed: true, windows: [{ name: "5h", usedPercent: 10, resetsAt: soon }] }, { at: now, allowed: true, windows: [{ name: "5h", usedPercent: 11, resetsAt: soon }] }], { now }), null);
});

test("quota view: page without data, data behind the token, loopback only", async () => {
  const { gw } = await setup();
  gw.state.recordQuota({ provider: "acme", source: "test", at: Date.now(), allowed: false, windows: [{ name: "5h", usedPercent: 100, resetsAt: Date.now() + 3600000 }] });
  const token = "view-token-0123456789abcdef";
  const s = await serveQuotaView({ gateway: gw, token, port: 0 });
  const page = await (await fetch(s.url + "/")).text();
  assert.match(page, /<title>cli-baton quota<\/title>/);
  assert.ok(!page.includes("acme"), "the page itself carries no data");
  assert.equal((await fetch(s.url + "/quota.json")).status, 401);
  const d = await (await fetch(s.url + "/quota.json", { headers: { authorization: `Bearer ${token}` } })).json();
  const p = d.providers.find((x) => x.provider === "acme");
  assert.equal(p.allowed, false);
  assert.equal(p.windows[0].blocking, true);
  await s.close();
  await assert.rejects(serveQuotaView({ gateway: gw, token, host: "0.0.0.0", port: 0 }), (e) => e.code === "CONFIG_INVALID");
  assert.ok(Array.isArray((await quotaReport(gw)).providers));
  await gw.close();
});

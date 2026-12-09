// cli-baton-jobs against a real cli-baton server (in this process) backed by an in-process
// adapter. Covers playbooks, quota walls (retry-later at the gateway's retry_at), auth pauses and
// the crash-proof claim: kill the worker mid-job and the supervisor finishes it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createGateway, GatewayError } from "cli-baton";
import { serve } from "cli-baton/server";
import { fakeAdapter } from "cli-baton/testing";

const state = { mode: "ok", calls: 0, delayMs: 0, seen: [] };
const adapter = fakeAdapter({
  id: "jobfake",
  respond: async (req) => {
    state.calls++;
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    if (state.mode === "quota") throw new GatewayError("usage limit reached, resets in 2s", { code: "QUOTA_LIMIT" });
    if (state.mode === "auth") throw new GatewayError("not logged in", { code: "AUTH_REQUIRED" });
    const city = req.prompt.match(/is (\w+) in/)?.[1] ?? "?";
    state.seen.push(city);
    return JSON.stringify({ country: `country-of-${city}` });
  }
});
const TOKEN = "jobs-test-token-0123456789";
let gw, srv;
const dir = mkdtempSync(join(tmpdir(), "cligw-jobs-"));
process.env.CLI_BATON_JOBS_DIR = join(dir, "state");
before(async () => {
  gw = await createGateway({ config: { targets: { f: { adapter: "jobfake" } }, aliases: { best: ["f"] }, cooldowns: { quota_fallback_ms: 2000 } }, adapters: [adapter], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  srv = await serve({ gateway: gw, token: TOKEN, port: 0 });
  process.env.CLI_BATON_URL = srv.url;
  process.env.CLI_BATON_TOKEN = TOKEN;
});
after(async () => { await srv.close(); await gw.close(); });

const { openJobs, createJob, getJob, setJob, summary } = await import("../src/store.js");
const { Worker } = await import("../src/worker.js");
const { decide, errorFromGateway } = await import("../src/playbooks.js");
const { DEFAULT_PLAYBOOKS } = await import("../src/config.js");
const { Notifier } = await import("../src/notify.js");

const spec = (name, n) => ({
  name, alias: "best",
  items: Array.from({ length: n }, (_, i) => ({ id: i + 1, city: `C${i + 1}` })),
  steps: [{ name: "ask", type: "call", messages: [{ role: "user", content: "Which country is {{item.city}} in?" }], response_format: { type: "json_schema", json_schema: { name: "c", schema: { type: "object", required: ["country"], properties: { country: { type: "string" } } } } }, save_as: "result" }]
});
const worker = (id, captured = []) => new Worker(id, { notifier: new Notifier({ channelNames: [], extra: { capture: async (p) => captured.push(p) } }), maxSleepMs: 200, statusTtlMs: 0 });

test("playbooks map cli-baton error codes", () => {
  assert.equal(errorFromGateway({ code: "ALL_TARGETS_COOLING", retryAt: 5 }).cls, "exhausted");
  assert.equal(errorFromGateway({ code: "ALL_TARGETS_UNAVAILABLE" }).cls, "auth");
  assert.equal(errorFromGateway({ code: "GATEWAY_UNREACHABLE", cls: "gateway" }).cls, "gateway");
  const now = 1000;
  assert.deepEqual([decide(DEFAULT_PLAYBOOKS, { cls: "exhausted", retryAt: 9000 }, { now }).action, decide(DEFAULT_PLAYBOOKS, { cls: "exhausted", retryAt: 9000 }, { now }).at], ["retry-later", 9000]);
  assert.equal(decide(DEFAULT_PLAYBOOKS, { cls: "auth" }, { now }).action, "pause");
  assert.equal(decide(DEFAULT_PLAYBOOKS, { cls: "bad-output" }, { attempts: 3, now }).action, "fail");
});

test("a job runs to completion and saves validated results", async () => {
  state.mode = "ok"; state.seen = [];
  const db = openJobs();
  const { id } = createJob(db, { spec: spec("ok", 4), baseDir: dir });
  setJob(db, id, { status: "running" });
  assert.equal(await worker(id).run(), "done");
  const s = summary(db, id);
  assert.equal(s.counts.done, 4);
  const r = JSON.parse(db.prepare("SELECT result_json FROM items WHERE job_id = ? AND idx = 0").get(id).result_json);
  assert.equal(JSON.stringify(r).includes("country-of-C1"), true);
});

test("a quota wall parks the job until the gateway's retry time, then it finishes", async () => {
  state.mode = "quota"; state.seen = [];
  setTimeout(() => { state.mode = "ok"; }, 1500);
  const db = openJobs();
  const { id } = createJob(db, { spec: spec("wall", 2), baseDir: dir });
  setJob(db, id, { status: "running" });
  const t0 = Date.now();
  assert.equal(await worker(id).run(), "done");
  assert.ok(Date.now() - t0 >= 1000, "waited for the wall");
  assert.equal(summary(db, id).counts.done, 2);
});

test("auth failure pauses the job with a reason", async () => {
  state.mode = "auth";
  const db = openJobs();
  const { id } = createJob(db, { spec: spec("auth", 2), baseDir: dir });
  setJob(db, id, { status: "running" });
  assert.equal(await worker(id).run(), "paused");
  assert.match(getJob(db, id).pause_reason, /auth/);
  state.mode = "ok";
  gw.clearCooldown(); // the auth failure correctly benched the target for 10 minutes
});

test("crash-proof: killing the worker mid-job, the supervisor restarts it and every item completes once", async () => {
  state.mode = "ok"; state.seen = []; state.delayMs = 300;
  const db = openJobs();
  const { id } = createJob(db, { spec: spec("crash", 8), baseDir: dir });
  setJob(db, id, { status: "running" });
  const sup = spawn(process.execPath, [new URL("../bin/cli-baton-jobs.js", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "supervise", id], { env: process.env, stdio: "ignore", windowsHide: true });
  const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
  assert.ok(await until(() => summary(db, id).counts.done >= 3), "progress before the kill");
  const victim = getJob(db, id).worker_pid;
  process.kill(victim, "SIGKILL");
  assert.ok(await until(() => { const w = getJob(db, id).worker_pid; return w && w !== victim; }), "supervisor started a new worker");
  assert.ok(await until(() => getJob(db, id).status === "done", 60000), "job finished");
  await until(() => sup.exitCode !== null, 10000);
  const s = summary(db, id);
  assert.equal(s.counts.done, 8);
  assert.ok(state.seen.filter((c) => c === "C1").length === 1, "finished items are not redone");
  state.delayMs = 0;
});

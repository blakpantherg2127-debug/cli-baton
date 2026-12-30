// The window opens while an agent is slow to answer: a Codex that doesn't answer, or a usage read that
// takes long (offline, a slow network), holds neither the dashboard's start nor its first answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serveDashboard } from "../src/dashboard.js";
import { liveProcessCount } from "../src/process.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const FAKE_AS = fileURLToPath(new URL("./fakes/fake-app-server.mjs", import.meta.url));

test("Codex that doesn't answer holds a start only for the start's own wait, then its own default model is used", async () => {
  const codex = (await import("../src/adapters/codex.js")).default;
  const home = tmp("slow-codex-"), log = join(home, "asked.jsonl");
  const ctx = (mode, timeoutMs) => ({ env: { ...process.env, CODEX_BIN: FAKE_AS, FAKE_AS_MODE: mode, FAKE_AS_LOG: log, HOME: home, USERPROFILE: home }, timeoutMs, now: Date.now, signal: new AbortController().signal });
  const [answered] = await codex.detect(ctx("ok", 5000));
  assert.equal(answered.model, "gpt-account-default", "answering, the account's default is picked");
  const t = Date.now();
  const [mute] = await codex.detect(ctx("mute", 800));
  assert.ok(Date.now() - t < 4000, `not answering, detection took ${Date.now() - t} ms (its wait is 800 ms)`);
  assert.equal(mute.id, "codex", "Codex is still found");
  assert.equal(mute.model, null, "the CLI's own default model is used");
  assert.ok(existsSync(log) && readFileSync(log, "utf8").includes("initialize"), "it was asked");
  assert.equal(liveProcessCount(), 0, "the app-server that didn't answer was stopped");
});

test("/dashboard.json answers at once while an agent's usage is read; the reading comes with a later answer", async () => {
  let reads = 0, done = false;
  const snap = { at: Date.now(), allowed: true, source: "test", windows: [{ name: "five_hour", usedPercent: 40, resetsAt: Date.now() + 3600000 }] };
  const gw = {
    env: { HOME: tmp("slow-home-"), CLI_BATON_CONFIG_DIR: tmp("slow-cfg-") }, stateDir: null, sharedDir: tmp("slow-shared-"), status: () => ({ targets: [{ target: "codex", adapter: "codex", provider: "openai-subscription", state: "ready" }] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [],
    quota: async ({ refresh }) => {
      if (refresh) { reads++; await new Promise((r) => setTimeout(r, 2500)); done = true; }
      return [{ provider: "openai-subscription", adapter: "codex", snapshot: done ? snap : null, history: [], cooldowns: [], error: null }];
    }
  };
  const token = "slow-agents-token-0123456789";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [] });
  const get = async () => (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json();
  try {
    const t = Date.now();
    const first = await get();
    assert.ok(Date.now() - t < 1500, `the first answer took ${Date.now() - t} ms while the usage read takes 2.5 s`);
    assert.equal(reads, 1, "the live read was started");
    assert.equal(first.agents[0].windows.length, 0, "nothing read yet");
    await get();
    assert.equal(reads, 1, "one live read at a time");
    await new Promise((r) => setTimeout(r, 2700));
    const later = await get();
    assert.equal(later.agents[0].windows[0]?.usedPercent, 40, "the reading is there once it arrived");
  } finally { await s.close(); }
});

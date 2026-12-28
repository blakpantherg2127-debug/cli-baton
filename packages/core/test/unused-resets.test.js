// Unused limit resets (D-323): when a limit is hit and Codex's own account read says there are banked resets, the
// message and `status` say so and where to use one. cli-baton never uses one.
// Stand-in app-server and readings; no real agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fromCodexRateLimits, unusedResets } from "../src/quota.js";
import { readCodexQuota } from "../src/adapters/codex-app-server.js";
import { actOnWall } from "../src/watch.js";

const FAKE_AS = fileURLToPath(new URL("./fakes/fake-app-server.mjs", import.meta.url));

test("Codex's account read: banked resets are counted, and none is no line", () => {
  const two = fromCodexRateLimits({ rateLimitResetCredits: { availableCount: 2, credits: [{ id: "a" }, { id: "b" }] }, rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1 } } });
  assert.equal(two.resetCredits, 2);
  assert.match(unusedResets(two), /^Codex has 2 unused limit resets: you can use one in the Codex app: .*cli-baton never uses one\.$/);
  const none = fromCodexRateLimits({ rateLimitResetCredits: { availableCount: 0 }, rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300 } } });
  assert.equal(none.resetCredits, undefined);
  assert.equal(unusedResets(none), null);
  assert.equal(unusedResets(null), null);
  assert.match(unusedResets({ resetCredits: 1, at: Date.now() }), /has 1 unused limit reset:/);
});

test("a reading older than half an hour says nothing: the reset may be used by now", () => {
  const now = Date.now();
  assert.ok(unusedResets({ resetCredits: 1, at: now - 29 * 60000 }, { now }));
  assert.equal(unusedResets({ resetCredits: 1, at: now - 31 * 60000 }, { now }), null);
  assert.equal(unusedResets({ resetCredits: 1 }, { now }), null, "no time, no telling");
});

test("the read the gateway already makes carries the count, and only reads: nothing is spent", { timeout: 30000 }, async () => {
  const log = join(mkdtempSync(join(tmpdir(), "resets-as-")), "calls.jsonl");
  writeFileSync(log, "");
  const q = await readCodexQuota({ bin: FAKE_AS, env: { ...process.env, FAKE_AS_RESETS: "1", FAKE_AS_LOG: log } });
  assert.equal(q.resetCredits, 1);
  const methods = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).method).filter(Boolean);
  assert.ok(methods.includes("account/rateLimits/read"));
  assert.ok(!methods.some((m) => /consume|rateLimitResetCredit\//.test(m)), `no reset was used: ${methods.join(", ")}`);
});

test("the limit message says it, with the limit, and changes nothing else", () => {
  const cools = [];
  const gw = { config: { targets: { codex: { id: "codex", adapter: "codex", provider: "openai-subscription" } } }, state: { setCooldown: (ids, c) => cools.push([ids, c]) } };
  const notes = [];
  const r = actOnWall(gw, { tool: "codex", until: Date.now() + 3600000, reason: "Codex usage limit reached", stopped: true }, { notify: (n) => notes.push(n), note: unusedResets({ resetCredits: 1, at: Date.now() }) });
  assert.match(r.message, /Codex hit its limit .*Codex has 1 unused limit reset: you can use one in the Codex app/);
  assert.match(notes[0].message, /cli-baton never uses one/);
  assert.equal(cools.length, 1, "cooled as at any limit");
  const plain = actOnWall(gw, { tool: "codex", until: Date.now() + 3600000, reason: "x", stopped: true }, {});
  assert.doesNotMatch(plain.message, /reset:/);
});

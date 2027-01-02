// Free usage readings (D-318): Claude Code asked for its usage without a prompt (control requests over
// stream-json, get_usage), Antigravity by `agy usage --json`. No tokens, no model call. Stand-in agents
// (src/testing/fake-cli.mjs), temp folders and a fake clock only; no real agent is run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { createFakeCli } from "../src/testing/index.js";
import { claudeUsageSnapshot, readClaudeUsage, agyUsageSnapshot, windowsFor, toMs } from "../src/usage-read.js";
import { readClaudeUsageFree, refreshClaudeUsage, claudeProvider, shouldAskClaude, ASK_EVERY_MS } from "../src/claude-usage.js";
import { claudeReading } from "../src/limit-soon.js";
import { knownUsage } from "../src/relay.js";
import { hasRoom } from "../src/quota.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const RESET = Math.floor(Date.now() / 1000) + 3600;
const usage = (five, week = 30) => ({ rate_limits: { five_hour: { utilization: five, resets_at: RESET }, seven_day: { utilization: week, resets_at: new Date((RESET + 86400 * 3) * 1000).toISOString() }, seven_day_opus: { utilization: 99, resets_at: RESET } } });
const sideCalls = (fake) => { const f = join(fake.dir, "state", "side.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
const fakeEnv = (fake, more = {}) => ({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, ...more });

function claudeFake(answer) {
  const fake = createFakeCli();
  const env = { ...fake.env, FAKE_CLI_KIND: "claude" };
  if (answer === "hang") env.FAKE_CLI_USAGE = "hang";
  else if (answer) { const f = join(fake.dir, "usage.json"); writeFileSync(f, JSON.stringify(answer)); env.FAKE_CLI_USAGE = f; }
  return { ...fake, env };
}

test("get_usage's answer: the 5-hour and weekly windows, in percent, with their resets; one model's week left out", () => {
  const s = claudeUsageSnapshot(usage(42.4, 61), { now: 1000 });
  assert.deepEqual(s.windows.map((w) => [w.name, w.usedPercent]), [["five_hour", 42], ["seven_day", 61]]);
  assert.equal(s.windows[0].resetsAt, RESET * 1000, "seconds");
  assert.equal(s.windows[1].resetsAt, (RESET + 86400 * 3) * 1000, "ISO text");
  assert.equal(s.at, 1000);
  assert.equal(claudeUsageSnapshot({}), null);
  assert.equal(claudeUsageSnapshot({ rate_limits: { five_hour: { utilization: null } } }), null, "no number: no reading");
  assert.equal(toMs(1767225600000), 1767225600000, "milliseconds stay");
});

test("Claude Code is asked without a prompt: initialize, then get_usage, and no model call", { timeout: 30000 }, async () => {
  const fake = claudeFake(usage(72));
  const r = await readClaudeUsage({ bin: fake.bin, env: fakeEnv(fake) });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.snapshot.windows[0].usedPercent, 72);
  assert.equal(r.snapshot.source, "claude get_usage");
  assert.equal(fake.calls().length, 0, "no prompt was sent");
  const args = sideCalls(fake)[0];
  for (const a of ["-p", "--input-format", "stream-json", "--output-format", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--settings"]) assert.ok(args.includes(a), a);
  assert.equal(args[args.indexOf("--settings") + 1], '{"disableAllHooks":true}', "the user's hooks don't run");
});

test("signed out, Claude Code 2.1.358 answers get_usage with no limits: unknown, and said why", { timeout: 30000 }, async () => {
  // The answer as a real Claude Code 2.1.358 gave it, signed out (the session part shortened).
  const out = claudeFake({ session: { total_cost_usd: 0 }, subscription_type: null, rate_limits_available: false, rate_limits: null, behaviors: null });
  const r = await readClaudeUsage({ bin: out.bin, env: fakeEnv(out) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no usage limits to report here \(signed out/);
});

test("an older Claude Code, one that never answers, or none at all: the reading is unknown", { timeout: 40000 }, async () => {
  const old = claudeFake(null);
  const a = await readClaudeUsage({ bin: old.bin, env: fakeEnv(old) });
  assert.equal(a.ok, false);
  assert.match(a.reason, /Unsupported control request/);
  const hang = claudeFake("hang");
  const t0 = Date.now();
  const b = await readClaudeUsage({ bin: hang.bin, env: fakeEnv(hang), timeoutMs: 1500 });
  assert.equal(b.ok, false);
  assert.match(b.reason, /didn't answer/);
  assert.ok(Date.now() - t0 < 8000, "bounded");
  const c = await readClaudeUsage({ bin: join(tmp("no-claude-"), "claude-missing"), env: process.env });
  assert.equal(c.ok, false);
  assert.equal((await readClaudeUsage({})).ok, false);
});

test("the free reading is filed under the Claude targets' provider, where the warning looks (it looked under the wrong name)", { timeout: 30000 }, async () => {
  const fake = claudeFake(usage(88));
  const gw = await createGateway({ config: { targets: { "claude-haiku": { adapter: "claude", model: "haiku", provider: "anthropic-subscription", bin: fake.bin } } }, detect: false, stateDir: false, sharedStateDir: tmp("usage-shared-"), env: fakeEnv(fake) });
  try {
    const r = await readClaudeUsageFree(gw);
    assert.equal(r.ok, true, r.reason);
    assert.equal(claudeProvider(gw), "anthropic-subscription");
    assert.equal(gw.state.quota("anthropic"), null, "nothing under the old name");
    const seen = claudeReading(gw.state.quota(claudeProvider(gw)));
    assert.deepEqual(seen.windows.map((w) => [w.name, w.usedPercent]), [["5-hour", 88], ["weekly", 30]]);
  } finally { await gw.close(); }
});

test("refreshing it yourself: free when Claude Code says; only otherwise the one small call", { timeout: 60000 }, async () => {
  const free = claudeFake(usage(40));
  const gw = await createGateway({ config: { targets: { "claude-haiku": { adapter: "claude", model: "haiku", bin: free.bin } } }, detect: false, stateDir: false, sharedStateDir: tmp("usage-shared-"), env: fakeEnv(free) });
  try {
    const r = await refreshClaudeUsage(gw);
    assert.equal(r.ok, true);
    assert.equal(r.free, true);
    assert.equal(free.calls().length, 0, "no call");
  } finally { await gw.close(); }
  const old = claudeFake(null);
  const gw2 = await createGateway({ config: { targets: { "claude-haiku": { adapter: "claude", model: "haiku", bin: old.bin } } }, detect: false, stateDir: false, sharedStateDir: tmp("usage-shared-"), env: fakeEnv(old) });
  try {
    await refreshClaudeUsage(gw2).catch(() => {});
    assert.equal(old.calls().length, 1, "the free reading failed, so the one small call was made");
    assert.equal(sideCalls(old).length, 1, "after asking for free first");
  } finally { await gw2.close(); }
});

test("when the watcher asks: every 5 minutes while a Claude session is at work or a later task waits, never while paused", () => {
  const now = 10 * ASK_EVERY_MS;
  assert.equal(shouldAskClaude({ now, lastActivity: now - 1000 }), true, "a session at work, never asked");
  assert.equal(shouldAskClaude({ now, lastActivity: now - 1000, lastAsk: now - ASK_EVERY_MS + 1000 }), false, "asked under 5 minutes ago");
  assert.equal(shouldAskClaude({ now, lastActivity: now - 1000, lastAsk: now - ASK_EVERY_MS }), true, "5 minutes on");
  assert.equal(shouldAskClaude({ now, lastActivity: now - ASK_EVERY_MS - 1 }), false, "no session at work");
  assert.equal(shouldAskClaude({ now, laterWaiting: true }), true, "a later task waits");
  assert.equal(shouldAskClaude({ now, lastActivity: now - 1000, laterWaiting: true, paused: true }), false, "paused");
  assert.equal(shouldAskClaude({ now }), false, "nothing to ask for");
});

const AGY = { command: { name: "usage", data: { groups: [
  { name: "Gemini Pro", buckets: [{ window: "5h", remaining_fraction: 0.25, reset_time: new Date((RESET) * 1000).toISOString() }, { window: "weekly", remaining_fraction: 0.9, reset_time: RESET + 86400 }] },
  { name: "Gemini Flash", buckets: [{ window: "5h", remaining_fraction: 1, reset_time: RESET }] },
  { name: "Claude", models: ["claude-sonnet-4.6"], buckets: [{ window: "5h", remaining_fraction: 0.5, reset_time: RESET }] }
] } } };

test("Antigravity: each group is its own limit, and a model is judged by its own group only", () => {
  const s = agyUsageSnapshot(AGY, { now: 5 });
  assert.equal(s.windows.length, 4);
  const pro = windowsFor(s, "gemini-3-pro-high");
  assert.deepEqual(pro.map((w) => [w.name, w.usedPercent]), [["5-hour", 75], ["weekly", 10]]);
  assert.equal(pro[0].resetsAt, RESET * 1000);
  assert.deepEqual(windowsFor(s, "gemini-3-flash").map((w) => w.usedPercent), [0], "a full Pro doesn't make Flash full");
  assert.deepEqual(windowsFor(s, "claude-sonnet-4.6").map((w) => w.usedPercent), [50], "by the group's own model list");
  assert.deepEqual(windowsFor(s, "something-else"), [], "a model in no group: unknown");
  assert.equal(windowsFor({ windows: [{ name: "5h", usedPercent: 3 }] }, "any").length, 1, "no groups: one limit for all");
  assert.equal(agyUsageSnapshot({ command: { data: {} } }), null);
  assert.equal(agyUsageSnapshot({ command: { data: { groups: [{ name: "x", buckets: [{ window: "5h" }] }] } } }), null, "no fraction: no reading");
});

test("a relay's switch-at sees an Antigravity model's own group", () => {
  const snap = { at: Date.now(), windows: agyUsageSnapshot(AGY).windows };
  const gw = { config: { targets: { "agy-best": { provider: "google-subscription", model: "gemini-3-pro-high" }, "agy-fast": { provider: "google-subscription", model: "gemini-3-flash" } } }, state: { quota: () => snap } };
  assert.equal(knownUsage(gw, "agy-best").usedPercent, 75);
  assert.equal(knownUsage(gw, "agy-fast").usedPercent, 0);
});

test("agy usage --json is asked only of agy 1.5.22 or newer; an error is an unknown reading", { timeout: 60000 }, async () => {
  const fake = createFakeCli(), file = join(fake.dir, "agy-usage.json");
  writeFileSync(file, JSON.stringify(AGY));
  const mk = (extra) => createGateway({ config: { targets: { "agy-best": { adapter: "agy", model: "gemini-3-pro-high", bin: fake.bin } } }, detect: false, stateDir: false, sharedStateDir: tmp("usage-shared-"), env: fakeEnv(fake, { FAKE_CLI_KIND: "agy", ...extra }) });
  const gw = await mk({ FAKE_CLI_AGY_USAGE: file });
  try {
    const s = await gw.freshQuota("agy-best", { maxAgeMs: 0 });
    assert.equal(s.source, "agy usage --json");
    assert.equal(windowsFor(s, "gemini-3-pro-high")[0].usedPercent, 75);
    assert.equal(fake.calls().length, 0, "no prompt");
    assert.deepEqual(sideCalls(fake).at(-1), ["usage", "--json"]);
  } finally { await gw.close(); }
  const { clearProbeCache } = await import("../src/probe.js");
  clearProbeCache();
  const before = sideCalls(fake).length;
  const old = await mk({ FAKE_CLI_LEGACY: "1", FAKE_CLI_AGY_USAGE: file });
  try {
    assert.equal(await old.freshQuota("agy-best", { maxAgeMs: 0 }), null);
    assert.equal(sideCalls(fake).length, before, "an older agy isn't asked");
  } finally { await old.close(); clearProbeCache(); }
  const broken = await mk({});
  try { assert.equal(await broken.freshQuota("agy-best", { maxAgeMs: 0 }), null, "unknown command: unknown"); } finally { await broken.close(); }
});

test("the running watcher asks Claude Code while one of its sessions works, and warns from that reading", { timeout: 90000 }, async () => {
  const home = tmp("usage-watch-home-"), projects = join(home, ".claude", "projects", "-work-shop");
  mkdirSync(projects, { recursive: true });
  mkdirSync(join(home, ".codex", "sessions"), { recursive: true });
  const fake = claudeFake(usage(91));
  const work = tmp("usage-watch-work-"), log = join(home, "watch.log");
  const env = { ...process.env, ...fake.env, CLAUDE_BIN: fake.bin, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_NO_TIP: "1" };
  const child = spawn(process.execPath, [CLI, "watch", "--log", log], { env, stdio: "ignore" });
  const read = () => { try { return readFileSync(log, "utf8"); } catch { return ""; } };
  const waitFor = async (re, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(read())) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
  try {
    assert.ok(await waitFor(/Watching Claude Code, Codex, Antigravity and OpenCode/), read());
    writeFileSync(join(projects, "s1.jsonl"), JSON.stringify({ type: "user", cwd: work, sessionId: "s1", timestamp: new Date().toISOString(), message: { role: "user", content: "go on" } }) + "\n");
    assert.ok(await waitFor(/Claude Code has used 91% of its 5-hour limit/), read());
    assert.equal(fake.calls().length, 0, "read for free, no model call");
  } finally { child.kill(); }
});

// The answers below are real ones (agy 1.6.4 and Claude Code 2.1.358, 2026-12-28), shortened.
test("agy names a group \"Gemini Models\": its models find it, others don't (D-318)", () => {
  const bucket = (left) => [{ id: "x", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: left, reset_time: "2026-12-30T23:49:23Z" }];
  const answer = (...groups) => agyUsageSnapshot({ status: "SUCCESS", command: { name: "usage", data: { groups: groups.map(([name, left]) => ({ name, buckets: bucket(left) })) } } });
  const one = answer(["Gemini Models", 0.9369400143623352]);
  assert.deepEqual(windowsFor(one, "gemini-helium-high").map((w) => [w.name, w.usedPercent]), [["weekly", 6]]);
  assert.equal(windowsFor(one, null).length, 1, "agy's own default model: there is only one limit it can be");
  assert.equal(windowsFor(one, "claude-opus").length, 0);
  const two = answer(["Gemini Models", 0.9], ["Claude and GPT Models", 0]);
  assert.deepEqual(windowsFor(two, "claude-opus").map((w) => w.usedPercent), [100]);
  assert.deepEqual(windowsFor(two, "gpt-oss-120b").map((w) => w.usedPercent), [100]);
  assert.deepEqual(windowsFor(two, "gemini-helium-low").map((w) => w.usedPercent), [10]);
  assert.equal(windowsFor(two, null).length, 0, "which of the two isn't known");
});

test("a full Claude limit means no more calls until its reset, unless extra usage is on (D-318)", () => {
  const read = (five, extra) => claudeUsageSnapshot({ rate_limits_available: true, rate_limits: { five_hour: { utilization: Math.round(five), utilization_precise: five, resets_at: "2026-12-28T12:30:00+00:00" }, seven_day: { utilization: 38, utilization_precise: 37.3, resets_at: "2027-01-02T05:00:00+00:00" }, extra_usage: extra } });
  assert.equal(read(100, { is_enabled: false }).allowed, false);
  assert.equal(read(100, null).allowed, false);
  assert.equal(read(99.6, null).allowed, null, "not full yet, though it rounds to 100");
  assert.equal(read(100, { is_enabled: true }).allowed, null, "paid extra usage goes on");
  assert.equal(read(13, null).allowed, null);
});

test("a usage reading with room in it isn't shown as unknown (D-318)", () => {
  const now = Date.now(), w = (usedPercent, h = 1) => ({ name: "five_hour", usedPercent, resetsAt: now + h * 3600000 });
  assert.equal(hasRoom({ allowed: null, windows: [w(1), w(38)] }, now), true);
  assert.equal(hasRoom({ allowed: null, windows: [w(1), w(100)] }, now), false);
  assert.equal(hasRoom({ allowed: null, windows: [w(1, -1)] }, now), false, "that window has reset since: unknown");
  assert.equal(hasRoom({ allowed: false, windows: [w(1)] }, now), false);
  assert.equal(hasRoom(null, now), false);
});

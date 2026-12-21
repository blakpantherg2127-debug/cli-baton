// Switch before the limit (D-158): a turn that would start on an agent already near the end of a
// usage window starts on the next ready agent instead, so the turn isn't lost to the limit mid-way.
// Agents are scripted (no model calls); git, the files and the tests they run are real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { relay, readRelay, knownUsage, earlySwitch, windowLabel, RELAY_DEFAULTS } from "../src/relay.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const quiet = { verifyRequirements: false, learn: false, out: { write() {} }, info: process.env.RELAY_DEBUG ? (s) => console.error(s) : () => {} };
const HOUR = 3600000;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "switch-at-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nif (n >= 3) { console.log('# pass 3\\n# fail 0'); } else { console.log('# pass ' + n + '\\n# fail ' + (3 - n)); process.exit(1); }\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/** A usage snapshot as the gateway keeps it: one window at `used` percent, resetting in an hour. */
const usage = (used, { name = "five_hour", resetsAt = Date.now() + HOUR, allowed = true } = {}) =>
  ({ source: "test", at: Date.now(), allowed, windows: [{ name, usedPercent: used, resetsAt }] });

/** Writes one step per turn, and reports `report(n)` as its usage after turn n (null: reports nothing). */
function agent(id, log, report = () => null) {
  let n = 0;
  return {
    id, kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      log.push(id);
      n++;
      const f = join(req.cwd, "steps.txt");
      writeFileSync(f, `${readFileSync(f, "utf8")}${id} step\n`);
      const snap = report(n);
      return { text: `${id} turn ${n}`, usage: { input: 10, output: 5 }, ...(snap ? { quotaSnapshot: snap } : {}) };
    }
  };
}

async function gateway(agents, dir) {
  return createGateway({ adapters: agents, detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
}

test("relay: an agent at 91% of its 5-hour window hands the next turn to the next agent before the limit", async () => {
  const dir = repo(), log = [];
  const gw = await gateway([agent("claude", log, () => usage(91)), agent("codex", log)], dir);
  try {
    const info = [];
    const r = await relay(gw, { ...quiet, info: (s) => info.push(s), cwd: dir, goal: "Add the three missing steps.", verify: "node check.js", on: ["claude", "codex"], sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    // Turn 1 runs on claude (nothing known yet); it reports 91%, so turn 2 starts on codex, whose
    // usage is unknown, and codex keeps the work.
    assert.deepEqual(st.turns.map((t) => t.target), ["claude", "codex", "codex"]);
    assert.equal(st.turns[1].handoffFrom, "claude", "the normal handoff");
    assert.equal(st.earlySwitches.length, 1);
    assert.deepEqual({ ...st.earlySwitches[0], at: 0 }, { turn: 2, from: "claude", to: "codex", usedPercent: 91, window: "five_hour", at: 0 });
    assert.ok(info.some((s) => s.includes("claude is at 91% of its 5-hour window; continuing on codex")), info.join("\n"));
    assert.match(st.summary, /switched early 1 time before a usage limit/);
    assert.equal(st.switches, undefined, "an early switch isn't a switch for lack of progress");
  } finally { await gw.close(); }
});

test("relay: --switch-at 100 turns the early switch off, and a lower threshold switches sooner", async () => {
  for (const [switchAt, want] of [[100, ["claude", "claude", "claude"]], [RELAY_DEFAULTS.switchAt, ["claude", "claude", "claude"]], [60, ["claude", "codex", "codex"]]]) {
    const dir = repo(), log = [];
    const gw = await gateway([agent("claude", log, () => usage(70)), agent("codex", log)], dir);
    try {
      const r = await relay(gw, { ...quiet, cwd: dir, goal: "Add the three missing steps.", verify: "node check.js", on: ["claude", "codex"], switchAt, sleep: async () => assert.fail("no wait") });
      assert.equal(r.status, "done");
      assert.deepEqual(readRelay(gw).turns.map((t) => t.target), want, `--switch-at ${switchAt} at 70% used`);
    } finally { await gw.close(); }
  }
});

test("relay: unknown usage, or every other agent over the threshold or cooling, means no early switch", async () => {
  const cases = [
    ["no usage reported", () => null, null],
    ["usage without percentages", () => ({ ...usage(null), windows: [{ name: "five_hour", usedPercent: null, resetsAt: Date.now() + HOUR }] }), null],
    ["the window already reset", () => usage(95, { resetsAt: Date.now() - 1000 }), null],
    ["the other agent is over it too", () => usage(91), usage(88)],
    ["the other agent is cooling", () => usage(91), usage(100, { allowed: false })]
  ];
  for (const [why, mine, other] of cases) {
    const dir = repo(), log = [];
    const gw = await gateway([agent("claude", log, mine), agent("codex", log)], dir);
    if (other) gw.recordQuota(gw.config.targets.codex, other);
    try {
      const r = await relay(gw, { ...quiet, cwd: dir, goal: "Add the three missing steps.", verify: "node check.js", on: ["claude", "codex"], sleep: async () => assert.fail("no wait") });
      assert.equal(r.status, "done", why);
      const st = readRelay(gw);
      assert.deepEqual(st.turns.map((t) => t.target), ["claude", "claude", "claude"], why);
      assert.equal(st.earlySwitches, undefined, why);
    } finally { await gw.close(); }
  }
});

test("knownUsage and earlySwitch read the gateway's usage the way the relay needs", async () => {
  const dir = repo();
  const gw = await gateway([agent("a", []), agent("b", []), agent("c", [])], dir);
  try {
    const now = Date.now();
    assert.equal(knownUsage(gw, "a", now), null, "nothing reported");
    gw.recordQuota(gw.config.targets.a, { source: "t", at: now, allowed: true, windows: [{ name: "five_hour", usedPercent: 40, resetsAt: now + HOUR }, { name: "seven_day", usedPercent: 92.4, resetsAt: now + 50 * HOUR }] });
    assert.deepEqual(knownUsage(gw, "a", now), { usedPercent: 92, window: "seven_day", resetsAt: now + 50 * HOUR }, "the fullest window counts");
    assert.equal(knownUsage(gw, "a", now + 51 * HOUR), null, "both windows have reset since");
    // A window with no reset time counts for five hours after it was seen.
    gw.recordQuota(gw.config.targets.b, { source: "t", at: now, allowed: null, windows: [{ name: "5h", usedPercent: 90, resetsAt: null }] });
    assert.equal(knownUsage(gw, "b", now + HOUR)?.usedPercent, 90);
    assert.equal(knownUsage(gw, "b", now + 6 * HOUR), null);
    assert.equal(knownUsage(gw, "nobody", now), null);

    assert.equal(earlySwitch(gw, ["a", "b", "c"], 85, now)?.to, "c", "b is over the threshold too, c is unknown");
    assert.deepEqual(earlySwitch(gw, ["a", "b", "c"], 85, now).order, ["c", "a", "b"], "the first agent stays as a fallback");
    assert.equal(earlySwitch(gw, ["a", "b"], 85, now), null, "every other agent is over it");
    assert.equal(earlySwitch(gw, ["a", "c"], 100, now), null, "100 is off");
    assert.equal(earlySwitch(gw, ["c", "a"], 85, now), null, "unknown usage never switches early");
    assert.equal(earlySwitch(gw, ["a"], 85, now), null, "no one to switch to");
  } finally { await gw.close(); }
  assert.equal(windowLabel("five_hour"), "5-hour");
  assert.equal(windowLabel("seven_day"), "7-day");
  assert.equal(windowLabel("seven_day_opus"), "7-day");
  assert.equal(windowLabel("5h"), "5-hour");
  assert.equal(windowLabel("7d"), "7-day");
  assert.equal(windowLabel("weekly"), "weekly");
});

test("relay: Claude's own rate_limit_event (the stand-in CLI at 91%) moves the next turn to the next agent", async () => {
  const { createFakeCli } = await import("../src/testing/index.js");
  const { clearProbeCache } = await import("../src/probe.js");
  clearProbeCache();
  const dir = repo(), log = [];
  const fake = createFakeCli({ scenario: { claude: { default: { mode: "ok", utilization: 0.91 } } } });
  const solver = agent("solver", log);
  const gw = await createGateway({ adapters: [solver], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: "claude" },
    config: { targets: { claude: { adapter: "claude", provider: "anthropic", model: "m", bin: fake.bin }, codex: { adapter: "solver", provider: "openai" } } } });
  try {
    const info = [];
    const r = await relay(gw, { ...quiet, info: (s) => info.push(s), cwd: dir, goal: "Add the three missing steps.", verify: "node check.js", on: ["claude", "codex"], switchAfter: 0, sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.equal(st.turns[0].target, "claude");
    assert.ok(st.turns.slice(1).every((t) => t.target === "codex"), st.turns.map((t) => t.target).join());
    assert.ok(info.some((s) => s.includes("claude is at 91% of its 5-hour window; continuing on codex")), info.join("\n"));
    // claude worked one turn; its other call is writing the handoff for codex.
    // (A turn's prompt may open with the brief, D-177.)
    const turns = fake.calls().filter((c) => /^(?:## Brief from cli-baton[\s\S]*## The task\n)?Add the three missing steps\./.test(c.prompt ?? ""));
    assert.equal(turns.length, 1, "claude worked one turn only");
  } finally { await gw.close(); }
});

test("cli: --switch-at takes a percent from 1 to 100", () => {
  for (const bad of ["0", "150", "lots"]) {
    const r = spawnSync(process.execPath, [CLI, "relay", "Add a step.", "--verify", "node check.js", "--switch-at", bad], { cwd: mkdtempSync(join(tmpdir(), "switch-at-cli-")), encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "" } });
    assert.equal(r.status, 2, `--switch-at ${bad}: ${r.stderr}`);
    assert.match(r.stderr, /--switch-at takes a percent from 1 to 100/);
  }
  const help = spawnSync(process.execPath, [CLI, "help", "relay"], { encoding: "utf8" });
  assert.match(help.stdout, /--switch-at <percent>; 100: off/);
});

test("relay: an agent whose turns report no usage (codex exec) is read live before the turn, and switched early when near the limit (D-161)", async () => {
  const dir = repo(), log = [];
  // Like Codex run through `codex exec`: its turns report nothing, but its adapter can read usage
  // live (Codex: account/rateLimits/read, no model call).
  const codexLike = agent("codex", log);
  let reads = 0;
  codexLike.quota = async () => { reads++; return usage(93, { name: "5h" }); };
  const gw = await gateway([codexLike, agent("claude", log)], dir);
  try {
    const info = [];
    const r = await relay(gw, { ...quiet, info: (s) => info.push(s), cwd: dir, goal: "Add the three missing steps.", verify: "node check.js", on: ["codex", "claude"], sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.equal(st.turns[0].target, "claude", "the first turn already starts on the next agent");
    assert.ok(info.some((s) => s.includes("codex is at 93% of its 5-hour window; continuing on claude")), info.join("\n"));
    assert.ok(reads >= 1 && reads <= 2, `read live, and not again while the reading is fresh (${reads} reads)`);
  } finally { await gw.close(); }
});

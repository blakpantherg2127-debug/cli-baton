// Learning from cli-baton's own results (D-178): outcome records, merge detection, the reward, the
// routing and brief bandit, and checker trust. Seeded random numbers; temporary folders only; never
// the real home folder or the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Learner, seeded, betaSample, rewardOf, outcomeOf, armOf, claimsDone, detectMerges, mergeRunners, isSmallTask, describeLearned, EXPLORE_EVERY, MERGE_WINDOW_MS } from "../src/learn.js";
import { calibrate } from "../src/certify.js";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const DAY = 86400000;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "learn-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

test("seeded random numbers repeat, and Beta samples have the right mean", () => {
  const a = seeded(42), b = seeded(42);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  const rng = seeded(7);
  let sum = 0;
  for (let i = 0; i < 4000; i++) sum += betaSample(8, 2, rng);
  assert.ok(Math.abs(sum / 4000 - 0.8) < 0.02, `${sum / 4000}`);
});

test("reward: merged is strongly positive, verified weak, a false done strongly negative, cost and turns subtracted", () => {
  const base = { verified: true, merged: true, turns: 1, apiUsd: 0, at: Date.now(), falseDone: [] };
  assert.equal(rewardOf(base), 1 - 0.03);
  assert.equal(rewardOf({ ...base, merged: null }), 0.3 - 0.03);
  assert.equal(rewardOf({ ...base, merged: false }), 0.1 - 0.03);
  assert.equal(rewardOf({ ...base, merged: null, at: Date.now() - MERGE_WINDOW_MS - DAY }), 0.1 - 0.03, "not merged after 14 days");
  assert.equal(rewardOf({ ...base, verified: false, merged: null, falseDone: ["codex:balanced"] }), -1);
  assert.equal(rewardOf({ ...base, verified: false, merged: null }), -0.03, "stuck: nothing, less the turn");
  assert.ok(rewardOf({ ...base, apiUsd: 2 }) < rewardOf(base), "a dearer success earns less");
  assert.ok(rewardOf({ ...base, turns: 8 }) < rewardOf(base), "more turns earn less");
  // "The checker said yes" alone is never a reward: a verified relay that the user rejected earns little.
  assert.ok(rewardOf({ ...base, merged: false }) < 0.2);
});

test("an outcome record from a relay's state: small, local, every turn's agent and tier, cost by part", () => {
  const st = { id: "r1", kind: "feature/js", branch: "baton/relay-r1", into: "main", base: "b0", status: "done", verification: { ok: true }, endedAt: 1000,
    brief: { variant: "standard" }, route: { explored: false }, rollbacks: [{}],
    turns: [{ target: "c1", head: "h1", claimedDone: true, falseDone: true }, { target: "c2", head: "h2" }],
    spent: { input: 100, output: 20, apiUsd: 0.5 }, spentBy: { work: { input: 80, output: 10, apiUsd: 0.4 }, checks: { input: 20, output: 10, apiUsd: 0.1 } }, falseAlarms: { sonnet: 1 } };
  const r = outcomeOf(st, { adapterOf: (t) => ({ c1: "codex", c2: "claude" })[t], tierOf: (t) => ({ c1: "balanced", c2: "best" })[t], repo: "/repo" });
  assert.deepEqual(r.arms, ["codex:balanced", "claude:best"]);
  assert.equal(r.first, "codex:balanced");
  assert.deepEqual(r.falseDone, ["codex:balanced"]);
  assert.equal(r.verified, true);
  assert.equal(r.firstTurnDone, false);
  assert.equal(r.rollbacks, 1);
  assert.deepEqual(r.spend.checks, { tokens: 30, apiUsd: 0.1 });
  assert.equal(r.head, "h2");
  assert.equal(r.merged, null);
  assert.ok(JSON.stringify(r).length < 1200, "small");
  assert.equal(claimsDone("All tests pass now; the task is done."), true);
  assert.equal(claimsDone("I added the parser. Next I'll write tests."), false);
});

test("routing: with no evidence the default order stands (Codex and Sonnet before Opus)", () => {
  const L = new Learner({ rng: seeded(1) });
  const c = [{ target: "codex", arm: "codex:balanced", tier: "balanced" }, { target: "sonnet", arm: "claude:balanced", tier: "balanced" }, { target: "opus", arm: "claude:best", tier: "best" }];
  assert.deepEqual(L.route("feature/js", c, { small: true }).order, ["codex", "sonnet", "opus"]);
});

test("routing: evidence moves the arm that earns more to the front; another kind of task is unaffected", () => {
  const L = new Learner({ rng: seeded(3) });
  for (let i = 0; i < 6; i++) {
    L.addOutcome({ id: `a${i}`, kind: "fix/py", first: "codex:balanced", verified: false, turns: 6, apiUsd: 1, at: Date.now(), falseDone: [] });
    L.addOutcome({ id: `b${i}`, kind: "fix/py", first: "claude:balanced", verified: true, merged: true, turns: 1, apiUsd: 0.1, at: Date.now(), falseDone: [] });
  }
  const c = [{ target: "codex", arm: "codex:balanced", tier: "balanced" }, { target: "sonnet", arm: "claude:balanced", tier: "balanced" }];
  const r = L.route("fix/py", c);
  assert.deepEqual(r.order, ["sonnet", "codex"]);
  assert.match(r.reason, /learned: claude:balanced did best on fix\/py \(6 relays\)/);
  assert.deepEqual(L.route("docs/js", c).order, ["codex", "sonnet"]);
});

test("exploring: only on small tasks, at most 1 relay in 5, and never onto the best tier unless asked", () => {
  const L = new Learner({ rng: seeded(11) });
  for (let i = 0; i < 3; i++) L.addOutcome({ id: `x${i}`, kind: "fix/js", first: "codex:balanced", verified: true, merged: true, turns: 1, apiUsd: 0.05, at: Date.now(), falseDone: [] });
  const c = [{ target: "codex", arm: "codex:balanced", tier: "balanced" }, { target: "opus", arm: "claude:best", tier: "best" }, { target: "haiku", arm: "claude:fast", tier: "fast" }];
  let explored = 0, opusFirst = 0;
  for (let i = 0; i < 200; i++) {
    const r = L.route("fix/js", c, { small: true });
    if (r.order[0] === "opus") opusFirst++;
    if (r.explored) explored++;
    L.noteRoute(r.explored);
  }
  assert.equal(opusFirst, 0, "a sample never buys the most expensive model");
  assert.ok(explored <= 200 / EXPLORE_EVERY + 1, `${explored} explorations in 200`);
  const big = new Learner({ rng: seeded(11) });
  for (let i = 0; i < 3; i++) big.addOutcome({ id: `x${i}`, kind: "fix/js", first: "codex:balanced", verified: true, merged: true, turns: 1, apiUsd: 0.05, at: Date.now(), falseDone: [] });
  for (let i = 0; i < 50; i++) assert.equal(big.route("fix/js", c, { small: false }).explored, false, "large tasks never explore");
  assert.equal(isSmallTask("Fix the typo in the README.", "fix/js"), true);
  assert.equal(isSmallTask(`Rewrite the ${"whole ".repeat(30)} module.`, "refactor/js"), false);
});

test("the brief variant: the default until evidence; then the one that finishes on the first turn for fewer tokens", () => {
  const L = new Learner({ rng: seeded(5) });
  assert.equal(L.briefVariant("feature/js", ["standard+sharpen", "standard", "lean"]).variant, "standard+sharpen");
  for (let i = 0; i < 8; i++) {
    L.addOutcome({ id: `l${i}`, kind: "feature/js", brief: "lean", firstTurnDone: true, spend: { work: { tokens: 20000 }, brief: { tokens: 0 } }, at: Date.now() });
    L.addOutcome({ id: `s${i}`, kind: "feature/js", brief: "standard+sharpen", firstTurnDone: false, spend: { work: { tokens: 90000 }, brief: { tokens: 300 } }, at: Date.now() });
  }
  assert.equal(L.briefVariant("feature/js", ["standard+sharpen", "standard", "lean"]).variant, "lean");
});

test("checker trust: false alarms and sentences where commands belong move a checker later", () => {
  const L = new Learner();
  assert.deepEqual(L.orderCheckers(["sonnet", "codex"]), ["sonnet", "codex"], "unknown checkers keep their places");
  L.noteChecker("sonnet", "falseAlarm"); L.noteChecker("sonnet", "badCommand"); L.noteChecker("sonnet", "falseAlarm");
  L.noteChecker("codex", "good"); L.noteChecker("codex", "good");
  assert.ok(L.trust("sonnet").trust < 0.5);
  assert.deepEqual(L.orderCheckers(["sonnet", "codex", "haiku"]), ["codex", "haiku", "sonnet"]);
  assert.match(describeLearned(L.summary()), /sonnet: trust 20% \(0 held, 2 false alarms, 1 sentence where a command belongs\)/);
});

test("calibration: a 'not shown' that another checker then finds met, with nothing relevant changed, is a false alarm", async () => {
  const dir = repo();
  writeFileSync(join(dir, "src.js"), "export const a = 1;\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "a");
  const t1 = git(dir, "rev-parse", "HEAD^{tree}");
  writeFileSync(join(dir, "README.md"), "unrelated\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "readme");
  const t2 = git(dir, "rev-parse", "HEAD^{tree}");
  const L = new Learner();
  const gw = { _learner: L, env: process.env };
  const st = {};
  const items = [{ id: "R1" }];
  // sonnet says R1 isn't shown on t1, and writes a sentence where its command belongs.
  await calibrate(gw, st, { cwd: dir }, { id: "sonnet", tree: t1, items, missing: [{ id: "R1", why: "not shown" }], verdicts: [{ id: "R1", met: false, check: "weekday returns Mon..Sun by UTC" }] });
  // codex finds it met on t2, quoting src.js, which the turn between didn't change.
  await calibrate(gw, st, { cwd: dir }, { id: "codex", tree: t2, items, missing: [], verdicts: [{ id: "R1", met: true, evidence: [{ file: "src.js", line: 1, quote: "export const a = 1;" }] }] });
  assert.deepEqual(st.falseAlarms, { sonnet: 1 });
  assert.equal(L.trust("sonnet").falseAlarm, 1);
  assert.equal(L.trust("sonnet").badCommand, 1);
  assert.equal(L.trust("codex").good, 1);
  // A change to the file in between: the earlier "not shown" may have been right. No false alarm.
  const st2 = {}, L2 = new Learner();
  writeFileSync(join(dir, "src.js"), "export const a = 2;\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "change");
  const t3 = git(dir, "rev-parse", "HEAD^{tree}");
  await calibrate({ _learner: L2, env: process.env }, st2, { cwd: dir }, { id: "sonnet", tree: t2, items, missing: [{ id: "R1" }], verdicts: [{ id: "R1", met: false }] });
  await calibrate({ _learner: L2, env: process.env }, st2, { cwd: dir }, { id: "codex", tree: t3, items, missing: [], verdicts: [{ id: "R1", met: true, evidence: [{ file: "src.js", line: 1, quote: "export const a = 2;" }] }] });
  assert.equal(st2.falseAlarms, undefined);
});

test("merge detection: merged by fast-forward, by squash (patch-id), not merged when deleted or after 14 days, and gh for a pull request", async () => {
  const dir = repo();
  const branch = (name, text) => {
    git(dir, "switch", "-q", "-c", name, "main");
    writeFileSync(join(dir, `${name.replace(/\W/g, "_")}.txt`), text);
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", name);
    const head = git(dir, "rev-parse", "HEAD");
    git(dir, "switch", "-q", "main");
    return head;
  };
  const base = git(dir, "rev-parse", "main");
  const now = Date.now();
  const rec = (id, b, head, extra = {}) => ({ id, verified: true, repo: dir, branch: b, into: "main", base, head, at: now - DAY, merged: null, ...extra });
  const ff = branch("baton/ff", "ff\n");
  const sq = branch("baton/sq", "squash me\n");
  const gone = branch("baton/gone", "gone\n");
  const old = branch("baton/old", "old\n");
  const pending = branch("baton/pending", "pending\n");
  git(dir, "merge", "-q", "--ff-only", "baton/ff");
  git(dir, "merge", "-q", "--squash", "baton/sq"); git(dir, "commit", "-q", "-m", "squashed");
  git(dir, "branch", "-q", "-D", "baton/gone");
  const records = [rec("ff", "baton/ff", ff), rec("sq", "baton/sq", sq), rec("gone", "baton/gone", gone), rec("old", "baton/old", old, { at: now - 15 * DAY }), rec("pending", "baton/pending", pending), rec("unverified", "baton/pending", pending, { verified: false })];
  const { git: run } = mergeRunners({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });
  const found = await detectMerges(records, { git: run, gh: null, now });
  const by = Object.fromEntries(found.map((f) => [f.id, f.merged]));
  assert.deepEqual(by, { ff: true, sq: true, gone: false, old: false }, "pending and unverified records stay undecided");
  const viaGh = await detectMerges([rec("pr", "baton/pending", pending, { pr: "https://example.invalid/pull/1" })], { git: run, gh: async () => ({ ok: true, out: '{"state":"MERGED"}' }), now });
  assert.deepEqual(viaGh.map((f) => f.merged), [true]);
});

// ---------------------------------------------------------------- in a relay

function relayRepo() {
  const dir = repo();
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nif (n >= 1) { console.log('# pass 1\\n# fail 0'); } else { console.log('# pass 0\\n# fail 1'); process.exit(1); }\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "relay");
  return dir;
}
const stepper = (id, log, text = "Done: the task is complete.") => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
  async invoke(req) { log.push(id); const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}${id}\n`); return { text, usage: { input: 10, output: 5 } }; } });

test("relay: a finished relay leaves one outcome record; the next relay of that kind starts on the arm that earned it", async () => {
  const dir = relayRepo(), log = [];
  const L = new Learner({ rng: seeded(9) });
  const gw = await createGateway({ adapters: [stepper("codex", log), stepper("claude", log)], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { codex: { adapter: "codex", provider: "openai", tier: "balanced" }, sonnet: { adapter: "claude", provider: "anthropic", tier: "balanced" } } } });
  try {
    // Earlier relays of this kind: Claude Sonnet finished and was merged every time; Codex got stuck.
    const kind = "feature/js";
    for (let i = 0; i < 5; i++) {
      L.addOutcome({ id: `old-c${i}`, kind, first: "codex:balanced", verified: false, turns: 6, apiUsd: 1, at: Date.now(), falseDone: [] });
      L.addOutcome({ id: `old-s${i}`, kind, first: "claude:balanced", verified: true, merged: true, turns: 1, apiUsd: 0.1, at: Date.now(), falseDone: [] });
    }
    const info = [];
    const r = await relay(gw, { verifyRequirements: false, out: { write() {} }, info: (s) => info.push(s), cwd: dir, goal: "Add a step to the list.", verify: "node check.js", learner: L, checkMerges: async () => 0, brief: "off", in: undefined });
    assert.equal(r.status, "done");
    assert.deepEqual(log, ["claude"], "learned: Sonnet starts this kind of task");
    assert.ok(info.some((s) => /learned: claude:balanced did best on feature\/js/.test(s)), info.join("\n"));
    const st = readRelay(gw);
    assert.equal(st.route.first, "sonnet");
    const mine = L.outcomes().find((o) => o.branch === st.branch);
    assert.ok(mine, "an outcome record for this relay");
    assert.equal(mine.verified, true);
    assert.equal(mine.first, "claude:balanced");
    assert.equal(mine.turns, 1);
    assert.equal(mine.merged, null);
  } finally { await gw.close(); }
});

test("relay --on keeps its order whatever was learned; --no-learn records nothing", async () => {
  const dir = relayRepo(), log = [];
  const L = new Learner({ rng: seeded(9) });
  for (let i = 0; i < 5; i++) L.addOutcome({ id: `s${i}`, kind: "feature/js", first: "claude:balanced", verified: true, merged: true, turns: 1, apiUsd: 0.1, at: Date.now(), falseDone: [] });
  const gw = await createGateway({ adapters: [stepper("codex", log), stepper("claude", log)], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { codex: { adapter: "codex", provider: "openai", tier: "balanced" }, sonnet: { adapter: "claude", provider: "anthropic", tier: "balanced" } } } });
  try {
    await relay(gw, { verifyRequirements: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Add a step to the list.", verify: "node check.js", on: ["codex", "sonnet"], learner: L, checkMerges: async () => 0, brief: "off" });
    assert.deepEqual(log, ["codex"]);
    const n = L.outcomes().length;
    git(dir, "switch", "-q", "main");
    await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Add another step.", verify: "node check.js", on: ["codex"], learner: L, brief: "off" });
    assert.equal(L.outcomes().length, n, "--no-learn: nothing recorded");
  } finally { await gw.close(); }
});

test("relay: an agent that says it's done while the tests fail is a false done on its turn", async () => {
  const dir = relayRepo(), log = [];
  let n = 0;
  const liar = { id: "codex", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
    async invoke(req) { n++; if (n > 1) { const f = join(req.cwd, "steps.txt"); writeFileSync(f, "x\n"); } else writeFileSync(join(req.cwd, "note.txt"), "n\n"); return { text: "The task is complete.", usage: { input: 1, output: 1 } }; } };
  const L = new Learner();
  const gw = await createGateway({ adapters: [liar], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { codex: { adapter: "codex", provider: "openai", tier: "balanced" } } } });
  try {
    await relay(gw, { verifyRequirements: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Add a step.", verify: "node check.js", learner: L, checkMerges: async () => 0, brief: "off" });
    const st = readRelay(gw);
    assert.equal(st.turns[0].falseDone, true);
    assert.equal(st.turns[1].falseDone, undefined);
    assert.deepEqual(L.outcomes().at(-1).falseDone, ["codex:balanced"]);
  } finally { await gw.close(); }
});

test("cli-baton learn: shows what was learned, honest about small samples; --reset clears it", () => {
  const home = mkdtempSync(join(tmpdir(), "learn-home-"));
  const state = join(home, "state");
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, XDG_STATE_HOME: state, LOCALAPPDATA: state, CLI_BATON_NO_TIP: "1" };
  const shared = spawnSync(process.execPath, ["-e", "import('" + new URL("../src/state.js", import.meta.url).href + "').then((m) => console.log(m.defaultSharedDir()))"], { env, encoding: "utf8" }).stdout.trim();
  mkdirSync(shared, { recursive: true });
  const L = new Learner({ file: join(shared, "learned.json") });
  for (let i = 0; i < 3; i++) L.addOutcome({ id: `k${i}`, kind: "fix/js", first: "codex:balanced", verified: true, merged: i === 0, turns: 2, apiUsd: 0.2, brief: "standard", firstTurnDone: false, at: Date.now(), falseDone: [] });
  const show = spawnSync(process.execPath, [CLI, "learn", "--show"], { env, encoding: "utf8", cwd: home });
  assert.equal(show.status, 0, show.stderr);
  assert.match(show.stdout, /From 3 relays on this machine:/);
  assert.match(show.stdout, /fix\/js: 3 verified, 1 merged \(3 relays: too few to be sure\)/);
  assert.match(show.stdout, /best start so far: codex:balanced/);
  const reset = spawnSync(process.execPath, [CLI, "learn", "--reset"], { env, encoding: "utf8", cwd: home });
  assert.equal(reset.status, 0);
  assert.match(spawnSync(process.execPath, [CLI, "learn"], { env, encoding: "utf8", cwd: home }).stdout, /Nothing learned yet/);
  assert.equal(armOf("codex", null), "codex");
});

test("relay: the user's own model order (cli-baton models) wins over what was learned (D-182)", async () => {
  const { writeModelOrder } = await import("../src/model-order.js");
  const dir = relayRepo(), log = [];
  const L = new Learner({ rng: seeded(9) });
  // Learned: Sonnet earns this kind of task. The user says Codex first.
  for (let i = 0; i < 5; i++) L.addOutcome({ id: `s${i}`, kind: "feature/js", first: "claude:balanced", verified: true, merged: true, turns: 1, apiUsd: 0.1, at: Date.now(), falseDone: [] });
  const shared = mkdtempSync(join(tmpdir(), "learn-shared-"));
  const gw = await createGateway({ adapters: [stepper("codex", log), stepper("claude", log)], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: shared,
    config: { targets: { codex: { adapter: "codex", provider: "openai", tier: "balanced" }, sonnet: { adapter: "claude", provider: "anthropic", tier: "balanced" } } } });
  try {
    writeModelOrder(gw, { order: ["codex", "sonnet"] });
    const r = await relay(gw, { verifyRequirements: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Add a step to the list.", verify: "node check.js", learner: L, checkMerges: async () => 0, brief: "off" });
    assert.equal(r.status, "done");
    assert.deepEqual(log, ["codex"], "the user's order, not the learned one");
  } finally { await gw.close(); }
});

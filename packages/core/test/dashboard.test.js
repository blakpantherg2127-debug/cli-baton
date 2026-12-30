// The dashboard: running, waiting and queued relays across projects, each agent's state and limit,
// spending, and every task's verification result. Agents are scripted; git, files and tests are real.
import { limitName } from "../src/words.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, writeRelay } from "../src/relay.js";
import { registerRelay } from "../src/supervise.js";
import { dashboardReport, serveDashboard, projectFolders, renderDashboardText, launchResume } from "../src/dashboard.js";
import { resolve } from "node:path";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// These tests are about other behaviour; checking the work against the goal has its own tests (completion.test.js).
const quiet = { verifyRequirements: false, out: { write() {} }, info: () => {} };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "dash-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nconsole.log('# pass ' + Math.min(n,2) + '\\n# fail ' + Math.max(0, 2 - n)); if (n < 2) process.exit(1);\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const solver = (id) => ({
  id, kind: "cli",
  capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
  async invoke(req) { const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}${id} step\n`); return { text: "ok", usage: { input: 100, output: 20 } }; }
});

async function gateway(dir, extra = {}) {
  return createGateway({ adapters: [solver("aa"), solver("bb")], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { aa: { adapter: "aa", provider: "acme" }, bb: { adapter: "bb", provider: "bolt" } } }, ...extra });
}

test("dashboard: finished relays carry their verification; running, waiting and queued work is listed; agents show limits and resets", async () => {
  const done = repo(), busy = repo(), registry = mkdtempSync(join(tmpdir(), "dash-reg-"));
  const gw = await gateway(done);
  try {
    // A real relay that finishes and is verified.
    const r = await relay(gw, { ...quiet, cwd: done, goal: "Add the two steps.", verify: "node check.js", check: ["node check.js"], on: ["aa"], sleep: async () => assert.fail("no wait") });
    assert.equal(r.status, "done");
    registerRelay(registry, done);

    // A second project: a relay running now (this process), one waiting for a reset, and a queue with a task not started.
    const busyGw = { stateDir: join(busy, ".clibaton") };
    mkdirSync(join(busy, ".clibaton", "relays"), { recursive: true });
    const now = Date.now();
    writeRelay(busyGw, { version: 1, pid: process.pid, goal: "Port the parser.", branch: "baton/port", status: "running", startedAt: now - 60000, turns: [{ n: 1, target: "aa", usage: { input: 50, output: 5, usd: 0 } }], inFlight: { n: 2, target: "bb", pid: process.pid, startedAt: now }, spent: { input: 50, output: 5, usd: 0 } });
    writeRelay({ stateDir: busyGw.stateDir }, { version: 1, id: "q-1", worktree: join(busy, "wt"), pid: process.pid, goal: "Add drain().", status: "waiting", waitingUntil: now + 3600000, startedAt: now - 120000, turns: [] });
    writeFileSync(join(busy, ".clibaton", "queue.json"), JSON.stringify({ version: 1, pid: process.pid, status: "running", tasks: [{ id: "q-1", goal: "Add drain().", status: "waiting" }, { id: "q-2", goal: "Document peek().", status: "queued" }, { id: "q-0", goal: "Old task", status: "done" }] }));
    registerRelay(registry, busy, { queue: join(busy, "tasks.json") });

    // An agent at its limit, with an official usage window.
    gw.state.setCooldown(["bb"], { until: now + 7200000, cls: "quota", code: "QUOTA_LIMIT" });
    gw.state.recordQuota({ provider: "acme", source: "test", at: now, allowed: true, windows: [{ name: "5h", usedPercent: 81, resetsAt: now + 1800000 }] });

    const cwds = projectFolders({ registryDir: registry, cwd: done });
    assert.deepEqual(cwds.map((c) => basename(c)).sort(), [basename(done), basename(busy)].sort());
    const d = await dashboardReport(gw, { cwds, now });

    assert.equal(d.counts.running, 1);
    assert.equal(d.counts.waiting, 1);
    assert.equal(d.counts.queued, 1, "the started task shows as a relay, the done one not at all");
    assert.equal(d.counts.verified, 1);
    const running = d.relays.find((x) => x.phase === "running");
    assert.equal(running.agent, "bb");
    assert.equal(running.goal, "Port the parser.");
    const waiting = d.relays.find((x) => x.phase === "waiting");
    assert.equal(waiting.waitingUntil, now + 3600000);
    assert.equal(waiting.queue, true);
    assert.deepEqual(d.queued.map((q) => q.goal), ["Document peek()."]);

    const fin = d.finished[0];
    assert.equal(fin.status, "done");
    assert.equal(fin.verification.ok, true);
    assert.equal(fin.verification.full, true, "an acceptance check ran, so this is more than the tests passing");
    assert.deepEqual(fin.verification.checks, [{ command: "node check.js", ok: true }]);
    assert.equal(typeof fin.verification.note, "string");
    assert.match(fin.tests, /2 passed/);

    const aa = d.agents.find((a) => a.target === "aa"), bb = d.agents.find((a) => a.target === "bb");
    assert.equal(aa.state, "ready");
    assert.deepEqual(aa.window, { name: "5h", usedPercent: 81, resetsAt: now + 1800000, readAt: now });
    assert.equal(bb.state, "cooling");
    assert.equal(bb.until, now + 7200000);

    assert.ok(d.spending.total.input >= 150);
    assert.equal(d.spending.byAgent.aa.turns >= 2, true);
    assert.ok(Array.isArray(d.trackRecord));

    const text = renderDashboardText(d);
    assert.match(text, /1 running, 1 waiting, 1 queued/);
    assert.match(text, /done\s+\S+: Add the two steps\. · verified/);
  } finally { await gw.close(); }
});

test("dashboard: a relay whose process is gone shows as interrupted, and a failed verification shows its problems", async () => {
  const dir = repo();
  const gw = await gateway(dir);
  try {
    const view = { stateDir: join(dir, ".clibaton") };
    writeRelay(view, { version: 1, pid: 999999999, goal: "Fix it.", status: "running", startedAt: Date.now(), turns: [] });
    writeRelay(view, { version: 1, id: "s-1", worktree: join(dir, "wt"), goal: "Speed it up.", status: "stuck", startedAt: Date.now() - 5000, endedAt: Date.now(), turns: [{ n: 1, target: "aa" }], verification: { ok: false, problems: ["only 3 tests pass now, but 5 passed before any change"], note: "", checks: [{ command: "npm run lint", exitCode: 1 }] } });
    const d = await dashboardReport(gw, { cwds: [dir], alive: () => false, quota: false });
    assert.equal(d.relays[0].phase, "interrupted");
    const v = d.finished[0].verification;
    assert.equal(v.ok, false);
    assert.match(v.problems[0], /only 3 tests pass/);
    assert.deepEqual(v.checks, [{ command: "npm run lint", ok: false }]);
    assert.equal(d.counts.verified, 0);

    // A relay that only passed its own test command (no baseline, no check, no fresh checkout) is
    // not counted as verified: the dashboard says nothing more was checked.
    writeRelay(view, { version: 1, id: "t-1", worktree: join(dir, "wt2"), goal: "Tidy up.", status: "done", startedAt: 1, endedAt: 2, turns: [], verification: { ok: true, problems: [], note: "", checks: [] } });
    const d2 = await dashboardReport(gw, { cwds: [dir], alive: () => false, quota: false });
    const t = d2.finished.find((r) => r.id === "t-1");
    assert.equal(t.verification.full, false);
    assert.equal(d2.counts.verified, 0);
    assert.match(renderDashboardText(d2), /Tidy up\. · tests pass, nothing more checked/);

    // With no usable test count from before, an agent that showed every request to hold is a full check; one
    // request it didn't show, or only the relay's own test run as evidence, isn't.
    const item = (id, kind, ok) => ({ id, text: `Ask ${id}`, source: "ask", kind: "requirement", status: "open", evidence: [{ tree: "t", rev: 1, kind, by: kind === "relay" ? "relay" : "agy", ok, detail: "seen" }] });
    const fullWith = async (items) => {
      writeRelay(view, { version: 1, id: "t-1", worktree: join(dir, "wt2"), goal: "Tidy up.", status: "done", startedAt: 1, endedAt: 2, turns: [], baseline: { tests: { passed: 0, failed: 1 } }, ledger: { rev: 1, next: 3, items }, verification: { ok: true, problems: [], note: "", checks: [] } });
      return (await dashboardReport(gw, { cwds: [dir], alive: () => false, quota: false })).finished.find((r) => r.id === "t-1").verification.full;
    };
    assert.equal(await fullWith([item("R1", "check", true), item("R2", "quote", true)]), true);
    assert.equal(await fullWith([item("R1", "check", true), item("R2", "verifier", false)]), false);
    assert.equal(await fullWith([item("R1", "relay", true)]), false);
  } finally { await gw.close(); }
});

test("dashboard: an interrupted relay is counted and says how to pick it up; an old stored error shows without git's progress lines (found for real)", async () => {
  const dir = repo();
  const gw = await gateway(dir);
  try {
    const view = { stateDir: join(dir, ".clibaton") };
    writeRelay(view, { version: 1, pid: 999999999, goal: "Fix it.", status: "running", startedAt: Date.now(), turns: [] });
    // Stored by a relay from before D-168, exactly as the real one was.
    const old = "could not create a worktree at C:\\wt: Preparing worktree (new branch 'baton/x')\nerror: unable to create file a.md: Filename too long\nUpdating files: 74% (612/823)\rUpdating files: 100% (823/823), done.\nfatal: Could not reset index file to revision 'HEAD'.";
    writeRelay(view, { version: 1, id: "u-1", worktree: join(dir, "wt"), goal: "Never started.", status: "unavailable", startedAt: 1, endedAt: 2, turns: [], summary: old });
    const d = await dashboardReport(gw, { cwds: [dir], alive: () => false, quota: false });
    assert.equal(d.counts.interrupted, 1);
    assert.equal(d.counts.running + d.counts.waiting, 0);
    assert.match(renderDashboardText(d), /0 running, 0 waiting, 1 interrupted, /);
    const u = d.finished.find((r) => r.id === "u-1");
    assert.ok(!/Updating files/.test(u.summary), u.summary);
    assert.match(u.summary, /Filename too long[\s\S]*Could not reset index file/);

    // The page counts it beside running and waiting and says what to run.
    const token = "page-token-0123456789abcdef";
    const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [dir] });
    let page;
    try { page = await (await fetch(s.url + "/")).text(); } finally { await s.close(); }
    const script = page.split("<script>")[1].split("</script>")[0];
    const els = {};
    const sandbox = {
      document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }) },
      location: { hash: `#token=${token}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
      URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0,
      fetch: async () => ({ status: 200, json: async () => ({ ...d, projects: [dir] }) })
    };
    const run = new Function(...Object.keys(sandbox), `return (async () => { ${script.replace("load().catch", "await load().catch")} })();`);
    await run(...Object.values(sandbox));
    assert.match(els.stats.innerHTML, /<b>1<\/b><span>interrupted<\/span>/);
    assert.match(els.relays.innerHTML, /Fix it\.[\s\S]*interrupted[\s\S]*cli-baton relay --resume-all/);
  } finally { await gw.close(); }
});

test("dashboard server: loopback only, the page holds no data, the data needs the token", async () => {
  const dir = repo();
  const gw = await gateway(dir);
  try {
    writeRelay({ stateDir: join(dir, ".clibaton") }, { version: 1, goal: "Secret goal text", status: "done", startedAt: 1, endedAt: 2, turns: [], verification: { ok: true, problems: [], note: "1 tests pass", checks: [] } });
    const token = "dash-token-0123456789abcdef";
    const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [dir] });
    try {
      const res = await fetch(s.url + "/");
      const page = await res.text();
      assert.match(page, /<title>cli-baton<\/title>/);
      assert.ok(!page.includes("Secret goal text"));
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal((await fetch(s.url + "/dashboard.json")).status, 401);
      assert.equal((await fetch(s.url + "/dashboard.json", { headers: { authorization: "Bearer wrong" } })).status, 401);
      const d = await (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json();
      assert.equal(d.finished[0].goal, "Secret goal text");
      assert.equal((await fetch(s.url + "/nope")).status, 404);
    } finally { await s.close(); }
    await assert.rejects(serveDashboard({ gateway: gw, token, host: "0.0.0.0", port: 0 }), (e) => e.code === "CONFIG_INVALID");
    await assert.rejects(serveDashboard({ gateway: gw, token: "", port: 0 }), (e) => e.code === "CONFIG_INVALID");
  } finally { await gw.close(); }
});

test("dashboard page: its script renders the report, escapes what agents wrote, and labels each verification", async () => {
  const dir = repo();
  const gw = await gateway(dir);
  try {
    const view = { stateDir: join(dir, ".clibaton") };
    writeRelay(view, { version: 1, pid: process.pid, goal: "Port <img src=x onerror=alert(1)>", status: "running", startedAt: Date.now(), turns: [{ n: 1, target: "aa", usage: { input: 10, output: 2 } }], inFlight: { target: "bb" } });
    writeRelay(view, { version: 1, id: "v-1", worktree: join(dir, "w1"), goal: "Verified task", status: "done", startedAt: 1, endedAt: 2, turns: [], verification: { ok: true, problems: [], note: "", checks: [{ command: "node check.js", exitCode: 0 }] } });
    writeRelay(view, { version: 1, id: "v-2", worktree: join(dir, "w2"), goal: "Tests-only task", status: "done", startedAt: 1, endedAt: 3, turns: [], verification: { ok: true, problems: [], note: "", checks: [] } });
    writeRelay(view, { version: 1, id: "v-3", worktree: join(dir, "w3"), goal: "Refused task", status: "stuck", startedAt: 1, endedAt: 4, turns: [], verification: { ok: false, problems: ["tests were removed"], note: "", checks: [] } });
    const token = "page-token-0123456789abcdef";
    const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [dir] });
    let data, page;
    try {
      page = await (await fetch(s.url + "/")).text();
      data = await (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json();
    } finally { await s.close(); }
    data.agents[0].windows = [
      { name: "seven_day", usedPercent: 80, resetsAt: Date.now() + 86400000, readAt: Date.now() - 120000 },
      { name: "five_hour", usedPercent: 30, resetsAt: Date.now() + 3600000, readAt: Date.now() - 120000 }
    ];
    data.agents[0].window = data.agents[0].windows[0];
    data.agents[0].claudeWall = { window: "five_hour", resetsAt: Date.now() + 3600000, seenAt: Date.now() };
    // Run the page's own script against the data, with just enough of a browser around it.
    const script = page.split("<script>")[1].split("</script>")[0];
    const els = {};
    const sandbox = {
      document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }) },
      location: { hash: `#token=${token}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
      URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0,
      fetch: async (_u, o) => { assert.equal(o.headers.authorization, `Bearer ${token}`); return { status: 200, json: async () => data }; }
    };
    const run = new Function(...Object.keys(sandbox), `return (async () => { ${script.replace("load().catch", "await load().catch")} })();`);
    await run(...Object.values(sandbox));
    assert.match(els.sub.textContent, /1 project · updated/);
    assert.match(els.relays.innerHTML, /Port &lt;img src=x onerror=alert\(1\)&gt;/);
    assert.ok(!els.relays.innerHTML.includes("<img"), "what an agent or a goal says is never markup");
    assert.match(els.relays.innerHTML, /on <b>bb<\/b> now/);
    assert.match(els.finished.innerHTML, /Verified task[\s\S]*✓ verified/);
    assert.match(els.finished.innerHTML, /Tests-only task[\s\S]*its tests pass, nothing more was checked/);
    assert.match(els.finished.innerHTML, /Refused task[\s\S]*✗ not verified[\s\S]*tests were removed/);
    assert.match(els.stats.innerHTML, /<b>1<\/b><span>done and verified<\/span>/);
    assert.match(els.agents.innerHTML, /<b>aa<\/b>/);
    assert.match(els.agents.innerHTML, /7-day[\s\S]*80% used[\s\S]*5-hour[\s\S]*30% used/);
    assert.match(els.agents.innerHTML, /read 2m ago/);
    for (const w of data.agents[0].windows) assert.ok(els.agents.innerHTML.includes(new Date(w.resetsAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })));

  } finally { await gw.close(); }
});

test("dashboard: all active Claude and Codex windows are ordered and listed in text", async () => {
  const dir = repo(), gw = await gateway(dir);
  try {
    const now = Date.now(), readAt = now - 120000;
    for (const [provider, names] of [["acme", ["five_hour", "seven_day"]], ["bolt", ["5h", "weekly"]]]) {
      gw.state.recordQuota({ provider, source: "test", at: readAt, allowed: true, windows: [
        { name: names[0], usedPercent: 30, resetsAt: now + 3600000 },
        { name: names[1], usedPercent: 80, resetsAt: now + 86400000 },
        { name: "expired", usedPercent: 100, resetsAt: now }
      ] });
    }
    const d = await dashboardReport(gw, { cwds: [dir], now });
    for (const [i, names] of [[0, ["seven_day", "five_hour"]], [1, ["weekly", "5h"]]]) {
      const a = d.agents[i];
      assert.deepEqual(a.windows.map((w) => w.name), names);
      assert.deepEqual(a.windows.map((w) => w.usedPercent), [80, 30]);
      assert.ok(a.windows.every((w) => w.readAt === readAt && w.resetsAt > now));
      assert.deepEqual(a.window, a.windows[0]);
      const line = renderDashboardText(d).split("\n").find((l) => l.includes(a.target));
      const at = names.map((n) => line.indexOf(limitName(n)));
      assert.ok(at[0] > 0 && at[0] < at[1], line);
      for (const w of a.windows) assert.ok(line.includes(`${limitName(w.name)} ${w.usedPercent}% used, resets ${new Date(w.resetsAt).toLocaleString()}`));
      assert.ok(!line.includes("expired"));
    }
    gw.state.recordQuota({ provider: "acme", source: "test", at: now, allowed: false, windows: [
      { name: "seven_day", usedPercent: 90, resetsAt: now + 86400000 },
      { name: "five_hour", usedPercent: 30, status: "rejected", resetsAt: now + 3600000 }
    ] });
    const blocked = await dashboardReport(gw, { cwds: [dir], now });
    assert.deepEqual(blocked.agents[0].windows.map((w) => w.name), ["five_hour", "seven_day"], "the blocking window precedes a fuller window");
  } finally { await gw.close(); }
});

test("dashboard: a usage window that has reset since its reading isn't shown as current (found for real, D-167)", async () => {
  const dir = repo();
  const gw = await gateway(dir);
  try {
    const now = Date.now();
    // Read 40 hours ago at 100%, reset since: the agent is ready, and 100% says nothing about now.
    gw.state.recordQuota({ provider: "acme", source: "test", at: now - 41 * 3600000, allowed: true, windows: [{ name: "seven_day", usedPercent: 100, resetsAt: now - 40 * 3600000 }] });
    gw.state.recordQuota({ provider: "bolt", source: "test", at: now, allowed: true, windows: [{ name: "5h", usedPercent: 30, resetsAt: now + 3600000 }, { name: "weekly", usedPercent: 90, resetsAt: now - 1000 }] });
    const d = await dashboardReport(gw, { cwds: [dir], now });
    const aa = d.agents.find((a) => a.target === "aa"), bb = d.agents.find((a) => a.target === "bb");
    assert.equal(aa.window, null);
    assert.match(aa.usageNote, /reset since its last reading/);
    assert.deepEqual({ name: bb.window.name, used: bb.window.usedPercent }, { name: "5h", used: 30 }, "the open window, not the fuller one that has reset");
    assert.match(renderDashboardText(d), /aa\s+ready · reset since its last reading/);
  } finally { await gw.close(); }
});

test("codex: the model chosen in config.toml is used when the account offers it, else the account's default (found for real, D-167)", async () => {
  const { pickCodexModel, configuredCodexModel } = await import("../src/adapters/codex.js");
  const list = [{ id: "gpt-6.1-terra", isDefault: true }, { id: "gpt-6.1-sol", isDefault: false }];
  assert.equal(pickCodexModel(list, "gpt-6.1-sol"), "gpt-6.1-sol", "a valid choice is kept");
  assert.equal(pickCodexModel(list, "gpt-6.3-astra"), "gpt-6.1-terra", "a model the account lacks falls back to its default");
  assert.equal(pickCodexModel(list, null), "gpt-6.1-terra");
  const home = mkdtempSync(join(tmpdir(), "codex-home-"));
  writeFileSync(join(home, "config.toml"), 'personality = "pragmatic"\nmodel = "gpt-6.1-sol"\n\n[profiles.fast]\nmodel = "gpt-6-luna"\n');
  assert.equal(configuredCodexModel({ CODEX_HOME: home }), "gpt-6.1-sol", "the top-level model, not a profile's");
  assert.equal(configuredCodexModel({ CODEX_HOME: join(home, "missing") }), null);
});

test("dashboard: a limit hit in Claude Code itself shows, from Claude Code's own log, and every reading says how old it is (found for real, D-168)", async () => {
  const dir = repo();
  const home = mkdtempSync(join(tmpdir(), "claude-home-"));
  mkdirSync(join(home, "projects", "-c-proj"), { recursive: true });
  const now = Date.now();
  // The shape Claude Code writes when a limit refuses a request (seen in real logs): no percentage.
  const line = (resetsAt, ts) => JSON.stringify({ type: "assistant", timestamp: new Date(ts).toISOString(), isApiErrorMessage: true, quotaLimits: { status: "rejected", resetsAt: Math.floor(resetsAt / 1000), rateLimitType: "five_hour", overageStatus: "rejected" } });
  const log = join(home, "projects", "-c-proj", "s.jsonl");
  writeFileSync(log, [line(now - 3600000, now - 5 * 3600000), line(now + 2 * 3600000, now - 600000)].join("\n") + "\n");
  const gw = await createGateway({ adapters: [solver("claude"), solver("bb")], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    env: { ...process.env, CLAUDE_CONFIG_DIR: home }, config: { targets: { "claude-opus": { adapter: "claude", provider: "anthropic-subscription" }, bb: { adapter: "bb", provider: "bolt" } } } });
  try {
    gw.state.recordQuota({ provider: "bolt", source: "test", at: now - 7200000, allowed: true, windows: [{ name: "weekly", usedPercent: 16, resetsAt: now + 86400000 }] });
    const d = await dashboardReport(gw, { cwds: [dir], now });
    const c = d.agents.find((a) => a.target === "claude-opus"), b = d.agents.find((a) => a.target === "bb");
    assert.deepEqual({ window: c.claudeWall.window, resetsAt: c.claudeWall.resetsAt }, { window: "five_hour", resetsAt: Math.floor((now + 2 * 3600000) / 1000) * 1000 });
    assert.match(renderDashboardText(d), /claude-opus\s+ready · at its limit in Claude Code \(5-hour\) until/);
    assert.equal(b.window.readAt, now - 7200000, "a reading carries when it was read");
    // Once that limit has reset, nothing is claimed.
    writeFileSync(log, line(now - 60000, now - 600000) + "\n");
    const d2 = await dashboardReport(gw, { cwds: [dir], now });
    assert.equal(d2.agents.find((a) => a.target === "claude-opus").claudeWall, undefined);
  } finally { await gw.close(); }
});

test("a failed worktree's error keeps git's reasons, not its progress lines (found for real, D-168)", async () => {
  const { gitError } = await import("../src/relay.js");
  const raw = "Preparing worktree (new branch 'b')\nerror: unable to create file a.md: Filename too long\n" + Array.from({ length: 27 }, (_, i) => `Updating files: ${74 + i}% (${612 + i}/823)`).join("\r") + "\nUpdating files: 100% (823/823), done.\nfatal: Could not reset index file to revision 'HEAD'.";
  assert.equal(gitError(raw), "Preparing worktree (new branch 'b')\nerror: unable to create file a.md: Filename too long\nfatal: Could not reset index file to revision 'HEAD'.");
});

test("Refresh Claude usage: one small call on Haiku, only when asked, at most once a minute, behind the token (D-169)", async () => {
  const dir = repo();
  const calls = [];
  // A Claude stand-in that streams like the CLI and reports its usage with the result.
  const claudeLike = (id) => ({
    id, kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "provider" }),
    async invoke(req) { calls.push({ target: req.target.id, stream: false }); return { text: "ok", usage: { input: 1, output: 1 } }; },
    async *stream(req) {
      calls.push({ target: req.target.id, prompt: req.prompt, mode: req.mode, stream: true });
      yield { type: "text", delta: "ok" };
      yield { type: "result", result: { text: "ok", usage: { input: 1, output: 1 }, quotaSnapshot: { provider: "anthropic", source: "claude rate_limit_event", at: Date.now(), allowed: true, windows: [{ name: "five_hour", usedPercent: 30, resetsAt: Date.now() + 3600000 }, { name: "seven_day", usedPercent: 36, resetsAt: Date.now() + 86400000 }] } } };
    }
  });
  const gw = await createGateway({ adapters: [claudeLike("claude")], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: { "claude-opus": { adapter: "claude", provider: "anthropic-subscription", model: "opus" }, "claude-haiku": { adapter: "claude", provider: "anthropic-subscription", model: "haiku" } } } });
  const token = "dash-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [dir] });
  try {
    await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } });
    assert.equal(calls.length, 0, "loading the dashboard never calls Claude");
    assert.equal((await fetch(s.url + "/refresh-claude", { method: "POST" })).status, 401);
    assert.equal((await fetch(s.url + "/refresh-claude", { headers: { authorization: `Bearer ${token}` } })).status, 404, "only a POST refreshes");
    const r = await (await fetch(s.url + "/refresh-claude", { method: "POST", headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(r.ok, true);
    assert.equal(r.target, "claude-haiku", "the cheapest model");
    assert.deepEqual(r.snapshot.windows.map((w) => [w.name, w.usedPercent]), [["five_hour", 30], ["seven_day", 36]]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].stream, true, "streamed, so the CLI's usage event arrives");
    assert.notEqual(calls[0].mode, "agent", "no tools");
    const again = await (await fetch(s.url + "/refresh-claude", { method: "POST", headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(again.throttled, true);
    assert.equal(calls.length, 1, "a second click within a minute makes no call");
    const d = await (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json();
    const haiku = d.agents.find((a) => a.target === "claude-haiku");
    assert.equal(haiku.window.usedPercent, 36, "the dashboard shows the fresh reading");
  } finally { await s.close(); await gw.close(); }
});

test("Resume button: POST /resume starts only an interrupted relay of a known project, behind the token, never twice", async () => {
  const dir = repo(), other = repo();
  const gw = await gateway(dir);
  const view = { stateDir: join(dir, ".clibaton") };
  writeRelay(view, { version: 1, id: "r-1", worktree: join(dir, "w1"), pid: 999999991, goal: "Cut off.", status: "running", startedAt: 1, turns: [] });
  writeRelay(view, { version: 1, id: "r-2", worktree: join(dir, "w2"), pid: 999999992, goal: "Also cut off.", status: "running", startedAt: 1, turns: [] });
  writeRelay(view, { version: 1, id: "d-1", worktree: join(dir, "w3"), goal: "Finished.", status: "done", startedAt: 1, endedAt: 2, turns: [] });
  writeRelay(view, { version: 1, id: "run-1", worktree: join(dir, "w4"), pid: process.pid, goal: "Running.", status: "running", startedAt: 1, turns: [] });
  writeRelay({ stateDir: join(other, ".clibaton") }, { version: 1, id: "o-1", worktree: join(other, "w"), pid: 999999993, goal: "Elsewhere.", status: "running", startedAt: 1, turns: [] });
  const launched = [];
  let nextPid = 4242;
  const live = new Set([process.pid]);
  const launch = async ({ cwd, id }) => { launched.push({ cwd, id }); await new Promise((r) => setTimeout(r, 30)); const pid = nextPid++; live.add(pid); return { pid }; };
  const token = "resume-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [dir], alive: (pid) => live.has(pid), launch });
  const post = (body, auth = `Bearer ${token}`) => fetch(s.url + "/resume", { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ project: dir, id: "r-1" }, null)).status, 401);
    assert.equal((await post({ project: dir, id: "r-1" }, "Bearer wrong")).status, 401);
    assert.equal((await fetch(s.url + "/resume", { headers: { authorization: `Bearer ${token}` } })).status, 404, "only a POST resumes");
    const noId = await post({ project: dir, id: "" });
    assert.equal(noId.status, 400);
    assert.match((await noId.json()).reason, /older cli-baton without an id; run `cli-baton relay --resume-all`/);
    const unknown = await post({ project: dir, id: "nope" });
    assert.equal(unknown.status, 404);
    assert.match((await unknown.json()).reason, /no relay nope/);
    assert.equal((await post({ project: other, id: "o-1" })).status, 404, "a folder the dashboard doesn't show is refused");
    const done = await post({ project: dir, id: "d-1" });
    assert.equal(done.status, 409);
    assert.match((await done.json()).reason, /not interrupted/);
    assert.equal((await post({ project: dir, id: "run-1" })).status, 409, "a relay still running isn't started again");
    assert.equal(launched.length, 0, "nothing was started for a refused request");

    const ok = await post({ project: dir, id: "r-1" });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, pid: 4242 });
    assert.deepEqual(launched, [{ cwd: resolve(dir), id: "r-1" }]);
    const again = await post({ project: dir, id: "r-1" });
    assert.equal(again.status, 409, "the resumed process is still alive");
    assert.match((await again.json()).reason, /already resumed \(pid 4242\)/);

    // Two clicks at once: one start, one refusal.
    const both = await Promise.all([post({ project: dir, id: "r-2" }), post({ project: dir, id: "r-2" })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(launched.filter((l) => l.id === "r-2").length, 1, "never started twice");
  } finally { await s.close(); await gw.close(); }
});

test("Resume button: the default launcher runs the same node and cli-baton with relay --resume --id, detached, in the project folder", async () => {
  const dir = repo();
  const out = join(dir, "argv.json");
  // A stand-in for cli-baton's entry script: it records how it was started. No real relay runs.
  const entry = join(mkdtempSync(join(tmpdir(), "dash-entry-")), "fake-cli-baton.mjs");
  writeFileSync(entry, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(out)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), node: process.execPath }));\n`);
  const { pid } = launchResume({ cwd: dir, id: "r-9", node: process.execPath, entry });
  assert.ok(Number.isInteger(pid) && pid > 0);
  let got = null;
  for (let i = 0; i < 200 && !got; i++) { await new Promise((r) => setTimeout(r, 25)); try { got = JSON.parse(readFileSync(out, "utf8")); } catch { /* not yet */ } }
  assert.ok(got, "the launched process ran");
  assert.deepEqual(got.argv, ["relay", "--resume", "--id", "r-9"]);
  // macOS: the temp folder is reached through /var, a link to /private/var.
  assert.equal(realpathSync(got.cwd).toLowerCase(), realpathSync(dir).toLowerCase());
  assert.equal(got.node, process.execPath);
});

test("Resume button: each interrupted relay gets one, a click posts its folder and id with the token, and the answer shows beside it", async () => {
  const dir = repo();
  const gw = await gateway(dir);
  try {
    const view = { stateDir: join(dir, ".clibaton") };
    writeRelay(view, { version: 1, id: "r-1", worktree: join(dir, "w1"), pid: 999999991, goal: "Cut off <b>.", status: "running", startedAt: 1, turns: [] });
    writeRelay(view, { version: 1, pid: 999999992, goal: "Legacy interrupted relay without an id.", status: "running", startedAt: 1, turns: [] });
    writeRelay(view, { version: 1, id: "run-1", worktree: join(dir, "w2"), pid: process.pid, goal: "Running.", status: "running", startedAt: 1, turns: [] });
    const d = await dashboardReport(gw, { cwds: [dir], alive: (p) => p === process.pid, quota: false });
    const token = "page-token-0123456789abcdef";
    const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [dir] });
    let page;
    try { page = await (await fetch(s.url + "/")).text(); } finally { await s.close(); }
    const script = page.split("<script>")[1].split("</script>")[0];
    const els = {}, posts = [];
    let onClick = null;
    const sandbox = {
      document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }), addEventListener: (type, fn) => { if (type === "click") onClick = fn; } },
      location: { hash: `#token=${token}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
      URLSearchParams, Date, Math, Number, String, Object, JSON, setInterval: () => 0, setTimeout: () => 0,
      fetch: async (u, o) => {
        if (u === "/resume") {
          const body = JSON.parse(o.body);
          posts.push({ method: o.method, auth: o.headers.authorization, body });
          return body.id ? { status: 200, json: async () => ({ ok: true, pid: 4242 }) }
            : { status: 400, json: async () => ({ ok: false, reason: "this relay was saved by an older cli-baton without an id; run `cli-baton relay --resume-all` in C:\\x" }) };
        }
        return { status: 200, json: async () => ({ ...d, projects: [dir] }) };
      }
    };
    const run = new Function(...Object.keys(sandbox), `return (async () => { ${script.replace("load().catch", "await load().catch")} })();`);
    await run(...Object.values(sandbox));
    const buttons = els.relays.innerHTML.match(/<button[^>]*class="resume"[^>]*>/g) ?? [];
    assert.equal(buttons.length, d.relays.filter((r) => r.phase === "interrupted").length, "every interrupted relay has a Resume button, including legacy state without an id");
    assert.equal(buttons.length, 2);
    assert.match(els.relays.innerHTML, /Legacy interrupted relay without an id\.[\s\S]*?class="resume" data-path="[^"]+" data-id=""/);
    const identified = buttons.find((b) => b.includes('data-id="r-1"'));
    assert.ok(identified);
    assert.ok(identified.includes(`data-path="${d.relays.find((r) => r.id === "r-1").path}"`));
    assert.ok(typeof onClick === "function", "the page listens for clicks");
    const status = { textContent: "" };
    const button = { disabled: false, dataset: { path: dir, id: "r-1" }, parentNode: { querySelector: () => status } };
    onClick({ target: { closest: (sel) => (sel === "button.resume" ? button : null) } });
    for (let i = 0; i < 20 && !/resumed/.test(status.textContent); i++) await new Promise((r) => setImmediate(r));
    assert.deepEqual(posts, [{ method: "POST", auth: `Bearer ${token}`, body: { project: dir, id: "r-1" } }]);
    assert.match(status.textContent, /resumed \(pid 4242\)/);
    button.dataset.id = "";
    onClick({ target: { closest: () => button } });
    for (let i = 0; i < 20 && !/not resumed/.test(status.textContent); i++) await new Promise((r) => setImmediate(r));
    assert.match(status.textContent, /not resumed: this relay was saved by an older cli-baton without an id; run `cli-baton relay --resume-all`/);
    assert.deepEqual(posts[1].body, { project: dir, id: "" });
  } finally { await gw.close(); }
});

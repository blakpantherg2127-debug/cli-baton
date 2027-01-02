// Antigravity does the work of a task, not only its check, in a cli-baton nobody has configured (D-397): the README
// says it finishes your tasks, and for someone with Claude Code and Antigravity it is the only agent that can.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { continuationTargets, continueSession } from "../src/continue.js";
import { clearProbeCache } from "../src/probe.js";
import { createFakeCli, fakeAdapter } from "../src/testing/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (n) => realpathSync.native(mkdtempSync(join(tmpdir(), n)));
const sealed = (root, more = {}) => ({
  ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: join(root, ".claude"), CODEX_HOME: join(root, ".codex"),
  CLI_BATON_STATE_DIR: join(root, "state"), CLI_BATON_CONFIG_DIR: join(root, "config"), CLI_BATON_NO_APP_COPIES: "1", CLI_BATON_NO_TIP: "1", NO_COLOR: "1", ...more
});

test("found on the computer, Antigravity can do the work, before Gemini CLI on an API key", async () => {
  const open = (more) => {
    const root = tmp("agy-found-"), fake = createFakeCli({ dir: root });
    clearProbeCache(); // what this stand-in offers, not the one before it
    return createGateway({ env: sealed(root, { ...fake.env, FAKE_CLI_KIND: "agy", CLAUDE_BIN: fake.bin, AGY_BIN: fake.bin, GEMINI_CLI_BIN: fake.bin, ...more }), cwd: root, detect: { adapters: ["claude", "agy", "gemini-cli"] } });
  };
  let gw = await open();
  try {
    const order = continuationTargets(gw, "claude").map((t) => gw.config.targets[t].adapter);
    assert.ok(order.includes("agy"), `nobody but ${order.join(", ") || "no one"} could take over`);
    assert.ok(!order.includes("gemini-cli") || order.indexOf("agy") < order.indexOf("gemini-cli"), "a subscription goes before a key that costs by the token");
  } finally { await gw.close(); }
  // A version without that way of working is used for checks only, as before.
  gw = await open({ FAKE_CLI_LEGACY: "1" });
  try {
    assert.ok(Object.values(gw.config.targets).some((t) => t.adapter === "agy"), "it is still found");
    assert.ok(!continuationTargets(gw, "claude").some((t) => gw.config.targets[t].adapter === "agy"));
  } finally { await gw.close(); clearProbeCache(); }
});

test("its work runs in the project, on the model chosen, in its own auto mode; a question to it still goes the old way", async () => {
  const root = tmp("agy-turn-"), project = join(root, "project"), fake = createFakeCli({ dir: root, scenario: { agy: { default: { mode: "ok", append: "notes.txt" } } } });
  mkdirSync(project);
  const open = (more = {}) => createGateway({ env: sealed(root, { ...fake.env, FAKE_CLI_KIND: "agy", AGY_BIN: fake.bin, ...more }), cwd: project, detect: { adapters: ["agy"] } });
  let gw = await open();
  try {
    await gw.run("@agy-fast", "Add a line to notes.txt.", { mode: "agent", cwd: project, allowEdits: true });
    assert.match(readFileSync(join(project, "notes.txt"), "utf8"), /fake step/);
    assert.deepEqual(fake.calls().at(-1).acp, { cwd: project, model: "gemini-3-flash", mode: "auto" });
    await gw.run("@agy-fast", "Add a line to notes.txt.", { mode: "agent", cwd: project, allowEdits: true, permissions: "safe" });
    assert.equal(fake.calls().at(-1).acp.mode, "accept-edits", "safe: edits only");
    await gw.run("@agy-fast", "What is 2 + 2?");
    assert.equal(fake.calls().at(-1).acp, undefined);
    assert.ok(fake.calls().at(-1).args.includes("-p"));
    // It follows its own settings about edits, so it is never used where nothing may be changed.
    await assert.rejects(gw.run("@agy-fast", "Look at the project.", { mode: "agent", cwd: project }), (e) => e.code === "UNSUPPORTED_MODE");
  } finally { await gw.close(); }
  // Older, with no auto mode: edits only.
  gw = await open({ FAKE_CLI_AGY_MODES: "default,accept-edits" });
  try {
    await gw.run("@agy-fast", "Add a line to notes.txt.", { mode: "agent", cwd: project, allowEdits: true });
    assert.equal(fake.calls().at(-1).acp.mode, "accept-edits");
  } finally { await gw.close(); }
});

test("at its limit, also halfway through its work, it is known to be at its limit, until the time it gives", async () => {
  for (const before of ["", "I changed src/cart.js and am now looking at the tests."]) {
    const root = tmp("agy-limit-"), fake = createFakeCli({ dir: root, scenario: { agy: { default: { mode: "quota", text: before } } } });
    const gw = await createGateway({ env: sealed(root, { ...fake.env, FAKE_CLI_KIND: "agy", AGY_BIN: fake.bin }), cwd: root, detect: { adapters: ["agy"] } });
    try {
      await assert.rejects(gw.run("@agy-fast", "Go on.", { mode: "agent", cwd: root, allowEdits: true }), (e) => e.attempts?.[0]?.code === "QUOTA_LIMIT", before || "at once");
      const until = gw.status().targets.find((t) => t.target === "agy-fast").until, hours = (until - Date.now()) / 3600000;
      assert.ok(hours > 163 && hours < 164, `it rests ${hours} hours`);
    } finally { await gw.close(); }
  }
});

test("one turn of continue without --allow-edits: an agent that can be held to reading is asked first, Antigravity last", async () => {
  const root = tmp("agy-read-"), project = join(root, "shop"), logs = join(root, ".claude", "projects", project.replace(/[^A-Za-z0-9]/g, "-")), sid = "a9700000-0000-4000-8000-000000000002";
  mkdirSync(project); mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, `${sid}.jsonl`), ["user", "assistant"].map((role) => JSON.stringify({ type: role, sessionId: sid, cwd: project, timestamp: new Date().toISOString(), message: { role, content: "Show the delivery date at checkout." } })).join("\n") + "\n");
  const env = sealed(root, { AGY_BIN: "", PATH: "" }), says = (text) => () => ({ text, usage: { input: 1, output: 1 } });
  const agents = { agy: { readOnlyAgent: false }, "gemini-cli": {} };
  const gw = await createGateway({
    env, cwd: project, detect: false, stateDir: join(project, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(Object.keys(agents).map((a) => [a, { adapter: a, provider: a }])) },
    adapters: Object.entries(agents).map(([id, c]) => fakeAdapter({ id, kind: "cli", capabilities: { agentMode: true, ...c }, respond: says(`${id} went on.`) }))
  });
  try {
    for (const [allowEdits, target] of [[false, "gemini-cli"], [true, "agy"]]) {
      const info = [];
      const r = await continueSession(gw, { cwd: project, env, allowEdits, out: { write() {} }, info: (s) => info.push(s) });
      assert.equal(r.target, target, `edits ${allowEdits ? "" : "not "}allowed`);
      assert.doesNotMatch(info.join("\n"), /could not continue/);
    }
  } finally { await gw.close(); }
});

test("Claude Code stops at its limit and only Antigravity is there: it finishes the task", { timeout: 120000 }, () => {
  const root = tmp("agy-takes-over-"), project = join(root, "shop"), bins = join(root, "bins");
  mkdirSync(project); mkdirSync(bins);
  const stand = (kind) => { const f = join(bins, `${kind}.mjs`); writeFileSync(f, `process.env.FAKE_CLI_KIND = "${kind}";\nawait import(${JSON.stringify(new URL("../src/testing/fake-cli.mjs", import.meta.url).href)});\n`); return f; };
  const verdict = { requirements: [{ id: "R1", met: true, evidence: [{ file: "notes.txt", line: 1, quote: "fake step" }] }], approve: true, issues: [] };
  writeFileSync(join(root, "scenario.json"), JSON.stringify({ claude: { default: "quota" }, agy: { default: { mode: "ok", append: "notes.txt", text: JSON.stringify(verdict) } } }));
  const env = sealed(root, { CLAUDE_BIN: stand("claude"), AGY_BIN: stand("agy"), FAKE_CLI_SCENARIO: join(root, "scenario.json"), FAKE_CLI_STATE: join(root, "fake") });
  const run = (file, args) => { const r = spawnSync(file, args, { cwd: project, env, encoding: "utf8", timeout: 100000 }); return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` }; };
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "shop", private: true, scripts: { test: "node test.js" } }));
  writeFileSync(join(project, "test.js"), "console.log('ok 1 - a date'); console.log('# pass 1'); console.log('# fail 0');\n");
  for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=shop", "-c", "user.email=shop@example.invalid", "commit", "-qm", "start"]]) assert.equal(run("git", a).status, 0);
  const logs = join(root, ".claude", "projects", project.replace(/[^A-Za-z0-9]/g, "-")); mkdirSync(logs, { recursive: true });
  const t = Date.now() - 60000, iso = (x) => new Date(x).toISOString(), sid = "a9700000-0000-4000-8000-000000000001";
  writeFileSync(join(logs, `${sid}.jsonl`), [
    { type: "user", sessionId: sid, cwd: project, timestamp: iso(t - 600000), message: { role: "user", content: "Show the delivery date at checkout." } },
    { type: "assistant", sessionId: sid, cwd: project, timestamp: iso(t), error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.round((t + 3 * 3600000) / 1000) }, message: { role: "assistant", content: [{ type: "text", text: "You've hit your limit" }] } }
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  const r = run(process.execPath, [CLI, "relay", "--pickup"]);
  assert.equal(r.status, 0, r.out.slice(-2500));
  assert.match(r.out, /Done in \d+ turn/);
  assert.match(run("git", ["log", "--all", "-p", "--", "notes.txt"]).out, /fake step/);
});

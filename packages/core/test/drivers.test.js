// Milestone 1: structured drivers, capability probes, quota signals, JSON-RPC client.
// Parsers are tested against sanitized recordings of the real CLIs (fixtures/<tool>/<version>/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { createFakeCli } from "../src/testing/index.js";
import { parseClaudeStream } from "../src/adapters/claude.js";
import { parseCodexEvents } from "../src/adapters/codex.js";
import { parseAgyJson } from "../src/adapters/agy.js";
import { readCodexQuota, runAppServerTurn, declineRequest, openAppServer, listCodexModels } from "../src/adapters/codex-app-server.js";
import { fromClaudeRateLimit, fromCodexRateLimits, blockingWindow, quotaLevel, predictWall } from "../src/quota.js";
import { versionAtLeast, helpHas, probeCli, clearProbeCache } from "../src/probe.js";
import { RpcClient } from "../src/rpc.js";
import { pidAlive, liveProcessCount } from "../src/process.js";
import { createRedactor } from "../src/redact.js";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const fixture = (p) => readFileSync(here(`../fixtures/${p}`), "utf8");
const FAKE_AS = here("./fakes/fake-app-server.mjs");

test("claude stream-json fixtures (2.1.319, recorded for real): text, session, quota windows", () => {
  const a = parseClaudeStream(fixture("claude/2.1.319/stream-json-text.jsonl"));
  assert.equal(a.sawResult, true);
  assert.equal(a.text, "ok");
  assert.equal(a.sessionId, "00000000-0000-4000-8000-000000000001");
  assert.equal(a.version, "2.1.319");
  assert.ok(a.quota.windows.some((w) => w.name === "seven_day"));
  const b = parseClaudeStream(fixture("claude/2.1.319/stream-json-partial.jsonl"));
  assert.match(b.text, /1, 2, 3, 4, 5/);
  const five = b.quota.windows.find((w) => w.name === "five_hour");
  assert.equal(five.usedPercent, 36, "utilization comes from unifiedWindows");
  assert.equal(b.quota.windows.find((w) => w.name === "seven_day").usedPercent, 5);
  assert.equal(b.quota.allowed, true);
});

test("claude stream-json: todos from TodoWrite, errors, missing result", () => {
  const lines = [
    { type: "system", subtype: "init", session_id: "s1", claude_code_version: "9.9.9" },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "TodoWrite", input: { todos: [{ content: "rename helper", status: "completed" }, { content: "fix tests", status: "in_progress" }] } }] } },
    { type: "result", is_error: true, result: "Claude AI usage limit reached · resets 5:10am", api_error_status: 429 }
  ].map((l) => JSON.stringify(l)).join("\n");
  const p = parseClaudeStream(lines);
  assert.deepEqual(p.todos, [{ text: "rename helper", status: "completed" }, { text: "fix tests", status: "in_progress" }]);
  assert.equal(p.isError, true);
  assert.match(p.error, /429 Claude AI usage limit/);
  assert.equal(parseClaudeStream('{"type":"system","subtype":"init"}\n').sawResult, false);
});

test("codex exec --json: todos, commands and file changes", () => {
  const ev = parseCodexEvents([
    { type: "thread.started", thread_id: "t1" },
    { type: "item.completed", item: { type: "todo_list", items: [{ text: "a", completed: true }, { text: "b", completed: false }] } },
    { type: "item.completed", item: { type: "command_execution", command: "npm test", exit_code: 1, status: "failed" } },
    { type: "item.completed", item: { type: "file_change", changes: [{ path: "src/a.js", kind: "update" }] } },
    { type: "item.completed", item: { type: "agent_message", text: "done" } }
  ].map((l) => JSON.stringify(l)).join("\n"));
  assert.deepEqual(ev.todos, [{ text: "a", status: "completed" }, { text: "b", status: "pending" }]);
  assert.deepEqual(ev.commands, [{ command: "npm test", exitCode: 1, status: "failed" }]);
  assert.deepEqual(ev.fileChanges, [{ path: "src/a.js", kind: "update" }]);
  assert.equal(ev.text, "done");
});

test("agy --output-format json (shape recorded for real, incl. the eligibility error)", () => {
  assert.deepEqual(parseAgyJson('{"conversation_id":"c1","status":"SUCCESS","response":"hi","error":""}'), { conversationId: "c1", status: "SUCCESS", response: "hi", error: null });
  const e = parseAgyJson('{"conversation_id":"","status":"ERROR","response":"","error":"Eligibility check failed: Your current account is not eligible for Antigravity."}');
  assert.equal(e.status, "ERROR");
  assert.equal(parseAgyJson("plain text"), null);
});

test("quota model: Claude and Codex snapshots, blocking window, levels, prediction", () => {
  const now = Date.now();
  const c = fromClaudeRateLimit({ status: "allowed_warning", resetsAt: 2e9, rateLimitType: "seven_day", unifiedWindows: { five_hour: { utilization: 0.26, resetsAt: 2e9 - 1000 }, seven_day: { utilization: 0.99, resetsAt: 2e9 } } }, { now });
  assert.equal(c.allowed, true);
  assert.equal(blockingWindow(c, now).name, "seven_day");
  assert.equal(quotaLevel(c, now).level, "critical");
  const x = fromCodexRateLimits({ ordinaryUsageAllowed: false, rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.floor(now / 1000) + 3600 }, secondary: { usedPercent: 16, windowDurationMins: 10080 } } }, { now });
  assert.equal(x.allowed, false);
  assert.deepEqual(x.windows.map((w) => w.name), ["5h", "weekly"]);
  assert.equal(quotaLevel(x, now).level, "blocked");
  assert.equal(blockingWindow(x, now).name, "5h");
  const p = predictWall({ at: 0, windows: [{ name: "5h", usedPercent: 40, resetsAt: 4e12 }] }, { at: 3600000, windows: [{ name: "5h", usedPercent: 60, resetsAt: 4e12 }] });
  assert.equal(p, 3600000 + 2 * 3600000);
  assert.equal(predictWall({ at: 0, windows: [{ name: "5h", usedPercent: 60 }] }, { at: 10, windows: [{ name: "5h", usedPercent: 50 }] }), null);
});

test("probes: version compare, help needles, cache keyed by arguments", async () => {
  assert.ok(versionAtLeast("2.1.319", "2.1.0"));
  assert.ok(!versionAtLeast("0.40.0", "0.100.0"));
  assert.ok(!versionAtLeast(null, "1.0.0"));
  assert.ok(helpHas("a --json b", "--json"));
  clearProbeCache();
  const fake = createFakeCli();
  const env = { ...process.env, ...fake.env, FAKE_CLI_KIND: "codex" };
  const top = await probeCli(fake.bin, { env });
  const exec = await probeCli(fake.bin, { env, helpArgs: ["exec", "--help"] });
  assert.ok(top.help.includes("app-server"));
  assert.ok(exec.help.includes("--json"));
  assert.equal(top.version, "0.162.1");
});

test("doctor reports drivers and features per installed version (modern and legacy fakes)", async () => {
  for (const legacy of [false, true]) {
    clearProbeCache();
    const fake = createFakeCli();
    const gw = await createGateway({ config: { targets: { c: { adapter: "claude", model: "haiku", bin: fake.bin }, x: { adapter: "codex", bin: fake.bin }, g: { adapter: "agy", model: "m", bin: fake.bin } } }, detect: false, stateDir: false, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, ...(legacy ? { FAKE_CLI_LEGACY: "1" } : {}) } });
    // The fake infers its kind from argv; probes pass --version/--help, so pin it per adapter.
    const rows = [];
    for (const kind of ["claude", "codex", "agy"]) {
      process.env.FAKE_CLI_KIND = kind;
      clearProbeCache();
      gw.env.FAKE_CLI_KIND = kind;
      const r = (await gw.doctor()).find((x) => x.adapter === kind);
      rows.push(r);
    }
    delete process.env.FAKE_CLI_KIND;
    const [cl, cx, ag] = rows;
    assert.equal(cl.selected, legacy ? "json" : "stream-json");
    assert.equal(cl.features.quotaSignal, legacy ? null : "rate_limit_event");
    assert.equal(cx.selected, legacy ? "text" : "exec-json");
    assert.equal(cx.drivers.find((d) => d.id === "app-server").available, !legacy);
    assert.equal(ag.selected, legacy ? "text" : "json");
    assert.equal(ag.features.acp, !legacy);
    await gw.close();
  }
});

async function cliGateway(kind, scenario, extraEnv = {}) {
  clearProbeCache();
  const fake = createFakeCli({ scenario });
  const adapter = { claude: "claude", codex: "codex", agy: "agy" }[kind];
  const gw = await createGateway({ config: { targets: { t: { adapter, model: kind === "codex" ? undefined : "m", bin: fake.bin } } }, detect: false, stateDir: false, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: kind, ...extraEnv } });
  return { gw, fake };
}

test("claude stream-json end to end: quota snapshot recorded, streaming deltas, todos", async () => {
  const { gw } = await cliGateway("claude", { claude: { default: { mode: "ok", text: "hello streaming world", todos: [{ text: "step one", status: "completed" }] } } });
  const quotas = [];
  gw.on("quota", (e) => quotas.push(e));
  const r = await gw.run("@t", "hi");
  assert.equal(r.text, "hello streaming world");
  assert.equal(quotas.length, 1);
  assert.equal(gw.state.quota("claude").windows.find((w) => w.name === "five_hour").usedPercent, 10);
  let deltas = 0, text = "";
  for await (const ev of gw.stream("@t", "hi")) if (ev.type === "text") { deltas++; text += ev.delta; }
  assert.ok(deltas > 1, "real token deltas");
  assert.equal(text, "hello streaming world");
  await gw.close();
});

test("a refused quota snapshot cools the provider until the official reset (no wasted call)", async () => {
  const { gw, fake } = await cliGateway("claude", { claude: { sequence: ["quota"] } });
  const err = await gw.run("@t", "hi").then(() => null, (e) => e);
  assert.equal(err.attempts[0].cls, "quota");
  const st = gw.status().targets[0];
  assert.equal(st.state, "cooling");
  const calls = fake.calls().length;
  await gw.run("@t", "again").catch(() => {});
  assert.equal(fake.calls().length, calls, "no second call while refused");
  await gw.close();
});

test("FORMAT_CHANGED: stream-json without a result falls back to the json driver", async () => {
  const { gw, fake } = await cliGateway("claude", { claude: { sequence: ["noresult", "ok"] } });
  const r = await gw.run("@t", "hi");
  assert.match(r.text, /fake claude/);
  const formats = fake.calls().map((c) => c.args[c.args.indexOf("--output-format") + 1]);
  assert.deepEqual(formats, ["stream-json", "json"]);
  await gw.close();
});

test("legacy CLIs use the fallback drivers", async () => {
  const { gw, fake } = await cliGateway("claude", {}, { FAKE_CLI_LEGACY: "1" });
  await gw.run("@t", "hi");
  assert.equal(fake.calls()[0].args[fake.calls()[0].args.indexOf("--output-format") + 1], "json");
  await gw.close();
  const a = await cliGateway("agy", {}, { FAKE_CLI_LEGACY: "1" });
  const ra = await a.gw.run("@t", "hi");
  assert.ok(!a.fake.calls()[0].args.includes("--output-format"));
  assert.match(ra.text, /fake agy/);
  await a.gw.close();
});

test("agy json driver: native resume with --conversation and native schema", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-agy-"));
  clearProbeCache();
  const fake = createFakeCli();
  const gw = await createGateway({ config: { targets: { a: { adapter: "agy", model: "m", bin: fake.bin } } }, detect: false, stateDir: dir, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: "agy" } });
  await gw.run("@a", "first", { sessionId: "s" });
  await gw.run("@a", "second", { sessionId: "s" });
  const calls = fake.calls().filter((c) => c.args.includes("-p"));
  assert.ok(calls[1].args.includes("--conversation"), "second turn resumes natively");
  const r = await gw.run("@a", "2+3", { schema: { type: "object", properties: { answer: { type: "integer" } } } });
  assert.equal(typeof r.data.answer, "number");
  assert.ok(fake.calls().at(-1).args.includes("--json-schema"));
  await gw.close();
});

test("agy checking a change too big for its command line reads the project folder itself, read-only (D-357)", async () => {
  clearProbeCache();
  const fake = createFakeCli(), project = realpathSync(mkdtempSync(join(tmpdir(), "cligw-agy-read-")));
  const gw = await createGateway({ config: { targets: { a: { adapter: "agy", model: "m", bin: fake.bin } } }, detect: false, stateDir: false, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: "agy" } });
  try {
    await gw.run("@a", "Check the change.", { cwd: project });
    const plain = fake.calls().filter((c) => c.args.includes("-p")).at(-1);
    assert.notEqual(realpathSync(plain.cwd), project, "an ordinary question runs away from the project");
    assert.match(plain.prompt, /Do not use any tools/);
    await gw.run("@a", "Check the change. Run `git diff a..b` to read it.", { cwd: project, readHere: true });
    const read = fake.calls().filter((c) => c.args.includes("-p")).at(-1);
    assert.equal(realpathSync(read.cwd), project, "it runs in the project, to read the files and the diff");
    assert.doesNotMatch(read.prompt, /Do not use any tools/);
    assert.match(read.prompt, /read the files and run read-only commands/);
    assert.ok(read.args.includes("--sandbox"), "still in its sandbox");
  } finally { await gw.close(); }
});

test("agy without a configured model uses the account default (no --model undefined; found for real)", async () => {
  clearProbeCache();
  const fake = createFakeCli();
  const gw = await createGateway({ config: { targets: { a: { adapter: "agy", bin: fake.bin } } }, detect: false, stateDir: false, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: "agy" } });
  await gw.run("@a", "hi");
  const call = fake.calls().filter((c) => c.args.includes("-p")).at(-1);
  assert.ok(!call.args.includes("--model"), call.args.join(" "));
  assert.ok(!call.args.includes("undefined"));
  await gw.close();
});

test("JSON-RPC client + fake codex app-server: quota read, turn items, approvals declined, clean exit", async () => {
  const log = join(mkdtempSync(join(tmpdir(), "cligw-as-")), "log.jsonl");
  const env = { ...process.env, FAKE_AS_LOG: log };
  const q = await readCodexQuota({ bin: FAKE_AS, env });
  assert.equal(q.allowed, false);
  assert.equal(q.windows[0].usedPercent, 100);
  const t = await runAppServerTurn({ bin: FAKE_AS, env, cwd: tmpdir(), prompt: "rename the helper", timeoutMs: 10000 });
  assert.match(t.text, /fake app-server: rename the helper/);
  assert.equal(t.threadId, "thread-fake-1");
  assert.deepEqual(t.plan.steps.map((s) => s.step), ["rename helper", "update callers"]);
  assert.equal(t.commands[0].command, "npm test");
  assert.equal(t.quota.windows[0].usedPercent, 42);
  const ap = await runAppServerTurn({ bin: FAKE_AS, env: { ...env, FAKE_AS_MODE: "approval" }, cwd: tmpdir(), prompt: "x", timeoutMs: 10000 });
  assert.match(ap.text, /"decision":"decline"/);
  const failed = await runAppServerTurn({ bin: FAKE_AS, env: { ...env, FAKE_AS_MODE: "fail" }, cwd: tmpdir(), prompt: "x", timeoutMs: 10000 }).then(() => null, (e) => e);
  assert.match(failed.message, /usage limit reached/);
  const rpc = await openAppServer({ bin: FAKE_AS, env });
  await assert.rejects(rpc.request("account/rateLimitResetCredit/consume", {}), (e) => e.code === "INVALID_REQUEST");
  await rpc.close();
  assert.ok(!readFileSync(log, "utf8").includes("rateLimitResetCredit"), "never sent to the server");
  assert.equal(liveProcessCount(), 0);
});

test("JSON-RPC client: abort, timeout and a hung server are cleaned up by PID", async () => {
  const rpc = new RpcClient({ bin: FAKE_AS, env: { ...process.env, FAKE_AS_MODE: "hang" }, jsonrpc: false });
  await rpc.request("initialize", { clientInfo: { name: "t", version: "1" } });
  await assert.rejects(rpc.request("nope/method", null), /unknown method/);
  await assert.rejects(rpc.request("turn/never", null, { timeoutMs: 1 }).catch((e) => { throw e; }), (e) => ["TIMEOUT", "BACKEND_ERROR"].includes(e.code));
  const ac = new AbortController();
  const p = rpc.request("hang/forever", null, { signal: ac.signal, timeoutMs: 60000 });
  ac.abort();
  await assert.rejects(p, (e) => e.code === "CANCELLED");
  const pid = rpc.proc.child.pid;
  await rpc.close();
  assert.equal(pidAlive(pid), false);
  assert.deepEqual(declineRequest("item/fileChange/requestApproval"), { decision: "decline" });
  assert.deepEqual(declineRequest("execCommandApproval"), { decision: "abort" });
  assert.deepEqual(declineRequest("item/permissions/requestApproval"), { permissions: [] });
  await assert.rejects(declineRequest("item/tool/requestUserInput"));
});

test("redaction covers personal sign-in links and OAuth parameters (seen in a real agy error)", () => {
  const r = createRedactor({});
  const s = r("verify: https://accounts.google.com/v3/signin/continue?plt=AKgnsbsSECRET&continue=x and https://example.com/cb?code=abc123&state=zzz");
  assert.ok(!s.includes("AKgnsbsSECRET") && !s.includes("abc123") && !s.includes("state=zzz"));
  assert.ok(s.includes("accounts.google.com/<redacted>"));
});

test("fixtures contain no personal paths, emails or real ids", () => {
  for (const f of ["claude/2.1.319/stream-json-text.jsonl", "claude/2.1.319/stream-json-partial.jsonl"]) {
    const t = fixture(f);
    assert.ok(!/[A-Za-z]:\\\\Users|\/Users\/(?!user)|@gmail|AppData/.test(t), f);
  }
  assert.ok(existsSync(here("../fixtures/claude/2.1.319/stream-json-text.jsonl")));
});

test("codex model/list: the account default comes first (detection pins it instead of a stale config model)", async () => {
  const models = await listCodexModels({ bin: FAKE_AS, env: process.env });
  assert.deepEqual(models.map((m) => m.id), ["gpt-account-default", "gpt-old"]);
  assert.equal(liveProcessCount(), 0);
});

test("gemini 0.73.0 (real fixture): an unauthenticated headless run is AUTH_REQUIRED, read from stderr", async () => {
  const { readFileSync } = await import("node:fs");
  const { geminiError } = await import("../src/adapters/gemini-cli.js");
  const fx = JSON.parse(readFileSync(new URL("../fixtures/gemini/0.73.0/headless-unauthenticated.json", import.meta.url), "utf8"));
  const e = geminiError({ code: fx.exitCode, stdout: fx.stdout, stderr: fx.stderr });
  assert.equal(e.code, "AUTH_REQUIRED");
  assert.match(e.hint, /gemini/i);
  assert.equal(geminiError({ code: 0, stdout: "{\"response\":\"OK\"}", stderr: "" }), null);
  assert.equal(geminiError({ code: 53, stdout: "", stderr: "" }).code, "QUOTA_LIMIT");
});

test("gemini: a used-up quota, in Google's own words, waits exactly as long as Google says (D-233)", async () => {
  // Recorded from Gemini CLI 0.74.0 on 2026-12-24, by using up a free key's quota for real.
  const said = (what, wait) => `You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. \n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 5, model: gemini-3-flash, description: Generate content requests per ${what} limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits.\nPlease retry in ${wait}.`;
  const { dailyQuotaReset } = await import("../src/adapters/gemini-cli.js");
  const daily = dailyQuotaReset(said("day", "12h3m51.919260084s"));
  for (const [text, wait, slack] of [[said("minute", "46.486665527s"), 46.5e3, 15e3], [said("day", "12h3m51.919260084s"), daily - Date.now(), 60e3]]) {
    const fake = createFakeCli();
    fake.setScenario({ gemini: { default: { mode: "quota", resetText: text } } });
    const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: "gemini" }, config: { targets: { t: { adapter: "gemini-cli", bin: fake.bin } }, aliases: { a: ["t"] } } });
    try {
      await assert.rejects(gw.run("a", "hi"), /QUOTA_LIMIT/);
      const until = (await gw.status()).aliases[0].nextReadyAt;
      assert.ok(Math.abs(until - Date.now() - wait) < slack, `ready in ${until - Date.now()} ms, Google said ${wait}`);
    } finally { await gw.close(); }
  }
});

test("gemini: the model that answered is named, not the small one that chose it (D-233)", async () => {
  const { geminiModel } = await import("../src/adapters/gemini-cli.js");
  const used = (role, totalErrors = 0) => ({ roles: { [role]: { totalRequests: 1, totalErrors } } });
  assert.equal(geminiModel({ "gemini-3.5-flash-lite": used("utility_router"), "gemini-3.8-flash": used("main") }), "gemini-3.8-flash");
  assert.equal(geminiModel({ a: used("main", 1), b: used("main") }), "b", "the first one refused and another took over");
  assert.equal(geminiModel({ only: { tokens: {} } }), "only");
  assert.equal(geminiModel(undefined), undefined);
});

test("gemini: Google's 'no longer supported for individuals' sign-in refusal is AUTH_REQUIRED with a migration hint", async () => {
  const { geminiError } = await import("../src/adapters/gemini-cli.js");
  const msg = "Failed to sign in. Message: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google";
  const e = geminiError({ code: 41, stdout: "", stderr: JSON.stringify({ error: { message: msg, code: 41 } }) });
  assert.equal(e.code, "AUTH_REQUIRED");
  assert.match(e.hint, /GEMINI_API_KEY/);
  assert.match(e.hint, /agy/);
  // With the key already set, the fix is to switch the CLI's saved auth method, not to get a key.
  const withKey = geminiError({ code: 41, stdout: "", stderr: JSON.stringify({ error: { message: msg, code: 41 } }) }, { hasApiKey: true });
  assert.equal(withKey.code, "AUTH_REQUIRED");
  assert.match(withKey.hint, /is set, but .*\/auth.*Use Gemini API Key/);
});

test("claude without a configured model uses the account default (no --model undefined; found on a real project)", async () => {
  clearProbeCache();
  const fake = createFakeCli();
  const gw = await createGateway({ config: { targets: { c: { adapter: "claude", bin: fake.bin } } }, detect: false, stateDir: false, sharedStateDir: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env } });
  await gw.run("@c", "hi");
  const call = fake.calls().filter((c) => c.args.includes("-p")).at(-1);
  assert.ok(!call.args.includes("--model"), call.args.join(" "));
  assert.ok(!call.args.includes("undefined"));
  await gw.close();
});

test("agent turns get their own, longer default time limit; plain prompts keep the short one", async () => {
  const seen = [];
  const a = { id: "t", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req, ctx) => { seen.push([req.mode ?? "completion", ctx.timeoutMs]); return { text: "ok", usage: { input: 1, output: 1 } }; } };
  const gw = await createGateway({ adapters: [a], detect: false, stateDir: false, sharedStateDir: false, config: { targets: { t: { adapter: "t", provider: "x" } } } });
  try {
    await gw.run("@t", "quick question");
    await gw.run("@t", "do the work", { mode: "agent", cwd: process.cwd() });
    await gw.run("@t", "do it fast", { mode: "agent", cwd: process.cwd(), timeoutMs: 1234 });
    assert.deepEqual(seen, [["completion", 300000], ["agent", 1800000], ["agent", 1234]]);
  } finally { await gw.close(); }
});

test("claude: an empty final result after the agent wrote text uses its own words; a tool-only agent turn still counts (found for real)", async () => {
  const { resultFrom } = await import("../src/adapters/claude.js");
  const lines = [
    { type: "system", subtype: "init", session_id: "s1", model: "claude-x" },
    { type: "assistant", message: { content: [{ type: "text", text: "Fixed the login page." }, { type: "tool_use", name: "Edit", input: {} }] } },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "cargo test" } }] } },
    { type: "result", subtype: "success", is_error: false, result: "", session_id: "s1" }
  ].map((m) => JSON.stringify(m)).join("\n");
  const parsed = parseClaudeStream(lines);
  assert.equal(parsed.text, "");
  assert.equal(resultFrom(parsed, { target: {}, prompt: "p" }).text, "Fixed the login page.");
  const toolsOnly = parseClaudeStream(lines.replace(/"Fixed the login page\."/, '""'));
  assert.match(resultFrom(toolsOnly, { target: {}, prompt: "p", mode: "agent" }).text, /without a message\. Tools used: Edit, Bash/);
  assert.throws(() => resultFrom(toolsOnly, { target: {}, prompt: "p" }), (e) => e.code === "EMPTY_OUTPUT", "a plain prompt with no answer is still empty");
});

test("with two limits full at once, the wait is for the later reset; one model's own limit doesn't lengthen it (D-301)", () => {
  const now = Date.now(), H = 3600000;
  const full = (name, hours) => ({ name, usedPercent: 100, resetsAt: hours == null ? null : now + hours * H });
  const waitsFor = (...windows) => blockingWindow({ allowed: false, windows }, now).name;
  assert.equal(waitsFor(full("five_hour", 2), full("seven_day", 50)), "seven_day");
  assert.equal(waitsFor(full("weekly", 3), full("5h", 4)), "5h", "the week can end first");
  assert.equal(waitsFor(full("five_hour", 2), full("seven_day_opus", 50)), "five_hour", "another model may still have room after it");
  assert.equal(waitsFor(full("seven_day_opus", 50)), "seven_day_opus");
  assert.equal(waitsFor(full("five_hour", 2), full("seven_day", null)), "five_hour", "a reset nobody named can't be waited for");
  assert.equal(waitsFor(full("five_hour", 2), { name: "seven_day", usedPercent: 60, resetsAt: now + 50 * H }), "five_hour");
});

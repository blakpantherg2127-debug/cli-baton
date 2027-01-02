// OpenCode and Pi (D-181), experimental: adapters and session imports, matched to what OpenCode
// 1.18.18 and Pi 1.11.0 really print (D-228). Nothing here runs the real CLIs, and
// nothing reads the real home folder or the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { createFakeCli, testGatewayOptions } from "../src/testing/index.js";
import { runProcess } from "../src/process.js";
import { fromPiSession, fromOpenCodeExport, piBranch } from "../src/agent-logs.js";
import { validateSession } from "../src/spec.js";
import { isCompactSummary } from "../src/handoff.js";
import { defaultAliases } from "../src/config.js";
import { continuationTargets, pickUp } from "../src/continue.js";
import { latestSession, piSessions, piSlug } from "../src/locate.js";
import opencode, { parseOpencodeEvents } from "../src/adapters/opencode.js";
import pi, { parsePiEvents, piError } from "../src/adapters/pi.js";
import { classifyText } from "../src/errors.js";

const FIX = (f) => fileURLToPath(new URL(`./fixtures/vendor-logs/${f}`, import.meta.url));
const read = (f) => readFileSync(FIX(f), "utf8");
const turns = (records) => records.filter((r) => r.type === "turn");

test("a Pi session: the active branch only, its compaction summary, commands, and unknown entries counted", () => {
  const r = fromPiSession(read("pi-session.jsonl"));
  assert.deepEqual(validateSession(r).errors, []);
  const t = turns(r);
  assert.equal(t[0].role, "user");
  assert.match(t[0].text, /--json flag to the export command/);
  // "Plan A" was an abandoned branch (a sibling of the entry the conversation went on from).
  assert.ok(!t.some((x) => /Plan A/.test(x.text)), "an abandoned branch stays out");
  assert.ok(t.some((x) => x.role === "assistant" && /prints one object per row/.test(x.text) && x.actor.model === "openrouter/qwen/qwen3-coder"));
  const summary = t.find((x) => x.role === "system");
  assert.ok(isCompactSummary(summary), "the handoff treats Pi's compaction as a compaction summary");
  assert.deepEqual(r.filter((x) => x.type === "command").map((x) => [x.command, x.exitCode ?? null]), [["grep -n export src/cli.js", null], ["npm test", 0]]);
  assert.equal(t.at(-1).text, "Now add a test for the --json output.");
  assert.deepEqual(r.unknownRecords, { count: 1, types: ["future_entry"] });
  assert.equal(r[0].cwd, "/work/demo-app");
  assert.equal(r.at(-1).type, "native");
});

test("piBranch follows parentId from the newest entry, so an edit's old branch is dropped", () => {
  const e = [{ id: "a", parentId: null }, { id: "b", parentId: "a" }, { id: "c", parentId: "a" }, { id: "d", parentId: "c" }];
  assert.deepEqual(piBranch(e).map((x) => x.id), ["a", "c", "d"]);
});

test("an OpenCode export: turns, model switches, its compaction summary, shell commands, unknown kinds counted", () => {
  const r = fromOpenCodeExport(read("opencode-export.json"));
  assert.deepEqual(validateSession(r).errors, []);
  const t = turns(r);
  assert.match(t[0].text, /retry twice on a 429/);
  assert.equal(t.find((x) => x.role === "assistant").actor.model, "anthropic/claude-sonnet-4-5");
  assert.ok(isCompactSummary(t.find((x) => x.role === "system")));
  assert.deepEqual(r.filter((x) => x.type === "command").map((x) => [x.command, x.exitCode ?? null]), [["cat src/fetch.js", null], ["npm test", 1]]);
  assert.deepEqual(r.unknownRecords, { count: 1, types: ["future-kind"] });
  assert.equal(r[0].title, "Retry on 429 in the fetch helper");
  assert.equal(r.at(-1).id, "ses_4f2a9c1e7b3d5a8f0c6e2b1d");
  // The API's { data: … } wrapping reads the same.
  assert.deepEqual(turns(fromOpenCodeExport(JSON.stringify({ data: JSON.parse(read("opencode-export.json")) }))), t);
});

test("an OpenCode 1.x export (`opencode export`, as 1.18.18 prints it): turns, commands with exit codes, edits, the to-do list", () => {
  const at = (n) => ({ created: 1798096024458 + n });
  const tool = (name, input, extra = {}) => ({ type: "tool", tool: name, callID: "c", state: { status: "completed", input, ...extra } });
  const exported = (finish) => fromOpenCodeExport(JSON.stringify({
    info: { id: "ses_d59200cd0ffe", directory: "C:\\work\\app", title: "Add sub", version: "1.18.18", model: { id: "deepseek-v4-pro", providerID: "deepseek", variant: "default" } },
    messages: [
      { info: { role: "user", id: "m1", time: at(0), agent: "build" }, parts: [{ type: "text", text: "Add sub(a, b)." }, { type: "text", text: "<file contents>", synthetic: true }] },
      { info: { role: "assistant", id: "m2", time: at(1), modelID: "deepseek-v4-pro", providerID: "deepseek" }, parts: [
        { type: "step-start" }, { type: "reasoning", text: "hidden" },
        tool("todowrite", { todos: [{ content: "Add sub", status: "completed", priority: "high" }, { content: "Test it", status: "in_progress", priority: "high" }] }),
        tool("edit", { filePath: "C:\\work\\app\\math.js", oldString: "a", newString: "b" }),
        tool("write", { filePath: "C:\\elsewhere\\x.js" }, { status: "error" }),
        tool("bash", { command: "npm test" }, { metadata: { exit: 1 } }), { type: "patch" }] },
      { info: { role: "assistant", id: "m3", time: at(2), modelID: "deepseek-v4-pro", providerID: "deepseek", finish }, parts: [{ type: "text", text: "Added sub." }] }
    ]
  }));
  const r = exported("stop");
  assert.equal(r[0].ended, "answer", "a finished reply isn't handed over as cut off");
  assert.equal(exported(undefined)[0].ended, "work", "no finish: it was cut off");
  assert.deepEqual(turns(r).map((t) => [t.role, t.text]), [["user", "Add sub(a, b)."], ["assistant", "Added sub."]]);
  assert.equal(turns(r)[1].actor.model, "deepseek/deepseek-v4-pro");
  assert.deepEqual(r.filter((x) => x.type === "command").map((x) => [x.command, x.exitCode]), [["npm test", 1]]);
  assert.deepEqual(r.filter((x) => x.type === "file").map((x) => x.path), ["C:\\work\\app\\math.js"], "a refused edit changed nothing");
  assert.deepEqual(r.find((x) => x.type === "workspace").todos.map((t) => t.status), ["completed", "in_progress"]);
  assert.equal(r.unknownRecords.count, 0);
});

test("a file that isn't an export is refused with a plain reason", () => {
  assert.throws(() => fromOpenCodeExport("{\"hello\": 1}"), /expected \{ info, messages \}/);
  assert.throws(() => fromPiSession("{\"type\":\"message\"}\n"), /not a Pi session/);
});

test("sessions import --from pi and --from opencode store them, and the handoff starts from the user's goal", async () => {
  const gw = await createGateway(testGatewayOptions({ targets: {}, stateDir: mkdtempSync(join(tmpdir(), "more-agents-")) }));
  const a = gw.sessions.import(read("pi-session.jsonl"), { from: "pi" });
  assert.equal(a.id, "pi-7f3c2a10");
  assert.match(a.warnings.join("\n"), /future_entry/);
  const b = gw.sessions.import(read("opencode-export.json"), { from: "opencode" });
  assert.equal(b.id, "opencode-5a8f0c6e2b1d");
  const h = await gw.sessions.handoff(b.id);
  assert.match(h.text, /retry twice on a 429/);
  await gw.close();
});

test("Pi's sessions for a folder: the default per-folder directory, and a flat PI_CODING_AGENT_SESSION_DIR filtered by cwd", () => {
  const home = mkdtempSync(join(tmpdir(), "pi-home-"));
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "pi-proj-")));
  const dir = join(home, ".pi", "agent", "sessions", piSlug(cwd));
  mkdirSync(dir, { recursive: true });
  const log = read("pi-session.jsonl").replace("/work/demo-app", cwd.replace(/\\/g, "\\\\"));
  writeFileSync(join(dir, "2026-12-20T10-00-00-000Z_7f3c2a10-5b4e-4c1d-9a8f-2e6d0b1c3a55.jsonl"), log);
  const env = { HOME: home, USERPROFILE: home };
  assert.equal(piSessions(cwd, env)[0].id, "7f3c2a10-5b4e-4c1d-9a8f-2e6d0b1c3a55");
  assert.equal(latestSession(cwd, { from: "pi", env }).tool, "pi");
  // Also found when no tool is named: a person typed in it, in its own window (D-414).
  assert.equal(latestSession(cwd, { env }).tool, "pi");
  const flat = mkdtempSync(join(tmpdir(), "pi-flat-"));
  writeFileSync(join(flat, "mine.jsonl"), log);
  writeFileSync(join(flat, "other.jsonl"), read("pi-session.jsonl"));
  const found = piSessions(cwd, { ...env, PI_CODING_AGENT_SESSION_DIR: flat });
  assert.equal(found.length, 1);
  assert.match(found[0].file, /mine\.jsonl$/);
});

test("continue --from pi picks up the folder's latest Pi session", async () => {
  const home = mkdtempSync(join(tmpdir(), "pi-home-"));
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "pi-proj-")));
  const dir = join(home, ".pi", "agent", "sessions", piSlug(cwd));
  mkdirSync(dir, { recursive: true });
  copyFileSync(FIX("pi-session.jsonl"), join(dir, "2026-12-20T10-00-00-000Z_7f3c2a10-5b4e-4c1d-9a8f-2e6d0b1c3a55.jsonl"));
  const env = { HOME: home, USERPROFILE: home };
  const gw = await createGateway(testGatewayOptions({ targets: {}, env, stateDir: join(cwd, ".clibaton") }));
  const r = await pickUp(gw, { cwd, from: "pi", env });
  assert.equal(r.id, "pi-7f3c2a10");
  assert.equal(r.switchFrom, "pi");
  assert.match(r.message, /Imported your Pi session/);
  assert.match(r.message, /future_entry/);
  await gw.close();
});

test("experimental targets join no default alias and are never picked to continue unless named", async () => {
  const targets = {
    claude: { id: "claude", adapter: "claude", tier: "best", provider: "anthropic" },
    pi: { id: "pi", adapter: "pi", tier: "fast", provider: "pi", tags: ["experimental", "any-provider"] },
    opencode: { id: "opencode", adapter: "opencode", tier: "balanced", provider: "opencode", tags: ["experimental"] }
  };
  for (const a of Object.values(defaultAliases(targets))) assert.deepEqual(a.targets, ["claude"]);
  const fake = createFakeCli();
  const gw = await createGateway(testGatewayOptions({ targets: { opencode: { adapter: "opencode", bin: fake.bin, tags: ["experimental"] }, pi: { adapter: "pi", bin: fake.bin, tags: ["experimental"] } } }));
  assert.deepEqual(continuationTargets(gw, null), []);
  await gw.close();
});

/** Runs one adapter call against the fake CLI and returns the arguments it was given. */
async function argsOf(adapter, kind, req) {
  const fake = createFakeCli();
  const env = { ...process.env, ...fake.env, FAKE_CLI_KIND: kind };
  const work = mkdtempSync(join(tmpdir(), "more-agents-work-"));
  const ctx = { env, workDir: work, signal: new AbortController().signal, spawn: (s) => runProcess({ ...s, env, timeoutMs: 30000 }) };
  const r = await adapter.invoke({ prompt: "hello there", cwd: work, ...req, target: { bin: fake.bin, ...req.target } }, ctx);
  const side = join(fake.env.FAKE_CLI_STATE, "side.jsonl");
  return { args: fake.calls().at(-1).args, r, deleted: existsSync(side) ? readFileSync(side, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [] };
}

test("the arguments each agent gets: plain prompts are closed in, agent mode opens only as far as asked", async () => {
  const oPlain = await argsOf(opencode, "opencode", { mode: "prompt" });
  assert.deepEqual(oPlain.args, ["run", "--format", "json"]);
  assert.deepEqual(oPlain.deleted, [["session", "delete", oPlain.r.nativeId]], "a plain prompt leaves nothing in your session list");
  const oRead = await argsOf(opencode, "opencode", { mode: "agent" });
  assert.deepEqual(oRead.args, ["run", "--format", "json", "--agent", "plan"], "no edits allowed: OpenCode's own read-only agent");
  assert.deepEqual(oRead.deleted, [], "agent work stays in your session list");
  await assert.rejects(argsOf(opencode, "opencode", { mode: "agent", allowEdits: true, target: { model: "deepseek/no-such-model" } }), (e) => e.code === "MODEL_NOT_FOUND" && /has no model "deepseek\/no-such-model"/.test(e.message));
  assert.match(oPlain.r.nativeId, /^ses_/);
  assert.deepEqual((await argsOf(opencode, "opencode", { mode: "agent", allowEdits: true })).args, ["run", "--format", "json"]);
  assert.deepEqual((await argsOf(opencode, "opencode", { mode: "agent", allowEdits: true, fullAccess: true })).args, ["run", "--format", "json", "--auto"]);
  const pPlain = await argsOf(pi, "pi", { mode: "prompt" });
  assert.deepEqual(pPlain.args, ["--mode", "json", "--no-tools", "--no-session"]);
  assert.equal(pPlain.r.model, "anthropic/fake-model");
  assert.deepEqual((await argsOf(pi, "pi", { mode: "agent" })).args, ["--mode", "json", "--tools", "read,grep,find,ls"]);
  assert.deepEqual((await argsOf(pi, "pi", { mode: "agent", allowEdits: true, target: { model: "openrouter/qwen/qwen3-coder" } })).args.slice(0, 4), ["--mode", "json", "--model", "openrouter/qwen/qwen3-coder"]);
});

test("OpenCode's events: the answer is the last message that wrote text, usage adds every step", () => {
  const ev = (o) => JSON.stringify({ timestamp: 1, sessionID: "ses_1", ...o });
  const out = [
    ev({ type: "step_start", part: { messageID: "m1" } }),
    ev({ type: "text", part: { messageID: "m1", text: "Let me look." } }),
    ev({ type: "tool_use", part: { messageID: "m1", tool: "bash", state: { status: "completed", input: { command: "ls" }, output: "a" } } }),
    ev({ type: "step_finish", part: { messageID: "m1", cost: 0.01, tokens: { input: 100, output: 10, reasoning: 5, cache: { read: 1000, write: 20 } } } }),
    ev({ type: "text", part: { messageID: "m2", text: "Done: " } }),
    ev({ type: "text", part: { messageID: "m2", text: "both files updated." } }),
    ev({ type: "step_finish", part: { messageID: "m2", cost: 0.02, tokens: { input: 50, output: 8, reasoning: 0, cache: { read: 0, write: 0 } } } })
  ].join("\n");
  const j = parseOpencodeEvents(out);
  assert.equal(j.text, "Done: both files updated.");
  assert.deepEqual(j.usage, { input: 170, output: 23, cacheRead: 1000 });
  assert.equal(j.sessionID, "ses_1");
  // Errors as OpenCode 1.18.18 printed them.
  const failed = (error) => parseOpencodeEvents(ev({ type: "error", error })).error;
  const badKey = failed({ name: "APIError", data: { message: "Authentication Fails, Your api key: ****-key is invalid", statusCode: 401, isRetryable: false } });
  assert.match(badKey, /^Authentication Fails.*\(401\)$/);
  assert.equal(classifyText(badKey).code, "AUTH_REQUIRED");
  assert.equal(classifyText(failed({ name: "ProviderAuthError", data: { providerID: "google", message: "Google Generative AI API key is missing." } })).code, "AUTH_REQUIRED");
  assert.equal(failed({ type: "unknown", message: "boom" }), "boom");
});

test("Pi passes a provider's error on as JSON inside JSON: the sentence and code are read out of it", () => {
  const nested = (code, message, status) => JSON.stringify({ error: { message: JSON.stringify({ error: { code, message, status } }, null, 2) + "\n", code, status } });
  const busy = piError(nested(503, "This model is currently experiencing high demand. Please try again later.", "UNAVAILABLE"));
  assert.equal(busy, "This model is currently experiencing high demand. Please try again later. (503)");
  assert.equal(classifyText(busy).code, "BACKEND_UNAVAILABLE");
  assert.equal(classifyText(piError(nested(404, "models/no-such-model is not found for API version v1beta", "NOT_FOUND"))).code, "MODEL_NOT_FOUND");
  assert.equal(classifyText(piError(nested(404, "This model models/gemini-4-argon is no longer available to new users.", "NOT_FOUND"))).code, "MODEL_NOT_FOUND");
  assert.equal(piError("429 rate limited"), "429 rate limited");
  assert.equal(piError("{not json"), "{not json");
});

test("Pi's events: a failed model call is an error even though JSON mode exits 0; a retry that succeeds clears it", () => {
  const usage = { input: 10, output: 2, cacheRead: 100, cacheWrite: 0 };
  const end = (m) => JSON.stringify({ type: "message_end", message: { role: "assistant", provider: "p", model: "m", usage, ...m } });
  const failed = parsePiEvents(['{"type":"session","id":"s1"}', end({ content: [], stopReason: "error", errorMessage: "429 rate limited" })].join("\n"));
  assert.equal(failed.error, "429 rate limited");
  const retried = parsePiEvents([end({ content: [], stopReason: "error", errorMessage: "overloaded" }), end({ content: [{ type: "text", text: "ok" }], stopReason: "stop" })].join("\n"));
  assert.equal(retried.error, null);
  assert.equal(retried.text, "ok");
  assert.deepEqual(retried.usage, { input: 20, output: 4, cacheRead: 200 });
  // U+2028 inside a JSON string is not a line break (Pi's docs warn about this).
  assert.equal(parsePiEvents(end({ content: [{ type: "text", text: "a\u2028b" }], stopReason: "stop" })).text, "a\u2028b");
});

test("doctor marks both adapters experimental", async () => {
  const fake = createFakeCli();
  for (const [a, kind] of [[opencode, "opencode"], [pi, "pi"]]) {
    const p = await a.probe({ env: { ...process.env, ...fake.env, FAKE_CLI_KIND: kind } }, { bin: fake.bin });
    assert.equal(p.installed, true);
    assert.equal(p.selected, "json");
    assert.match(p.experimental, /^experimental: .*checked on/);
  }
});

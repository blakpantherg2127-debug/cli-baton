#!/usr/bin/env node
// Scriptable fake of the claude / codex / agy / gemini / opencode / pi CLIs. Mimics each CLI's argument shape,
// output format and error text closely enough to exercise the real adapters.
//
// Env:
//   FAKE_CLI_KIND      claude | codex | agy | gemini | opencode | pi   (or inferred from argv)
// opencode and pi follow what OpenCode 1.18.18 and Pi 1.11.0 printed in real runs (D-228).
//   FAKE_CLI_SIGNED_OUT=1  `claude auth status` / `codex login status` say not signed in (as Claude Code 2.1.358
//                      and Codex 0.180.0 do in a fresh home); otherwise they say signed in.
//   FAKE_CLI_AGY_MODES  the modes `agy acp` offers, comma separated (as Antigravity 1.6.7 by default).
//   FAKE_CLI_SCENARIO  path to JSON: { "<kind>": { "sequence": [step...], "default": step } }
//   FAKE_CLI_STATE     directory for the call counter and calls.jsonl (prompt, args, mode)
// Step: "ok" | "quota" | "transient" | "auth" | "garbage" | "empty" | "crash" | "hang" | "slow"
//       | "warn" | { mode, text, delayMs, resetText, append }
// append: a file name; an answered turn (no schema) adds the line "fake step" to it in the agent's folder.
// "ok" answers with `fake <kind>: <first 60 chars of the prompt>` or, when a schema is requested,
// a JSON example that matches it.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const kind = process.env.FAKE_CLI_KIND ?? (args[0] === "exec" || args[0] === "login" ? "codex" : args[0] === "auth" ? "claude" : args[0] === "run" ? "opencode" : args.includes("--mode") ? "pi" : args.includes("--print-timeout") ? "agy" : args.includes("--output-format") && args.includes("-p") ? "claude" : "gemini");
const argVal = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };

function lock(dir) {
  const l = join(dir, ".lock");
  const start = Date.now();
  for (;;) {
    try { mkdirSync(l); return () => rmSync(l, { recursive: true, force: true }); } catch {
      if (Date.now() - start > 5000) { rmSync(l, { recursive: true, force: true }); continue; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3);
    }
  }
}

function nextStep(prompt, more = {}) {
  const scenario = process.env.FAKE_CLI_SCENARIO && existsSync(process.env.FAKE_CLI_SCENARIO) ? JSON.parse(readFileSync(process.env.FAKE_CLI_SCENARIO, "utf8")) : {};
  const spec = scenario[kind] ?? {};
  let step = spec.default ?? "ok";
  const dir = process.env.FAKE_CLI_STATE;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    const unlock = lock(dir);
    try {
      const cp = join(dir, "counters.json");
      const counters = existsSync(cp) ? JSON.parse(readFileSync(cp, "utf8")) : {};
      const n = counters[kind] ?? 0;
      counters[kind] = n + 1;
      writeFileSync(cp, JSON.stringify(counters));
      if (Array.isArray(spec.sequence) && n < spec.sequence.length) step = spec.sequence[n];
      const mode = typeof step === "string" ? step : step.mode;
      appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ kind, n, mode, args, prompt, cwd: process.cwd(), pid: process.pid, ts: Date.now(), ...more }) + "\n");
    } finally { unlock(); }
  }
  return typeof step === "string" ? { mode: step } : step;
}

function exampleFor(schema) {
  if (!schema || typeof schema !== "object") return "example";
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf || schema.oneOf) return exampleFor((schema.anyOf ?? schema.oneOf)[0]);
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type ?? (schema.properties ? "object" : "string");
  if (type === "object") return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, exampleFor(v)]));
  if (type === "array") return Array.from({ length: Math.max(1, schema.minItems ?? 1) }, () => exampleFor(schema.items));
  if (type === "integer" || type === "number") return schema.minimum ?? 1;
  if (type === "boolean") return true;
  return "example";
}

const QUOTA = {
  claude: "Claude AI usage limit reached · resets 5:10am",
  codex: "You've hit your usage limit. Upgrade to Pro or try again at 4:42 AM.",
  agy: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 163h20m53s.",
  gemini: "Quota exceeded for quota metric 'Gemini requests'. RESOURCE_EXHAUSTED. Please retry in 37s.",
  opencode: "Rate limit exceeded: you have reached your usage limit. Please retry in 37s.",
  pi: "429 rate_limit_error: usage limit reached. Please retry in 37s."
};
const AUTH = { claude: "Invalid API key · Please run /login", codex: "Not logged in. Please run `codex login`.", agy: "not signed in: please log in", gemini: "Please set an Auth method: login required", opencode: "Not logged in: no credentials for provider anthropic. Please run `opencode auth login`.", pi: "No API key found for anthropic. Please run `pi auth login anthropic` (401 unauthorized)." };

// --version / --help: what the probes read. FAKE_CLI_LEGACY=1 mimics older versions without the
// structured formats, to exercise fallback drivers.
const LEGACY = process.env.FAKE_CLI_LEGACY === "1";
const HELP = {
  claude: LEGACY ? "Usage: claude [options]\n  --output-format <format>  text, json\n  --resume [value]\n  --session-id <uuid>\n  --json-schema <schema>\n  --permission-mode <mode>  Permission mode to use for the session (choices: \"acceptEdits\", \"bypassPermissions\", \"default\", \"plan\")\n  --verbose  Override verbose mode, automatic\n" : "Usage: claude [options]\n  --permission-mode <mode>  Permission mode to use for the session (choices: \"acceptEdits\", \"auto\", \"bypassPermissions\", \"default\", \"plan\")\n  --output-format <format>  \"text\", \"json\" or \"stream-json\"\n  --input-format <format>  \"text\" or \"stream-json\"\n  --include-partial-messages\n  --resume [value]\n  --session-id <uuid>\n  --json-schema <schema>\n",
  codexTop: LEGACY ? "Commands:\n  exec  Run Codex non-interactively\n" : "Commands:\n  exec  Run Codex non-interactively\n  app-server  [experimental] Run the app server\n",
  codexExec: LEGACY ? "Usage: codex exec [OPTIONS] [PROMPT]\n  --output-schema <FILE>\n  -o, --output-last-message <FILE>\n" : "Usage: codex exec [OPTIONS] [PROMPT]\nCommands:\n  resume  Resume a previous session\n  --json  Print events to stdout as JSONL\n  --output-schema <FILE>\n  --approve-for-me  Let the automatic reviewer approve commands that need more than the sandbox\n",
  agy: LEGACY ? "Usage: agy [options]\n  -p  prompt\n" : "Usage: agy [options]\n  --output-format  Output format for print mode (text, json, stream-json)\n  --json-schema  schema\n  --conversation  Resume a previous conversation by ID\n  --mode  Set the agent execution mode for this session (accept-edits, auto, plan)\n  acp             Start the Agent Client Protocol (ACP) stdio server\n",
  gemini: "Usage: gemini [options]\n  --output-format  text, json\n",
  opencode: "opencode run [message..]\n  --format  Output format [default, json]\n  --model  provider/model\n  --agent  agent to use\n  --auto\n",
  pi: "pi [options] [messages...]\n  --mode <mode>  text, json, rpc\n  --model <pattern>\n  -nt, --no-tools\n  --tools <list>\n  --no-session\n"
};
const VERSION = { claude: LEGACY ? "1.0.0 (Claude Code)" : "2.1.319 (Claude Code)", codex: LEGACY ? "codex-cli 0.40.0" : "codex-cli 0.162.1", agy: LEGACY ? "1.0.0" : "1.6.7", gemini: "0.73.0", opencode: "1.18.18", pi: "1.11.0" };

/** `agy acp` as Antigravity 1.6.7 speaks it (asked for real): a session with its models and modes, then the prompt. */
async function agyAcp() {
  const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const modes = (process.env.FAKE_CLI_AGY_MODES ?? "default,accept-edits,auto,plan").split(",").map((id) => ({ id, name: id }));
  const models = ["gemini-3-pro", "gemini-3-flash"].map((modelId) => ({ modelId, name: modelId }));
  const now = { cwd: process.cwd(), model: models[0].modelId, mode: modes[0].id };
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const { id, method, params } = JSON.parse(line);
    const offered = { models: { currentModelId: now.model, availableModels: models }, modes: { currentModeId: now.mode, availableModes: modes } };
    if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "Antigravity ACP Server", version: VERSION.agy } } });
    else if (method === "session/new") { now.cwd = params.cwd; send({ id, result: { sessionId: randomUUID(), ...offered } }); }
    else if (method === "session/load") { now.cwd = params.cwd; send({ id, result: offered }); }
    else if (method === "session/set_model") { now.model = params.modelId; send({ id, result: {} }); }
    else if (method === "session/set_mode") { now.mode = params.modeId; send({ id, result: {} }); }
    else if (method === "session/prompt") {
      const prompt = params.prompt.map((p) => p.text).join(""), step = nextStep(prompt, { acp: { ...now } });
      if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
      if (step.mode === "crash") process.exit(137);
      const fail = step.mode === "quota" ? step.resetText ?? QUOTA.agy : step.mode === "auth" ? AUTH.agy : null;
      if (step.append && !fail) appendFileSync(join(now.cwd, step.append), "fake step\n");
      send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: fail ? `${step.text ?? ""}⚠ ${fail}` : step.text ?? `fake agy: ${prompt.slice(0, 60)}` } } } });
      send({ id, result: { stopReason: "end_turn", usage: { inputTokens: Math.ceil(prompt.length / 4), outputTokens: 5 } } });
    } else if (id !== undefined) send({ id, error: { code: -32601, message: `unknown method ${method}` } });
  }
  return 0;
}

async function main() {
  if (args.includes("--version")) { process.stdout.write(VERSION[kind] + "\n"); return 0; }
  // OpenCode's commands that ask no model: kept apart from the calls (side.jsonl), so they use up no scenario step.
  if (kind === "opencode" && (args[0] === "session" || args[0] === "models")) {
    if (process.env.FAKE_CLI_STATE) { mkdirSync(process.env.FAKE_CLI_STATE, { recursive: true }); appendFileSync(join(process.env.FAKE_CLI_STATE, "side.jsonl"), JSON.stringify(args) + "\n"); }
    process.stdout.write(args[0] === "models" ? "deepseek/deepseek-v4-pro\nopencode/big-pickle\n" : `Session ${args[2]} deleted\n`);
    return 0;
  }
  // Sign-in status, as Claude Code 2.1.358 and Codex 0.180.0 print it (no model call). Older versions have no such command.
  if (kind === "claude" && args[0] === "auth" && args[1] === "status") {
    if (LEGACY) { process.stderr.write("error: unknown command 'auth'\n"); return 1; }
    const out = process.env.FAKE_CLI_SIGNED_OUT === "1" ? { loggedIn: false, authMethod: "none" } : { loggedIn: true, authMethod: "claude.ai" };
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
    return out.loggedIn ? 0 : 1;
  }
  if (kind === "codex" && args[0] === "login" && args[1] === "status") {
    if (process.env.FAKE_CLI_SIGNED_OUT === "1") { process.stderr.write("Not logged in\n"); return 1; }
    process.stderr.write("Logged in using ChatGPT\n");
    return 0;
  }
  if (args.includes("--help")) { process.stdout.write(kind === "codex" ? (args[0] === "exec" ? HELP.codexExec : HELP.codexTop) : HELP[kind]); return 0; }
  // Usage asked without a prompt (D-318), kept apart from the calls (side.jsonl) like OpenCode's side commands.
  //   claude: control requests over stream-json input; FAKE_CLI_USAGE is a JSON file with get_usage's answer,
  //           "hang" never answers, unset answers as an older Claude Code that has no get_usage.
  //   agy:    `agy usage --json`; FAKE_CLI_AGY_USAGE is a JSON file printed as it is, unset is an error.
  const side = (what) => { if (process.env.FAKE_CLI_STATE) { mkdirSync(process.env.FAKE_CLI_STATE, { recursive: true }); appendFileSync(join(process.env.FAKE_CLI_STATE, "side.jsonl"), JSON.stringify(what) + "\n"); } };
  if (kind === "claude" && argVal("--input-format") === "stream-json") {
    side(args);
    const usage = process.env.FAKE_CLI_USAGE;
    if (usage === "hang") { setInterval(() => {}, 1000); return new Promise(() => {}); }
    let buf = "";
    for await (const c of process.stdin) {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let r; try { r = JSON.parse(line); } catch { continue; }
        if (r.type !== "control_request") continue;
        const sub = r.request?.subtype, id = r.request_id;
        const answer = sub === "initialize" ? { subtype: "success", request_id: id, response: { commands: [] } }
          : sub === "get_usage" && usage && existsSync(usage) ? { subtype: "success", request_id: id, response: JSON.parse(readFileSync(usage, "utf8")) }
          : { subtype: "error", request_id: id, error: `Unsupported control request subtype: ${sub}` };
        process.stdout.write(JSON.stringify({ type: "control_response", response: answer }) + "\n");
      }
    }
    return 0;
  }
  if (kind === "agy" && args[0] === "usage") {
    side(args);
    const usage = process.env.FAKE_CLI_AGY_USAGE;
    if (usage && existsSync(usage)) { process.stdout.write(readFileSync(usage, "utf8")); return 0; }
    process.stderr.write("error: unknown command 'usage'\n");
    return 1;
  }
  if (kind === "agy" && args[0] === "acp") return agyAcp();
  let stdin = "";
  if (kind !== "agy") { for await (const c of process.stdin) stdin += c; }
  if (kind === "agy" && args[0] === "models") { process.stdout.write("gemini-3-flash\tGemini 3 Flash\n"); return 0; }
  const prompt = kind === "agy" ? argVal("-p") ?? "" : stdin;
  const step = nextStep(prompt);
  if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
  const mode = step.mode;
  if (mode === "hang") {
    // Leave a grandchild that ignores SIGTERM, then hang: tests tree kill.
    const c = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000)"], { stdio: "ignore", windowsHide: true });
    if (process.env.FAKE_CLI_STATE) appendFileSync(join(process.env.FAKE_CLI_STATE, "pids.jsonl"), JSON.stringify({ parent: process.pid, child: c.pid }) + "\n");
    setInterval(() => {}, 1000);
    return new Promise(() => {});
  }
  if (mode === "crash") { process.stdout.write(kind === "codex" ? '{"type":"thread.started","thread_id":"t-crash"}\n{"type":"item.comp' : '{"type":"result","resu'); process.exit(137); }
  if (mode === "garbage") { process.stdout.write("Loading…\n\u001b[31m%%%% not json at all {{{\n"); return 0; }
  const schemaJson = kind === "claude" ? argVal("--json-schema") : kind === "codex" && argVal("--output-schema") ? readFileSync(argVal("--output-schema"), "utf8") : (prompt.match(/The JSON must match this JSON Schema: (.+)/) ?? [])[1];
  const schema = schemaJson ? JSON.parse(schemaJson) : null;
  let answer = step.text ?? (schema ? JSON.stringify(exampleFor(schema)) : `fake ${kind}: ${prompt.replace(/\s+/g, " ").slice(0, 60)}`);
  if (mode === "empty") answer = "";
  const fail = mode === "quota" ? (step.resetText ?? QUOTA[kind]) : mode === "auth" ? AUTH[kind] : mode === "transient" ? "API Error: 529 Overloaded" : null;
  // { append: "file" }: a turn that edits the project, one line added to that file in the agent's folder (D-207).
  if (step.append && !fail && !schema && mode !== "empty") appendFileSync(join(process.cwd(), step.append), "fake step\n");

  if (kind === "claude" && argVal("--output-format") === "stream-json") {
    const sessionId = argVal("--resume") ?? argVal("--session-id") ?? randomUUID();
    const out = (o) => process.stdout.write(JSON.stringify({ ...o, session_id: sessionId }) + "\n");
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const util = step.utilization ?? (mode === "warn" ? 0.96 : mode === "quota" ? 1 : 0.1);
    const rl = { status: mode === "quota" ? "rejected" : util >= 0.75 ? "allowed_warning" : "allowed", resetsAt, rateLimitType: "five_hour", isUsingOverage: false, unifiedWindows: { five_hour: { utilization: util, resetsAt, status: mode === "quota" ? "rejected" : "allowed" }, seven_day: { utilization: 0.05, resetsAt: resetsAt + 86400 * 3, status: "allowed" } } };
    out({ type: "system", subtype: "init", model: argVal("--model"), claude_code_version: "2.1.319" });
    if (fail) { out({ type: "rate_limit_event", rate_limit_info: rl }); out({ type: "result", subtype: "error", is_error: true, result: fail }); return 1; }
    if (args.includes("--include-partial-messages")) for (const part of answer.match(/[\s\S]{1,5}/g) ?? []) out({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: part } } });
    const content = [{ type: "text", text: answer }];
    if (step.todos) content.push({ type: "tool_use", name: "TodoWrite", input: { todos: step.todos.map((t) => ({ content: t.text, status: t.status })) } });
    out({ type: "assistant", message: { content } });
    out({ type: "rate_limit_event", rate_limit_info: rl });
    const res = { type: "result", subtype: "success", is_error: false, result: schema ? "" : answer, usage: { input_tokens: Math.ceil(prompt.length / 4), output_tokens: Math.ceil(answer.length / 4), cache_read_input_tokens: 0 }, modelUsage: { [argVal("--model") ?? "fake"]: {} } };
    if (schema) res.structured_output = JSON.parse(answer);
    if (mode !== "noresult") out(res);
    return 0;
  }
  if (kind === "claude") {
    const sessionId = argVal("--resume") ?? argVal("--session-id") ?? randomUUID();
    if (mode === "warn") process.stderr.write("Approaching usage limit · resets 5:10am\n");
    if (fail) { process.stdout.write(JSON.stringify({ type: "result", is_error: true, result: fail, session_id: sessionId })); return 1; }
    const env = { type: "result", subtype: "success", is_error: false, result: schema ? "" : answer, session_id: sessionId, model: argVal("--model"), usage: { input_tokens: Math.ceil(prompt.length / 4), output_tokens: Math.ceil(answer.length / 4), cache_read_input_tokens: 0 } };
    if (schema) env.structured_output = JSON.parse(answer);
    process.stdout.write(JSON.stringify(env));
    return 0;
  }
  if (kind === "codex") {
    const resumeIdx = args.indexOf("resume");
    const threadId = resumeIdx >= 0 ? args[resumeIdx + 1] : randomUUID();
    const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
    out({ type: "thread.started", thread_id: threadId });
    if (mode === "warn") process.stderr.write("Warning: approaching your usage limit\n");
    if (fail) { out({ type: "turn.failed", error: { message: fail } }); process.stderr.write(`ERROR: ${fail}\n`); return 1; }
    if (step.todos) out({ type: "item.completed", item: { id: "t1", type: "todo_list", items: step.todos.map((t) => ({ text: t.text, completed: t.status === "completed" })) } });
    if (step.commands) for (const c of step.commands) out({ type: "item.completed", item: { id: "c1", type: "command_execution", command: c, exit_code: 0, status: "completed" } });
    out({ type: "item.completed", item: { id: "i1", type: "agent_message", text: answer } });
    out({ type: "turn.completed", usage: { input_tokens: Math.ceil(prompt.length / 4), cached_input_tokens: 0, output_tokens: Math.ceil(answer.length / 4) } });
    const o = argVal("-o");
    if (o) writeFileSync(o, answer);
    return 0;
  }
  if (kind === "agy" && argVal("--output-format") === "json") {
    const conv = argVal("--conversation") ?? randomUUID();
    if (fail) { process.stdout.write(JSON.stringify({ conversation_id: "", status: "ERROR", response: "", error: fail })); return mode === "quota" ? 3 : 1; }
    const agySchema = argVal("--json-schema");
    const resp = step.text ?? (agySchema ? JSON.stringify(exampleFor(JSON.parse(agySchema))) : answer);
    process.stdout.write(JSON.stringify({ conversation_id: conv, status: "SUCCESS", response: resp, error: "" }));
    return 0;
  }
  if (kind === "agy") {
    if (fail) { process.stderr.write(fail + "\n"); return mode === "quota" ? 3 : 1; }
    process.stdout.write(answer + "\n");
    return 0;
  }
  if (kind === "opencode") {
    const sessionID = `ses_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const out = (o) => process.stdout.write(JSON.stringify({ timestamp: Date.now(), sessionID, ...o }) + "\n");
    if (argVal("--model")?.includes("no-such-model")) { out({ type: "error", error: { name: "UnknownError", data: { message: "Unexpected server error. Check server logs for details.", ref: "err_1" } } }); return 1; }
    if (fail) { out({ type: "error", error: { name: "APIError", data: { message: fail, isRetryable: false } } }); return 1; }
    const messageID = `msg_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    out({ type: "step_start", part: { id: "p1", sessionID, messageID, type: "step-start" } });
    for (const piece of answer.match(/[\s\S]{1,40}/g) ?? []) out({ type: "text", part: { id: "p2", sessionID, messageID, type: "text", text: piece, time: { start: Date.now(), end: Date.now() } } });
    out({ type: "step_finish", part: { id: "p3", sessionID, messageID, type: "step-finish", reason: "stop", cost: 0.001, tokens: { input: Math.ceil(prompt.length / 4), output: Math.ceil(answer.length / 4), reasoning: 0, cache: { read: 0, write: 0 } } } });
    return 0;
  }
  if (kind === "pi") {
    const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
    if (!args.includes("--no-session")) out({ type: "session", version: 3, id: randomUUID(), timestamp: new Date().toISOString(), cwd: process.cwd() });
    out({ type: "agent_start" });
    out({ type: "message_end", message: { role: "user", content: prompt, timestamp: Date.now() } });
    const usage = { input: Math.ceil(prompt.length / 4), output: Math.ceil(answer.length / 4), cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    const msg = fail
      ? { role: "assistant", content: [], api: "anthropic-messages", provider: "anthropic", model: argVal("--model") ?? "fake-model", usage, stopReason: "error", errorMessage: fail, timestamp: Date.now() }
      : { role: "assistant", content: answer ? [{ type: "text", text: answer }] : [], api: "anthropic-messages", provider: "anthropic", model: argVal("--model") ?? "fake-model", usage, stopReason: "stop", timestamp: Date.now() };
    out({ type: "message_end", message: msg });
    out({ type: "agent_end", messages: [msg], willRetry: false });
    out({ type: "agent_settled", aborted: false });
    return 0;  // Pi's JSON mode exits 0 even when the model call failed.
  }
  // gemini
  if (fail) { process.stdout.write(JSON.stringify({ error: { type: "ApiError", message: fail, code: mode === "quota" ? 429 : 1 } })); return 1; }
  process.stdout.write(JSON.stringify({ response: answer, stats: { models: { [argVal("-m") ?? "gemini-default"]: { tokens: { prompt: Math.ceil(prompt.length / 4), candidates: Math.ceil(answer.length / 4) } } } } }));
  return 0;
}

main().then((code) => process.exit(code ?? 0), (e) => { process.stderr.write(String(e?.stack ?? e)); process.exit(2); });

#!/usr/bin/env node
// Scriptable fake of the claude / codex / agy / gemini CLIs. Mimics each CLI's argument shape,
// output format and error text closely enough to exercise the real adapters.
//
// Env:
//   FAKE_CLI_KIND      claude | codex | agy | gemini   (or inferred from argv)
//   FAKE_CLI_SCENARIO  path to JSON: { "<kind>": { "sequence": [step...], "default": step } }
//   FAKE_CLI_STATE     directory for the call counter and calls.jsonl (prompt, args, mode)
// Step: "ok" | "quota" | "transient" | "auth" | "garbage" | "empty" | "crash" | "hang" | "slow"
//       | "warn" | { mode, text, delayMs, resetText }
// "ok" answers with `fake <kind>: <first 60 chars of the prompt>` or, when a schema is requested,
// a JSON example that matches it.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const kind = process.env.FAKE_CLI_KIND ?? (args[0] === "exec" ? "codex" : args.includes("--print-timeout") ? "agy" : args.includes("--output-format") && args.includes("-p") ? "claude" : "gemini");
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

function nextStep(prompt) {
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
      appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ kind, n, mode, args, prompt, pid: process.pid, ts: Date.now() }) + "\n");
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
  gemini: "Quota exceeded for quota metric 'Gemini requests'. RESOURCE_EXHAUSTED. Please retry in 37s."
};
const AUTH = { claude: "Invalid API key · Please run /login", codex: "Not logged in. Please run `codex login`.", agy: "not signed in: please log in", gemini: "Please set an Auth method: login required" };

async function main() {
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
    out({ type: "item.completed", item: { id: "i1", type: "agent_message", text: answer } });
    out({ type: "turn.completed", usage: { input_tokens: Math.ceil(prompt.length / 4), cached_input_tokens: 0, output_tokens: Math.ceil(answer.length / 4) } });
    const o = argVal("-o");
    if (o) writeFileSync(o, answer);
    return 0;
  }
  if (kind === "agy") {
    if (fail) { process.stderr.write(fail + "\n"); return mode === "quota" ? 3 : 1; }
    process.stdout.write(answer + "\n");
    return 0;
  }
  // gemini
  if (fail) { process.stdout.write(JSON.stringify({ error: { type: "ApiError", message: fail, code: mode === "quota" ? 429 : 1 } })); return 1; }
  process.stdout.write(JSON.stringify({ response: answer, stats: { models: { [argVal("-m") ?? "gemini-default"]: { tokens: { prompt: Math.ceil(prompt.length / 4), candidates: Math.ceil(answer.length / 4) } } } } }));
  return 0;
}

main().then((code) => process.exit(code ?? 0), (e) => { process.stderr.write(String(e?.stack ?? e)); process.exit(2); });

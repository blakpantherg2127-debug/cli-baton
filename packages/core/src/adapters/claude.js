// Claude Code CLI. Drivers, in order of preference (chosen by probing the installed version):
//   stream-json  `claude -p --output-format stream-json --verbose [--include-partial-messages]`
//                NDJSON events: system/init, assistant, stream_event (token deltas), rate_limit_event
//                (official quota windows), result. The same protocol the Claude Agent SDK speaks.
//   json         `claude -p --output-format json` (one result object; older versions)
// Native sessions: `--session-id <uuid>` starts one under our id, `--resume <id>` continues it.
// Claude Code keys sessions by working directory, so completion-mode calls use one stable
// neutral directory (ctx.workDir) rather than a fresh temp dir per call.
import { activityReader } from "../activity.js";
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { findCli } from "../process.js";
import { lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { probeCli, helpHas } from "../probe.js";
import { appCopy } from "../app-copies.js";
import { claudeHasAuto } from "../permissions.js";
import { fromClaudeRateLimit, quotaLevel } from "../quota.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WINDOWS = { opus: 200000, sonnet: 200000, haiku: 200000 };

export function claudeBin(env) {
  return findCli("claude", { env, envVar: "CLAUDE_BIN", candidates: [env.USERPROFILE && join(env.USERPROFILE, ".local", "bin", "claude.exe"), env.HOME && join(env.HOME, ".local", "bin", "claude")], fallback: () => appCopy("claude", { env }) });
}

/** Capability record for the installed claude. */
export async function probeClaude(bin, env) {
  const p = await probeCli(bin, { env });
  const streamJson = helpHas(p.help, "stream-json");
  const drivers = [
    { id: "stream-json", available: streamJson, reason: streamJson ? "--output-format stream-json supported" : "this version has no stream-json output" },
    { id: "json", available: helpHas(p.help, "--output-format"), reason: "legacy single JSON result" }
  ];
  return {
    tool: "claude", version: p.version, versionText: p.versionText,
    drivers, selected: drivers.find((d) => d.available)?.id ?? null,
    features: {
      nativeResume: helpHas(p.help, "--resume") && helpHas(p.help, "--session-id"),
      structuredOutput: helpHas(p.help, "--json-schema"),
      streaming: streamJson && helpHas(p.help, "--include-partial-messages"),
      quotaSignal: streamJson ? "rate_limit_event" : null,
      agentMode: true,
      acp: false,
      // `--permission-mode auto` (D-188): recent versions only.
      autoMode: claudeHasAuto(p.help)
    }
  };
}

/**
 * Claude Code permission rules for the commands an editing agent may run without asking: each
 * command as given (with any extra arguments), its test-runner part (`python -m pytest`, `npx vitest
 * run tests/x.ts`, `npm test`), so one test file can be run, and read-only git.
 */
export function commandRules(commands = []) {
  const rules = new Set();
  for (const raw of commands) {
    const cmd = String(raw ?? "").trim();
    if (!cmd || /[\n\r]/.test(cmd) || /[;&|`$<>]/.test(cmd)) continue; // a single plain command only
    const t = cmd.split(/\s+/), keep = [t[0]];
    for (let i = 1; i < t.length; i++) {
      if (t[i] === "-m" && t[i + 1]) { keep.push(t[i], t[++i]); continue; }
      if (t[i].startsWith("-") || /["']/.test(t[i])) break;
      keep.push(t[i]);
    }
    // On Windows, Claude Code runs commands in Git Bash and writes C:\x\python.exe as /c/x/python.exe
    // or C:/x/python.exe, which a rule with the backslash path doesn't match (found for real).
    for (const prog of programSpellings(t[0])) {
      const swap = (s) => prog + s.slice(t[0].length);
      rules.add(`Bash(${swap(cmd)})`);
      rules.add(`Bash(${swap(cmd)}:*)`);
      if (keep.length > 1) rules.add(`Bash(${swap(keep.join(" "))}:*)`);
    }
  }
  // Read-only helpers the agent pipes test output through (each part of a pipe is checked on its own).
  if (rules.size) for (const r of ["git status", "git diff", "git log", "git show", "head", "tail"]) rules.add(`Bash(${r}:*)`);
  return [...rules];
}

/** A program path as given and, for a Windows absolute path, as Git Bash and forward slashes write it. */
export function programSpellings(prog) {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(prog);
  if (!m) return [prog];
  const rest = m[2].replace(/\\/g, "/");
  return [...new Set([prog, `${m[1]}:/${rest}`, `/${m[1].toLowerCase()}/${rest}`])];
}

/** Claude Code refuses to skip permissions when run as root outside a sandbox; then edits stay in acceptEdits. */
export function refusesBypass(uid = process.getuid?.(), env = process.env) {
  return uid === 0 && !env.IS_SANDBOX;
}

function baseArgs(req, format) {
  // No model configured: Claude Code uses the account's default (found for real: "--model undefined" was a 404).
  const args = ["-p", "--output-format", format, ...(req.target.model ? ["--model", req.target.model] : [])];
  if (format === "stream-json") args.push("--verbose");
  if (req.target.effort) args.push("--effort", req.target.effort);
  if (req.mode !== "agent") args.push("--tools", "", "--strict-mcp-config", "--disallowedTools", "mcp__*");
  if (req.native?.resumeId) args.push("--resume", req.native.resumeId);
  else if (req.native?.newId) args.push("--session-id", req.native.newId);
  else args.push("--no-session-persistence");
  if (req.schema) args.push("--json-schema", JSON.stringify(req.schema));
  if (req.allowEdits && req.fullAccess && !refusesBypass()) {
    args.push("--dangerously-skip-permissions"); // full access (D-149)
  } else if (req.allowEdits) {
    // Auto, the default (D-184): Claude Code's own classifier approves or refuses each action;
    // safe: edits only. Either way the project's tests and read-only git are allowed outright.
    args.push("--permission-mode", req.permissions === "auto" ? "auto" : "acceptEdits");
    // Headless, a command that needs approval is refused (no one is there to give it), so the agent
    // couldn't run the tests it wrote (found for real). Allow the project's tests and read-only git.
    const rules = commandRules(req.allowCommands);
    if (rules.length) args.push("--allowedTools", ...rules);
  }
  for (const a of req.target.extraArgs ?? []) args.push(a);
  return args;
}

function usageOf(u, req, text) {
  u = u ?? {};
  // Claude Code adds a large cached system prompt to every call; cache reads count 0.1x.
  const input = Math.round(Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0) + 0.1 * Number(u.cache_read_input_tokens ?? 0));
  return { input: input || estimateTokens(req.prompt, "anthropic"), output: Number(u.output_tokens ?? 0) || estimateTokens(text, "anthropic") };
}

/**
 * Parses claude stream-json output. Returns everything later layers use: final text, structured
 * output, usage, session id, the latest quota snapshot, todos (TodoWrite) and tool uses.
 */
export function parseClaudeStream(stdout, { now = Date.now() } = {}) {
  const out = { sessionId: null, model: null, version: null, text: "", said: "", structured: null, usage: null, isError: false, error: null, quota: null, todos: null, toolUses: [], sawInit: false, sawResult: false, events: 0 };
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    out.events++;
    if (m.session_id) out.sessionId = m.session_id;
    if (m.type === "system" && m.subtype === "init") { out.sawInit = true; out.model = m.model ?? out.model; out.version = m.claude_code_version ?? null; }
    else if (m.type === "assistant" && m.message?.content) {
      for (const c of m.message.content) {
        if (c.type === "text" && c.text) out.said += `${out.said ? "\n" : ""}${c.text}`;
        if (c.type === "tool_use") {
          out.toolUses.push({ name: c.name, input: c.input });
          if (c.name === "TodoWrite" && Array.isArray(c.input?.todos)) out.todos = c.input.todos.map((t) => ({ text: t.content ?? t.text ?? "", status: t.status ?? "pending" }));
        }
      }
    } else if (m.type === "rate_limit_event") out.quota = fromClaudeRateLimit(m.rate_limit_info, { now });
    else if (m.type === "result") {
      out.sawResult = true;
      out.isError = Boolean(m.is_error);
      out.text = String(m.result ?? "");
      out.structured = m.structured_output ?? m.structuredOutput ?? null;
      out.usage = m.usage ?? null;
      // Claude Code's own figure at Anthropic's API list prices, reported on a subscription too (D-173).
      if (Number.isFinite(Number(m.total_cost_usd))) out.apiUsd = Number(m.total_cost_usd);
      if (m.is_error) out.error = `${m.api_error_status ? `${m.api_error_status} ` : ""}${m.result ?? m.terminal_reason ?? m.subtype ?? "error"}`;
      if (m.modelUsage) out.model = Object.keys(m.modelUsage)[0] ?? out.model;
    }
  }
  return out;
}

export function resultFrom(parsed, req) {
  // The final result can be empty when the turn's last step was a tool call, though the agent did
  // write along the way (found for real): its own words are the answer then. An agent turn that only
  // used tools is a finished turn too.
  let text = parsed.structured != null ? JSON.stringify(parsed.structured) : parsed.text;
  if (!text.trim() && parsed.said.trim()) text = parsed.said.split("\n").slice(-12).join("\n");
  if (!text.trim() && req.mode === "agent" && parsed.toolUses.length) text = `(The agent finished the turn without a message. Tools used: ${[...new Set(parsed.toolUses.map((t) => t.name))].join(", ")}.)`;
  if (!text.trim()) throw new GatewayError("claude returned an empty result", { code: "EMPTY_OUTPUT" });
  const level = parsed.quota ? quotaLevel(parsed.quota) : null;
  return {
    text,
    usage: usageOf(parsed.usage, req, text),
    ...(parsed.apiUsd != null ? { apiUsd: parsed.apiUsd } : {}),
    nativeId: parsed.sessionId ?? req.native?.resumeId ?? req.native?.newId,
    model: parsed.model ?? req.target.model,
    quota: level && level.level !== "blocked" ? { level: level.level, reason: level.reason } : null,
    quotaSnapshot: parsed.quota,
    todos: parsed.todos,
    toolUses: parsed.toolUses,
    driver: "stream-json"
  };
}

const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
/** A prompt with pictures as one stream-json user message: `claude -p` takes them no other way (D-304). */
function withImages(req) {
  const content = req.images.map((f) => ({ type: "image", source: { type: "base64", media_type: IMAGE_TYPES[f.split(".").at(-1).toLowerCase()] ?? "image/png", data: readFileSync(f).toString("base64") } }));
  return `${JSON.stringify({ type: "user", message: { role: "user", content: [...content, { type: "text", text: req.prompt }] } })}\n`;
}

async function invokeStreamJson(req, ctx, bin, onDelta) {
  const args = baseArgs(req, "stream-json");
  if (req.images?.length) args.push("--input-format", "stream-json");
  if (onDelta) args.push("--include-partial-messages");
  let pending = "", streamed = false;
  const r = await ctx.spawn({
    bin, args, stdin: req.images?.length ? withImages(req) : req.prompt, cwd: req.mode === "agent" ? req.cwd : ctx.workDir,
    onStdout: onDelta || ctx.activity ? activityReader("claude", (a) => ctx.activity?.(a), onDelta ? (chunk) => {
      pending += chunk;
      let i;
      while ((i = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, i); pending = pending.slice(i + 1);
        if (!line.startsWith('{"type":"stream_event"')) continue;
        try {
          const e = JSON.parse(line).event;
          // Each text block is its own message: found for real, "…how to run the demo.I added a…" (D-216).
          if (e?.type === "content_block_start" && e.content_block?.type === "text" && streamed) onDelta("\n");
          if (e?.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) { onDelta(e.delta.text); streamed = true; }
        } catch { /* partial noise */ }
      }
    } : null) : undefined
  });
  const parsed = parseClaudeStream(r.stdout, { now: ctx.now() });
  if (parsed.isError) {
    const err = new GatewayError(`claude returned an error: ${parsed.error}`);
    if (parsed.quota) err.quotaSnapshot = parsed.quota;
    throw err;
  }
  if (!parsed.sawResult) {
    if (r.code !== 0) throw new GatewayError(`claude exited with code ${r.code}: ${lastLines(r.stderr || r.stdout)}`);
    throw new GatewayError(`claude ${parsed.version ?? ""} printed stream-json without a result event (${parsed.events} events): the output format may have changed`, { code: "FORMAT_CHANGED" });
  }
  return resultFrom(parsed, req);
}

async function invokeJson(req, ctx, bin) {
  const r = await ctx.spawn({ bin, args: baseArgs(req, "json"), stdin: req.images?.length ? `${req.prompt}\n\n(The pictures could not be attached here: you can't see them.)` : req.prompt, cwd: req.mode === "agent" ? req.cwd : ctx.workDir });
  let env = null;
  try { env = JSON.parse(r.stdout.trim()); } catch { /* not JSON */ }
  if (env?.is_error || (r.code !== 0 && env)) {
    const status = env.api_error_status ? ` ${env.api_error_status}` : "";
    throw new GatewayError(`claude returned an error${status}: ${env.result ?? env.terminal_reason ?? "unknown"}`);
  }
  if (r.code !== 0 || !env) {
    const out = lastLines(r.stderr || r.stdout);
    if (r.code === 0) throw new GatewayError(`claude printed output that is not JSON: ${out.slice(0, 300)}`, { code: "BAD_JSON" });
    throw new GatewayError(`claude exited with code ${r.code}: ${out}`);
  }
  const res = resultFrom({ text: String(env.result ?? ""), structured: env.structured_output ?? env.structuredOutput ?? null, usage: env.usage, sessionId: env.session_id, model: env.model, quota: null, todos: null, toolUses: [], ...(Number.isFinite(Number(env.total_cost_usd)) ? { apiUsd: Number(env.total_cost_usd) } : {}) }, req);
  return { ...res, quota: usageWarning(r.stderr), driver: "json" };
}

function guard(req, ctx) {
  if (envOf(ctx, "ANTHROPIC_API_KEY") && !req.target.allowApiKey) {
    throw new GatewayError("ANTHROPIC_API_KEY is set, so the claude CLI would bill the API instead of your subscription", { code: "API_KEY_CONFLICT" });
  }
  const bin = req.target.bin ?? claudeBin(ctx.env);
  if (!bin) throw new GatewayError("claude CLI not found", { code: "CLI_NOT_FOUND" });
  return bin;
}

async function chooseDriver(req, ctx, bin) {
  if (req.target.driver) return req.target.driver;
  const cap = await probeClaude(bin, ctx.env);
  return cap.selected ?? "json";
}

async function run(req, ctx, onDelta) {
  const bin = guard(req, ctx);
  // Auto mode on a Claude Code too old for it would fail the turn: safe permissions instead (D-188).
  if (req.allowEdits && req.permissions === "auto" && !req.fullAccess && (await probeClaude(bin, ctx.env)).features.autoMode === false) req = { ...req, permissions: "safe" };
  const driver = await chooseDriver(req, ctx, bin);
  if (driver !== "stream-json") return invokeJson(req, ctx, bin);
  try {
    return await invokeStreamJson(req, ctx, bin, onDelta);
  } catch (e) {
    // A format change in the structured driver falls back to the legacy driver once.
    if (e.code === "FORMAT_CHANGED" && !onDelta) { ctx.log.warn(e.message); return { ...(await invokeJson(req, ctx, bin)), fellBackFrom: "stream-json" }; }
    throw e;
  }
}

export default defineAdapter({
  id: "claude",
  kind: "cli",
  capabilities(target) {
    const fam = Object.keys(WINDOWS).find((k) => String(target.model).includes(k));
    return {
      contextWindow: WINDOWS[fam] ?? 200000,
      maxOutput: 32000,
      structuredOutput: "native",
      nativeResume: true,
      streaming: true,
      agentMode: true,
      images: target?.driver !== "json",
      tokenFamily: "anthropic",
      cost: { billing: "subscription" },
      quotaScope: "provider"
    };
  },
  async probe(ctx, target = {}) {
    const bin = target.bin ?? claudeBin(ctx.env);
    if (!bin) return { tool: "claude", installed: false, reason: "claude not found on PATH (npm i -g @anthropic-ai/claude-code, or set CLAUDE_BIN)" };
    return { installed: true, bin, ...(await probeClaude(bin, ctx.env)) };
  },
  async detect(ctx) {
    const bin = claudeBin(ctx.env);
    if (!bin) return [];
    return [
      { id: "claude-opus", model: "opus", tier: "best" },
      { id: "claude-sonnet", model: "sonnet", tier: "balanced" },
      { id: "claude-haiku", model: "haiku", tier: "fast" }
    ].map((t) => ({ ...t, adapter: "claude", provider: "anthropic-subscription", bin }));
  },
  invoke(req, ctx) { return run(req, ctx, null); },
  async *stream(req, ctx) {
    const queue = [];
    let wake = null, done = false, result, failure;
    run(req, ctx, (delta) => { queue.push(delta); wake?.(); }).then((r) => { result = r; done = true; wake?.(); }, (e) => { failure = e; done = true; wake?.(); });
    for (;;) {
      while (queue.length) yield { type: "text", delta: queue.shift() };
      if (done) break;
      await new Promise((r) => (wake = r));
      wake = null;
    }
    if (failure) throw failure;
    yield { type: "result", result };
  }
});

// Older versions print usage warnings on stderr in print mode ("approaching your usage limit").
export function usageWarning(stderr) {
  const m = String(stderr ?? "").match(/approaching (?:your )?(?:usage|session|weekly) limit[^\n]*/i);
  return m ? { level: "warn", reason: m[0].slice(0, 200) } : null;
}

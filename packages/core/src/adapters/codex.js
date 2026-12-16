// Codex CLI: `codex exec --json [-m M] ... -` with the prompt on stdin; JSONL events on stdout.
// Native sessions: the `thread.started` event carries the thread id; `codex exec resume <id> -`
// continues it. `exec resume` has no --sandbox flag, so the sandbox is set via `-c` everywhere.
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { findCli, npmShimTarget } from "../process.js";
import { lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { toStrictSchema, stripStrictNulls, isStrictSchema } from "../schema.js";
import { probeCli, helpHas } from "../probe.js";
import { readCodexQuota, runAppServerTurn, listCodexModels } from "./codex-app-server.js";

export function codexBin(env) {
  if (env.CODEX_JS) return env.CODEX_JS;
  const found = findCli("codex", { env, envVar: "CODEX_BIN" });
  if (found && /\.cmd$/i.test(found)) return npmShimTarget(found) ?? found;
  return found;
}

// A new Codex CLI is a separate process. The desktop host's Windows registration belongs
// to that host alone. Let the CLI start its own sandbox with the requested mode intact.
export function codexChildEnv(env) {
  if (!env?.CODEX_WINDOWS_REGISTERED_CORE) return env;
  const child = { ...env };
  delete child.CODEX_WINDOWS_REGISTERED_CORE;
  return child;
}

// Parses `codex exec --json` output. Unknown event types are ignored. Besides the answer it keeps
// the items a coding handoff needs: the todo list, commands run and file changes.
export function parseCodexEvents(stdout) {
  let threadId = null, text = null, usage = null, error = null, todos = null, events = 0;
  const commands = [], fileChanges = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    events++;
    if (e.type === "thread.started") threadId = e.thread_id ?? threadId;
    else if (e.type === "item.completed" || e.type === "item.updated") {
      const it = e.item ?? {};
      if (it.type === "agent_message" && typeof it.text === "string" && e.type === "item.completed") text = it.text;
      else if (it.type === "todo_list" && Array.isArray(it.items)) todos = it.items.map((t) => ({ text: t.text ?? "", status: t.completed ? "completed" : "pending" }));
      else if (it.type === "command_execution" && e.type === "item.completed") commands.push({ command: it.command, exitCode: it.exit_code ?? null, status: it.status ?? null });
      else if (it.type === "file_change" && e.type === "item.completed") for (const c of it.changes ?? []) fileChanges.push({ path: c.path, kind: c.kind });
    } else if (e.type === "turn.completed" && e.usage) usage = e.usage;
    else if (e.type === "turn.failed") error = e.error?.message ?? "turn failed";
    else if (e.type === "error") error = e.message ?? error;
  }
  return { threadId, text, usage, error, todos, commands, fileChanges, events };
}

/** Capability record for the installed codex. */
export async function probeCodex(bin, env) {
  const p = await probeCli(bin, { env, helpArgs: ["exec", "--help"] });
  const top = await probeCli(bin, { env, helpArgs: ["--help"], versionArgs: ["--version"] });
  const execJson = helpHas(p.help, "--json");
  const appServer = helpHas(top.help, "app-server");
  const drivers = [
    { id: "exec-json", available: execJson, reason: execJson ? "codex exec --json (documented JSONL events)" : "this version has no exec --json" },
    { id: "app-server", available: appServer, reason: appServer ? "codex app-server (JSON-RPC, experimental): opt in with driver: \"app-server\"" : "no app-server in this version" },
    { id: "text", available: helpHas(top.help, "exec"), reason: "last-message file only" }
  ];
  return {
    tool: "codex", version: top.version ?? p.version, versionText: top.versionText,
    drivers, selected: execJson ? "exec-json" : drivers.find((d) => d.available)?.id ?? null,
    features: {
      nativeResume: helpHas(p.help, "resume") || helpHas(top.help, "resume"),
      structuredOutput: helpHas(p.help, "--output-schema"),
      streaming: false,
      quotaSignal: appServer ? "app-server account/rateLimits" : null,
      agentMode: true,
      acp: false
    }
  };
}

export default defineAdapter({
  id: "codex",
  kind: "cli",
  capabilities() {
    return {
      contextWindow: 272000,
      maxOutput: 32000,
      structuredOutput: "native",
      nativeResume: true,
      streaming: false,
      agentMode: true,
      tokenFamily: "openai",
      cost: { billing: "subscription" },
      quotaScope: "provider"
    };
  },
  async detect(ctx) {
    const bin = codexBin(ctx.env);
    if (!bin) return [];
    // Pin the account's own default model (model/list). A model set in config.toml may not be
    // available to this account; when the list can't be read, the CLI's default is used.
    let model = null;
    try { model = (await listCodexModels({ bin, env: ctx.env }))[0]?.id ?? null; } catch { /* older CLI or signed out */ }
    return [{ id: "codex", model, tier: "best", adapter: "codex", provider: "openai-subscription", bin }];
  },
  async probe(ctx, target = {}) {
    const bin = target.bin ?? codexBin(ctx.env);
    if (!bin) return { tool: "codex", installed: false, reason: "codex not found on PATH (npm i -g @openai/codex, or set CODEX_BIN)" };
    return { installed: true, bin, ...(await probeCodex(bin, ctx.env)) };
  },
  /** Official quota snapshot (an account read: spends no model quota). */
  async quota(ctx, target = {}) {
    const bin = target.bin ?? codexBin(ctx.env);
    if (!bin) return null;
    return readCodexQuota({ bin, env: ctx.env, now: ctx.now() });
  },
  async invoke(req, ctx) {
    if (envOf(ctx, "CODEX_API_KEY") && !req.target.allowApiKey) {
      throw new GatewayError("CODEX_API_KEY is set, so codex would bill the API instead of your subscription", { code: "API_KEY_CONFLICT" });
    }
    const bin = req.target.bin ?? codexBin(ctx.env);
    if (!bin) throw new GatewayError("codex CLI not found", { code: "CLI_NOT_FOUND" });
    if (req.target.driver === "app-server") return invokeAppServer(req, ctx, bin);
    const dir = await ctx.tmpDir();
    const outPath = join(dir, "last-message.txt");
    const resume = req.native?.resumeId;
    const args = resume ? ["exec", "resume", resume] : ["exec"];
    args.push("--json", "--skip-git-repo-check", "-o", outPath);
    if (!resume && !req.native?.newId) args.push("--ephemeral");
    if (req.target.model) args.push("-m", req.target.model);
    if (req.mode !== "agent") {
      args.push("--ignore-user-config", "-c", 'sandbox_mode="read-only"', "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "--disable", "shell_tool");
    }
    if (req.target.effort) args.push("-c", `model_reasoning_effort="${req.target.effort}"`);
    if (req.allowEdits) args.push("-c", 'sandbox_mode="workspace-write"');
    if (req.schema) {
      const schemaPath = join(dir, "schema.json");
      // Codex enforces OpenAI strict mode: send a strict-compatible version of the schema.
      writeFileSync(schemaPath, JSON.stringify(toStrictSchema(req.schema)));
      args.push("--output-schema", schemaPath);
    }
    for (const a of req.target.extraArgs ?? []) args.push(a);
    args.push("-");
    const cwd = req.mode === "agent" ? req.cwd : ctx.workDir;
    mkdirSync(cwd, { recursive: true });
    const r = await ctx.spawn({ bin, args, stdin: req.prompt, cwd, env: codexChildEnv(ctx.env) });
    const ev = parseCodexEvents(r.stdout);
    const combined = `${r.stderr}\n${ev.error ?? ""}`;
    if (r.code === 0 && !ev.error && ev.events > 0 && !ev.threadId && !ev.text) throw new GatewayError(`codex printed ${ev.events} JSON events but none this version of cli-baton recognizes: the exec --json format may have changed`, { code: "FORMAT_CHANGED" });
    if (r.code !== 0 || ev.error) throw new GatewayError(`codex ${r.code !== 0 ? `exited with code ${r.code}` : "failed"}: ${lastLines(ev.error ?? combined)}`);
    let text = (ev.text ?? (existsSync(outPath) ? readFileSync(outPath, "utf8") : "")).trim();
    if (req.schema && !isStrictSchema(req.schema)) { try { text = JSON.stringify(stripStrictNulls(JSON.parse(text), req.schema)); } catch { /* the gateway reports invalid JSON */ } }
    if (!text) throw new GatewayError(`codex produced no answer: ${lastLines(combined)}`, { code: "EMPTY_OUTPUT" });
    const u = ev.usage;
    const input = u ? Math.round(Number(u.input_tokens ?? 0) - 0.9 * Number(u.cached_input_tokens ?? 0)) : estimateTokens(req.prompt, "openai");
    return {
      text,
      usage: { input: Math.max(0, input), output: u ? Number(u.output_tokens ?? 0) : estimateTokens(text, "openai") },
      nativeId: ev.threadId ?? resume ?? null,
      model: req.target.model ?? "codex-default",
      todos: ev.todos,
      commands: ev.commands,
      fileChanges: ev.fileChanges,
      driver: "exec-json",
      quota: /approaching (?:your )?(?:usage|rate) limit|\b(?:9\d|8\d)% of (?:your )?(?:usage|limit)/i.test(r.stderr) ? { level: "warn", reason: lastLines(r.stderr, 2, 200) } : null
    };
  }
});

async function invokeAppServer(req, ctx, bin) {
  const agent = req.mode === "agent";
  const r = await runAppServerTurn({
    bin, env: codexChildEnv(ctx.env), cwd: agent ? req.cwd : ctx.workDir, model: req.target.model ?? null, prompt: req.prompt,
    threadId: req.native?.resumeId ?? null,
    outputSchema: req.schema ? toStrictSchema(req.schema) : null,
    sandbox: agent ? (req.allowEdits ? "workspace-write" : null) : "read-only", approvalPolicy: agent ? null : "never",
    signal: ctx.signal, timeoutMs: ctx.timeoutMs, now: ctx.now
  });
  let text = String(r.text ?? "").trim();
  if (req.schema && !isStrictSchema(req.schema)) { try { text = JSON.stringify(stripStrictNulls(JSON.parse(text), req.schema)); } catch { /* reported as invalid JSON */ } }
  if (!text) throw new GatewayError("codex app-server turn produced no agent message", { code: "EMPTY_OUTPUT" });
  const t = r.usage?.total ?? r.usage?.last ?? r.usage ?? {};
  return {
    text,
    usage: { input: Number(t.inputTokens ?? t.input_tokens ?? 0) || estimateTokens(req.prompt, "openai"), output: Number(t.outputTokens ?? t.output_tokens ?? 0) || estimateTokens(text, "openai") },
    nativeId: r.threadId,
    model: req.target.model ?? "codex-default",
    quotaSnapshot: r.quota,
    todos: r.plan?.steps?.map((s) => ({ text: s.step ?? s.text ?? "", status: s.status ?? "pending" })) ?? null,
    commands: r.commands.map((c) => ({ command: c.command, exitCode: c.exitCode ?? null, status: c.status ?? null })),
    fileChanges: r.fileChanges.flatMap((f) => (f.changes ?? []).map((c) => ({ path: c.path, kind: c.kind?.type ?? c.kind }))),
    driver: "app-server"
  };
}

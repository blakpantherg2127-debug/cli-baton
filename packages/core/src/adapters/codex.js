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

export function codexBin(env) {
  if (env.CODEX_JS) return env.CODEX_JS;
  const found = findCli("codex", { env, envVar: "CODEX_BIN" });
  if (found && /\.cmd$/i.test(found)) return npmShimTarget(found) ?? found;
  return found;
}

// Parses `codex exec --json` output. Unknown event types are ignored.
export function parseCodexEvents(stdout) {
  let threadId = null, text = null, usage = null, error = null;
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "thread.started") threadId = e.thread_id ?? threadId;
    else if (e.type === "item.completed" && e.item?.type === "agent_message" && typeof e.item.text === "string") text = e.item.text;
    else if (e.type === "turn.completed" && e.usage) usage = e.usage;
    else if (e.type === "turn.failed") error = e.error?.message ?? "turn failed";
    else if (e.type === "error") error = e.message ?? error;
  }
  return { threadId, text, usage, error };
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
    // No model pinned: the CLI's configured default is used unless the user sets `model`.
    return [{ id: "codex", model: null, tier: "best", adapter: "codex", provider: "openai-subscription", bin }];
  },
  async invoke(req, ctx) {
    if (envOf(ctx, "CODEX_API_KEY") && !req.target.allowApiKey) {
      throw new GatewayError("CODEX_API_KEY is set, so codex would bill the API instead of your subscription", { code: "API_KEY_CONFLICT" });
    }
    const bin = req.target.bin ?? codexBin(ctx.env);
    if (!bin) throw new GatewayError("codex CLI not found", { code: "CLI_NOT_FOUND" });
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
    const r = await ctx.spawn({ bin, args, stdin: req.prompt, cwd });
    const ev = parseCodexEvents(r.stdout);
    const combined = `${r.stderr}\n${ev.error ?? ""}`;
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
      quota: /approaching (?:your )?(?:usage|rate) limit|\b(?:9\d|8\d)% of (?:your )?(?:usage|limit)/i.test(r.stderr) ? { level: "warn", reason: lastLines(r.stderr, 2, 200) } : null
    };
  }
});

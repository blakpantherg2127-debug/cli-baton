// Claude Code CLI: `claude -p --output-format json [--json-schema S] --model M`, prompt on stdin.
// Native sessions: `--session-id <uuid>` starts one under our id, `--resume <id>` continues it.
// Claude Code keys sessions by working directory, so completion-mode calls use one stable
// neutral directory (ctx.workDir) rather than a fresh temp dir per call.
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { findCli } from "../process.js";
import { lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { join } from "node:path";

const WINDOWS = { opus: 200000, sonnet: 200000, haiku: 200000 };

export function claudeBin(env) {
  return findCli("claude", { env, envVar: "CLAUDE_BIN", candidates: [env.USERPROFILE && join(env.USERPROFILE, ".local", "bin", "claude.exe"), env.HOME && join(env.HOME, ".local", "bin", "claude")] });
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
      streaming: false,
      agentMode: true,
      tokenFamily: "anthropic",
      cost: { billing: "subscription" },
      quotaScope: "provider"
    };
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
  async invoke(req, ctx) {
    if (envOf(ctx, "ANTHROPIC_API_KEY") && !req.target.allowApiKey) {
      throw new GatewayError("ANTHROPIC_API_KEY is set, so the claude CLI would bill the API instead of your subscription", { code: "API_KEY_CONFLICT" });
    }
    const bin = req.target.bin ?? claudeBin(ctx.env);
    if (!bin) throw new GatewayError("claude CLI not found", { code: "CLI_NOT_FOUND" });
    const args = ["-p", "--output-format", "json", "--model", req.target.model];
    if (req.target.effort) args.push("--effort", req.target.effort);
    if (req.mode !== "agent") args.push("--tools", "", "--strict-mcp-config", "--disallowedTools", "mcp__*");
    if (req.native?.resumeId) args.push("--resume", req.native.resumeId);
    else if (req.native?.newId) args.push("--session-id", req.native.newId);
    else args.push("--no-session-persistence");
    if (req.schema) args.push("--json-schema", JSON.stringify(req.schema));
    for (const a of req.target.extraArgs ?? []) args.push(a);
    const r = await ctx.spawn({ bin, args, stdin: req.prompt, cwd: req.mode === "agent" ? req.cwd : ctx.workDir });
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
    const structured = env.structured_output ?? env.structuredOutput;
    const text = structured != null ? JSON.stringify(structured) : String(env.result ?? "");
    if (!text.trim()) throw new GatewayError("claude returned an empty result", { code: "EMPTY_OUTPUT" });
    const u = env.usage ?? {};
    // Claude Code adds a large cached system prompt to every call; cache reads count 0.1x.
    const input = Math.round(Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0) + 0.1 * Number(u.cache_read_input_tokens ?? 0));
    return {
      text,
      usage: { input: input || estimateTokens(req.prompt, "anthropic"), output: Number(u.output_tokens ?? 0) || estimateTokens(text, "anthropic") },
      nativeId: env.session_id ?? req.native?.resumeId ?? req.native?.newId,
      model: env.model ?? req.target.model,
      quota: usageWarning(r.stderr),
      raw: { costUsd: env.total_cost_usd }
    };
  }
});

// Claude Code prints usage warnings on stderr in print mode ("approaching your usage limit").
export function usageWarning(stderr) {
  const m = String(stderr ?? "").match(/approaching (?:your )?(?:usage|session|weekly) limit[^\n]*/i);
  return m ? { level: "warn", reason: m[0].slice(0, 200) } : null;
}

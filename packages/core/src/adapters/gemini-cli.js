// Gemini CLI: prompt on stdin (piped stdin runs it non-interactively), `--output-format json`
// prints { response, stats, error }. Built against a fake: the gemini CLI is not installed on
// the development machine (see docs/PROGRESS.md). Native resume is off until verified.
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { findCli, npmShimTarget } from "../process.js";
import { schemaInstructions, lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";

export function geminiBin(env) {
  const found = findCli("gemini", { env, envVar: "GEMINI_CLI_BIN" });
  if (found && /\.cmd$/i.test(found)) return npmShimTarget(found) ?? found;
  return found;
}

export function parseGeminiJson(stdout) {
  const s = String(stdout ?? "").trim();
  const start = s.indexOf("{");
  if (start < 0) return null;
  try { return JSON.parse(s.slice(start)); } catch { return null; }
}

// Gemini CLI exit codes (its FatalError classes). Verified for real on 0.73.0: an unauthenticated
// headless run exits 41 and prints {session_id, error: {type, message, code: 41}} on stderr.
export const GEMINI_EXIT = { 41: "AUTH_REQUIRED", 42: "INVALID_REQUEST", 44: "BACKEND_ERROR", 52: "CONFIG_INVALID", 53: "QUOTA_LIMIT", 130: "CANCELLED" };

/** The error a Gemini headless run reported, from whichever stream it used. */
export function geminiError(r) {
  const j = parseGeminiJson(r.stdout)?.error ? parseGeminiJson(r.stdout) : parseGeminiJson(r.stderr);
  const err = j?.error;
  if (!err && r.code === 0) return null;
  const code = GEMINI_EXIT[err?.code ?? r.code];
  // Seen for real (2026-12-14): Google ended Gemini CLI sign-in for individual Google accounts.
  if (/no longer supported for Gemini Code Assist|migrate to the Antigravity/i.test(err?.message ?? r.stderr ?? "")) {
    return new GatewayError(`gemini: ${err?.message ?? "Google sign-in is no longer supported for this account"}`, { code: "AUTH_REQUIRED", hint: "Google no longer supports Gemini CLI sign-in for individual accounts. Use the Gemini CLI with your own GEMINI_API_KEY (or a Google Cloud project via GOOGLE_CLOUD_PROJECT), use the gemini-api adapter directly, or use agy (Antigravity)." });
  }
  const message = err ? `gemini: ${err.message ?? JSON.stringify(err)}` : `gemini exited with code ${r.code}: ${lastLines(`${r.stderr}\n${r.stdout}`)}`;
  return new GatewayError(message, code ? { code } : {});
}

export default defineAdapter({
  id: "gemini-cli",
  kind: "cli",
  capabilities() {
    return { contextWindow: 1000000, maxOutput: 65536, structuredOutput: "prompt", nativeResume: false, streaming: false, agentMode: true, tokenFamily: "gemini", cost: { billing: "subscription" }, quotaScope: "provider" };
  },
  async detect(ctx) {
    const bin = geminiBin(ctx.env);
    if (!bin) return [];
    return [{ id: "gemini-cli", model: envOf(ctx, "GEMINI_CLI_MODEL") ?? null, tier: "best", adapter: "gemini-cli", provider: "google-cli", bin, tags: ["long-context"] }];
  },
  async invoke(req, ctx) {
    if (envOf(ctx, "GEMINI_API_KEY") && !req.target.allowApiKey && req.target.loginOnly) {
      throw new GatewayError("GEMINI_API_KEY is set, so the gemini CLI would use the API key instead of your Google login", { code: "API_KEY_CONFLICT" });
    }
    const bin = req.target.bin ?? geminiBin(ctx.env);
    if (!bin) throw new GatewayError("gemini CLI not found", { code: "CLI_NOT_FOUND" });
    const args = ["--output-format", "json"];
    if (req.target.model) args.push("-m", req.target.model);
    if (req.mode !== "agent") args.push("--approval-mode", "default", "-e", "none");
    for (const a of req.target.extraArgs ?? []) args.push(a);
    let prompt = req.prompt;
    if (req.schema) prompt += `\n\n${schemaInstructions(req.schema)}`;
    const r = await ctx.spawn({ bin, args, stdin: prompt, cwd: req.mode === "agent" ? req.cwd : ctx.workDir });
    const j = parseGeminiJson(r.stdout);
    const failure = geminiError(r);
    if (failure) throw failure;
    if (!j) throw new GatewayError(`gemini printed output that is not JSON: ${lastLines(r.stdout, 3, 300)}`, { code: "BAD_JSON" });
    const text = String(j.response ?? "").trim();
    if (!text) throw new GatewayError("gemini returned an empty response", { code: "EMPTY_OUTPUT" });
    const models = j.stats?.models ? Object.values(j.stats.models) : [];
    const tok = models.reduce((a, m) => ({ input: a.input + Number(m?.tokens?.prompt ?? 0), output: a.output + Number(m?.tokens?.candidates ?? 0) }), { input: 0, output: 0 });
    return { text, usage: { input: tok.input || estimateTokens(prompt, "gemini"), output: tok.output || estimateTokens(text, "gemini") }, model: Object.keys(j.stats?.models ?? {})[0] ?? req.target.model };
  }
});

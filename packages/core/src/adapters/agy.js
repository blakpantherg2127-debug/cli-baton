// Antigravity CLI: `agy --print-timeout <s>s --model "<M>" --sandbox -p "<prompt>"`.
// Headless agy denies tools, so all input travels in the prompt argument and the answer is read
// from stdout. The prompt is a command-line argument, so it is capped (Windows ~32k chars).
// Exit code 3 = quota wall ("Individual quota reached … Resets in 163h20m53s").
// No native resume in print mode: sessions always rehydrate.
import { join } from "node:path";
import { defineAdapter } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { findCli } from "../process.js";
import { schemaInstructions, lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";

export const AGY_MAX_PROMPT_CHARS = process.platform === "win32" ? 30000 : 120000;
const readiness = new Map(); // bin -> true | GatewayError, checked once per process

export function agyBin(env) {
  return findCli("agy", { env, envVar: "AGY_BIN", candidates: [env.LOCALAPPDATA && join(env.LOCALAPPDATA, "agy", "bin", "agy.exe"), env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs", "Antigravity", "bin", "agy.exe")] });
}

export function resetAgyReadiness() { readiness.clear(); }

export function parseAgyModels(stdout) {
  return String(stdout ?? "").split(/\r?\n/).map((l) => l.split("\t")).filter((p) => p.length >= 2 && /^[a-z0-9][\w.-]+$/i.test(p[0].trim())).map(([id, name]) => ({ id: id.trim(), name: name.trim() }));
}

async function ensureReady(bin, ctx) {
  const state = readiness.get(bin);
  if (state === true) return;
  if (state instanceof Error) throw state;
  try {
    const m = await ctx.spawn({ bin, args: ["models"], timeoutMs: 45000 });
    const text = `${m.stdout}\n${m.stderr}`;
    if (m.code !== 0 || !/gemini/i.test(text)) throw new Error(`agy models did not list Gemini models: ${lastLines(text, 4, 300)}`);
    readiness.set(bin, true);
  } catch (e) {
    if (ctx.signal.aborted) throw e;
    const err = new GatewayError(`agy is not ready (needs sign-in?): ${e.message}`, { code: "AUTH_REQUIRED" });
    readiness.set(bin, err);
    throw err;
  }
}

export default defineAdapter({
  id: "agy",
  kind: "cli",
  capabilities() {
    return {
      contextWindow: 1000000,
      maxOutput: 32000,
      structuredOutput: "prompt",
      nativeResume: false,
      streaming: false,
      agentMode: false,
      maxPromptChars: AGY_MAX_PROMPT_CHARS,
      tokenFamily: "gemini",
      cost: { billing: "subscription" },
      quotaScope: "provider"
    };
  },
  async detect(ctx) {
    const bin = agyBin(ctx.env);
    if (!bin) return [];
    // Model ids change with the account's plan, so read them from `agy models` ("id<TAB>name").
    let models = [];
    try {
      const r = await ctx.spawn({ bin, args: ["models"], timeoutMs: 45000 });
      models = parseAgyModels(r.stdout);
    } catch { /* not signed in or offline: no targets */ }
    if (!models.length) return [{ skip: "agy is installed but `agy models` listed nothing (sign in with `agy`)" }];
    const pick = (re) => models.find((m) => re.test(m.id));
    const fast = pick(/flash|-low$|lite/i) ?? models[models.length - 1];
    const best = pick(/pro|-high$/i) ?? models[0];
    const out = [{ id: "agy-fast", model: fast.id, tier: "fast" }];
    if (best.id !== fast.id) out.push({ id: "agy-best", model: best.id, tier: "balanced" });
    readiness.set(bin, true);
    return out.map((t) => ({ ...t, adapter: "agy", provider: "google-subscription", bin }));
  },
  async invoke(req, ctx) {
    const bin = req.target.bin ?? agyBin(ctx.env);
    if (!bin) throw new GatewayError("agy CLI not found", { code: "CLI_NOT_FOUND" });
    let prompt = `${req.prompt}\n\nDo not use any tools: no files, no shell commands, no web search. Answer from your own knowledge.`;
    if (req.schema) prompt += `\n${schemaInstructions(req.schema)}`;
    if (prompt.length > AGY_MAX_PROMPT_CHARS) {
      throw new GatewayError(`prompt is ${prompt.length} chars but agy takes at most ${AGY_MAX_PROMPT_CHARS} on the command line`, { code: "PROMPT_TOO_LARGE" });
    }
    await ensureReady(bin, ctx);
    const secs = Math.max(1, Math.ceil(ctx.timeoutMs / 1000));
    const r = await ctx.spawn({ bin, args: ["--print-timeout", `${secs}s`, "--model", req.target.model, "--sandbox", "-p", prompt], cwd: ctx.workDir });
    if (r.code !== 0) {
      throw new GatewayError(`agy exited with code ${r.code}: ${lastLines(`${r.stderr}\n${r.stdout}`)}`, r.code === 3 ? { code: "QUOTA_LIMIT" } : {});
    }
    const text = r.stdout.trim();
    if (!text) throw new GatewayError("agy printed nothing", { code: "EMPTY_OUTPUT" });
    return { text, usage: { input: estimateTokens(prompt, "gemini"), output: estimateTokens(text, "gemini") }, model: req.target.model };
  }
});

// Antigravity CLI. Work on a task goes over ACP (`agy acp`) when the installed version has it (D-397): in the
// project's folder, on the model chosen, in agy's own auto mode. Prompts and checks use the command line, with the
// driver chosen by probing the installed version:
//   json  `agy -p <prompt> --output-format json [--json-schema S] [--conversation <id>]`
//         -> { conversation_id, status, response, error }: native resume + native structured output
//   text  `agy --print-timeout <s>s --model M --sandbox -p <prompt>`, answer on stdout (older versions)
// There the prompt is a command-line argument, so it is capped (Windows ~32k chars).
// Exit code 3 = quota wall ("Individual quota reached … Resets in 163h20m53s").
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineAdapter } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { findCli } from "../process.js";
import { schemaInstructions, lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { probeCli, helpHas, versionAtLeast } from "../probe.js";
import { agyUsageSnapshot, AGY_USAGE_MIN } from "../usage-read.js";
import { runAcpTurn, agentErrorFromText, acpTurnText } from "./acp.js";
import { agyHasAuto } from "../permissions.js";

export const AGY_MAX_PROMPT_CHARS = process.platform === "win32" ? 30000 : 120000;
const NO_TOOLS = "\n\nDo not use any tools: no files, no shell commands, no web search. Answer from your own knowledge.";
// A check of a change too big for the command line (D-357): agy reads it in the project folder, in its sandbox.
const READ_ONLY = "\n\nYou may read the files and run read-only commands (such as git diff) in this folder. Change nothing, and don't search the web.";
const readiness = new Map(); // bin -> true | GatewayError, checked once per process

export function agyBin(env) {
  return findCli("agy", { env, envVar: "AGY_BIN", candidates: [env.LOCALAPPDATA && join(env.LOCALAPPDATA, "agy", "bin", "agy.exe"), env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs", "Antigravity", "bin", "agy.exe")] });
}

export function resetAgyReadiness() { readiness.clear(); }

export function parseAgyModels(stdout) {
  return String(stdout ?? "").split(/\r?\n/).map((l) => l.split("\t")).filter((p) => p.length >= 2 && /^[a-z0-9][\w.-]+$/i.test(p[0].trim())).map(([id, name]) => ({ id: id.trim(), name: name.trim() }));
}

/** Parses `agy --output-format json`. Returns null when the output is not that shape. */
export function parseAgyJson(stdout) {
  const s = String(stdout ?? "").trim();
  const start = s.indexOf("{");
  if (start < 0) return null;
  try {
    const j = JSON.parse(s.slice(start));
    if (!j || typeof j !== "object" || !("status" in j || "response" in j)) return null;
    return {
      conversationId: j.conversation_id || null,
      status: String(j.status ?? ""),
      response: typeof j.response === "string" ? j.response : j.response != null ? JSON.stringify(j.response) : "",
      error: j.error ? String(j.error) : null
    };
  } catch { return null; }
}

/** Whether a target's work goes over ACP: asked for in the config, or the installed agy has it and nothing else was asked for. */
const worksOverAcp = (target) => target.driver === "acp" || (target.driver == null && target.acp === true);

/** Capability record for the installed agy. */
export async function probeAgy(bin, env) {
  const p = await probeCli(bin, { env });
  const json = helpHas(p.help, "--output-format") && /\bjson\b/.test(p.help);
  const acp = /^\s*acp\s/m.test(p.help);
  const drivers = [
    { id: "json", available: json, reason: json ? "--output-format json with conversation_id" : "this version has no JSON output" },
    { id: "acp", available: acp, reason: acp ? "agy acp (Agent Client Protocol), for work in your project" : "no ACP server in this version, so it only checks work" },
    { id: "text", available: true, reason: "plain stdout" }
  ];
  return {
    tool: "agy", version: p.version, versionText: p.versionText,
    drivers, selected: json ? "json" : "text",
    features: { nativeResume: json && helpHas(p.help, "--conversation"), structuredOutput: helpHas(p.help, "--json-schema"), streaming: false, quotaSignal: versionAtLeast(p.version, AGY_USAGE_MIN) ? "agy usage --json" : null, agentMode: acp, acp, autoMode: acp ? agyHasAuto(p.help) : false }
  };
}

/** Reads what is kept for this copy of agy ({ models, acp }), at most an hour old, or null; with `keep`, keeps it (no models: forgets it). */
function modelsCache(ctx, bin, keep) {
  if (!ctx.cacheDir) return null;
  const file = join(ctx.cacheDir, "agy-models.json");
  try {
    const st = statSync(bin), copy = `${bin}|${st.mtimeMs}|${st.size}`;
    if (keep) { if (keep.models.length) { mkdirSync(ctx.cacheDir, { recursive: true }); writeFileSync(file, JSON.stringify({ copy, at: ctx.now(), ...keep })); } else rmSync(file, { force: true }); return null; }
    const x = JSON.parse(readFileSync(file, "utf8")), age = ctx.now() - x.at;
    return x.copy === copy && age >= 0 && age < 3600000 && typeof x.acp === "boolean" && Array.isArray(x.models) && x.models.length && x.models.every((m) => typeof m?.id === "string") ? { models: x.models, acp: x.acp } : null;
  } catch { return null; }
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

// No model configured: let agy use the account's default rather than passing a bogus id.
const modelArgs = (target) => (target.model ? ["--model", target.model] : []);

async function invokeJson(req, ctx, bin, prompt, secs, where = ctx.workDir) {
  const args = ["--print-timeout", `${secs}s`, ...modelArgs(req.target), "--sandbox", "--output-format", "json"];
  if (req.schema) args.push("--json-schema", JSON.stringify(req.schema));
  if (req.native?.resumeId) args.push("--conversation", req.native.resumeId);
  args.push("-p", prompt);
  const r = await ctx.spawn({ bin, args, cwd: where });
  const j = parseAgyJson(r.stdout);
  if (!j) {
    if (r.code !== 0) throw new GatewayError(`agy exited with code ${r.code}: ${lastLines(`${r.stderr}\n${r.stdout}`)}`, r.code === 3 ? { code: "QUOTA_LIMIT" } : {});
    throw new GatewayError(`agy printed output that is not its JSON format: ${lastLines(r.stdout, 3, 200)}`, { code: "FORMAT_CHANGED" });
  }
  if (j.error || /error/i.test(j.status)) throw new GatewayError(`agy returned an error: ${j.error ?? j.status}`, r.code === 3 ? { code: "QUOTA_LIMIT" } : {});
  const text = j.response.trim();
  if (!text) throw new GatewayError("agy returned an empty response", { code: "EMPTY_OUTPUT" });
  return { text, usage: { input: estimateTokens(prompt, "gemini"), output: estimateTokens(text, "gemini") }, model: req.target.model, nativeId: j.conversationId, driver: "json" };
}

export default defineAdapter({
  id: "agy",
  kind: "cli",
  capabilities(target = {}) {
    return {
      contextWindow: 1000000,
      maxOutput: 32000,
      structuredOutput: "native",
      nativeResume: true,
      streaming: false,
      // Agent mode (work in your folder) only over ACP, where agy asks before what its mode doesn't allow
      // and cli-baton approves file edits only, and only with allowEdits.
      agentMode: worksOverAcp(target),
      // agy applies the user's own agy permission settings (seen for real: "default" mode edited
      // without asking), so agent mode is used only with allowEdits, in agy's "auto" or "accept-edits" mode.
      readOnlyAgent: false,
      maxPromptChars: target.driver === "acp" ? null : AGY_MAX_PROMPT_CHARS,
      tokenFamily: "gemini",
      cost: { billing: "subscription" },
      quotaScope: "provider"
    };
  },
  async probe(ctx, target = {}) {
    const bin = target.bin ?? agyBin(ctx.env);
    if (!bin) return { tool: "agy", installed: false, reason: "agy not found (set AGY_BIN)" };
    return { installed: true, bin, ...(await probeAgy(bin, ctx.env)) };
  },
  /**
   * Its usage, from `agy usage --json` (agy 1.5.22 or newer): no tokens, no model call (D-318). An older agy
   * isn't asked (it might take the word for a prompt); an error or another shape is an unknown reading.
   * Each group of models is a separate limit: windowsFor() picks a model's own.
   */
  async quota(ctx, target = {}) {
    const bin = target.bin ?? agyBin(ctx.env);
    if (!bin) return null;
    const p = await probeCli(bin, { env: ctx.env });
    if (!versionAtLeast(p.version, AGY_USAGE_MIN)) return null;
    const r = await ctx.spawn({ bin, args: ["usage", "--json"], timeoutMs: 20000 }).catch(() => null);
    if (!r || r.code !== 0) return null;
    const s = String(r.stdout ?? ""), at = s.indexOf("{");
    try { return at < 0 ? null : agyUsageSnapshot(JSON.parse(s.slice(at)), { now: ctx.now() }); } catch { return null; }
  },
  async detect(ctx) {
    const bin = agyBin(ctx.env);
    if (!bin) return [];
    // Model ids change with the account's plan, so read them from `agy models` ("id<TAB>name").
    // It takes seconds, so the list is kept for an hour. A turn still asks before it starts (ensureReady).
    const cached = ctx.fresh ? null : modelsCache(ctx, bin);
    let models = cached?.models ?? [], acp = cached?.acp ?? false;
    if (!cached) {
      try {
        const r = await ctx.spawn({ bin, args: ["models"], timeoutMs: 45000 });
        models = parseAgyModels(r.stdout);
      } catch { /* not signed in or offline: no targets */ }
      if (models.length) acp = (await probeAgy(bin, ctx.env)).features.acp;
      modelsCache(ctx, bin, { models, acp });
    }
    if (!models.length) return [{ skip: "agy is installed but `agy models` listed nothing (sign in with `agy`)" }];
    const pick = (re) => models.find((m) => re.test(m.id));
    const fast = pick(/flash|-low$|lite/i) ?? models[models.length - 1];
    const best = pick(/pro|-high$/i) ?? models[0];
    const out = [{ id: "agy-fast", model: fast.id, tier: "fast" }];
    if (best.id !== fast.id) out.push({ id: "agy-best", model: best.id, tier: "balanced" });
    if (!cached) readiness.set(bin, true);
    return out.map((t) => ({ ...t, adapter: "agy", provider: "google-subscription", bin, ...(acp ? { acp } : {}) }));
  },
  async invoke(req, ctx) {
    const bin = req.target.bin ?? agyBin(ctx.env);
    if (!bin) throw new GatewayError("agy CLI not found", { code: "CLI_NOT_FOUND" });
    const cap = req.target.driver ? { selected: req.target.driver, features: { structuredOutput: true } }
      : req.mode === "agent" && worksOverAcp(req.target) ? { selected: "acp", features: {} } : await probeAgy(bin, ctx.env);
    const json = cap.selected === "json";
    let prompt = req.prompt + (req.readHere ? READ_ONLY : NO_TOOLS);
    const where = req.readHere ? req.cwd : ctx.workDir;
    // With the JSON driver the schema is enforced natively; the text driver needs it in the prompt.
    if (req.schema && !(json && cap.features.structuredOutput)) prompt += `\n${schemaInstructions(req.schema)}`;
    if (cap.selected === "acp") {
      // agy's own ACP server: native sessions (session/load), plan updates, token streaming.
      const r = await runAcpTurn({ bin, args: ["acp"], env: ctx.env, cwd: req.mode === "agent" ? req.cwd : ctx.workDir, prompt: req.schema ? `${req.prompt}\n${schemaInstructions(req.schema)}` : req.prompt, resumeId: req.native?.resumeId, signal: ctx.signal, timeoutMs: ctx.timeoutMs, allowEdits: req.allowEdits === true, fullAccess: req.fullAccess === true, ...(req.mode === "agent" && req.allowEdits === true ? { modeId: req.permissions === "auto" ? ["auto", "accept-edits"] : "accept-edits" } : {}), ...(req.target.model ? { modelId: req.target.model } : {}) });
      const text = acpTurnText(r, req);
      if (!text) throw new GatewayError(`agy acp returned no message (stopReason=${r.stopReason ?? "unknown"})`, { code: "EMPTY_OUTPUT" });
      const disguised = agentErrorFromText(text);
      if (disguised) throw disguised;
      return { text, usage: r.usage ?? { input: estimateTokens(req.prompt, "gemini"), output: estimateTokens(text, "gemini") }, model: r.model ?? req.target.model, nativeId: r.sessionId, todos: r.plan, driver: "acp" };
    }
    // The command-line drivers pass the prompt as an argument; ACP sends it over stdin, uncapped.
    if (prompt.length > AGY_MAX_PROMPT_CHARS) {
      throw new GatewayError(`prompt is ${prompt.length} chars but agy takes at most ${AGY_MAX_PROMPT_CHARS} on the command line`, { code: "PROMPT_TOO_LARGE" });
    }
    await ensureReady(bin, ctx);
    const secs = Math.max(1, Math.ceil(ctx.timeoutMs / 1000));
    if (json) return invokeJson(req, ctx, bin, prompt, secs, where);
    const r = await ctx.spawn({ bin, args: ["--print-timeout", `${secs}s`, ...modelArgs(req.target), "--sandbox", "-p", prompt], cwd: where });
    if (r.code !== 0) {
      throw new GatewayError(`agy exited with code ${r.code}: ${lastLines(`${r.stderr}\n${r.stdout}`)}`, r.code === 3 ? { code: "QUOTA_LIMIT" } : {});
    }
    const text = r.stdout.trim();
    if (!text) throw new GatewayError("agy printed nothing", { code: "EMPTY_OUTPUT" });
    return { text, usage: { input: estimateTokens(prompt, "gemini"), output: estimateTokens(text, "gemini") }, model: req.target.model, driver: "text" };
  }
});

// OpenCode (experimental, D-181). Built from OpenCode 2.x's own documentation and source, not yet
// run against the real CLI. `opencode run --format json` reads the prompt from piped stdin when no
// message argument is given, and prints one JSON event per line:
//   { type, timestamp, sessionID, part | error }
// where type is text | reasoning | tool_use | step_start | step_finish | error. Text events carry
// only the new text of a part, so a message's text is the concatenation of its events.
// step_finish carries { reason, cost, tokens: { input, output, reasoning, cache: { read, write } } }.
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { findCli, npmShimTarget } from "../process.js";
import { schemaInstructions, lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { probeCli, helpHas } from "../probe.js";

export const OPENCODE_EXPERIMENTAL = "experimental: built from OpenCode's docs and source, not yet run against the real CLI";

/** What this opencode version supports, from `--version` and `run --help` (no model calls). */
export async function probeOpencode(bin, env) {
  const p = await probeCli(bin, { env, helpArgs: ["run", "--help"] });
  const json = helpHas(p.help, "--format") && /\bjson\b/.test(p.help);
  return {
    tool: "opencode", version: p.version, versionText: p.versionText, experimental: OPENCODE_EXPERIMENTAL,
    drivers: [{ id: "json", available: json, reason: json ? "headless `run --format json`" : "this version has no `run --format json`" }],
    selected: json ? "json" : null,
    auto: helpHas(p.help, "--auto"),
    archived: helpHas(p.help, "--archived"),
    features: { nativeResume: false, structuredOutput: false, streaming: json, quotaSignal: null, agentMode: true, acp: false }
  };
}

export function opencodeBin(env) {
  const found = findCli("opencode", { env, envVar: "OPENCODE_BIN" });
  if (found && /\.cmd$/i.test(found)) return npmShimTarget(found) ?? found;
  return found;
}

/** Reads the event lines of one `run --format json`: the answer, usage, cost, session id and any error. */
export function parseOpencodeEvents(stdout) {
  const texts = new Map();
  let lastText = null, sessionID = null, error = null, cost = 0, steps = 0;
  const usage = { input: 0, output: 0, cacheRead: 0 };
  for (const line of String(stdout ?? "").split("\n")) {
    const s = line.trim();
    if (!s.startsWith("{")) continue;
    let e;
    try { e = JSON.parse(s); } catch { continue; }
    if (!e || typeof e.type !== "string") continue;
    sessionID ??= e.sessionID ?? e.part?.sessionID ?? null;
    if (e.type === "text" && typeof e.part?.text === "string") {
      const id = e.part.messageID ?? "";
      texts.set(id, (texts.get(id) ?? "") + e.part.text);
      lastText = id;
    } else if (e.type === "step_finish") {
      steps++;
      const t = e.part?.tokens ?? {};
      usage.input += Number(t.input ?? 0) + Number(t.cache?.write ?? 0);
      usage.cacheRead += Number(t.cache?.read ?? 0);
      usage.output += Number(t.output ?? 0) + Number(t.reasoning ?? 0);
      cost += Number(e.part?.cost ?? 0);
    } else if (e.type === "error") {
      error = e.error?.message ?? e.error?.type ?? "unknown error";
    }
  }
  // The answer is the last assistant message that wrote text; earlier ones were steps before tool calls.
  return { text: lastText == null ? "" : texts.get(lastText).trim(), usage, cost, steps, sessionID, error };
}

export default defineAdapter({
  id: "opencode",
  kind: "cli",
  capabilities() {
    return { contextWindow: 200000, maxOutput: 32000, structuredOutput: "prompt", nativeResume: false, streaming: false, agentMode: true, tokenFamily: "generic", cost: { billing: "metered" }, quotaScope: "target" };
  },
  async probe(ctx, target = {}) {
    const bin = target.bin ?? opencodeBin(ctx.env);
    if (!bin) return { tool: "opencode", installed: false, reason: "opencode not found on PATH (see opencode.ai, or set OPENCODE_BIN)" };
    return { installed: true, bin, ...(await probeOpencode(bin, ctx.env)) };
  },
  async detect(ctx) {
    const bin = opencodeBin(ctx.env);
    if (!bin) return [];
    // OpenCode runs whichever provider and model you set up in it; cli-baton can't tell how strong that is.
    return [{ id: "opencode", model: envOf(ctx, "OPENCODE_MODEL") ?? null, tier: "balanced", adapter: "opencode", provider: "opencode", bin, tags: ["experimental", "any-provider"] }];
  },
  async invoke(req, ctx) {
    const bin = req.target.bin ?? opencodeBin(ctx.env);
    if (!bin) throw new GatewayError("opencode CLI not found", { code: "CLI_NOT_FOUND" });
    const probe = await probeOpencode(bin, ctx.env).catch(() => ({}));
    const args = ["run", "--format", "json"];
    if (req.target.model) args.push("--model", req.target.model);
    // Plain prompts run in cli-baton's empty work folder and stay out of your session list.
    if (req.mode !== "agent" && probe.archived) args.push("--archived");
    // Agent mode with full access approves what OpenCode would ask about, except what your config denies.
    if (req.mode === "agent" && req.allowEdits && req.fullAccess && probe.auto !== false) args.push("--auto");
    for (const a of req.target.extraArgs ?? []) args.push(a);
    let prompt = req.prompt;
    if (req.schema) prompt += `\n\n${schemaInstructions(req.schema)}`;
    const r = await ctx.spawn({ bin, args, stdin: prompt, cwd: req.mode === "agent" ? req.cwd : ctx.workDir });
    const j = parseOpencodeEvents(r.stdout);
    if (j.error) throw new GatewayError(`opencode: ${j.error}`);
    if (r.code !== 0) throw new GatewayError(`opencode exited with code ${r.code}: ${lastLines(`${r.stderr}\n${r.stdout}`)}`);
    if (!j.text) {
      if (!j.steps) throw new GatewayError(`opencode printed no JSON events: ${lastLines(r.stdout, 3, 300)}`, { code: "BAD_JSON" });
      throw new GatewayError("opencode returned an empty response", { code: "EMPTY_OUTPUT" });
    }
    return {
      text: j.text,
      // Cache reads count 0.1x, as for the other agents.
      usage: { input: Math.round(j.usage.input + 0.1 * j.usage.cacheRead) || estimateTokens(prompt, "generic"), output: j.usage.output || estimateTokens(j.text, "generic") },
      model: req.target.model ?? null,
      nativeId: j.sessionID
    };
  }
});

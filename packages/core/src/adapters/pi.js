// Pi coding agent (D-181), run for real on 1.11.0 (D-228). `pi --mode json` takes the prompt from piped stdin, runs it once and prints
// JSONL: a session header, then events. `message_end` carries the authoritative message; an
// assistant message has content blocks (text, thinking, toolCall), usage { input, output,
// cacheRead, cacheWrite }, and stopReason. JSON mode exits 0 even when the model call failed: the
// failure is an assistant message with stopReason "error" and an errorMessage.
// Pi never asks for permission, so plain prompts run with no tools at all.
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { findCli, npmShimTarget } from "../process.js";
import { schemaInstructions, lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { probeCli, helpHas } from "../probe.js";

export const PI_EXPERIMENTAL = "experimental: real edits, takeovers and errors checked on 1.11.0, on small tasks";

/** What this pi version supports, from `--version` and `--help` (no model calls). */
export async function probePi(bin, env) {
  const p = await probeCli(bin, { env });
  const json = helpHas(p.help, "--mode") && /\bjson\b/.test(p.help);
  return {
    tool: "pi", version: p.version, versionText: p.versionText, experimental: PI_EXPERIMENTAL,
    drivers: [{ id: "json", available: json, reason: json ? "headless `--mode json`" : "this version has no `--mode json`" }],
    selected: json ? "json" : null,
    noTools: helpHas(p.help, "--no-tools"),
    named: helpHas(p.help, "--name"),
    features: { nativeResume: false, structuredOutput: false, streaming: json, quotaSignal: null, agentMode: true, acp: false }
  };
}

export function piBin(env) {
  const found = findCli("pi", { env, envVar: "PI_BIN" });
  if (found && /\.cmd$/i.test(found)) return npmShimTarget(found) ?? found;
  return found;
}

const textOf = (content) => (Array.isArray(content) ? content : []).filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("");

/** The provider's own sentence: Pi passes on its error as JSON inside JSON. */
export function piError(text) {
  let said = String(text ?? "").trim(), code = null;
  // "429: {…}": what it was answered with, in front.
  const status = /^(\d{3}):?\s+(?=\{)/.exec(said);
  if (status) { code = Number(status[1]); said = said.slice(status[0].length); }
  for (let i = 0; i < 4 && said.startsWith("{"); i++) {
    let j;
    try { j = JSON.parse(said); } catch { break; }
    const e = j?.error ?? j;
    if (typeof e?.message !== "string") break;
    code = Number.isInteger(e.code) ? e.code : code ?? e.code;
    said = e.message.trim();
  }
  return code != null && !said.includes(String(code)) ? `${said} (${code})` : said;
}

/** Reads the JSONL of one `pi --mode json` run: the answer, usage, model, session id and any error. */
export function parsePiEvents(stdout) {
  let sessionId = null, last = null, model = null, error = null, settled = false;
  const usage = { input: 0, output: 0, cacheRead: 0 };
  // Split on LF only: Pi's docs warn that U+2028 and U+2029 are valid inside its JSON strings.
  for (const line of String(stdout ?? "").split("\n")) {
    const s = line.replace(/\r$/, "").trim();
    if (!s.startsWith("{")) continue;
    let e;
    try { e = JSON.parse(s); } catch { continue; }
    if (e?.type === "session" && e.id) sessionId ??= e.id;
    if (e?.type === "agent_settled") settled = true;
    if (e?.type !== "message_end" || e.message?.role !== "assistant") continue;
    const m = e.message;
    const u = m.usage ?? {};
    usage.input += Number(u.input ?? 0) + Number(u.cacheWrite ?? 0);
    usage.cacheRead += Number(u.cacheRead ?? 0);
    usage.output += Number(u.output ?? 0);
    model = m.model ? (m.provider ? `${m.provider}/${m.model}` : m.model) : model;
    if (m.stopReason === "error" || m.stopReason === "aborted") error = piError(m.errorMessage) || `request ${m.stopReason}`;
    else { error = null; if (textOf(m.content).trim()) last = textOf(m.content); }
  }
  return { text: (last ?? "").trim(), usage, model, sessionId, error, settled };
}

export default defineAdapter({
  id: "pi",
  kind: "cli",
  capabilities() {
    return { contextWindow: 200000, maxOutput: 32000, structuredOutput: "prompt", nativeResume: false, streaming: false, agentMode: true, tokenFamily: "generic", cost: { billing: "metered" }, quotaScope: "target" };
  },
  async probe(ctx, target = {}) {
    const bin = target.bin ?? piBin(ctx.env);
    if (!bin) return { tool: "pi", installed: false, reason: "pi not found on PATH (npm i -g @earendil-works/pi-coding-agent, or set PI_BIN)" };
    return { installed: true, bin, ...(await probePi(bin, ctx.env)) };
  },
  async detect(ctx) {
    const bin = piBin(ctx.env);
    if (!bin) return [];
    // Pi runs whichever provider and model you set up in it, often a cheap or local one.
    return [{ id: "pi", model: envOf(ctx, "PI_MODEL") ?? null, tier: "fast", adapter: "pi", provider: "pi", bin, tags: ["experimental", "any-provider"] }];
  },
  async invoke(req, ctx) {
    const bin = req.target.bin ?? piBin(ctx.env);
    if (!bin) throw new GatewayError("pi CLI not found", { code: "CLI_NOT_FOUND" });
    const probe = await probePi(bin, ctx.env).catch(() => ({}));
    const args = ["--mode", "json"];
    if (req.target.model) args.push("--model", req.target.model);
    // Pi asks no permission before running tools, so a plain prompt gets none, and agent mode
    // without edits gets only the reading tools.
    if (req.mode !== "agent") args.push(...(probe.noTools === false ? ["--tools", "read"] : ["--no-tools"]), "--no-session");
    else if (!req.allowEdits) args.push("--tools", "read,grep,find,ls");
    // So its turns are told from your own sessions, in Pi's list too (D-414).
    if (req.mode === "agent" && probe.named) args.push("--name", "cli-baton");
    for (const a of req.target.extraArgs ?? []) args.push(a);
    let prompt = req.prompt;
    if (req.schema) prompt += `\n\n${schemaInstructions(req.schema)}`;
    const r = await ctx.spawn({ bin, args, stdin: prompt, cwd: req.mode === "agent" ? req.cwd : ctx.workDir });
    const j = parsePiEvents(r.stdout);
    if (j.error) throw new GatewayError(`pi: ${j.error}`);
    if (r.code !== 0) throw new GatewayError(`pi exited with code ${r.code}: ${lastLines(`${r.stderr}\n${r.stdout}`)}`);
    if (!j.text) {
      if (!j.sessionId && !j.settled) throw new GatewayError(`pi printed no JSON events: ${lastLines(r.stdout, 3, 300)}`, { code: "BAD_JSON" });
      throw new GatewayError("pi returned an empty response", { code: "EMPTY_OUTPUT" });
    }
    return {
      text: j.text,
      // Cache reads count 0.1x, as for the other agents.
      usage: { input: Math.round(j.usage.input + 0.1 * j.usage.cacheRead) || estimateTokens(prompt, "generic"), output: j.usage.output || estimateTokens(j.text, "generic") },
      model: j.model ?? req.target.model ?? null,
      nativeId: j.sessionId
    };
  }
});

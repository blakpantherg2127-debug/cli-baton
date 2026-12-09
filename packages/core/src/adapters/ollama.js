// Ollama (local): POST {host}/api/chat. Native structured output via `format: <schema>`.
// Streaming is NDJSON. Free and local, so no budget or quota scope applies.
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { toChatMessages } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { requestJson, openStream, readNdjson } from "./http.js";

const hostOf = (req, ctx) => String(req.target.baseUrl ?? envOf(ctx, "OLLAMA_HOST") ?? "http://127.0.0.1:11434").replace(/\/+$/, "").replace(/^(?!https?:\/\/)/, "http://");

function body(req, stream) {
  const b = { model: req.target.model, messages: toChatMessages(req), stream, options: {} };
  if (req.schema) b.format = req.schema;
  if (req.temperature != null) b.options.temperature = req.temperature;
  if (req.maxTokens) b.options.num_predict = req.maxTokens;
  if (req.target.numCtx) b.options.num_ctx = req.target.numCtx;
  return b;
}
const usageOf = (j, req, text) => ({ input: Number(j?.prompt_eval_count ?? 0) || estimateTokens(req.prompt), output: Number(j?.eval_count ?? 0) || estimateTokens(text) });

export default defineAdapter({
  id: "ollama",
  kind: "http",
  capabilities(target) {
    return { contextWindow: target.numCtx ?? 32768, maxOutput: 8192, structuredOutput: "native", nativeResume: false, streaming: true, tokenFamily: "generic", cost: { billing: "free" }, quotaScope: "target", usageIsPromptOnly: true };
  },
  async detect(ctx) {
    const host = hostOf({ target: {} }, ctx);
    try {
      const { json } = await requestJson({ ...ctx, fetch: (u, o) => ctx.fetch(u, { ...o, signal: AbortSignal.timeout(800) }) }, `${host}/api/tags`, { method: "GET", label: "ollama" });
      const models = (json?.models ?? []).map((m) => m.name).filter(Boolean);
      return models.slice(0, 3).map((model, i) => ({ id: `ollama-${model.replace(/[^a-z0-9]+/gi, "-").replace(/-+$/, "").toLowerCase()}`, adapter: "ollama", provider: "ollama", model, baseUrl: host, tier: i === 0 ? "local" : "local-alt" }));
    } catch { return []; }
  },
  async invoke(req, ctx) {
    const { json } = await requestJson(ctx, `${hostOf(req, ctx)}/api/chat`, { body: body(req, false), label: "ollama" });
    const text = String(json?.message?.content ?? "").trim();
    if (!text) throw new GatewayError("ollama returned no content", { code: "EMPTY_OUTPUT" });
    return { text, usage: usageOf(json, req, text), model: json?.model ?? req.target.model };
  },
  async *stream(req, ctx) {
    const res = await openStream(ctx, `${hostOf(req, ctx)}/api/chat`, { body: body(req, true), label: "ollama" });
    let text = "", last = null;
    for await (const ev of readNdjson(res)) {
      if (ev.error) throw new GatewayError(ctx.redact(`ollama stream error: ${ev.error}`));
      const delta = ev.message?.content;
      if (delta) { text += delta; yield { type: "text", delta }; }
      if (ev.done) last = ev;
    }
    if (!text.trim()) throw new GatewayError("ollama streamed no content", { code: "EMPTY_OUTPUT" });
    yield { type: "result", result: { text, usage: usageOf(last, req, text), model: last?.model ?? req.target.model } };
  }
});

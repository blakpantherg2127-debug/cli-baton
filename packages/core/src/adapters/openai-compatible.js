// Any OpenAI-compatible /chat/completions endpoint: OpenAI, OpenRouter, LM Studio, vLLM, …
// Target fields: baseUrl, apiKeyEnv (name of the env var holding the key), model,
// jsonSchema: true when the endpoint supports response_format json_schema.
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { toChatMessages, schemaInstructions } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { requestJson, openStream, readSse, rateLimitSignal } from "./http.js";

export function buildChatBody(req, { jsonSchema = false, stream = false } = {}) {
  const messages = toChatMessages(req);
  const body = { model: req.target.model, messages };
  if (req.maxTokens) body.max_tokens = req.maxTokens;
  if (req.temperature != null) body.temperature = req.temperature;
  if (req.schema) {
    if (jsonSchema) body.response_format = { type: "json_schema", json_schema: { name: "output", schema: req.schema, strict: false } };
    else {
      body.response_format = { type: "json_object" };
      let last = [...messages].reverse().find((m) => m.role === "user");
      if (!last) { last = { role: "user", content: "" }; messages.push(last); }
      last.content += `\n\n${schemaInstructions(req.schema)}\nReply in json.`;
    }
  }
  if (stream) { body.stream = true; body.stream_options = { include_usage: true }; }
  return body;
}

export function chatHeaders(req, ctx, defaultKeyEnv) {
  const keyEnv = req.target.apiKeyEnv ?? defaultKeyEnv;
  const key = keyEnv ? envOf(ctx, keyEnv) : undefined;
  if (keyEnv && !key && !req.target.noAuth) throw new GatewayError(`${keyEnv} is not set`, { code: "AUTH_REQUIRED", hint: `Set ${keyEnv} in the environment, or pass env to createGateway().` });
  return key ? { authorization: `Bearer ${key}` } : {};
}

export function makeOpenAICompatible({ id = "openai-compatible", defaultBaseUrl, defaultKeyEnv, provider = "openai", capabilities: caps = {}, detect, label = id, jsonSchema: defaultJsonSchema = false }) {
  const base = (req) => String(req.target.baseUrl ?? defaultBaseUrl ?? "").replace(/\/+$/, "");
  const usageOf = (u, req, text) => ({
    input: Number(u?.prompt_tokens ?? 0) || estimateTokens(JSON.stringify(req.messages) + req.system, "openai"),
    output: Number(u?.completion_tokens ?? 0) || estimateTokens(text, "openai")
  });
  return defineAdapter({
    id,
    kind: "http",
    capabilities(target) {
      return { contextWindow: 128000, maxOutput: 16384, structuredOutput: (target.jsonSchema ?? defaultJsonSchema) ? "native" : "prompt", nativeResume: false, streaming: true, tokenFamily: "openai", cost: { billing: "metered" }, quotaScope: "target", usageIsPromptOnly: true, ...caps };
    },
    detect,
    async invoke(req, ctx) {
      const url = base(req);
      if (!url) throw new GatewayError(`${label}: target ${req.target.id} has no baseUrl`, { code: "CONFIG_INVALID" });
      const { res, json } = await requestJson(ctx, `${url}/chat/completions`, { headers: chatHeaders(req, ctx, defaultKeyEnv), body: buildChatBody(req, { jsonSchema: req.target.jsonSchema ?? defaultJsonSchema }), label });
      const choice = json?.choices?.[0];
      const text = String(choice?.message?.content ?? "").trim();
      if (!text) throw new GatewayError(`${label} returned empty content (finish_reason=${choice?.finish_reason ?? "unknown"})`, { code: "EMPTY_OUTPUT" });
      return { text, usage: usageOf(json?.usage, req, text), model: json?.model ?? req.target.model, quota: rateLimitSignal(res.headers) };
    },
    async *stream(req, ctx) {
      const url = base(req);
      const res = await openStream(ctx, `${url}/chat/completions`, { headers: chatHeaders(req, ctx, defaultKeyEnv), body: buildChatBody(req, { jsonSchema: req.target.jsonSchema ?? defaultJsonSchema, stream: true }), label });
      let text = "", usage = null, model = req.target.model;
      for await (const ev of readSse(res)) {
        const delta = ev.choices?.[0]?.delta?.content;
        if (delta) { text += delta; yield { type: "text", delta }; }
        if (ev.usage) usage = ev.usage;
        if (ev.model) model = ev.model;
        if (ev.error) throw new GatewayError(ctx.redact(`${label} stream error: ${ev.error.message ?? JSON.stringify(ev.error)}`));
      }
      if (!text.trim()) throw new GatewayError(`${label} streamed no content`, { code: "EMPTY_OUTPUT" });
      yield { type: "result", result: { text, usage: usageOf(usage, req, text), model, quota: rateLimitSignal(res.headers) } };
    }
  });
}

export default makeOpenAICompatible({
  id: "openai-compatible",
  defaultBaseUrl: undefined,
  defaultKeyEnv: undefined,
  async detect(ctx) {
    const key = envOf(ctx, "OPENAI_API_KEY");
    if (!key) return [];
    const baseUrl = envOf(ctx, "OPENAI_BASE_URL") ?? "https://api.openai.com/v1";
    const model = envOf(ctx, "OPENAI_MODEL");
    if (!model) return [{ skip: "OPENAI_API_KEY is set but OPENAI_MODEL is not; set it to enable this target" }];
    return [{ id: "openai", adapter: "openai-compatible", provider: "openai", baseUrl, apiKeyEnv: "OPENAI_API_KEY", model, jsonSchema: /api\.openai\.com/.test(baseUrl), tier: "balanced" }];
  }
});

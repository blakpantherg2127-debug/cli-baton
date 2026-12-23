// Gemini API (v1beta generateContent / streamGenerateContent) with native responseSchema.
// One key per target (GEMINI_API_KEY by default, or target.apiKeyEnv). There is deliberately no
// rotation across keys after a 429: a wall cools the target until the parsed RetryInfo delay.
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { contentText } from "../prompt.js";
import { toGeminiSchema } from "../schema.js";
import { estimateTokens } from "../tokens.js";
import { requestJson, openStream, readSse } from "./http.js";
import { dailyQuotaReset } from "./gemini-cli.js";

export function buildGeminiBody(req) {
  const contents = req.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: contentText(m.content) }] }));
  // Gemini wants alternating roles: merge consecutive turns of the same role.
  const merged = [];
  for (const c of contents) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === c.role) prev.parts[0].text += `\n\n${c.parts[0].text}`;
    else merged.push(c);
  }
  const generationConfig = {};
  if (req.temperature != null) generationConfig.temperature = req.temperature;
  if (req.maxTokens) generationConfig.maxOutputTokens = req.maxTokens;
  if (req.schema) { generationConfig.responseMimeType = "application/json"; generationConfig.responseSchema = toGeminiSchema(req.schema); }
  if (req.target.thinkingLevel) generationConfig.thinkingConfig = { thinkingLevel: req.target.thinkingLevel };
  const body = { contents: merged, generationConfig };
  if (req.system?.trim()) body.systemInstruction = { parts: [{ text: req.system }] };
  return body;
}

const textOf = (body) => (body?.candidates?.[0]?.content?.parts ?? []).map((p) => (typeof p?.text === "string" && !p.thought ? p.text : "")).join("");
const usageOf = (u, req, text) => ({
  input: Number(u?.promptTokenCount ?? 0) || estimateTokens(req.prompt, "gemini"),
  output: Number(u?.candidatesTokenCount ?? 0) + Number(u?.thoughtsTokenCount ?? 0) || estimateTokens(text, "gemini")
});

function endpoint(req, ctx, method) {
  const keyEnv = req.target.apiKeyEnv ?? "GEMINI_API_KEY";
  const key = envOf(ctx, keyEnv);
  if (!key) throw new GatewayError(`${keyEnv} is not set`, { code: "AUTH_REQUIRED", hint: `Set ${keyEnv} to a Gemini API key from Google AI Studio.` });
  const base = String(req.target.baseUrl ?? envOf(ctx, "GEMINI_API_BASE_URL") ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  return { url: `${base}/models/${encodeURIComponent(req.target.model)}:${method}`, headers: { "x-goog-api-key": key } };
}

export default defineAdapter({
  id: "gemini-api",
  kind: "http",
  // A per-day quota frees up at midnight Pacific, whatever short retry delay comes with it (D-220).
  parseReset: dailyQuotaReset,
  capabilities() {
    return { contextWindow: 1000000, maxOutput: 65536, structuredOutput: "native", nativeResume: false, streaming: true, tokenFamily: "gemini", cost: { billing: "metered" }, quotaScope: "target", usageIsPromptOnly: true };
  },
  async detect(ctx) {
    if (!envOf(ctx, "GEMINI_API_KEY")) return [];
    return [
      { id: "gemini-pro", model: envOf(ctx, "GEMINI_PRO_MODEL") ?? "gemini-pro-latest", tier: "best" },
      { id: "gemini-flash", model: envOf(ctx, "GEMINI_FLASH_MODEL") ?? "gemini-flash-latest", tier: "fast" }
    ].map((t) => ({ ...t, adapter: "gemini-api", provider: "google-api", tags: ["long-context"] }));
  },
  async invoke(req, ctx) {
    const { url, headers } = endpoint(req, ctx, "generateContent");
    const { json } = await requestJson(ctx, url, { headers, body: buildGeminiBody(req), label: "gemini-api" });
    const text = textOf(json).trim();
    if (!text) throw new GatewayError(`gemini-api returned no text (finishReason=${json?.candidates?.[0]?.finishReason ?? "unknown"})`, { code: "EMPTY_OUTPUT" });
    return { text, usage: usageOf(json?.usageMetadata, req, text), model: json?.modelVersion ?? req.target.model };
  },
  async *stream(req, ctx) {
    const { url, headers } = endpoint(req, ctx, "streamGenerateContent");
    const res = await openStream(ctx, `${url}?alt=sse`, { headers, body: buildGeminiBody(req), label: "gemini-api" });
    let text = "", usage = null, model = req.target.model;
    for await (const ev of readSse(res)) {
      const delta = textOf(ev);
      if (delta) { text += delta; yield { type: "text", delta }; }
      if (ev.usageMetadata) usage = ev.usageMetadata;
      if (ev.modelVersion) model = ev.modelVersion;
    }
    if (!text.trim()) throw new GatewayError("gemini-api streamed no text", { code: "EMPTY_OUTPUT" });
    yield { type: "result", result: { text, usage: usageOf(usage, req, text), model } };
  }
});

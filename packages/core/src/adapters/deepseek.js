// DeepSeek: OpenAI-compatible; json_object mode needs the word "json" and an example in the
// prompt (buildChatBody adds both). HTTP 402 = insufficient balance.
import { envOf } from "../adapter.js";
import { makeOpenAICompatible } from "./openai-compatible.js";

export default makeOpenAICompatible({
  id: "deepseek",
  label: "deepseek",
  defaultBaseUrl: "https://api.deepseek.com",
  defaultKeyEnv: "DEEPSEEK_API_KEY",
  capabilities: { contextWindow: 128000, maxOutput: 8192, tokenFamily: "openai" },
  async detect(ctx) {
    if (!envOf(ctx, "DEEPSEEK_API_KEY")) return [];
    const baseUrl = envOf(ctx, "DEEPSEEK_BASE_URL");
    return [
      { id: "deepseek-chat", model: "deepseek-chat", tier: "cheap" },
      { id: "deepseek-reasoner", model: "deepseek-reasoner", tier: "balanced" }
    ].map((t) => ({ ...t, adapter: "deepseek", provider: "deepseek", ...(baseUrl ? { baseUrl } : {}) }));
  }
});

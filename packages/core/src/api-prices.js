// What the work would cost at API list prices (D-173). Subscriptions (Claude Pro/Max, ChatGPT
// Plus/Pro) are priced far below what the same tokens cost on the API, and show no price at all.
// Claude Code reports that figure itself (total_cost_usd, computed at Anthropic's list prices,
// even on a subscription). Codex reports only tokens, so they're priced here from OpenAI's
// published rates. A model not in this table has no API price: shown as unknown, never guessed.

/** USD per 1M tokens, standard tier, short context. */
const SOURCE = "https://developers.openai.com/api/docs/pricing";
export const OPENAI_PRICES = {
  // Every model a ChatGPT plan offered Codex on 2026-12-20 (model/list), from the Standard table at
  // https://developers.openai.com/api/docs/pricing, checked that day. Above 272,000 input tokens in one request, long-context rates apply.
  "gpt-6.1-terra": { input: 1, cachedInput: 0.05, output: 5, longContextOver: 272000, source: SOURCE, checked: "2026-12-20" },
  "gpt-6.1-sol": { input: 2, cachedInput: 0.1, output: 10, longContextOver: 272000, source: SOURCE, checked: "2026-12-20" },
  "gpt-6-astra": { input: 10, cachedInput: 1, output: 50, longContextOver: 272000, source: SOURCE, checked: "2026-12-20" },
  "gpt-6-sol": { input: 2, cachedInput: 0.2, output: 10, longContextOver: 272000, source: SOURCE, checked: "2026-12-20" },
  "gpt-6-luna": { input: 0.1, cachedInput: 0.01, output: 0.5, longContextOver: 272000, source: SOURCE, checked: "2026-12-20" },
  "gpt-5.6-luna": { input: 0.2, cachedInput: 0.02, output: 1.2, longContextOver: 272000, source: SOURCE, checked: "2026-12-20" }
};

/**
 * A Codex turn's API price from its raw usage ({ input_tokens, cached_input_tokens,
 * output_tokens }; cached tokens are part of input_tokens), or null for an unknown model. A turn
 * makes many requests and the long-context rate applies per request, so it isn't applied: the
 * figure is a floor for very long turns.
 */
export function openaiApiUsd(model, u) {
  const p = OPENAI_PRICES[String(model ?? "").toLowerCase()];
  if (!p || !u) return null;
  const input = Number(u.input_tokens ?? 0), cached = Math.min(input, Number(u.cached_input_tokens ?? 0)), output = Number(u.output_tokens ?? 0);
  return ((input - cached) * p.input + cached * p.cachedInput + output * p.output) / 1e6;
}

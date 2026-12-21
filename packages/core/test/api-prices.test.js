import { test } from "node:test";
import assert from "node:assert/strict";
import { openaiApiUsd, OPENAI_PRICES } from "../src/api-prices.js";
import { parseClaudeStream, resultFrom } from "../src/adapters/claude.js";
import { spentNote } from "../src/relay.js";

test("API prices: a Codex turn is priced from OpenAI's published rates; an unknown model isn't guessed (D-173)", () => {
  // 1M input of which 600k cached, 50k output, on gpt-6.1-sol: 400k × $2 + 600k × $0.10 + 50k × $10.
  const usd = openaiApiUsd("gpt-6.1-sol", { input_tokens: 1_000_000, cached_input_tokens: 600_000, output_tokens: 50_000 });
  assert.equal(usd.toFixed(4), (0.8 + 0.06 + 0.5).toFixed(4));
  assert.equal(openaiApiUsd("GPT-6.1-SOL", { input_tokens: 1000, output_tokens: 0 }).toFixed(4), "0.0020");
  assert.equal(openaiApiUsd("gpt-6.1-terra", { input_tokens: 1_000_000, output_tokens: 0 }), 1);
  assert.equal(openaiApiUsd("gpt-9-unknown", { input_tokens: 1000, output_tokens: 10 }), null);
  assert.equal(openaiApiUsd("gpt-6.1-sol", null), null);
  for (const p of Object.values(OPENAI_PRICES)) assert.match(p.source, /^https:\/\/developers\.openai\.com\//, "every price names its source");
});

test("API prices: Claude Code's own total_cost_usd is kept, on a subscription too (D-173)", () => {
  const stream = [
    { type: "system", subtype: "init", session_id: "s1", model: "claude-sonnet" },
    { type: "assistant", message: { content: [{ type: "text", text: "done" }] } },
    { type: "result", subtype: "success", is_error: false, result: "done", session_id: "s1", total_cost_usd: 0.2358, usage: { input_tokens: 10, cache_read_input_tokens: 20000, output_tokens: 800 } }
  ].map((e) => JSON.stringify(e)).join("\n");
  const parsed = parseClaudeStream(stream);
  assert.equal(parsed.apiUsd, 0.2358);
  const r = resultFrom(parsed, { prompt: "x", target: { model: "sonnet" } });
  assert.equal(r.apiUsd, 0.2358);
});

test("API prices: the relay summary says what the work would cost on the API, and what had no price (D-173)", () => {
  assert.match(spentNote({ spent: { input: 300000, output: 14693, usd: 0, apiUsd: 3.456 } }), /At API prices that would be about \$3\.46\.$/);
  assert.match(spentNote({ spent: { input: 1, output: 1, usd: 0, apiUsd: 1, apiUnknown: 2 } }), /about \$1\.00 \(2 runs with no known API price\)/);
});

test("API prices: the dashboard total says which relays it leaves out (found for real, D-173)", async () => {
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { writeRelay } = await import("../src/relay.js");
  const { dashboardReport } = await import("../src/dashboard.js");
  const dir = mkdtempSync(join(tmpdir(), "api-dash-"));
  mkdirSync(join(dir, ".clibaton"), { recursive: true });
  const view = { stateDir: join(dir, ".clibaton") };
  writeRelay(view, { version: 1, id: "old", worktree: join(dir, "w-old"), goal: "Old.", status: "done", startedAt: 1, endedAt: 2, turns: [], spent: { input: 790000, output: 4282, usd: 0 } });
  writeRelay(view, { version: 1, id: "new", worktree: join(dir, "w-new"), goal: "New.", status: "done", startedAt: 3, endedAt: 4, turns: [], spent: { input: 20000, output: 3227, usd: 0, apiUsd: 0.07 } });
  const gw = { env: {}, status: () => ({ targets: [] }) };
  const d = await dashboardReport(gw, { projects: [{ name: "p", path: dir, stateDir: view.stateDir }], quota: false });
  assert.equal(d.spending.apiUsd.toFixed(2), "0.07");
  assert.deepEqual(d.spending.unpriced, { relays: 1, tokens: 794282 });
});

test("API prices: each agent's figure says how many of its turns had no price (D-173)", async () => {
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { writeRelay } = await import("../src/relay.js");
  const { dashboardReport } = await import("../src/dashboard.js");
  const dir = mkdtempSync(join(tmpdir(), "api-agent-"));
  mkdirSync(join(dir, ".clibaton"), { recursive: true });
  const view = { stateDir: join(dir, ".clibaton") };
  writeRelay(view, { version: 1, id: "a", worktree: join(dir, "wa"), goal: "A.", status: "done", startedAt: 1, endedAt: 2, turns: [{ n: 1, target: "codex", usage: { input: 10, output: 1, usd: 0 } }, { n: 2, target: "codex", usage: { input: 10, output: 1, usd: 0, apiUsd: 0.05 } }] });
  const d = await dashboardReport({ env: {}, status: () => ({ targets: [] }) }, { projects: [{ name: "p", path: dir, stateDir: view.stateDir }], quota: false, sessions: false });
  assert.equal(d.spending.byAgent.codex.apiUsd, 0.05);
  assert.equal(d.spending.byAgent.codex.unpriced, 1);
});

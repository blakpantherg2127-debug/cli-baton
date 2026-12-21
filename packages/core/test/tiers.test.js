import { test } from "node:test";
import assert from "node:assert/strict";
import { byTier, tierRank } from "../src/tiers.js";
import { checkers } from "../src/certify.js";
import { continuationTargets } from "../src/continue.js";

// Just enough of a gateway: three Claude models, Codex, and one Google agent, all ready.
function gateway(env = {}) {
  const targets = {
    "claude-opus": { adapter: "claude", provider: "anthropic-subscription", tier: "best" },
    "claude-sonnet": { adapter: "claude", provider: "anthropic-subscription", tier: "balanced" },
    "claude-haiku": { adapter: "claude", provider: "anthropic-subscription", tier: "fast" },
    codex: { adapter: "codex", provider: "openai-subscription" },
    "agy-best": { adapter: "agy", provider: "google-subscription", tier: "best" }
  };
  return {
    env, config: { targets },
    status: () => ({ targets: Object.keys(targets).map((target) => ({ target, state: "ready", capabilities: { agentMode: true } })) })
  };
}

test("tiers: the balanced model goes before the biggest, the fast one last; CLI_BATON_PREFER=best restores the biggest first (D-171)", () => {
  const gw = gateway();
  assert.deepEqual(byTier(gw, ["claude-opus", "claude-sonnet", "claude-haiku"]), ["claude-sonnet", "claude-opus", "claude-haiku"]);
  assert.equal(tierRank(gw, "codex"), 1, "an agent with one model sits with the best");
  assert.deepEqual(byTier(gateway({ CLI_BATON_PREFER: "best" }), ["claude-sonnet", "claude-haiku", "claude-opus"]), ["claude-opus", "claude-sonnet", "claude-haiku"]);
});

test("tiers: a relay's next agent is Codex or Claude Sonnet, never Opus first (D-171)", () => {
  const order = continuationTargets(gateway(), null);
  assert.ok(order.indexOf("claude-sonnet") < order.indexOf("claude-opus"), order.join());
  assert.equal(continuationTargets(gateway(), "codex")[0], "claude-sonnet");
});

test("checkers: Sonnet checks before Opus, and a checker that failed to answer goes last for the rest of the relay (D-171)", () => {
  const gw = gateway();
  // Codex did the work: Claude checks it, its balanced model first.
  const st = { turns: [{ target: "codex" }] };
  const first = checkers(gw, st, { review: false }).ready;
  assert.ok(first.indexOf("claude-sonnet") < first.indexOf("claude-opus"), first.join());
  // Found for real: five agents that couldn't answer were tried, one by one, before one that could.
  st.checkerFailed = { "agy-best": "PROMPT_TOO_LARGE", "claude-sonnet": "TIMEOUT" };
  const next = checkers(gw, st, { review: false }).ready;
  assert.equal(next[0], "claude-opus");
  assert.ok(next.indexOf("agy-best") > next.indexOf("claude-haiku") && next.indexOf("claude-sonnet") > next.indexOf("claude-haiku"), next.join());
});

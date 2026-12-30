import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { byTier, tierRank, preferredTier, tierOfModel } from "../src/tiers.js";
import { checkers } from "../src/certify.js";
import { continuationTargets } from "../src/continue.js";
import { writeModelOrder, readModelOrder, applyModelOrder, hasModelOrder } from "../src/model-order.js";

/** A Claude Code config folder with `model` set (or none). */
function claudeDir(model) {
  const d = mkdtempSync(join(tmpdir(), "tiers-claude-"));
  if (model) writeFileSync(join(d, "settings.json"), JSON.stringify({ model }));
  return d;
}

// Just enough of a gateway: three Claude models, Codex, and one Google agent, all ready.
function gateway(env = {}, sharedDir = null) {
  const targets = {
    "claude-opus": { adapter: "claude", provider: "anthropic-subscription", tier: "best" },
    "claude-sonnet": { adapter: "claude", provider: "anthropic-subscription", tier: "balanced" },
    "claude-haiku": { adapter: "claude", provider: "anthropic-subscription", tier: "fast" },
    codex: { adapter: "codex", provider: "openai-subscription" },
    "agy-best": { adapter: "agy", provider: "google-subscription", tier: "best" }
  };
  return {
    env: { CLAUDE_CONFIG_DIR: claudeDir(null), ...env }, sharedDir, config: { targets },
    status: () => ({ targets: Object.keys(targets).map((target) => ({ target, state: "ready", capabilities: { agentMode: true } })) })
  };
}

test("tiers: for work, the model the user set in Claude Code goes first; with none set, the best (D-182)", () => {
  assert.equal(tierOfModel("claude-sonnet-5"), "balanced");
  assert.equal(tierOfModel("opus"), "best");
  // Nothing set: the best first, as before D-171.
  assert.deepEqual(byTier(gateway(), ["claude-sonnet", "claude-haiku", "claude-opus"]), ["claude-opus", "claude-sonnet", "claude-haiku"]);
  // Set in Claude Code's settings.json (found for real: "claude-sonnet-5").
  const sonnet = gateway({ CLAUDE_CONFIG_DIR: claudeDir("claude-sonnet-5") });
  assert.deepEqual(byTier(sonnet, ["claude-opus", "claude-sonnet", "claude-haiku"]), ["claude-sonnet", "claude-opus", "claude-haiku"]);
  assert.match(preferredTier(sonnet.env, { adapter: "claude" }).why, /your Claude Code is set to claude-sonnet-5/);
  // ANTHROPIC_MODEL wins over the file; CLI_BATON_PREFER over both.
  assert.equal(preferredTier({ ANTHROPIC_MODEL: "haiku", CLAUDE_CONFIG_DIR: claudeDir("opus") }, { adapter: "claude" }).tier, "fast");
  assert.equal(preferredTier({ CLI_BATON_PREFER: "best", ANTHROPIC_MODEL: "haiku" }, { adapter: "claude" }).tier, "best");
  assert.equal(tierRank(gateway(), "codex"), 1, "an agent with one model sits with the best");
});

test("tiers: checks go to the balanced model first whatever the work uses; CLI_BATON_PREFER=best changes that (D-182)", () => {
  const gw = gateway({ CLAUDE_CONFIG_DIR: claudeDir("opus") });
  const st = { turns: [{ target: "codex" }] };
  const c = checkers(gw, st, { review: false }).ready;
  assert.ok(c.indexOf("claude-sonnet") < c.indexOf("claude-opus"), c.join());
  const best = checkers(gateway({ CLI_BATON_PREFER: "best" }), st, { review: false }).ready;
  assert.ok(best.indexOf("claude-opus") < best.indexOf("claude-sonnet"), best.join());
});

test("checkers: a checker that failed to answer goes last for the rest of the relay (D-171)", () => {
  const gw = gateway();
  const st = { turns: [{ target: "codex" }], checkerFailed: { "agy-best": "PROMPT_TOO_LARGE", "claude-sonnet": "TIMEOUT" } };
  const next = checkers(gw, st, { review: false }).ready;
  assert.equal(next[0], "claude-opus");
  assert.ok(next.indexOf("agy-best") > next.indexOf("claude-haiku") && next.indexOf("claude-sonnet") > next.indexOf("claude-haiku"), next.join());
});

test("models: the user's own order and skips come first, for work, and a skipped model never checks (D-182)", () => {
  const shared = mkdtempSync(join(tmpdir(), "tiers-shared-"));
  const gw = gateway({}, shared);
  assert.equal(readModelOrder(gw), null);
  assert.equal(hasModelOrder(gw), false);
  writeModelOrder(gw, { order: ["claude-haiku", "codex"], skip: ["agy-best"] });
  assert.equal(hasModelOrder(gw), true);
  const order = continuationTargets(gw, null);
  assert.deepEqual(order.slice(0, 2), ["claude-haiku", "codex"]);
  assert.ok(!order.includes("agy-best"));
  assert.ok(!checkers(gw, { turns: [{ target: "codex" }] }, { review: false }).ready.includes("agy-best"));
  // The rest keep their own order after the listed ones.
  assert.deepEqual(applyModelOrder(gw, ["a", "codex", "b", "claude-haiku"]), ["claude-haiku", "codex", "a", "b"]);
  writeModelOrder(gw, {});
  assert.equal(readModelOrder(gw), null, "--reset removes it");
});

test("models: an experimental agent (OpenCode, Pi) is used when the user puts it in their own order, never otherwise (D-181, D-182)", () => {
  const shared = mkdtempSync(join(tmpdir(), "tiers-exp-"));
  const gw = gateway({}, shared);
  gw.config.targets.opencode = { adapter: "opencode", provider: "opencode", tags: ["experimental"] };
  const st = gw.status;
  gw.status = () => ({ targets: [...st().targets, { target: "opencode", state: "ready", capabilities: { agentMode: true } }] });
  assert.ok(!continuationTargets(gw, null).includes("opencode"), "not by default");
  writeModelOrder(gw, { order: ["opencode", "codex"] });
  assert.equal(continuationTargets(gw, null)[0], "opencode", "named in the user's order");
});

test("checkers: with agents named (--on claude,agy), the check stays with them: never another vendor's agent (D-356)", async () => {
  const { nobodyChecked } = await import("../src/certify.js");
  const gw = gateway();
  // Found for real: Antigravity couldn't check, and the check went to an agent that wasn't named.
  const st = { on: ["claude", "agy"], turns: [{ target: "claude-opus" }], checkerFailed: { "agy-best": "PROMPT_TOO_LARGE" } };
  const c = checkers(gw, st, { review: false }).ready;
  assert.ok(!c.includes("codex"), c.join());
  assert.equal(c[0], "agy-best", "another of the named vendors first");
  assert.ok(c.includes("claude-sonnet"), "then a fresh session of the named agent that did the work");
  assert.ok(!checkers(gw, st, { review: true }).ready.includes("codex"), "a review stays with them too");
  assert.ok(checkers(gw, { turns: [{ target: "claude-opus" }] }, { review: false }).ready.includes("codex"), "with none named, any agent checks");
  assert.equal(nobodyChecked(st), "no agent among the ones you named (claude, agy) could check the work against what was asked");
  assert.equal(nobodyChecked({}), "no agent could check the work against what was asked");
});

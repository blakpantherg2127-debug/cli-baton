// Which model of an agent goes first (D-171, D-182).
//
// For work, the model the user already chose in that CLI goes first: Claude Code's `model` setting
// (or ANTHROPIC_MODEL), as Codex's config.toml already decides Codex's model (D-167). With none
// set, the best model goes first. CLI_BATON_PREFER=best|balanced|fast overrides both. The user's
// own order (`cli-baton models --order`, model-order.js) and an explicit --on list come before any
// of this.
//
// For checks, the balanced model goes first whatever the work uses: checking is about 42% of a
// relay's tokens (the real baseline of 2026-12-20), and a second opinion doesn't need the biggest
// model. CLI_BATON_PREFER=best puts the best model first for checks too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const TIERS = ["best", "balanced", "fast"];
const first = (tier) => [tier, ...TIERS.filter((t) => t !== tier)];

/** The tier of a Claude model name: opus → best, sonnet → balanced, haiku → fast; null otherwise. */
export function tierOfModel(name) {
  const n = String(name ?? "").toLowerCase();
  return /opus/.test(n) ? "best" : /sonnet/.test(n) ? "balanced" : /haiku/.test(n) ? "fast" : null;
}

/** The model the user set for Claude Code (ANTHROPIC_MODEL, else its settings.json), or null. */
export function claudeConfiguredModel(env = process.env) {
  if (env.ANTHROPIC_MODEL) return env.ANTHROPIC_MODEL;
  const dir = env.CLAUDE_CONFIG_DIR || join(env.HOME || env.USERPROFILE || homedir(), ".claude");
  try { const m = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).model; return typeof m === "string" && m ? m : null; } catch { return null; }
}

/**
 * Which tier goes first, and why: { tier, why }. `purpose` "work" (the default) or "check".
 * `adapter` the agent's adapter, so a CLI's own setting counts only for its own models.
 */
export function preferredTier(env = process.env, { purpose = "work", adapter = null } = {}) {
  const p = String(env.CLI_BATON_PREFER ?? "").toLowerCase();
  if (TIERS.includes(p)) return { tier: p, why: `CLI_BATON_PREFER=${p}` };
  if (purpose === "check") return { tier: "balanced", why: "checks go to the balanced model first" };
  if (adapter === "claude") {
    const m = claudeConfiguredModel(env);
    const t = tierOfModel(m);
    if (t) return { tier: t, why: `your Claude Code is set to ${m}` };
  }
  return { tier: "best", why: "no model set in the CLI: the best first" };
}

/** Rank of a target's tier, lower first. */
export function tierRank(gw, id, env = gw.env ?? process.env, purpose = "work") {
  const t = gw.config.targets[id];
  const order = first(preferredTier(env, { purpose, adapter: t?.adapter }).tier);
  const i = order.indexOf(t?.tier);
  return i < 0 ? 1 : i;
}

/** Targets by tier, keeping their order otherwise (a stable sort). `purpose` "work" or "check". */
export function byTier(gw, ids, purpose = "work") {
  return ids.map((id, i) => ({ id, i, r: tierRank(gw, id, gw.env ?? process.env, purpose) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.id);
}

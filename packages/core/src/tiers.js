// Which model of an agent goes first (D-171). Most people run cli-baton on two ~$20 plans, where
// the biggest model uses a usage window several times faster for the same work: the balanced
// model (Claude Sonnet) goes first, then the best (Opus), and the fast one (Haiku) last, for work
// and for checks. CLI_BATON_PREFER=best puts the best model first again; an explicit --on list
// always keeps its own order.
const ORDER = { balanced: ["balanced", "best", "fast"], best: ["best", "balanced", "fast"] };

/** Rank of a target's tier, lower first. */
export function tierRank(gw, id, env = gw.env ?? process.env) {
  const order = ORDER[env.CLI_BATON_PREFER === "best" ? "best" : "balanced"];
  const i = order.indexOf(gw.config.targets[id]?.tier);
  return i < 0 ? 1 : i;
}

/** Targets by tier, keeping their order otherwise (a stable sort). */
export function byTier(gw, ids) {
  return ids.map((id, i) => ({ id, i, r: tierRank(gw, id) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.id);
}

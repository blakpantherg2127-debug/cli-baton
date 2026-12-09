// Scoreboards per alias x slice x target: your ratings, bench scores, cost and failures.
const WEEK = 7 * 86400000;

export function nominalCost(config, targetId) {
  const c = config.costs?.[targetId];
  if (!c || !(c.inputPerM || c.outputPerM)) return c?.billing === "metered" ? 0.001 : 0.0005;
  return (1000 * (c.inputPerM ?? 0) + 500 * (c.outputPerM ?? 0)) / 1e6; // a typical 1k-in / 500-out call
}

// Returns { [target]: metrics } for one alias+slice.
export function metricsFor(db, config, alias, slice, targets, { now = Date.now() } = {}) {
  const out = {};
  for (const t of targets) {
    const user = db.prepare("SELECT COUNT(*) AS n, AVG(score) AS mean FROM feedback WHERE alias = ? AND slice = ? AND target = ?").get(alias, slice, t);
    const judgeRow = db.prepare("SELECT score, n FROM bench_scores WHERE alias = ? AND slice = ? AND target = ? AND kind = 'judge' ORDER BY ts DESC LIMIT 1").get(alias, slice, t)
      ?? db.prepare("SELECT AVG(score) AS score, SUM(n) AS n FROM bench_scores WHERE alias = ? AND target = ? AND kind = 'judge' AND run_id = (SELECT run_id FROM bench_scores WHERE alias = ? AND kind = 'judge' ORDER BY ts DESC LIMIT 1)").get(alias, t, alias);
    const humanRow = db.prepare("SELECT score, n FROM bench_scores WHERE alias = ? AND slice = ? AND target = ? AND kind = 'human' ORDER BY ts DESC LIMIT 1").get(alias, slice, t);
    const cost = db.prepare("SELECT COUNT(*) AS n, AVG(est_usd) AS avg FROM ledger WHERE target = ? AND outcome = 'ok' AND ts >= ?").get(t, now - 4 * WEEK);
    const fails = db.prepare("SELECT SUM(outcome = 'ok') AS ok, SUM(outcome = 'error') AS err FROM ledger WHERE target = ? AND ts >= ?").get(t, now - WEEK);
    const calls = db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE alias = ? AND slice = ? AND target = ? AND outcome = 'ok'").get(alias, slice, t).n;
    const ok = Number(fails.ok ?? 0), err = Number(fails.err ?? 0);
    out[t] = {
      user: { n: user.n, mean: user.n ? user.mean : null },
      judge: judgeRow?.score != null ? { n: judgeRow.n ?? 0, score: judgeRow.score } : null,
      human: humanRow?.score != null ? { n: humanRow.n ?? 0, score: humanRow.score } : null,
      // Ranking uses list prices with the same token mix for every target, so targets are
      // compared like for like (measured averages depend on each target's own prompts).
      costUsd: nominalCost(config, t),
      measuredCostUsd: cost.n ? cost.avg : null,
      failRate: ok + err >= 5 ? err / (ok + err) : 0,
      failSample: ok + err,
      calls
    };
  }
  return out;
}

export function slicesFor(db, alias) {
  const rows = [
    ...db.prepare("SELECT DISTINCT slice FROM feedback WHERE alias = ?").all(alias),
    ...db.prepare("SELECT DISTINCT slice FROM bench_scores WHERE alias = ?").all(alias),
    ...db.prepare("SELECT DISTINCT slice FROM ledger WHERE alias = ? AND outcome = 'ok'").all(alias)
  ];
  return [...new Set(["default", ...rows.map((r) => r.slice).filter(Boolean)])];
}

export function scoreboard(db, config, { alias } = {}) {
  const aliases = alias ? [alias] : Object.keys(config.aliases);
  const out = [];
  for (const a of aliases) {
    const def = config.aliases[a];
    if (!def) continue;
    for (const slice of slicesFor(db, a)) {
      const m = metricsFor(db, config, a, slice, def.targets);
      for (const [target, x] of Object.entries(m)) out.push({ alias: a, slice, target, ...x });
    }
  }
  return out;
}

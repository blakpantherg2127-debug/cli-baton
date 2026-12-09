// Learned routing order per alias + slice.
//   performance = your ratings (weight 3) + blind human bench votes (2) + judge scores (1),
//                 shrunk toward neutral until min_ratings exist, times (1 - failure rate)
//   cost        = absolute log scale vs the cheapest target: +1 cheapest, 10x dearer +0.5,
//                 100x 0, 10000x+ -1. Strong ratings beat price; small rating gaps go to the cheaper.
//   score       = P * performance + (1 - P) * cost, P = learning.performance_weight (0.6)
// With no quality evidence at all for an alias+slice, the config order is kept.
// About `exploration` (5%) of requests move a less-tried target to the front.
import { metricsFor, slicesFor } from "./scoreboard.js";

const W_USER = 3, W_HUMAN = 2, W_JUDGE = 1;

export function rankTargets(config, alias, slice, metrics, { performanceWeight = 0.6, minRatings = 3 } = {}) {
  const targets = config.aliases[alias].targets;
  const costs = targets.map((t) => Math.max(1e-9, metrics[t].costUsd));
  const cmin = Math.min(...costs);
  let evidence = false;
  const rows = targets.map((t, i) => {
    const m = metrics[t];
    const parts = [];
    if (m.user.n) parts.push({ v: m.user.mean, w: W_USER * (m.user.n / (m.user.n + minRatings)), n: m.user.n, src: "you" });
    if (m.human) parts.push({ v: Math.max(-1, Math.min(1, m.human.score / 2)), w: W_HUMAN * (m.human.n / (m.human.n + minRatings)), n: m.human.n, src: "your bench votes" });
    if (m.judge) parts.push({ v: Math.max(-1, Math.min(1, m.judge.score / 4.5)), w: W_JUDGE * Math.min(1, (m.judge.n || 1) / (minRatings + 1)), n: m.judge.n, src: "judges" });
    if (parts.length) evidence = true;
    const wsum = parts.reduce((a, p) => a + p.w, 0);
    // Shrink toward 0 (neutral) by giving "no opinion" a weight of 0.5.
    const quality = wsum ? parts.reduce((a, p) => a + p.v * p.w, 0) / (wsum + 0.5) : 0;
    const prior = targets.length > 1 ? 0.05 * (1 - (2 * i) / (targets.length - 1)) : 0; // config order as tie-break
    const performance = (quality + prior) * (1 - m.failRate);
    const cost = 1 - 2 * Math.min(1, Math.log10(costs[i] / cmin) / 4);
    const score = performanceWeight * performance + (1 - performanceWeight) * cost;
    return { target: t, score, quality, performance, cost, prior, failRate: m.failRate, costUsd: m.costUsd, parts, user: m.user, judge: m.judge, human: m.human };
  });
  if (!evidence) return { order: [...targets], rows, evidence: false };
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  return { order: sorted.map((r) => r.target), rows: sorted, evidence: true };
}

export function explain(rows) {
  return rows.map((r) => {
    const q = r.parts.length ? r.parts.map((p) => `${p.src} ${p.v >= 0 ? "+" : ""}${p.v.toFixed(2)} (n=${p.n})`).join(", ") : "no ratings";
    return `${r.target}: score ${r.score.toFixed(3)} = quality ${r.quality.toFixed(2)} [${q}]${r.failRate ? `, failures ${(r.failRate * 100).toFixed(0)}%` : ""}, cost ~$${r.costUsd.toFixed(5)}/call`;
  });
}

export class Policy {
  constructor({ config, db, rng = Math.random }) {
    this.config = config;
    this.db = db;
    this.rng = rng;
    this.orders = new Map(); // "alias\u0000slice" -> order
    this.load();
  }

  key(alias, slice) { return `${alias}\u0000${slice}`; }

  load() {
    this.orders.clear();
    for (const r of this.db.prepare("SELECT alias, slice, order_json FROM policy").all()) this.orders.set(this.key(r.alias, r.slice), JSON.parse(r.order_json));
  }

  // Recompute every alias x slice; store changes with an explanation. Returns the changes.
  recompute({ now = Date.now() } = {}) {
    const L = this.config.learning;
    const changes = [];
    for (const [alias, def] of Object.entries(this.config.aliases)) {
      if (def.learn === false || def.targets.length < 2) continue;
      for (const slice of slicesFor(this.db, alias)) {
        const metrics = metricsFor(this.db, this.config, alias, slice, def.targets, { now });
        const r = rankTargets(this.config, alias, slice, metrics, { performanceWeight: L.performance_weight, minRatings: L.min_ratings });
        const prev = this.db.prepare("SELECT order_json FROM policy WHERE alias = ? AND slice = ?").get(alias, slice);
        const oldOrder = prev ? JSON.parse(prev.order_json) : def.targets;
        const details = { evidence: r.evidence, explanation: explain(r.rows), rows: r.rows.map(({ parts, ...x }) => ({ ...x, parts })) };
        this.db.prepare("INSERT INTO policy (alias, slice, order_json, details_json, computed_at) VALUES (?,?,?,?,?) ON CONFLICT(alias, slice) DO UPDATE SET order_json = excluded.order_json, details_json = excluded.details_json, computed_at = excluded.computed_at")
          .run(alias, slice, JSON.stringify(r.order), JSON.stringify(details), now);
        if (JSON.stringify(oldOrder) !== JSON.stringify(r.order)) {
          this.db.prepare("INSERT INTO policy_history (alias, slice, old_order, new_order, details_json, ts) VALUES (?,?,?,?,?,?)")
            .run(alias, slice, JSON.stringify(oldOrder), JSON.stringify(r.order), JSON.stringify(details), now);
          changes.push({ alias, slice, oldOrder, newOrder: r.order, explanation: details.explanation });
        }
      }
    }
    this.load();
    return changes;
  }

  // Never adds targets: the learned order is filtered to the alias's current targets.
  baseOrder(alias, slice, targets) {
    const learned = this.orders.get(this.key(alias, slice));
    if (!learned) return [...targets];
    const kept = learned.filter((t) => targets.includes(t));
    return [...kept, ...targets.filter((t) => !kept.includes(t))];
  }

  orderFor(alias, slice, targets, { explore = true } = {}) {
    const order = this.baseOrder(alias, slice, targets);
    const eps = this.config.learning.exploration ?? 0;
    if (!explore || order.length < 2 || !(eps > 0) || this.rng() >= eps) return { order, explored: false };
    // Explore: favour the least-tried target among the rest of the list.
    const rest = order.slice(1);
    const counts = rest.map((t) => this.db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE alias = ? AND slice = ? AND target = ? AND outcome = 'ok'").get(alias, slice, t).n);
    const weights = counts.map((n) => 1 / (1 + n));
    let pick = this.rng() * weights.reduce((a, b) => a + b, 0);
    let idx = 0;
    while (idx < weights.length - 1 && pick > weights[idx]) { pick -= weights[idx]; idx += 1; }
    const chosen = rest[idx];
    return { order: [chosen, ...order.filter((t) => t !== chosen)], explored: true };
  }
}

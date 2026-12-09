// cli-baton-learn: routing that learns from your ratings. Attach it to a gateway:
//
//   const learn = attachLearning(gw, { dir: ".clibaton/learn" });
//   const r = await gw.run("best", prompt, { tags: { slice: "en" } });
//   learn.feedback(r.requestId, +2);            // -2..+2, or 1..5 with { scale: "5" }
//
// It records every call from the gateway's events in its own SQLite ledger, recomputes a
// per-alias, per-slice order after ratings (performance vs cost, with shrinkage), and installs
// itself as the gateway's routing policy (with a little exploration). No evidence, no reorder.
import { join, resolve } from "node:path";
import { openLearnDb } from "./db.js";
import { Policy } from "./policy.js";
import { recordFeedback, normalizeRating } from "./feedback.js";
import { scoreboard } from "./scoreboard.js";
import { writeDigest, maybeWriteDigest } from "./digest.js";

export const LEARNING_DEFAULTS = { performance_weight: 0.6, exploration: 0.05, min_ratings: 3, digest_days: 7 };

export function attachLearning(gw, { dir, path, learning = {}, rng, now = Date.now } = {}) {
  const dbPath = path ?? join(resolve(dir ?? join(gw.cwd ?? process.cwd(), ".clibaton", "learn")), "learn.db");
  const db = openLearnDb(dbPath);
  const config = () => ({
    aliases: Object.fromEntries(Object.entries(gw.config.aliases).map(([k, a]) => [k, { ...a, learn: a.learn }])),
    targets: gw.config.targets,
    costs: Object.fromEntries(Object.values(gw.config.targets).map((t) => [t.id, gw.caps(t).cost])),
    learning: { ...LEARNING_DEFAULTS, ...learning }
  });
  const policy = new Policy({ config: config(), db, rng });
  const insert = db.prepare("INSERT INTO ledger (request_id, ts, alias, slice, target, outcome, error_class, est_usd, explored) VALUES (?,?,?,?,?,?,?,?,?)");
  const offs = [
    gw.on("result", (e) => insert.run(e.requestId, now(), e.alias ?? null, e.slice ?? "default", e.target, e.cached ? "cache-hit" : "ok", null, Number(e.usd ?? 0), e.explored ? 1 : 0)),
    gw.on("error", (e) => insert.run(e.requestId, now(), e.alias ?? null, e.slice ?? "default", e.target, "error", e.cls ?? null, 0, 0))
  ];
  gw.setRoutingPolicy({ orderFor: (alias, slice, targets, o) => policy.orderFor(alias, slice, targets, o) });
  const recompute = () => { policy.config = config(); return policy.recompute({ now: now() }); };
  return {
    db,
    policy,
    /** Rate the answer of a request: -2..+2 (or 1..5 with { scale: "5" }). Recomputes routing. */
    feedback(requestId, rating, { scale, tags, note, source = "api" } = {}) {
      const r = recordFeedback(db, { request_id: requestId, rating, scale, tags, note }, { source });
      const changes = recompute();
      return { ...r, changes };
    },
    recompute,
    scoreboard: (o) => scoreboard(db, config(), o),
    digest: (o = {}) => writeDigest({ config: config(), db, now: now(), ...o }),
    maybeDigest: () => maybeWriteDigest?.({ config: config(), db, now: now() }),
    detach() { for (const off of offs) off(); gw.setRoutingPolicy(null); db.close(); }
  };
}

export { normalizeRating, Policy, scoreboard };

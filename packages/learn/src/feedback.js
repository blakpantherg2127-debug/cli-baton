// POST /v1/feedback {request_id, rating, scale?, tags[], note}: ties a rating to the exact
// alias, slice and target that answered that request.
import { GatewayError, createRedactor } from "cli-baton";

const redact = createRedactor({ env: process.env });
const invalid = (m) => new GatewayError(m, { code: "INVALID_REQUEST" });

// -2..+2 ("pm2") or 1..5 stars ("5"), normalized to -1..+1.
export function normalizeRating(rating, scale) {
  const r = Number(rating);
  if (!Number.isFinite(r)) throw invalid("rating must be a number");
  let s = scale;
  if (s !== "pm2" && s !== "5") s = r >= 3 ? "5" : "pm2";
  if (s === "pm2") {
    if (r < -2 || r > 2) throw invalid("rating must be -2..+2 (or 1..5 with scale \"5\")");
    return { scale: s, score: r / 2 };
  }
  if (r < 1 || r > 5) throw invalid("rating must be 1..5 for scale \"5\"");
  return { scale: s, score: (r - 3) / 2 };
}

export function recordFeedback(db, body, { source = "api" } = {}) {
  const requestId = String(body?.request_id ?? body?.requestId ?? "").trim();
  if (!requestId) throw invalid("request_id is required");
  const row = db.prepare("SELECT alias, slice, target FROM ledger WHERE request_id = ? AND outcome IN ('ok','cache-hit') ORDER BY id DESC LIMIT 1").get(requestId);
  if (!row) throw invalid(`no successful request ${requestId} in the learning ledger (was learning attached when it ran?)`);
  const { scale, score } = normalizeRating(body.rating, body.scale);
  const tags = Array.isArray(body.tags) ? body.tags.map((t) => String(t).slice(0, 40)).slice(0, 20) : [];
  const note = body.note ? redact(String(body.note)).slice(0, 2000) : null;
  // One rating per request and source: a re-rate replaces the earlier one.
  db.prepare("DELETE FROM feedback WHERE request_id = ? AND source = ?").run(requestId, source);
  const r = db.prepare("INSERT INTO feedback (request_id, ts, rating, scale, score, tags, note, alias, slice, target, source) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run(requestId, Date.now(), Number(body.rating), scale, score, JSON.stringify(tags), note, row.alias, row.slice, row.target, source);
  return { ok: true, feedback_id: Number(r.lastInsertRowid), request_id: requestId, alias: row.alias, slice: row.slice, target: row.target, score };
}

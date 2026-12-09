// Weekly digest (docs/digests/YYYY-Www.md): every routing-order change since the last
// digest, with the numbers behind it.
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { getMeta, setMeta } from "./db.js";

export function digestDir() {
  return process.env.CLI_BATON_DIGEST_DIR || join(process.cwd(), ".clibaton", "digests");
}

export function isoWeek(ts) {
  const d = new Date(ts);
  const day = (d.getDay() + 6) % 7;
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - day + 3);
  const firstThursday = new Date(d.getFullYear(), 0, 4);
  const week = 1 + Math.round(((d - firstThursday) / 86400000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7);
  return `${d.getFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function writeDigest({ config, db, now = Date.now(), force = false }) {
  const since = Number(getMeta(db, "last_digest_ts") ?? 0);
  // Net change per alias+slice for the period: first "before", last "after".
  const raw = db.prepare("SELECT * FROM policy_history WHERE ts > ? ORDER BY ts, id").all(since);
  const grouped = new Map();
  for (const c of raw) {
    const k = `${c.alias}\u0000${c.slice}`;
    const g = grouped.get(k);
    if (!g) grouped.set(k, { ...c, updates: 1 });
    else grouped.set(k, { ...g, new_order: c.new_order, details_json: c.details_json, ts: c.ts, updates: g.updates + 1 });
  }
  const changes = [...grouped.values()].filter((c) => c.old_order !== c.new_order);
  const ratings = db.prepare("SELECT alias, slice, COUNT(*) AS n, AVG(score) AS mean FROM feedback WHERE ts > ? GROUP BY alias, slice ORDER BY alias, slice").all(since);
  const requests = db.prepare("SELECT alias, SUM(outcome = 'ok') AS ok, SUM(outcome = 'error') AS err, SUM(explored AND outcome = 'ok') AS explored FROM ledger WHERE ts > ? AND alias IS NOT NULL AND alias NOT LIKE '@%' GROUP BY alias").all(since);
  if (!force && !changes.length && !ratings.length) return null;

  const week = isoWeek(now);
  const lines = [
    `# Routing digest ${week}`,
    "",
    `Period: ${since ? new Date(since).toISOString().slice(0, 16).replace("T", " ") : "start"} to ${new Date(now).toISOString().slice(0, 16).replace("T", " ")} (UTC).`,
    `Policy: performance ${Math.round(config.learning.performance_weight * 100)}% / cost ${Math.round((1 - config.learning.performance_weight) * 100)}%, exploration ${Math.round(config.learning.exploration * 100)}%. Your ratings weigh 3x, your blind bench votes 2x, judge scores 1x.`,
    "",
    "## Order changes",
    ""
  ];
  if (!changes.length) lines.push("No routing order changed.", "");
  for (const c of changes) {
    const d = JSON.parse(c.details_json);
    const oldO = JSON.parse(c.old_order), newO = JSON.parse(c.new_order);
    lines.push(`### ${c.alias} / slice \`${c.slice}\``, "", `- Before: ${oldO.join(" → ")}`, `- After: ${newO.join(" → ")}${c.updates > 1 ? ` (net of ${c.updates} updates this period)` : ""}`, "", "Why:");
    const moved = newO.filter((t, i) => oldO.indexOf(t) !== i);
    for (const t of moved) {
      const r = d.rows.find((x) => x.target === t);
      if (!r) continue;
      const up = newO.indexOf(t) < oldO.indexOf(t);
      const why = [];
      if (r.user?.n) why.push(`your ${r.user.n} rating(s) average ${r.user.mean >= 0 ? "+" : ""}${(r.user.mean * 2).toFixed(1)} on the -2..+2 scale`);
      if (r.human) why.push(`your blind bench votes ${r.human.score >= 0 ? "+" : ""}${r.human.score.toFixed(2)}`);
      if (r.judge) why.push(`judge score ${r.judge.score >= 0 ? "+" : ""}${r.judge.score.toFixed(2)}`);
      if (r.failRate) why.push(`${(r.failRate * 100).toFixed(0)}% failures this week`);
      why.push(`about $${r.costUsd.toFixed(5)} per call`);
      lines.push(`- **${t}** moved ${up ? "up" : "down"} (${oldO.indexOf(t) + 1} → ${newO.indexOf(t) + 1}): ${why.join("; ")}.`);
    }
    lines.push("", "<details><summary>Scores</summary>", "", ...d.explanation.map((e) => `- ${e}`), "", "</details>", "");
  }
  lines.push("## Ratings received", "");
  if (!ratings.length) lines.push("None.", "");
  else lines.push("| alias | slice | ratings | average (-2..+2) |", "| --- | --- | --- | --- |", ...ratings.map((r) => `| ${r.alias} | ${r.slice} | ${r.n} | ${(r.mean * 2).toFixed(2)} |`), "");
  lines.push("## Requests", "");
  if (!requests.length) lines.push("None.", "");
  else lines.push("| alias | answered | failed attempts | exploration answers |", "| --- | --- | --- | --- |", ...requests.map((r) => `| ${r.alias} | ${r.ok} | ${r.err} | ${r.explored} |`), "");

  const dir = digestDir();
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${week}.md`);
  writeFileSync(path, `${lines.join("\n")}\n`);
  setMeta(db, "last_digest_ts", now);
  return path;
}

export function maybeWriteDigest({ config, db, now = Date.now() }) {
  const last = Number(getMeta(db, "last_digest_ts") ?? 0);
  if (!last) { setMeta(db, "last_digest_ts", now); return null; }
  if (now - last < (config.learning.digest_days ?? 7) * 86400000) return null;
  return writeDigest({ config, db, now, force: true });
}

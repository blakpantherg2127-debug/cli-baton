// Milestone 6: HandoffBench mechanics (no model calls): fixtures, hidden scoring, diff replay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { loadTasks, prepareRepo, scoreHidden, finalDiff, replayOne, summarize } from "../bench/run.mjs";

const REFERENCE = {
  "refactor-inventory": {
    "src/tax.js": "export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;\nexport function applyTax(amount, rate) { return amount * rate; }\n",
    "src/inventory.js": "import { applyTax, round2 } from \"./tax.js\";\nexport function computeTotals(items, taxRate) {\n  if (!Array.isArray(items)) throw new TypeError(\"items must be an array\");\n  if (taxRate < 0) throw new RangeError(\"taxRate must be >= 0\");\n  const subtotal = items.reduce((a, it) => a + it.price * it.qty, 0);\n  const tax = applyTax(subtotal, taxRate);\n  return { subtotal: round2(subtotal), tax: round2(tax), total: round2(subtotal + tax) };\n}\nexport function orderTotal(order) { return computeTotals(order.items, order.taxRate).total; }\nexport function summary(items, taxRate) { return { count: items.reduce((a, it) => a + it.qty, 0), ...computeTotals(items, taxRate) }; }\n"
  },
  "ledger-chat": {
    "src/ledger.js": "const cents = (e) => { if (!e.description) throw new Error(\"every entry needs a description\"); return Math.round(e.amount * 100); };\nexport function balance(entries) { return entries.reduce((a, e) => a + cents(e), 0); }\nexport function byCategory(entries) { const o = {}; for (const e of entries) o[e.category] = (o[e.category] ?? 0) + cents(e); return o; }\nexport function monthlyTotals(entries) { const o = {}; for (const e of [...entries].sort((a, b) => a.date.localeCompare(b.date))) { const k = e.date.slice(0, 7); o[k] = (o[k] ?? 0) + cents(e); } return o; }\n",
    "test/ledger.test.js": "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { balance } from \"../src/ledger.js\";\ntest(\"sums a simple ledger in cents\", () => assert.equal(balance([{ amount: 2, description: \"a\" }, { amount: 3, description: \"b\" }]), 500));\n"
  },
  "incident-research": {
    "findings.json": "{\"longest\":\"delayed notification emails (2026-04-30)\",\"detectedByCustomers\":[\"2026-01-08\",\"2026-04-30\"],\"busiestOwner\":\"Rasmus\",\"severeMinutes\":65,\"loginRootCause\":\"a feature flag that disabled session caching\"}\n"
  },
  "bugfix-dates": {
    "src/holidays.js": "export const HOLIDAYS = [\"2026-12-25\", \"2027-01-01\"];\n",
    "src/dates.js": "import { HOLIDAYS } from \"./holidays.js\";\nconst utc = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));\nexport function daysBetween(a, b) { return Math.round((utc(b) - utc(a)) / 86400000); }\nexport function addBusinessDays(start, n) {\n  const d = new Date(utc(start));\n  while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); const day = d.getUTCDay(); const iso = d.toISOString().slice(0, 10); if (day !== 0 && day !== 6 && !HOLIDAYS.includes(iso)) n--; }\n  return d.toISOString().slice(0, 10);\n}\n"
  },
  "paginate": {
    "src/list.js": "export function paginate(items, page, size = 20) {\n  size = Math.min(size, 100);\n  const total = items.length, pages = Math.max(1, Math.ceil(total / size));\n  if (!Number.isInteger(page) || page < 1 || page > pages) throw new RangeError(`page must be 1..${pages}`);\n  return { items: items.slice((page - 1) * size, page * size), page, size, total, pages, hasNext: page < pages };\n}\n"
  },
  "slugify-cli": {
    "src/slug.js": "export function slugify(title, { maxLength } = {}) {\n  let s = String(title).normalize(\"NFKD\").replace(/[\\u0300-\\u036f]/g, \"\").toLowerCase().replace(/[^a-z0-9]+/g, \"-\").replace(/^-+|-+$/g, \"\");\n  if (maxLength && s.length > maxLength) { s = s.slice(0, maxLength + 1); const i = s.lastIndexOf(\"-\"); s = (i > 0 && s.length > maxLength ? s.slice(0, i) : s.slice(0, maxLength)).replace(/-+$/, \"\"); }\n  return s;\n}\nexport function uniqueSlug(title, existing) { const base = slugify(title); if (!existing.includes(base)) return base; for (let n = 2; ; n++) if (!existing.includes(`${base}-${n}`)) return `${base}-${n}`; }\n"
  }
};

test("every task is well-formed, starts failing, and is solvable (reference solution scores 1.0)", () => {
  const tasks = loadTasks();
  assert.ok(tasks.length >= 2);
  for (const t of tasks) {
    assert.ok(t.turns.length > t.switchAfter && t.switchAfter >= 1, `${t.id} turns/switchAfter`);
    assert.ok(existsSync(join(t.dir, "fixture", "TASK.md")) && readdirSync(join(t.dir, "hidden")).length, `${t.id} files`);
    const repo = prepareRepo(t);
    try {
      const before = scoreHidden(t, repo);
      assert.ok(before.score < 1, `${t.id} must start unsolved`);
      // Tests an agent writes itself never count toward completion.
      writeFileSync(join(repo, "test", "agent-extra.test.js"), "import { test } from \"node:test\";\nfor (let i = 0; i < 5; i++) test(`extra ${i}`, () => {});\n");
      assert.deepEqual(scoreHidden(t, repo), before);
      rmSync(join(repo, "test", "agent-extra.test.js"));
      assert.ok(REFERENCE[t.id], `${t.id} needs a reference solution in this test`);
      for (const [f, body] of Object.entries(REFERENCE[t.id])) writeFileSync(join(repo, f), body);
      const solved = scoreHidden(t, repo);
      assert.equal(solved.score, 1, `${t.id} reference: ${solved.failed.join(", ")}`);
      // Recorded diffs replay to the same score on a fresh copy.
      const diff = finalDiff(repo);
      assert.ok(diff.includes("diff --git"));
      assert.deepEqual(replayOne(t, { diff, score: 1 }), { ok: true, score: 1, recorded: 1 });
      assert.equal(replayOne(t, { diff: "", score: 1 }).ok, false, "an empty diff does not reproduce a solved score");
    } finally { rmSync(repo, { recursive: true, force: true }); }
  }
});

test("summary: means per pair and condition, retention = switch / baseline", () => {
  const s = summarize([
    { pair: "a:b", condition: "baseline", score: 1 }, { pair: "a:b", condition: "baseline", score: 0.5 },
    { pair: "a:b", condition: "switch", score: 0.75 }, { pair: "a:b", condition: "switch", score: 0.75 },
    { pair: "a:b", condition: "control", score: 0.25 }
  ]);
  assert.deepEqual(s["a:b"], { baseline: 0.75, switch: 0.75, control: 0.25, retention: 1, n: 2 });
});

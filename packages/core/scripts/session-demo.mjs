// Real session demo: turn 1 on one backend, later turns on another, context carried across.
// node scripts/session-demo.mjs <first-target> <second-target>
import { createGateway } from "../src/index.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [first = "codex", second = first] = process.argv.slice(2);
const gw = await createGateway({ stateDir: mkdtempSync(join(tmpdir(), "cligw-demo-")), ...(process.env.DEMO_CONFIG ? { config: process.env.DEMO_CONFIG } : {}) });
gw.on("attempt", (e) => console.log(`  [attempt] ${e.target} native=${e.native} context=${e.contextTokens} tokens`));
gw.on("handoff", (e) => console.log(`  [handoff] ${e.from} -> ${e.to}`));
const sid = `demo-${Date.now()}`;
const say = async (target, text) => {
  console.log(`\nUSER -> @${target}: ${text}`);
  const r = await gw.run(`@${target}`, text, { sessionId: sid, timeoutMs: 240000 });
  if (r.handoff) console.log(`  [rehydrated on ${r.target}: ${r.trace.used} tokens, kept ${r.trace.kept}, truncated ${r.trace.truncated}, dropped ${r.trace.dropped}]`);
  console.log(`ASSISTANT (${r.target}): ${r.text.trim().slice(0, 400)}`);
  return r;
};
await say(first, "We're planning a database migration. Facts to keep: the database is Postgres 16, the cutover deadline is March 3, and the users table has 42 million rows. Acknowledge in one sentence.");
await say(first, "Decision: we will use logical replication, not pg_dump, because downtime must stay under 5 minutes. Actually, change of plan: the target is Postgres 17, not 16. Confirm briefly.");
const r = await say(second, "Without asking me anything: list the target Postgres version, the deadline, the row count of users, the migration method and the downtime limit, one per line.");
const ok = ["17", "March 3", "42", "logical replication", "5 minutes"].map((f) => [f, r.text.toLowerCase().includes(f.toLowerCase())]);
console.log("\nfacts recalled:", ok.map(([f, y]) => `${y ? "✓" : "✗"} ${f}`).join("  "));
console.log("superseded value avoided:", !/postgres 16|\b16\b/i.test(r.text) ? "✓" : "✗ (mentions 16)");
const s = gw.sessions.get(sid);
console.log(`session: ${s.turns.length} turns, natives=${JSON.stringify(s.natives)}`);
await gw.close();

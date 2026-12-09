// Real demo: a session runs on one backend, then the next turn's first choice hits a real wall
// mid-session and the gateway finishes on another backend with the context rehydrated.
// node scripts/wall-demo.mjs <first-target> <alias-whose-first-target-is-walled>
import { createGateway } from "../src/index.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [first = "codex-a", alias = "wall-then-codex"] = process.argv.slice(2);
const gw = await createGateway({ config: new URL("./wall.config.json", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), stateDir: mkdtempSync(join(tmpdir(), "cligw-wall-")) });
const walled = gw.config.aliases[alias].targets[0];
gw.clearCooldown(walled); // give the walled backend a fresh chance so the wall happens live
gw.on("cooldown", (e) => console.log(`  [cooldown] ${e.target} ${e.code} until ${new Date(e.until).toLocaleString()} (parsed reset: ${e.parsedReset})`));
gw.on("handoff", (e) => console.log(`  [handoff] ${e.from} -> ${e.to}`));
const sid = `wall-${Date.now()}`;
const turn = async (model, text) => {
  console.log(`\nUSER -> ${model}: ${text}`);
  const r = await gw.run(model, text, { sessionId: sid, timeoutMs: 240000 });
  for (const a of r.attempts) console.log(`  [attempt] ${a.target}: ${a.outcome}${a.code ? ` ${a.code}` : ""}${a.reason ? ` — ${a.reason.slice(0, 120)}` : ""}`);
  console.log(`ASSISTANT (${r.target}): ${r.text.trim().slice(0, 400)}`);
  return r;
};
await turn(`@${first}`, "We're building a CSV importer. Keep these facts: files are up to 2 GB, the delimiter is a semicolon, and the date column is called booked_at in DD.MM.YYYY format. Acknowledge in one sentence.");
await turn(`@${first}`, "Decision: stream the file with a 64 KB buffer instead of loading it into memory. Actually, make the buffer 256 KB. Confirm briefly.");
const r = await turn(alias, "Without asking me anything, list: max file size, delimiter, date column name and format, the reading approach and the buffer size. One per line.");
const facts = ["2 GB", "semicolon", "booked_at", "DD.MM.YYYY", "stream", "256 KB"];
console.log("\nfacts recalled:", facts.map((f) => `${r.text.toLowerCase().includes(f.toLowerCase()) ? "✓" : "✗"} ${f}`).join("  "));
console.log("superseded 64 KB avoided:", /64\s?KB/i.test(r.text) ? "✗" : "✓");
await gw.close();

// The cross-CLI handoff demo: start a task on Claude, hit a quota wall, finish on Codex with the
// context intact. Uses your real CLIs.
//
//   node examples/handoff-demo.mjs          waits for a real wall (only if Claude actually hits one)
//   node examples/handoff-demo.mjs --wall   after turn 2, Claude is put on a cooldown exactly as a
//                                           real "usage limit · resets <time>" would (labeled simulated)
import { createGateway } from "cli-baton";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const simulate = process.argv.includes("--wall");
const gw = await createGateway({
  config: {
    targets: { claude: { adapter: "claude", model: "haiku", provider: "anthropic" }, codex: { adapter: "codex", provider: "openai" } },
    aliases: { work: ["claude", "codex"] }
  },
  stateDir: mkdtempSync(join(tmpdir(), "cligw-demo-")),
  sharedStateDir: false // keep the demo's cooldowns out of your real machine-wide state
});
gw.on("cooldown", (e) => console.log(`   ⏸  ${e.target} cooling until ${new Date(e.until).toLocaleTimeString()} [${e.code}${e.simulated ? ", simulated" : ""}]`));
gw.on("handoff", (e) => console.log(`   ↪  handoff ${e.from} → ${e.to} (${e.tokens} tokens of context)`));

const sid = "demo";
async function turn(text) {
  console.log(`\nyou: ${text}`);
  const r = await gw.run("work", text, { sessionId: sid, timeoutMs: 240000 });
  for (const a of r.attempts.filter((x) => x.outcome !== "ok")) console.log(`   ✗  ${a.target}: ${a.code ?? a.state} ${a.reason ? `— ${a.reason.slice(0, 100)}` : ""}`);
  console.log(`${r.target}: ${r.text.trim().slice(0, 500)}`);
  return r;
}

await turn("We're writing a CSV importer for bank statements. Files are up to 2 GB, semicolon-delimited, and the date column is booked_at in DD.MM.YYYY. Acknowledge in one sentence.");
await turn("Decision: stream the file with a 64 KB buffer. Actually, make it 256 KB. Also, duplicates are detected by a SHA-256 of the raw line. Confirm briefly.");
if (simulate) {
  const until = Date.now() + 5 * 3600000;
  gw.state.setCooldown(["claude"], { until, cls: "quota", code: "QUOTA_LIMIT", reason: "SIMULATED: Claude usage limit reached · resets later today", provider: "anthropic" });
  gw.emit("cooldown", { target: "claude", until, code: "QUOTA_LIMIT", simulated: true });
}
const r = await turn("Without asking me anything: list the max file size, delimiter, date column and format, buffer size and how duplicates are detected. One per line.");

const facts = ["2 GB", "semicolon", "booked_at", "DD.MM.YYYY", "256 KB", "SHA-256"];
const missing = facts.filter((f) => !r.text.toLowerCase().includes(f.toLowerCase()));
console.log(`\n${r.target !== "claude" && r.handoff ? "✓ continued on " + r.target + " after the wall" : "· still on " + r.target}; facts recalled ${facts.length - missing.length}/${facts.length}${missing.length ? ` (missing: ${missing.join(", ")})` : ""}; superseded 64 KB ${/64\s?KB/i.test(r.text) ? "mentioned ✗" : "avoided ✓"}`);
await gw.close();

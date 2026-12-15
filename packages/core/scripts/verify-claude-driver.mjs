// Real check of the claude stream-json driver: one structured call, one streamed call.
import { createGateway } from "../src/index.js";

const gw = await createGateway({ stateDir: false });
gw.on("quota", (e) => console.log(`  [quota] ${e.provider} allowed=${e.allowed} ${e.windows.map((w) => `${w.name}:${w.usedPercent}%`).join(" ")}`));
const schema = { type: "object", additionalProperties: false, required: ["answer"], properties: { answer: { type: "integer" } } };
const r = await gw.run("@claude-haiku", "What is 2+3?", { schema, timeoutMs: 180000 });
console.log(`structured: ${JSON.stringify(r.data)} driver=${r.attempts.at(-1).outcome} model=${r.model} tokens=${r.usage.input}/${r.usage.output} ${r.latencyMs}ms`);
let deltas = 0, text = "";
for await (const ev of gw.stream("@claude-haiku", "Count from 1 to 12, comma separated, nothing else.", { timeoutMs: 180000 })) {
  if (ev.type === "text") { deltas++; text += ev.delta; }
}
console.log(`stream: ${deltas} delta(s) -> ${JSON.stringify(text.trim())}`);
await gw.close();

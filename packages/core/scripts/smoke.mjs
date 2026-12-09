// Real smoke test: one small structured call per detected target (uses real quota).
// node scripts/smoke.mjs [target-id ...]
import { createGateway } from "../src/index.js";

const gw = await createGateway({ stateDir: false });
const only = process.argv.slice(2);
const schema = { type: "object", additionalProperties: false, required: ["answer"], properties: { answer: { type: "integer" } } };
let failed = 0;
for (const t of gw.status().targets) {
  if (only.length ? !only.includes(t.target) : /opus|sonnet|agy-best/.test(t.target)) continue; // default: cheapest model per backend
  const t0 = Date.now();
  try {
    const r = await gw.run(`@${t.target}`, "What is 2+3? Reply with the number only.", { schema, timeoutMs: 180000 });
    const ok = r.data?.answer === 5;
    if (!ok) failed++;
    console.log(`${ok ? "OK  " : "BAD "} ${t.target.padEnd(14)} ${r.model ?? ""} answer=${JSON.stringify(r.data)} tokens=${r.usage.input}/${r.usage.output} ${Date.now() - t0}ms`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${t.target.padEnd(14)} ${e.code} ${e.message.slice(0, 300)}\n     hint: ${e.hint}`);
    for (const a of e.attempts ?? []) console.log(`     attempt ${a.target}: ${a.code} ${a.reason ?? ""}`.slice(0, 400));
  }
}
await gw.close();
process.exit(failed ? 1 : 0);

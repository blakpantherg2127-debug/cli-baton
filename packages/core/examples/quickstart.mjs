// node examples/quickstart.mjs: structured call with failover, then a session.
import { createGateway } from "cli-baton";

const gw = await createGateway();
console.log("backends:", gw.status().targets.map((t) => `${t.target} (${t.state})`).join(", "));

const r = await gw.run("fast", "Name three prime numbers.", {
  schema: { type: "object", required: ["primes"], properties: { primes: { type: "array", items: { type: "integer" } } } }
});
console.log(r.data.primes, "via", r.target, r.attempts.length > 1 ? `(after ${r.attempts.length - 1} failover)` : "");

await gw.run("best", "We're migrating to Postgres 17; the deadline is March 3.", { sessionId: "quickstart" });
const next = await gw.run("best", "What's the deadline again?", { sessionId: "quickstart" });
console.log(next.text.trim());
await gw.close();

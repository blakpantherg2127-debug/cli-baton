// node examples/custom-adapter.mjs: a tiny adapter (no backend needed) plus failover into it.
import { createGateway, defineAdapter, GatewayError } from "cli-baton";

let calls = 0;
const flaky = defineAdapter({
  id: "flaky", kind: "http",
  capabilities: () => ({ contextWindow: 8000, cost: { billing: "free" } }),
  async invoke() { calls++; throw new GatewayError("usage limit reached, resets in 2m", { code: "QUOTA_LIMIT" }); }
});
const echo = defineAdapter({
  id: "echo", kind: "http",
  capabilities: () => ({ contextWindow: 8000, cost: { billing: "free" } }),
  async invoke(req) { return { text: `echo: ${req.messages.at(-1).content}`, usage: { input: 5, output: 5 } }; }
});

const gw = await createGateway({ adapters: [flaky, echo], config: { targets: { f: { adapter: "flaky" }, e: { adapter: "echo" } }, aliases: { best: ["f", "e"] } }, stateDir: false, sharedStateDir: false });
const r = await gw.run("best", "hello");
console.log(r.text, "|", r.attempts.map((a) => `${a.target}:${a.outcome}${a.code ? `(${a.code})` : ""}`).join(" → "));
console.log("f cools until", new Date(gw.status().targets[0].until).toLocaleTimeString());
await gw.run("best", "again");
console.log("flaky was called", calls, "time(s): the wall was respected");
await gw.close();

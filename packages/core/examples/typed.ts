// Type-checked in CI (npm run typecheck): exercises the public API surface.
import { createGateway, GatewayError, defineAdapter, type RunResult } from "cli-baton";
import { serve } from "cli-baton/server";
import { createFakeCli } from "cli-baton/testing";
import { validateSession, SPEC_ID, type SessionRecord } from "cli-baton/spec";

const echo = defineAdapter({
  id: "echo",
  kind: "http",
  capabilities: () => ({ contextWindow: 8000, cost: { billing: "free" } }),
  async invoke(req) { return { text: req.prompt, usage: { input: 1, output: 1 } }; }
});

async function main() {
  const gw = await createGateway({ adapters: [echo], config: { targets: { e: { adapter: "echo" } }, aliases: { best: ["e"] } } });
  const r: RunResult<{ answer: number }> = await gw.run<{ answer: number }>("best", "2+3?", {
    schema: { type: "object", properties: { answer: { type: "integer" } } },
    sessionId: "demo",
    budget: { usd: 0.01 },
    signal: AbortSignal.timeout(60_000)
  });
  const n: number | undefined = r.data?.answer;
  gw.on("handoff", (e) => console.log(e.type, n));
  for await (const ev of gw.stream("best", "hi")) if (ev.type === "text") process.stdout.write(ev.delta);
  gw.sessions.note("demo", { kind: "decision", text: "Use Postgres 17" });
  const h = await gw.sessions.handoff("demo");
  console.log(h.sections.decisions, gw.status().aliases, gw.memory.status());
  const s = await serve({ gateway: gw, token: "x".repeat(24), port: 0 });
  await s.close();
  const fake = createFakeCli({ scenario: { claude: { sequence: ["quota", { mode: "ok", text: "hi" }] } } });
  console.log(fake.bin);
  try { await gw.run("missing", "x"); } catch (e) { if (e instanceof GatewayError) console.log(e.code, e.hint, e.retryAt); }
  const v = validateSession(gw.sessions.export("demo"));
  const first: SessionRecord | undefined = v.records[0];
  console.log(SPEC_ID, v.ok, first?.type);
  await gw.close();
}
main();

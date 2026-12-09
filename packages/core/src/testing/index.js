// cli-baton/testing: fakes and the adapter conformance kit.
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineAdapter } from "../adapter.js";
import { GatewayError } from "../errors.js";

export { runAdapterConformance } from "./conformance.js";
export { createFakeHttp } from "./fake-http.js";

export const FAKE_CLI_PATH = fileURLToPath(new URL("./fake-cli.mjs", import.meta.url));

/**
 * A scripted fake CLI. Returns the bin path (point a target's `bin` at it), env vars to pass to
 * the gateway, and helpers to read what the fake received.
 * @param {{ scenario?: object, dir?: string }} [opts]  scenario: { claude: { sequence: [...], default } , ... }
 */
export function createFakeCli({ scenario = {}, dir } = {}) {
  const root = dir ?? mkdtempSync(join(tmpdir(), "cligw-fake-"));
  const scenarioPath = join(root, "scenario.json");
  const stateDir = join(root, "state");
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  const readJsonl = (f) => (existsSync(join(stateDir, f)) ? readFileSync(join(stateDir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    bin: FAKE_CLI_PATH,
    dir: root,
    env: { FAKE_CLI_SCENARIO: scenarioPath, FAKE_CLI_STATE: stateDir },
    setScenario: (s) => writeFileSync(scenarioPath, JSON.stringify(s)),
    calls: () => readJsonl("calls.jsonl"),
    pids: () => readJsonl("pids.jsonl")
  };
}

/**
 * In-process adapter for tests and benchmarks. `respond(req, n)` returns a string, an
 * InvokeResult, or throws; default echoes. Records every request in `.requests`.
 */
export function fakeAdapter({ id = "fake", kind = "http", capabilities = {}, respond } = {}) {
  const requests = [];
  const a = defineAdapter({
    id,
    kind,
    capabilities: () => ({ contextWindow: 32000, maxOutput: 4096, structuredOutput: "native", nativeResume: false, streaming: true, tokenFamily: "generic", cost: { billing: "free" }, ...capabilities }),
    async invoke(req, ctx) {
      requests.push(req);
      if (ctx.signal.aborted) throw new GatewayError("cancelled", { code: "CANCELLED" });
      const r = respond ? await respond(req, requests.length - 1, ctx) : `echo: ${req.messages[req.messages.length - 1]?.content ?? ""}`;
      return typeof r === "string" ? { text: r, usage: { input: 10, output: 5 } } : r;
    },
    async *stream(req, ctx) {
      const r = await this.invoke(req, ctx);
      for (const part of String(r.text).match(/.{1,8}/gs) ?? []) yield { type: "text", delta: part };
      yield { type: "result", result: r };
    }
  });
  return { ...a, requests };
}

// Gateway options for tests: memory-only state, no auto-detect, empty env except what is passed.
export function testGatewayOptions({ targets, aliases, adapters = [], env = {}, ...rest } = {}) {
  return { config: { targets, aliases }, adapters, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, detect: false, stateDir: false, sharedStateDir: false, ...rest };
}

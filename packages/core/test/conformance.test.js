// Runs the adapter conformance kit against every shipped adapter (fake CLIs / fake HTTP for CI).
import { after } from "node:test";
import { runAdapterConformance, createFakeCli } from "../src/testing/index.js";
import { createFakeHttp } from "../src/testing/fake-http.js";
import { builtinAdapters } from "../src/adapters/index.js";

const byId = Object.fromEntries(builtinAdapters.map((a) => [a.id, a]));

for (const [id, kind, model] of [["claude", "claude", "haiku"], ["codex", "codex", null], ["agy", "agy", "gemini-test"], ["gemini-cli", "gemini", null], ["opencode", "opencode", null], ["pi", "pi", null]]) {
  const fake = createFakeCli();
  runAdapterConformance({
    adapter: byId[id],
    target: { bin: fake.bin, model, maxPromptChars: 100000 },
    env: { ...fake.env, FAKE_CLI_KIND: kind },
    setMode: (mode) => fake.setScenario({ [kind]: { default: mode } }),
    pids: fake.pids
  });
}

const http = await createFakeHttp();
after(() => http.close());
for (const [id, target] of [
  ["openai-compatible", { baseUrl: `${http.url}/v1`, apiKeyEnv: "CONFORMANCE_KEY", model: "gpt-test", jsonSchema: true }],
  ["deepseek", { baseUrl: http.url, apiKeyEnv: "CONFORMANCE_KEY", model: "deepseek-chat" }],
  ["gemini-api", { baseUrl: `${http.url}/v1beta`, apiKeyEnv: "CONFORMANCE_KEY", model: "gemini-test" }],
  ["ollama", { baseUrl: http.url, model: "llama3.2:3b" }]
]) {
  runAdapterConformance({ adapter: byId[id], target, setMode: http.setMode, name: id });
}

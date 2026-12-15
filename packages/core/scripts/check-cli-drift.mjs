// Drift check for the structured interfaces cli-baton depends on. Runs the installed CLIs with
// --version/--help (and `codex app-server generate-json-schema`): no login, no model calls.
// Used by the nightly CI job against the latest published CLIs.
//   node scripts/check-cli-drift.mjs            check what is installed
//   node scripts/check-cli-drift.mjs --pin      also write fixtures/codex/<version>/app-server-methods.json
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeBin, probeClaude } from "../src/adapters/claude.js";
import { codexBin, probeCodex } from "../src/adapters/codex.js";
import { agyBin, probeAgy } from "../src/adapters/agy.js";
import { runProcess } from "../src/process.js";

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const env = process.env;
const problems = [];
const report = [];

// What cli-baton needs from each tool's structured interface.
const NEEDS = {
  claude: { driver: "stream-json", features: ["nativeResume", "structuredOutput", "streaming"] },
  codex: { driver: "exec-json", features: ["nativeResume", "structuredOutput"] },
  agy: { driver: "json", features: ["nativeResume", "structuredOutput"] }
};
export const CODEX_METHODS = {
  client: ["initialize", "thread/start", "thread/resume", "turn/start", "turn/interrupt", "account/rateLimits/read"],
  server: ["item/completed", "turn/completed", "thread/tokenUsage/updated", "account/rateLimits/updated"],
  requests: ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"]
};

async function check(tool, binFn, probeFn) {
  const bin = binFn(env);
  if (!bin) { report.push(`· ${tool}: not installed`); return null; }
  const cap = await probeFn(bin, env);
  const need = NEEDS[tool];
  const missing = need.features.filter((f) => !cap.features[f]);
  const ok = cap.selected === need.driver && !missing.length;
  report.push(`${ok ? "✓" : "✗"} ${tool} ${cap.version ?? "?"}: driver ${cap.selected}${missing.length ? `, missing ${missing.join(", ")}` : ""}`);
  if (!ok) problems.push(`[FORMAT_CHANGED] ${tool} ${cap.version}: expected driver ${need.driver} with ${need.features.join(", ")}; got ${cap.selected}${missing.length ? ` without ${missing.join(", ")}` : ""}. Update the ${tool} adapter or its probe.`);
  return { bin, cap };
}

async function codexSchema(bin, version, pin) {
  const dir = mkdtempSync(join(tmpdir(), "clibaton-codex-schema-"));
  try {
    const r = await runProcess({ bin, args: ["app-server", "generate-json-schema", "--out", dir], env, timeoutMs: 60000 });
    if (r.code !== 0) { problems.push(`[FORMAT_CHANGED] codex ${version}: app-server generate-json-schema failed: ${r.stderr.slice(-300)}`); return; }
    const methodsOf = (file) => {
      const p = join(dir, file);
      if (!existsSync(p)) return [];
      const j = JSON.parse(readFileSync(p, "utf8"));
      return (j.oneOf ?? j.anyOf ?? []).map((v) => v.properties?.method?.enum?.[0]).filter(Boolean);
    };
    const have = { client: methodsOf("ClientRequest.json"), server: methodsOf("ServerNotification.json"), requests: methodsOf("ServerRequest.json") };
    for (const [kind, list] of Object.entries(CODEX_METHODS)) {
      const missing = list.filter((m) => !have[kind].includes(m));
      if (missing.length) problems.push(`[FORMAT_CHANGED] codex ${version} app-server no longer has ${kind} ${missing.join(", ")}. The app-server driver must be updated; exec --json remains the default.`);
    }
    report.push(`${problems.some((p) => p.includes("app-server no longer")) ? "✗" : "✓"} codex ${version} app-server: ${have.client.length} client methods, ${have.server.length} notifications`);
    if (pin) {
      const out = join(FIXTURES, "codex", version);
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "app-server-methods.json"), JSON.stringify({ version, generatedBy: "codex app-server generate-json-schema", ...have }, null, 1) + "\n");
      report.push(`  pinned fixtures/codex/${version}/app-server-methods.json`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const pin = process.argv.includes("--pin");
await check("claude", claudeBin, probeClaude);
const cx = await check("codex", codexBin, probeCodex);
if (cx?.cap.drivers.find((d) => d.id === "app-server")?.available) await codexSchema(cx.bin, cx.cap.version, pin);
await check("agy", agyBin, probeAgy);
// Every pinned codex version must keep the methods we rely on (guards the fixtures themselves).
const pinnedRoot = join(FIXTURES, "codex");
if (existsSync(pinnedRoot)) for (const v of readdirSync(pinnedRoot)) {
  const f = join(pinnedRoot, v, "app-server-methods.json");
  if (!existsSync(f)) continue;
  const j = JSON.parse(readFileSync(f, "utf8"));
  for (const [kind, list] of Object.entries(CODEX_METHODS)) for (const m of list) if (!j[kind]?.includes(m)) problems.push(`pinned codex ${v} lacks ${kind} ${m}`);
}
console.log(report.join("\n"));
if (problems.length) { console.error("\n" + problems.join("\n")); process.exitCode = 1; } else console.log("\nno drift");

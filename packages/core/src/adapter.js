// The adapter contract. An adapter turns one compiled request into one backend call.
//
//   {
//     id: "claude", kind: "cli" | "http",
//     capabilities(target) -> Capabilities,
//     invoke(req, ctx) -> Promise<InvokeResult>,
//     stream?(req, ctx) -> AsyncIterable<{ type: "text", delta } | { type: "result", result }>,
//     detect?(ctx) -> Promise<DetectedTarget[]>,
//     classifyError?(err, ctx) -> { cls, code?, untilMs? } | undefined,
//     parseReset?(text, now: Date) -> epoch ms | null,
//     quotaSignal?(result) -> { level: "warn" | "critical", reason } | null,
//     health?(ctx) -> Promise<{ ok, details }>
//   }
//
// InvokeRequest: { target, system, messages, prompt, schema, temperature, maxTokens, mode, cwd,
//                  native: { resumeId?, newId? } }
//   `prompt` is system+messages flattened for CLIs; HTTP adapters use system/messages.
//   `native.resumeId` continues the backend's own session; `native.newId` asks the adapter to
//   start one under that id when it can choose ids (claude). Adapters that support resume return
//   the id they used as `nativeId`.
// InvokeResult: { text, usage: { input, output }, usageIsPromptOnly?, nativeId?, model?, quota? }
//
// CLI adapters MUST spawn through ctx.spawn so the gateway can guarantee tree-kill on
// timeout/abort/close. HTTP adapters MUST use ctx.fetch (it carries the abort signal).
import { GatewayError } from "./errors.js";

export const DEFAULT_CAPABILITIES = {
  contextWindow: 128000,
  maxOutput: 8192,
  structuredOutput: "prompt",     // "native" | "prompt"
  nativeResume: false,
  streaming: false,
  agentMode: false,
  // false: in agent mode the CLI applies its own permission settings and may edit files, so
  // cli-baton can't keep it read-only. The gateway then needs allowEdits to use it in agent mode.
  readOnlyAgent: true,
  maxPromptChars: null,
  tokenFamily: "generic",
  cost: { billing: "metered", inputPerM: 0, outputPerM: 0 },
  quotaScope: "target"            // "provider": one wall cools every target of the provider
};

export function capabilitiesOf(adapter, target) {
  const c = { ...DEFAULT_CAPABILITIES, ...(adapter.capabilities?.(target) ?? {}) };
  // Per-target overrides from config win.
  for (const k of ["contextWindow", "maxOutput", "maxPromptChars", "tokenFamily", "quotaScope"]) if (target[k] != null) c[k] = target[k];
  if (target.cost) c.cost = { ...c.cost, ...target.cost };
  return c;
}

/** Validates an adapter object's shape and returns it (frozen). */
export function defineAdapter(adapter) {
  const bad = (m) => { throw new GatewayError(`adapter ${adapter?.id ?? "?"}: ${m}`, { code: "CONFIG_INVALID" }); };
  if (!adapter || typeof adapter !== "object") bad("must be an object");
  if (typeof adapter.id !== "string" || !/^[a-z][a-z0-9-]*$/.test(adapter.id)) bad("id must be lowercase letters, digits and dashes");
  if (!["cli", "http"].includes(adapter.kind)) bad('kind must be "cli" or "http"');
  if (typeof adapter.invoke !== "function") bad("invoke(req, ctx) is required");
  for (const k of ["capabilities", "stream", "detect", "probe", "quota", "classifyError", "parseReset", "quotaSignal", "health"]) {
    if (adapter[k] != null && typeof adapter[k] !== "function") bad(`${k} must be a function`);
  }
  return Object.freeze(adapter);
}

// Helper for adapters: read an env var from the gateway's env.
export const envOf = (ctx, name) => (ctx.env[name] === "" ? undefined : ctx.env[name]);

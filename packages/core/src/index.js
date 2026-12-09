// cli-baton: one call surface over AI CLIs and APIs, with failover, quota-aware cooldowns and
// portable sessions that survive backend switches.
export { createGateway, Gateway } from "./gateway.js";
export { GatewayError, ERROR_CODES, ERROR_CLASSES, classifyError, parseResetTime } from "./errors.js";
export { defineAdapter, DEFAULT_CAPABILITIES } from "./adapter.js";
export { compileContext } from "./context.js";
export { estimateTokens } from "./tokens.js";
export { buildSkeleton, renderHandoff, mergeHandoff } from "./handoff.js";
export { builtinAdapters } from "./adapters/index.js";
export { runProcess, findExecutable } from "./process.js";
export { createRedactor } from "./redact.js";

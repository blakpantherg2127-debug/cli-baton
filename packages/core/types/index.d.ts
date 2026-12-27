// Type definitions for cli-baton.

export type ErrorClass =
  | "transient" | "timeout" | "quota" | "auth" | "bad-output" | "other"
  | "invalid-request" | "config" | "budget" | "cancelled" | "context-overflow" | "stream-interrupted" | "exhausted";

export type ErrorCode =
  | "QUOTA_LIMIT" | "RATE_LIMITED" | "AUTH_REQUIRED" | "INSUFFICIENT_BALANCE" | "MODEL_NOT_FOUND" | "CLI_NOT_FOUND"
  | "API_KEY_CONFLICT" | "BACKEND_UNAVAILABLE" | "NETWORK_UNREACHABLE" | "TIMEOUT" | "OUTPUT_TOO_LARGE" | "BAD_JSON" | "SCHEMA_MISMATCH"
  | "VALIDATION_FAILED" | "EMPTY_OUTPUT" | "PROMPT_TOO_LARGE" | "BACKEND_ERROR" | "INVALID_REQUEST" | "INVALID_SCHEMA"
  | "UNKNOWN_MODEL" | "CONFIG_INVALID" | "NO_TARGETS" | "ADAPTER_MISSING" | "BUDGET_EXCEEDED" | "CANCELLED"
  | "GATEWAY_CLOSED" | "CONTEXT_OVERFLOW" | "STREAM_INTERRUPTED" | "ALL_TARGETS_COOLING" | "ALL_TARGETS_FAILED"
  | "ALL_TARGETS_UNAVAILABLE" | "SESSION_CORRUPT" | "MEMORY_CONFLICT" | "INTERNAL";

export class GatewayError extends Error {
  constructor(message: string, opts?: { cls?: ErrorClass; code?: ErrorCode; hint?: string; untilMs?: number; retryAt?: number; status?: number; target?: string; usage?: Usage; attempts?: Attempt[]; partialText?: string; details?: unknown; cause?: unknown });
  readonly name: "GatewayError";
  /** Error class: decides whether a target cools down and for how long. */
  cls: ErrorClass | null;
  /** Stable code, e.g. "QUOTA_LIMIT". */
  code: ErrorCode | null;
  /** What to do about it. */
  hint: string | null;
  /** Earliest time any attempted target becomes ready again (epoch ms). */
  retryAt?: number;
  untilMs?: number;
  status?: number;
  target?: string;
  attempts?: Attempt[];
  /** Text already streamed before a STREAM_INTERRUPTED failure. */
  partialText?: string;
  details?: unknown;
  toJSON(): Record<string, unknown>;
}

export const ERROR_CODES: Record<ErrorCode, { cls: ErrorClass; hint: string }>;
export const ERROR_CLASSES: ErrorClass[];
export function classifyError(error: unknown, opts?: { now?: number; cooldowns?: Partial<Cooldowns>; parseReset?: (text: string, now: Date) => number | null }): { cls: ErrorClass; code: ErrorCode; untilMs: number | null; parsedReset: boolean; message: string; hint: string | null };
/** Parses provider reset text ("resets 5:10am", "Resets in 163h20m53s", "try again at 4:42 AM", Retry-After) to epoch ms. */
export function parseResetTime(text: string, now?: Date): number | null;

// ---------------------------------------------------------------- config

export interface Cooldowns { transient_ms: number; timeout_ms: number; quota_fallback_ms: number; auth_ms: number }

export interface TargetConfig {
  /** Registered adapter id: claude | codex | agy | gemini-cli | gemini-api | deepseek | openai-compatible | ollama | your own. */
  adapter: string;
  model?: string | null;
  /** Account/provider name; targets sharing it share quota walls (quotaScope "provider") and budgets. Defaults to the adapter id. */
  provider?: string;
  /** Path to the CLI executable (CLI adapters). Defaults to discovery on PATH. */
  bin?: string;
  baseUrl?: string;
  /** Name of the env var that holds the API key (HTTP adapters). */
  apiKeyEnv?: string;
  effort?: string;
  timeoutMs?: number;
  concurrency?: number;
  concurrencyGroup?: string;
  contextWindow?: number;
  maxOutput?: number;
  maxPromptChars?: number;
  tokenFamily?: TokenFamily;
  quotaScope?: "target" | "provider";
  cost?: Partial<Capabilities["cost"]>;
  /** Pass the CLI's API-key env var through instead of refusing (bills the API, not the subscription). */
  allowApiKey?: boolean;
  extraArgs?: string[];
  /** Pin a driver instead of the probed one, e.g. "json" (claude), "app-server" (codex), "text". */
  driver?: string;
  tier?: string;
  tags?: string[];
  [key: string]: unknown;
}

export interface AliasConfig { targets: string[]; system?: string }

export interface GatewayConfig {
  targets?: Record<string, TargetConfig> | Array<TargetConfig & { id: string }>;
  aliases?: Record<string, string[] | AliasConfig>;
  cooldowns?: Partial<Cooldowns>;
  timeouts?: { cli_ms?: number; http_ms?: number };
  concurrency?: { cli?: number; http?: number };
  cache?: { enabled?: boolean; ttl_ms?: number; max_entries?: number };
  budgets?: Record<string, { daily_usd?: number; monthly_usd?: number }>;
  output_reserve_tokens?: number;
  context_safety?: number;
  /** Append a redacted JSONL ledger to <stateDir>/ledger.jsonl. */
  ledger?: boolean;
  session?: { recent_turns?: number; checkpoint_every_turns?: number; enrich?: boolean; summarizer?: string | null };
}

export interface Logger { debug(msg: string): void; info(msg: string): void; warn(msg: string): void; error(msg: string): void }

export interface GatewayOptions {
  /** Config object, or a path to a .json/.yaml file. Default: ./clibaton.config.{json,yaml}, else auto-detect. */
  config?: GatewayConfig | string;
  /** Auto-detect installed CLIs and API keys. Default: true when no targets are configured. */
  detect?: boolean | { adapters?: string[] };
  /** Extra or replacement adapters. */
  adapters?: Adapter[];
  /** Project state (sessions, memory, ledger). Default: <cwd>/.clibaton. false = in memory. */
  stateDir?: string | false;
  /** Machine-wide state (cooldowns, spend). Default: the per-OS user cache dir. false = in memory. */
  sharedStateDir?: string | false;
  cwd?: string;
  /** Environment for adapters (keys, PATH). Default: process.env. Never logged. */
  env?: Record<string, string | undefined>;
  /** Extra secret values to redact. */
  secrets?: string[];
  logger?: Logger;
  now?: () => number;
  routingPolicy?: RoutingPolicy;
}

/** Reorders an alias's targets per slice (never adds targets). cli-baton-learn provides one. */
export interface RoutingPolicy { orderFor(alias: string, slice: string, targets: string[], opts: { explore: boolean }): { order: string[]; explored?: boolean } | null | undefined }

// ---------------------------------------------------------------- calls

export interface Message { role: "system" | "user" | "assistant"; content: string }
export type Input = string | Message[] | { messages: Message[] };

export type ContextKind = "system" | "memory" | "handoff" | "note" | "file" | "tool-result" | "history" | "user";
export interface ContextSource {
  id?: string;
  kind: ContextKind;
  text: string | (() => string | Promise<string>);
  title?: string;
  role?: "user" | "assistant";
  /** Never dropped. If pinned sources alone exceed the budget the call fails with CONTEXT_OVERFLOW. */
  pinned?: boolean;
  /** 0..100; defaults by kind (system/user 100, memory 90, handoff 88, note 80, file 60, tool-result 50, history 40). */
  priority?: number;
  recency?: number;
  /** Smaller renderings, largest first, tried before truncation. */
  variants?: string[];
  summary?: string;
  shrink?: Array<"truncate-middle" | "head" | "tail" | "summary">;
}

export interface ValidateRule { path?: string; length?: number; minLength?: number; maxLength?: number; pattern?: string; flags?: string; nonEmpty?: boolean; equals?: unknown; oneOf?: unknown[] }

export interface RunOptions {
  /** JSON Schema (Draft-07). Native structured output where the backend supports it; always validated. */
  schema?: object;
  validate?: { rules: ValidateRule[] };
  /** Portable session: the gateway keeps the transcript and carries it across backends. */
  sessionId?: string;
  context?: ContextSource[];
  system?: string;
  budget?: { usd?: number; inputTokens?: number };
  /** "agent": the CLI runs in `cwd` with its own tools and permissions (the gateway adds none). */
  mode?: "completion" | "agent";
  cwd?: string;
  /**
   * Agent mode only, opt-in: let the agent edit files in `cwd` without asking, using each vendor's
   * official edit mode (Claude `acceptEdits`, Codex `workspace-write` sandbox, Gemini `auto_edit`,
   * ACP: edit-kind permission requests only). Running commands still follows the agent's own rules.
   */
  allowEdits?: boolean;
  /** Agent mode: a test command (e.g. "npm test") cli-baton runs in `cwd` after each turn; its result is recorded in the session and carried by handoffs. */
  verify?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
  cache?: boolean;
  /** Set false to skip the pre-wall checkpoint for this call. */
  checkpoint?: boolean;
  pinMemory?: boolean;
  /** Labels for events and routing policies; `slice` selects a learned order (default "default"). */
  tags?: { slice?: string; [key: string]: string | undefined };
  /** Set false to never use an exploration order for this call. */
  explore?: boolean;
}

export interface Usage { input: number; output: number; estimated?: boolean }

export interface Attempt {
  target: string;
  outcome: "ok" | "error" | "skipped";
  cls?: ErrorClass | "budget";
  code?: ErrorCode;
  state?: string;
  until?: number | null;
  parsedReset?: boolean;
  reason?: string;
  hint?: string;
  latencyMs?: number;
}

export interface TraceEntry { id: string; kind: ContextKind; action: "kept" | "compacted" | "truncated" | "summarized" | "dropped"; reason: string; tokens: number; fromTokens?: number; score: number }
export interface ContextTrace { budget: number; used: number; pinnedTokens: number; kept: number; compacted: number; truncated: number; summarized: number; dropped: number; family: string; sources: TraceEntry[] }

export interface RunResult<T = unknown> {
  text: string;
  /** Parsed and validated JSON when `schema` or `validate` was given. */
  data?: T;
  target: string;
  model: string | null;
  alias: string | null;
  slice: string;
  /** True when a routing policy put a less-tried target first for exploration. */
  explored: boolean;
  sessionId?: string;
  /** Set when this call continued a session on a different backend. */
  handoff?: { from: string; to: string; tokens: number };
  usage: Usage;
  cost: { usd: number; basis: "reported" | "estimated" | "subscription" | "free" | "cache" };
  attempts: Attempt[];
  trace?: ContextTrace;
  latencyMs: number;
  requestId: string;
  cached: boolean;
}

export type StreamEvent =
  | { type: "text"; delta: string; target: string }
  | { type: "attempt"; target: string; outcome: "error"; cls: ErrorClass; code: ErrorCode }
  | { type: "done"; result: RunResult };

export interface RunStream extends AsyncIterable<StreamEvent> { result: Promise<RunResult> }

export interface TargetStatus {
  target: string; adapter: string; provider: string; model: string | null;
  state: "ready" | "cooling" | "unavailable" | "over-budget" | "unknown";
  until?: number; cls?: string; code?: string; reason?: string;
  capabilities: Capabilities;
}
export interface GatewayStatus {
  targets: TargetStatus[];
  aliases: Array<{ alias: string; targets: string[]; ready: string[]; available: boolean; nextReadyAt: number | null }>;
  detected: Array<{ adapter: string; found: boolean; targets?: string[]; reason?: string }>;
}

export type GatewayEventName = "attempt" | "cooldown" | "handoff" | "checkpoint" | "quota" | "result" | "error" | "*";

/** One quota model for every backend, from official signals (Claude rate_limit_event, Codex account/rateLimits). */
export interface QuotaSnapshot {
  provider: string;
  vendor?: string;
  source: string;
  at: number;
  /** false = the provider says calls are refused until a reset; null = unknown. */
  allowed: boolean | null;
  plan?: string | null;
  windows: Array<{ name: string; usedPercent: number | null; resetsAt: number | null; windowMins?: number | null; status?: string | null }>;
}

/** What the installed version of a CLI supports (probed with --version/--help; no model calls). */
export interface CapabilityRecord {
  adapter?: string;
  tool: string;
  installed: boolean | null;
  bin?: string;
  version?: string | null;
  versionText?: string;
  reason?: string;
  targets?: string[];
  drivers?: Array<{ id: string; available: boolean; reason: string }>;
  selected?: string | null;
  features?: { nativeResume: boolean; structuredOutput: boolean; streaming: boolean; quotaSignal: string | null; agentMode: boolean; acp: boolean };
}
export interface GatewayEvent { type: string; ts: number; [key: string]: unknown }

export interface SessionNote { kind: "goal" | "decision" | "done" | "open" | "next" | "file" | "fact"; text: string; pinned?: boolean }
export interface SessionData {
  id: string; meta: unknown;
  turns: Array<{ role: "user" | "assistant"; text: string; target?: string; ts: number; tokensEst: number }>;
  natives: Record<string, string>;
  notes: Array<SessionNote & { ts: number }>;
  handoffs: unknown[]; checkpoints: unknown[]; lastTarget: string | null;
}
export interface HandoffSections { goal: string | null; decisions: string[]; facts: string[]; done: string[]; open: string[]; files: string[]; next: string | null; earlier: string[]; summary?: string; workspace?: string }

export interface SessionApi {
  get(id: string): SessionData | null;
  list(): Array<{ id: string; bytes?: number; updatedAt?: number; turns?: number }>;
  delete(id: string): boolean;
  /** Pinned facts that every rehydration carries verbatim. */
  note(id: string, note: SessionNote): void;
  handoff(id: string, opts?: { enrich?: boolean; model?: string; signal?: AbortSignal }): Promise<{ sections: HandoffSections; text: string }>;
  /** Raw stored records. */
  records(id: string): unknown[];
  /** A conforming cli-baton/session/1 file (see cli-baton/spec). */
  export(id: string, opts?: { stripPaths?: boolean }): string;
  /** Import a session file, or convert a tool log with from: "claude" | "codex". Validated first. */
  import(text: string, opts?: { id?: string; from?: "claude" | "codex" }): { id: string; records: number; warnings: Array<{ line: number; message: string }> };
}

export interface MemoryApi {
  path: string;
  read(): string | null;
  forTool(tool: "claude" | "codex" | "gemini"): string | null;
  /** Writes CLAUDE.md / AGENTS.md / GEMINI.md. Never overwrites hand-written files; `block` manages a marked section inside them. */
  render(opts?: { tools?: Array<"claude" | "codex" | "gemini">; block?: boolean; dryRun?: boolean }): Array<{ tool: string; file: string; action: string; code?: string; reason?: string }>;
  status(): Array<{ tool: string; file: string; state: string }>;
}

export class Gateway {
  readonly config: { targets: Record<string, TargetConfig & { id: string }>; aliases: Record<string, AliasConfig & { name: string }>; settings: Required<GatewayConfig> };
  readonly detected: GatewayStatus["detected"];
  readonly sessions: SessionApi;
  readonly memory: MemoryApi;
  /** Run one call: alias name or "@target-id". */
  run<T = unknown>(model: string, input: Input, opts?: RunOptions): Promise<RunResult<T>>;
  stream(model: string, input: Input, opts?: RunOptions): RunStream;
  status(): GatewayStatus;
  on(event: GatewayEventName, fn: (event: GatewayEvent) => void): () => void;
  clearCooldown(targetId?: string): void;
  setRoutingPolicy(policy: RoutingPolicy | null): void;
  /** Capability record per installed tool: version, drivers, selected driver, features. */
  doctor(): Promise<CapabilityRecord[]>;
  /** Quota per provider; refresh asks adapters with an official account read (Codex) now. */
  quota(opts?: { refresh?: boolean }): Promise<Array<{ provider: string; adapter: string; snapshot: QuotaSnapshot | null; history: QuotaSnapshot[]; cooldowns: Array<{ target: string; until: number; cls?: string; code?: string }>; error: string | null }>>;
  /** Aborts in-flight calls, kills their process trees and waits for them. */
  close(): Promise<void>;
}

export function createGateway(opts?: GatewayOptions): Promise<Gateway>;

// ---------------------------------------------------------------- adapter SDK

export type TokenFamily = "anthropic" | "openai" | "gemini" | "generic";

export interface Capabilities {
  contextWindow: number;
  maxOutput: number;
  structuredOutput: "native" | "prompt";
  nativeResume: boolean;
  streaming: boolean;
  agentMode: boolean;
  maxPromptChars: number | null;
  tokenFamily: TokenFamily;
  cost: { billing: "metered" | "subscription" | "free"; inputPerM?: number; outputPerM?: number };
  quotaScope: "target" | "provider";
  /** Reported usage covers only our prompt (no hidden CLI system prompt): used to calibrate estimates. */
  usageIsPromptOnly?: boolean;
}

export interface InvokeRequest {
  target: TargetConfig & { id: string };
  system: string;
  messages: Message[];
  /** system + messages flattened for CLIs. */
  prompt: string;
  schema: object | null;
  temperature?: number;
  maxTokens?: number;
  mode: "completion" | "agent";
  cwd: string;
  native: { resumeId?: string; newId?: string };
}

export interface InvokeResult {
  text: string;
  usage: { input: number; output: number };
  nativeId?: string | null;
  model?: string;
  /** Near-limit signal (usage warnings, rate-limit headers): triggers a pre-wall checkpoint. */
  quota?: { level: "warn" | "critical"; reason: string } | null;
  /** Official quota snapshot seen during the call; recorded machine-wide. */
  quotaSnapshot?: QuotaSnapshot | null;
  /** Agent plan/todo list, when the driver exposes it (Claude TodoWrite, Codex todo_list / plan). */
  todos?: Array<{ text: string; status: string }> | null;
  commands?: Array<{ command: string; exitCode: number | null; status: string | null }>;
  fileChanges?: Array<{ path: string; kind: string }>;
  /** Which driver produced the result, e.g. "stream-json", "exec-json", "app-server", "json". */
  driver?: string;
}

export interface ProcessResult { code: number | null; signal: string | null; stdout: string; stderr: string }

export interface InvokeContext {
  env: Record<string, string | undefined>;
  signal: AbortSignal;
  timeoutMs: number;
  now(): number;
  /** Stable neutral working directory for CLIs in completion mode. */
  workDir: string;
  redact(text: string): string;
  log: Logger;
  /** Spawn a process; its whole tree is killed on timeout, abort and gateway close. CLI adapters must use this. */
  spawn(opts: { bin: string; args?: string[]; stdin?: string; cwd?: string; env?: Record<string, string | undefined>; timeoutMs?: number; maxOutputBytes?: number }): Promise<ProcessResult>;
  /** fetch bound to the call's abort signal and timeout. HTTP adapters must use this. */
  fetch: typeof fetch;
  /** A temp dir removed after the attempt. */
  tmpDir(): Promise<string>;
}

export interface DetectedTarget extends Partial<TargetConfig> { id?: string; skip?: string }

export interface Adapter {
  id: string;
  kind: "cli" | "http";
  capabilities?(target: TargetConfig): Partial<Capabilities>;
  invoke(req: InvokeRequest, ctx: InvokeContext): Promise<InvokeResult>;
  stream?(req: InvokeRequest, ctx: InvokeContext): AsyncIterable<{ type: "text"; delta: string } | { type: "result"; result: InvokeResult }>;
  detect?(ctx: InvokeContext): Promise<DetectedTarget[]>;
  classifyError?(err: unknown, ctx: InvokeContext): Partial<{ cls: ErrorClass; code: ErrorCode; untilMs: number }> | undefined;
  parseReset?(text: string, now: Date): number | null;
  /** What the installed version supports. */
  probe?(ctx: InvokeContext, target?: Partial<TargetConfig>): Promise<CapabilityRecord>;
  /** Official quota snapshot without a model call (e.g. Codex account/rateLimits/read). */
  quota?(ctx: InvokeContext, target?: Partial<TargetConfig>): Promise<QuotaSnapshot | null>;
}

export function defineAdapter<A extends Adapter>(adapter: A): Readonly<A>;
export const DEFAULT_CAPABILITIES: Capabilities;
export const builtinAdapters: Adapter[];

// ---------------------------------------------------------------- utilities

export function compileContext(opts: { sources: ContextSource[]; budget: number; family?: TokenFamily }): Promise<{ system: string; messages: Message[]; tokens: number; budget: number; trace: ContextTrace }>;
export function estimateTokens(text: string, family?: TokenFamily): number;
export function buildSkeleton(session: unknown, opts?: { recentTurns?: number; workspace?: string }): HandoffSections;
export function renderHandoff(sections: HandoffSections, opts?: { from?: string; turns?: number; earlier?: boolean; history?: string | { full: string; compact: string } }): string;
export function mergeHandoff(skeleton: HandoffSections, enriched: Partial<HandoffSections> | null): HandoffSections;
export function runProcess(opts: { bin: string; args?: string[]; stdin?: string; timeoutMs?: number; cwd?: string; env?: Record<string, string | undefined>; signal?: AbortSignal; maxOutputBytes?: number; graceMs?: number }): Promise<ProcessResult>;
export function findExecutable(name: string, env?: Record<string, string | undefined>): string | null;
export function createRedactor(opts?: { env?: Record<string, string | undefined>; secrets?: string[] }): (text: string) => string;

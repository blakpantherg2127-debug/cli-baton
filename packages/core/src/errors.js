// Error classes, stable codes with fix hints, and provider reset-time parsing.
//   transient  -> 5xx, overload, network            -> short cooldown, try next target
//   timeout    -> backend exceeded its time limit   -> short cooldown, try next target
//   quota      -> usage/session limits, 429         -> cool down until the parsed reset
//   auth       -> not signed in, 401/403, balance, model missing, CLI missing -> long cooldown
//   bad-output -> invalid JSON / failed validation  -> skip for this request only
//   other      -> anything else                     -> skip for this request only
// Request-level classes (never cool a target): invalid-request, config, budget, cancelled,
// context-overflow, stream-interrupted, exhausted.
import { SELF } from "./self.js";

export const ERROR_CLASSES = ["transient", "timeout", "quota", "auth", "bad-output", "other", "invalid-request", "config", "budget", "cancelled", "context-overflow", "stream-interrupted", "exhausted"];

// code -> { cls, hint }. Every code the gateway can produce is listed here; a test checks that
// each one has a hint and is reachable.
export const ERROR_CODES = {
  QUOTA_LIMIT: { cls: "quota", hint: "The backend's usage limit was reached. The gateway waits until the parsed reset; add more targets to the alias to keep working meanwhile." },
  RATE_LIMITED: { cls: "quota", hint: "The provider is rate-limiting this key. Lower concurrency for this target or add another target to the alias." },
  AUTH_REQUIRED: { cls: "auth", hint: "Sign in to the CLI once interactively (for example `claude` or `codex login`), or check the API key (Gemini CLI: GEMINI_API_KEY)." },
  INSUFFICIENT_BALANCE: { cls: "auth", hint: "The API account has no credit left. Top it up or remove the target from the alias." },
  MODEL_NOT_FOUND: { cls: "auth", hint: `The configured model id is not available to this account. Run \`${SELF} detect\` to list models, then fix the target's \`model\`.` },
  CLI_NOT_FOUND: { cls: "auth", hint: "Install the CLI and make sure it is on PATH, or set its *_BIN environment variable (for example CLAUDE_BIN) to the executable." },
  API_KEY_CONFLICT: { cls: "auth", hint: "An API-key variable is set that would make the CLI bill the API instead of your subscription. Unset it, or use the API adapter on purpose." },
  BACKEND_UNAVAILABLE: { cls: "transient", hint: "The backend is overloaded or unreachable. The gateway retries it after a short cooldown; nothing to do unless it persists." },
  NETWORK_UNREACHABLE: { cls: "transient", hint: "This agent can't reach its company's servers. Check the internet connection, VPN, proxy or firewall; it is tried again after a short wait." },
  TIMEOUT: { cls: "timeout", hint: "The backend took longer than timeoutMs. Raise `timeoutMs`, shorten the input, or prefer a faster target." },
  OUTPUT_TOO_LARGE: { cls: "bad-output", hint: "The CLI printed more than the output cap. Ask for a shorter answer or raise `maxOutputBytes` on the target." },
  BAD_JSON: { cls: "bad-output", hint: "The backend did not return valid JSON. Simplify the schema or move targets with native structured output earlier in the alias." },
  SCHEMA_MISMATCH: { cls: "bad-output", hint: "The JSON did not match the schema. Check the schema, or add an example to the prompt." },
  VALIDATION_FAILED: { cls: "bad-output", hint: "The JSON failed a `validate` rule. Check the rule, or state the constraint in the prompt as well." },
  EMPTY_OUTPUT: { cls: "bad-output", hint: "The backend returned nothing. Try again or check the CLI's own logs." },
  PROMPT_TOO_LARGE: { cls: "other", hint: "The prompt exceeds what this backend accepts (for example a command-line length cap). Use a target with a larger input limit." },
  BACKEND_ERROR: { cls: "other", hint: "The backend reported an error the gateway does not recognize. The message has the backend's own text." },
  INVALID_REQUEST: { cls: "invalid-request", hint: "Fix the call arguments; the message names the field." },
  INVALID_SCHEMA: { cls: "invalid-request", hint: "The JSON Schema could not be compiled (Draft-07). The message names the problem." },
  UNSUPPORTED_MODE: { cls: "invalid-request", hint: "No target here can run this call as asked (agent mode). Add one that can (claude, codex, gemini-cli, or an Antigravity that has `agy acp`), or pass allowEdits where a target needs it; each target's reason says which." },
  UNKNOWN_MODEL: { cls: "invalid-request", hint: "Use an alias from `gw.status().aliases` or `@<target-id>`." },
  CONFIG_INVALID: { cls: "config", hint: "Fix the gateway config; the message names the field and file." },
  NO_TARGETS: { cls: "config", hint: "No backend was found. Install a CLI (claude, codex, agy, gemini), set an API key, or pass `config.targets`." },
  ADAPTER_MISSING: { cls: "config", hint: "A target names an adapter that is not registered. Pass it in `createGateway({ adapters })`." },
  BUDGET_EXCEEDED: { cls: "budget", hint: "The call would exceed the budget. Raise `budget`, shorten the input, or choose a cheaper alias." },
  CANCELLED: { cls: "cancelled", hint: "The caller's AbortSignal fired; the backend process tree was stopped." },
  GATEWAY_CLOSED: { cls: "cancelled", hint: "`gw.close()` was called; create a new gateway to keep going." },
  CONTEXT_OVERFLOW: { cls: "context-overflow", hint: "Pinned context alone exceeds the target's window. Unpin something, shrink a file, or use the `long-context` alias." },
  STREAM_INTERRUPTED: { cls: "stream-interrupted", hint: "The backend failed after text was already streamed, so no failover was attempted. `partialText` has what arrived; retry the call." },
  ALL_TARGETS_COOLING: { cls: "exhausted", hint: "Every target is cooling down or over budget. Wait until `retryAt`, or add another backend to the alias." },
  ALL_TARGETS_FAILED: { cls: "exhausted", hint: "Every target was tried and none produced a valid answer. See `attempts` for each backend's reason." },
  ALL_TARGETS_UNAVAILABLE: { cls: "exhausted", hint: `Every target needs sign-in or is missing. Run \`${SELF} doctor\`.` },
  SESSION_CORRUPT: { cls: "config", hint: "The session file could not be read. Delete it with `gw.sessions.delete(id)` or restore it from version control." },
  MEMORY_CONFLICT: { cls: "config", hint: "The file is hand-written, so it was left alone. Use block mode (`--block`) to manage only a marked section, or delete the file." },
  FORMAT_CHANGED: { cls: "other", hint: `This CLI version prints output cli-baton does not recognize (it was probably updated). cli-baton tried its fallback driver; update cli-baton, or pin a driver with \`driver: \"json\"\` on the target, and run \`${SELF} doctor\`.` },
  INTERNAL: { cls: "other", hint: "This looks like a bug in cli-baton. Please report it with the requestId." }
};

const COOLING_CLASSES = new Set(["transient", "timeout", "quota", "auth"]);
export const coolsTarget = (cls) => COOLING_CLASSES.has(cls);

export class GatewayError extends Error {
  constructor(message, { cls, code, hint, untilMs, retryAt, status, target, usage, attempts, partialText, details, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "GatewayError";
    const known = code ? ERROR_CODES[code] : null;
    this.code = code ?? null;
    this.cls = cls ?? known?.cls ?? null;
    this.hint = hint ?? known?.hint ?? null;
    if (untilMs != null) this.untilMs = untilMs;
    if (retryAt != null) this.retryAt = retryAt;
    if (status != null) this.status = status;
    if (target != null) this.target = target;
    if (usage != null) this.usage = usage;
    if (attempts != null) this.attempts = attempts;
    if (partialText != null) this.partialText = partialText;
    if (details != null) this.details = details;
  }

  toJSON() {
    const out = { name: this.name, cls: this.cls, code: this.code, message: this.message, hint: this.hint };
    for (const k of ["retryAt", "target", "attempts", "partialText", "details"]) if (this[k] != null) out[k] = this[k];
    return out;
  }
}

/**
 * Text for a person: the error, then each target that was tried with its own code, reason and
 * hint. The wrapper's hint alone ("Run doctor") hides the fix the backend actually needs.
 */
export function describeError(e) {
  const lines = [`${e?.code ? `[${e.code}] ` : ""}${e?.message ?? String(e)}`];
  const tried = (e?.attempts ?? []).filter((a) => a && a.reason);
  for (const a of tried) {
    lines.push(`  ${a.target}: ${a.code ?? a.state ?? a.outcome ?? "error"}: ${String(a.reason).replace(/\s+/g, " ").slice(0, 300)}`);
    if (a.hint) lines.push(`    hint: ${a.hint}`);
  }
  if (e?.hint && !tried.some((a) => a.hint === e.hint)) lines.push(`hint: ${e.hint}`);
  return lines.join("\n");
}

export const gatewayError = (code, message, extra = {}) => new GatewayError(message, { code, ...extra });

const BALANCE_RE = /insufficient (?:balance|credits?|funds)|\b402\b|payment required|credit balance|credits? (?:is|are) depleted/i;
const MODEL_RE = /models?[ /].{0,60}(?:does not exist|not found|not supported|is not available|is no longer available)|unknown model|invalid model/i;
const MISSING_RE = /ENOENT|is not recognized as an internal|command not found|could not start/i;
const AUTH_RE = /\b401\b|\b403\b|unauthori[sz]ed|permission denied|invalid api key|api key not valid|not logged in|not signed in|please (?:run|log ?in|sign in)|login required|failed to authenticate|authentication (?:fail(?:s|ed)|required|error)|needs login|invalid x-api-key|requires a newer version|not eligible|eligibility check failed|verify your account|login (?:has )?(?:expired|reached its time limit)|(?:do not|don't) have a valid license|try (?:using the latest version and )?logging in again|set an auth method|client is no longer supported|migrate to the antigravity/i;
const RATE_RE = /\b429\b|rate.?limit|too many requests/i;
const QUOTA_RE = /session limit|usage limit|quota (?:exceeded|reached)|exhausted (?:your|the) (?:daily |monthly )?(?:quota|capacity)|resource has been exhausted|individual quota|resource_exhausted|limit reached|exceeded your (?:\w+ )?(?:quota|premium request)|insufficient_quota|usage exceeded|key limit exceeded|\bper-day\b|out of (?:extra )?(?:credits|usage)|resets? in|(?:will reset|resets) after|try again at|resets? at/i;
const TIMEOUT_RE = /timed? ?out|timeout|deadline exceeded/i;
// What Claude Code and Codex print without a connection (D-292).
const NETWORK_RE = /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\b|waiting for network|can'?t reach the api server|error sending request|network is unreachable/i;
const TRANSIENT_RE = /\b(?:500|502|503|504|529)\b|unavailable|no capacity available|high demand|overloaded|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|socket hang up|fetch failed|internal (?:server )?error|bad gateway/i;

export const DEFAULT_COOLDOWNS = { transient_ms: 300000, timeout_ms: 120000, quota_fallback_ms: 1800000, auth_ms: 600000 };

// Text -> { cls, code }. Order matters: balance before auth (402), quota before transient.
export function classifyText(message) {
  const m = String(message ?? "");
  if (BALANCE_RE.test(m)) return { cls: "auth", code: "INSUFFICIENT_BALANCE" };
  if (QUOTA_RE.test(m)) return { cls: "quota", code: "QUOTA_LIMIT" };
  if (RATE_RE.test(m)) return { cls: "quota", code: "RATE_LIMITED" };
  if (MODEL_RE.test(m)) return { cls: "auth", code: "MODEL_NOT_FOUND" };
  if (MISSING_RE.test(m)) return { cls: "auth", code: "CLI_NOT_FOUND" };
  if (AUTH_RE.test(m)) return { cls: "auth", code: "AUTH_REQUIRED" };
  if (NETWORK_RE.test(m)) return { cls: "transient", code: "NETWORK_UNREACHABLE" };
  if (TIMEOUT_RE.test(m)) return { cls: "timeout", code: "TIMEOUT" };
  if (TRANSIENT_RE.test(m)) return { cls: "transient", code: "BACKEND_UNAVAILABLE" };
  return { cls: "other", code: "BACKEND_ERROR" };
}

// Full classification with cooldown end. `parseReset` lets an adapter supply its own parser;
// it falls back to the core parser when it returns null.
export function classifyError(error, { now = Date.now(), cooldowns = {}, parseReset } = {}) {
  const message = String(error?.message ?? error ?? "");
  const c = { ...DEFAULT_COOLDOWNS, ...cooldowns };
  let { cls, code } = error instanceof GatewayError && error.cls ? { cls: error.cls, code: error.code } : {};
  if (!cls) ({ cls, code } = classifyText(message));
  if (!code) code = classifyText(message).code;
  let untilMs = error?.untilMs ?? null;
  let parsedReset = untilMs != null;
  if (untilMs == null) {
    if (cls === "quota") {
      untilMs = parseReset?.(message, new Date(now)) ?? parseResetTime(message, new Date(now));
      parsedReset = untilMs != null;
      if (untilMs == null) untilMs = now + c.quota_fallback_ms;
    } else if (cls === "transient") untilMs = now + c.transient_ms;
    else if (cls === "timeout") untilMs = now + c.timeout_ms;
    else if (cls === "auth") untilMs = now + c.auth_ms;
  }
  const hint = error?.hint ?? ERROR_CODES[code]?.hint ?? null;
  return { cls, code, untilMs, parsedReset, message, hint };
}

// Returns epoch ms of the reset, or null. `now` is a Date (local time zone is used for
// clock times such as "resets 5:10am" or "try again at 4:42 AM").
export function parseResetTime(text, now = new Date()) {
  const s = String(text ?? "");
  const base = now.getTime();

  // agy: "Resets in 163h20m53s"; also "try again in 2h 5m", "retry in 37.5s"
  const dur = s.match(/(?:resets?|try again|retry|available)\s+(?:in|after)\s+~?((?:\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|min(?:ute)?s?|m|sec(?:ond)?s?|s)(?![a-z])\s*,?\s*(?:and\s+)?)+)/i);
  if (dur) {
    const ms = parseDuration(dur[1]);
    if (ms > 0) return base + ms;
  }

  // Codex / Claude clock times, optional date: "try again at Oct 12th, 2026 4:42 AM", "resets 5:10am"
  const clock = s.match(/(?:try again at|resets?(?: at)?)\s+(?:([A-Z][a-z]{2,8})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?/i);
  if (clock) {
    const [, mon, day, year, hh, mm, ap] = clock;
    let hour = Number(hh) % 12;
    if (ap.toLowerCase() === "p") hour += 12;
    const d = new Date(now);
    d.setSeconds(0, 0);
    if (mon) {
      const mi = monthIndex(mon);
      if (mi >= 0) d.setFullYear(year ? Number(year) : now.getFullYear(), mi, Number(day));
    }
    d.setHours(hour, Number(mm ?? 0), 0, 0);
    if (d.getTime() <= base) {
      if (mon && year) return null; // explicit date in the past: unparseable as a future reset
      if (mon) d.setFullYear(d.getFullYear() + 1);
      else d.setDate(d.getDate() + 1);
    }
    return d.getTime();
  }

  // 24-hour clock: "resets at 17:10"
  const clock24 = s.match(/(?:try again at|resets?(?: at)?)\s+([01]?\d|2[0-3]):([0-5]\d)\b/i);
  if (clock24) {
    const d = new Date(now);
    d.setHours(Number(clock24[1]), Number(clock24[2]), 0, 0);
    if (d.getTime() <= base) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  // What Pi passes on: "Server requested 10800s retry delay", and the company's own fields.
  const sec = s.match(/requested (\d+)s retry delay/i) ?? s.match(/\\?"resets_in_seconds\\?"\s*:\s*(\d+)/), at = s.match(/\\?"resets_at\\?"\s*:\s*(\d{10})\b/);
  if (Number(sec?.[1]) > 0) return base + Number(sec[1]) * 1000;
  if (at && Number(at[1]) * 1000 > base) return Number(at[1]) * 1000;

  // HTTP Retry-After / Gemini RetryInfo
  const ra = s.match(/retry[-_ ]after[=:\s]+(\d+(?:\.\d+)?)\s*s?\b/i) ?? s.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (ra) return base + Math.ceil(Number(ra[1]) * 1000);
  return null;
}

export function parseDuration(text) {
  let ms = 0;
  for (const m of String(text).matchAll(/(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|min(?:ute)?s?|m|sec(?:ond)?s?|s)(?![a-z])/gi)) {
    const n = Number(m[1]);
    const u = m[2].toLowerCase();
    if (u.startsWith("d")) ms += n * 86400000;
    else if (u.startsWith("h")) ms += n * 3600000;
    else if (u === "m" || u.startsWith("min")) ms += n * 60000;
    else ms += n * 1000;
  }
  return Math.round(ms);
}

function monthIndex(name) {
  return ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(name.slice(0, 3).toLowerCase());
}

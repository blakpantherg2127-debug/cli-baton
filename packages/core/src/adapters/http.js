// Shared HTTP helpers for API adapters: JSON requests through ctx.fetch, status -> error code,
// Retry-After and rate-limit headers, and SSE / NDJSON stream readers.
import { GatewayError } from "../errors.js";

export async function requestJson(ctx, url, { method = "POST", headers = {}, body, label }) {
  let res, text;
  try {
    res = await ctx.fetch(url, { method, headers: { "content-type": "application/json", ...headers }, body: body == null ? undefined : JSON.stringify(body) });
    text = await res.text();
  } catch (e) {
    throw networkError(e, ctx, label);
  }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  if (!res.ok) throw httpError(res, json, text, label, ctx);
  return { res, json, text };
}

export async function openStream(ctx, url, { headers = {}, body, label }) {
  let res;
  try {
    res = await ctx.fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  } catch (e) {
    throw networkError(e, ctx, label);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    throw httpError(res, json, text, label, ctx);
  }
  return res;
}

export function networkError(e, ctx, label) {
  if (e instanceof GatewayError) return e;
  if (ctx.signal?.aborted) return ctx.signal.reason instanceof GatewayError ? ctx.signal.reason : new GatewayError(`${label} cancelled`, { code: "CANCELLED" });
  if (e?.name === "TimeoutError") return new GatewayError(`${label} timed out`, { code: "TIMEOUT" });
  return new GatewayError(`${label} request failed: ${e?.cause?.code ?? e?.message ?? e}`, { code: "BACKEND_UNAVAILABLE" });
}

export function httpError(res, json, text, label, ctx) {
  const apiMsg = json?.error?.message ?? json?.message ?? (typeof json?.error === "string" ? json.error : null) ?? String(text ?? "").slice(0, 300);
  const retryAfter = res.headers?.get?.("retry-after");
  const msg = ctx.redact(`${label} failed with HTTP ${res.status}${json?.error?.status ? ` ${json.error.status}` : ""}: ${apiMsg}${retryAfter ? ` (retry-after: ${retryAfter})` : ""}`);
  const s = res.status;
  let code = "BACKEND_ERROR";
  if (s === 401 || s === 403) code = "AUTH_REQUIRED";
  else if (s === 402 || /insufficient[_ ]balance|insufficient[_ ]quota.*billing/i.test(apiMsg)) code = "INSUFFICIENT_BALANCE";
  else if (s === 404) code = "MODEL_NOT_FOUND";
  else if (s === 429) code = /quota|exhausted|limit reached|usage limit/i.test(apiMsg) ? "QUOTA_LIMIT" : "RATE_LIMITED";
  else if (s === 408) code = "TIMEOUT";
  else if (s >= 500) code = "BACKEND_UNAVAILABLE";
  else if (s === 400 && /context length|too long|maximum context|too many tokens/i.test(apiMsg)) code = "PROMPT_TOO_LARGE";
  const err = new GatewayError(msg, { code, status: s });
  const ra = retryAfterMs(retryAfter, ctx.now());
  if (ra && (code === "QUOTA_LIMIT" || code === "RATE_LIMITED")) err.untilMs = ra;
  return err;
}

export function retryAfterMs(value, now = Date.now()) {
  if (!value) return null;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return now + Math.ceil(n * 1000);
  const t = Date.parse(value);
  return Number.isFinite(t) && t > now ? t : null;
}

// x-ratelimit-remaining-{requests,tokens} vs x-ratelimit-limit-*: warn under 10%, critical under 3%.
export function rateLimitSignal(headers) {
  if (!headers?.get) return null;
  let worst = null;
  for (const kind of ["requests", "tokens"]) {
    const rem = Number(headers.get(`x-ratelimit-remaining-${kind}`));
    const lim = Number(headers.get(`x-ratelimit-limit-${kind}`));
    if (!Number.isFinite(rem) || !Number.isFinite(lim) || lim <= 0 || headers.get(`x-ratelimit-remaining-${kind}`) == null) continue;
    const frac = rem / lim;
    const level = frac < 0.03 ? "critical" : frac < 0.1 ? "warn" : null;
    if (level && (!worst || level === "critical")) worst = { level, reason: `${rem}/${lim} ${kind} left in the rate-limit window` };
  }
  return worst;
}

// Server-sent events: yields parsed JSON from `data:` lines until [DONE].
export async function* readSse(res) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try { yield JSON.parse(data); } catch { /* keep-alive or partial noise */ }
    }
  }
}

// Newline-delimited JSON (Ollama).
export async function* readNdjson(res) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) { try { yield JSON.parse(line); } catch { /* ignore */ } }
    }
  }
  if (buf.trim()) { try { yield JSON.parse(buf); } catch { /* ignore */ } }
}

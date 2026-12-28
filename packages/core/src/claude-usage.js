// Claude's usage. First Claude Code is asked for it without a prompt (get_usage, D-318), which costs
// nothing. That is experimental in Claude Code: when it fails, the reading is unknown. Only when you
// refresh it yourself (D-169) does a failed free reading fall back to the smallest call: the cheapest
// Claude model, a one-word answer, no tools, no saved session, at most once a minute per gateway.
import { readClaudeUsage } from "./usage-read.js";
import { claudeBin } from "./adapters/claude.js";

const MIN_INTERVAL_MS = 60000;
const last = new WeakMap();

/** The provider cli-baton files Claude's readings under (the Claude targets' own, "anthropic-subscription" by default). */
export function claudeProvider(gw) {
  const t = Object.values(gw.config?.targets ?? {}).find((x) => x.adapter === "claude");
  return t?.provider ?? "anthropic-subscription";
}

/**
 * The free reading, filed with the gateway's quota history. Returns { ok, target, snapshot } or
 * { ok: false, reason }. `read` is readClaudeUsage (tests pass their own).
 */
export async function readClaudeUsageFree(gw, { read = readClaudeUsage, timeoutMs } = {}) {
  const id = claudeProbeTarget(gw);
  if (!id) return { ok: false, reason: "no Claude target is set up" };
  const t = gw.config.targets[id], env = gw.env ?? process.env;
  const r = await read({ bin: t.bin ?? claudeBin(env), env, ...(timeoutMs ? { timeoutMs } : {}) }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!r.ok) return { ok: false, reason: gw.redact ? gw.redact(r.reason) : r.reason };
  gw.recordQuota(t, r.snapshot);
  return { ok: true, target: id, snapshot: gw.state.quota(t.provider), free: true };
}

/** The Claude target to ask: a Haiku one when there is one, else the first Claude target. */
export function claudeProbeTarget(gw) {
  const targets = Object.entries(gw.config?.targets ?? {}).filter(([, t]) => t.adapter === "claude");
  return (targets.find(([id, t]) => /haiku/i.test(`${id} ${t.model ?? ""}`)) ?? targets[0])?.[0] ?? null;
}

/**
 * One small call to read Claude's usage. Returns { ok, target, snapshot } or { ok: false, reason };
 * `throttled` when the last refresh was under a minute ago (its snapshot is returned).
 */
export async function refreshClaudeUsage(gw, { now = Date.now, minIntervalMs = MIN_INTERVAL_MS, read } = {}) {
  const id = claudeProbeTarget(gw);
  if (!id) return { ok: false, reason: "no Claude target is set up" };
  const free = await readClaudeUsageFree(gw, { read });
  if (free.ok) return free;
  const provider = gw.config.targets[id].provider;
  const prev = last.get(gw);
  if (prev && now() - prev < minIntervalMs) return { ok: true, throttled: true, target: id, snapshot: gw.state.quota(provider) ?? null };
  last.set(gw, now());
  try {
    // Streaming, so the CLI's rate_limit_event arrives; the gateway records it with the result.
    for await (const ev of gw.stream(`@${id}`, "Reply with the single word: ok", { timeoutMs: 120000 })) { if (ev.type === "error") throw Object.assign(new Error(ev.message ?? "the call failed"), ev); }
  } catch (e) {
    // A limit refusal still carries the reading; anything else is a reason to show.
    const snap = gw.state.quota(provider);
    if (snap?.at && snap.at >= last.get(gw)) return { ok: true, target: id, snapshot: snap };
    return { ok: false, reason: gw.redact(String(e?.message ?? e)).slice(0, 200) };
  }
  const snap = gw.state.quota(provider);
  if (!snap?.at || snap.at < last.get(gw)) return { ok: false, reason: "Claude answered without reporting its usage (an older Claude Code, or not signed in with a subscription)" };
  return { ok: true, target: id, snapshot: snap };
}

export const ASK_EVERY_MS = 5 * 60000;

/**
 * Whether the watcher asks Claude Code for its usage now (D-318): every 5 minutes while a Claude Code session
 * wrote its log in the last 5 minutes, or while a `later` task waits; never while cli-baton is paused.
 */
export function shouldAskClaude({ now, lastAsk = null, lastActivity = null, paused = false, laterWaiting = false }) {
  if (paused) return false;
  if (lastAsk != null && now - lastAsk < ASK_EVERY_MS) return false;
  return (lastActivity != null && now - lastActivity < ASK_EVERY_MS) || Boolean(laterWaiting);
}

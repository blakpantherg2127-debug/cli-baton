// Claude's usage, refreshed on request (D-169). Anthropic reports a usage percentage only to a
// running call (rate_limit_event), and Claude Code's own logs carry none, so the only way to know
// it now is one call. This makes the smallest one: the cheapest Claude model, a one-word answer, no
// tools, no saved session. Only on request, and at most once a minute per gateway.

const MIN_INTERVAL_MS = 60000;
const last = new WeakMap();

/** The Claude target to ask: a Haiku one when there is one, else the first Claude target. */
export function claudeProbeTarget(gw) {
  const targets = Object.entries(gw.config?.targets ?? {}).filter(([, t]) => t.adapter === "claude");
  return (targets.find(([id, t]) => /haiku/i.test(`${id} ${t.model ?? ""}`)) ?? targets[0])?.[0] ?? null;
}

/**
 * One small call to read Claude's usage. Returns { ok, target, snapshot } or { ok: false, reason };
 * `throttled` when the last refresh was under a minute ago (its snapshot is returned).
 */
export async function refreshClaudeUsage(gw, { now = Date.now, minIntervalMs = MIN_INTERVAL_MS } = {}) {
  const id = claudeProbeTarget(gw);
  if (!id) return { ok: false, reason: "no Claude target is set up" };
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

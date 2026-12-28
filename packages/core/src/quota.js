// One quota model for every backend, built from official signals:
//   Claude Code  stream-json `rate_limit_event.rate_limit_info` (utilization + resetsAt per window)
//   Codex        app-server `account/rateLimits/read` / `account/rateLimits/updated`
//   HTTP APIs    x-ratelimit-* headers (see adapters/http.js)
// Snapshot: { provider, source, at, allowed: true|false|null, windows: [{ name, usedPercent, resetsAt, windowMins }] }
// `allowed: false` with a future reset means the provider itself says calls will be refused, so
// the gateway cools the target until then instead of spending a call to find out.

export function fromClaudeRateLimit(info, { now = Date.now() } = {}) {
  if (!info || typeof info !== "object") return null;
  const windows = [];
  const push = (name, w) => {
    if (!w) return;
    const used = w.utilization != null ? Math.round(Number(w.utilization) * 100) : null;
    windows.push({ name, usedPercent: used, resetsAt: w.resetsAt ? Number(w.resetsAt) * 1000 : null, status: w.status ?? null });
  };
  // Utilization lives in unifiedWindows (one entry per window); the top level only names the
  // window the status refers to. Fall back to the top level when unifiedWindows is absent.
  const unified = Object.entries(info.unifiedWindows ?? {});
  for (const [name, w] of unified) push(name, w);
  if (!unified.length || (info.rateLimitType && !info.unifiedWindows?.[info.rateLimitType])) push(info.rateLimitType ?? "current", info);
  const status = String(info.status ?? "");
  const allowed = /rejected|blocked|exceeded/.test(status) && !info.isUsingOverage ? false : /allowed/.test(status) ? true : null;
  return { provider: "anthropic", source: "claude rate_limit_event", at: now, allowed, windows };
}

export function fromCodexRateLimits(resp, { now = Date.now() } = {}) {
  if (!resp || typeof resp !== "object") return null;
  const snap = resp.rateLimits ?? resp;
  const windows = [];
  for (const [name, w] of [["primary", snap.primary], ["secondary", snap.secondary]]) {
    if (!w) continue;
    windows.push({ name: w.windowDurationMins ? labelFor(w.windowDurationMins) : name, usedPercent: Number(w.usedPercent ?? 0), resetsAt: w.resetsAt ? Number(w.resetsAt) * 1000 : null, windowMins: w.windowDurationMins ?? null });
  }
  // The protocol says: trust ordinaryUsageAllowed, never infer recovery from percentages.
  const allowed = typeof resp.ordinaryUsageAllowed === "boolean" ? resp.ordinaryUsageAllowed : null;
  // Banked limit resets (D-323): only counted and told, never used.
  const credits = Number(resp.rateLimitResetCredits?.availableCount ?? snap.rateLimitResetCredits?.availableCount);
  return { provider: "openai", source: "codex account/rateLimits", at: now, allowed, plan: snap.planType ?? null, windows, ...(credits > 0 ? { resetCredits: credits } : {}) };
}

function labelFor(mins) {
  if (mins % 10080 === 0) return mins === 10080 ? "weekly" : `${mins / 10080}w`;
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}

/**
 * The window in the way: when refused, the full one that resets last, since every full one has to reset before
 * a call goes through (D-301); else the fullest window. A limit of one model (seven_day_opus) counts only when
 * no general one is full: another model may have room.
 */
export function blockingWindow(snapshot, now = Date.now()) {
  if (!snapshot?.windows?.length) return null;
  const future = snapshot.windows.filter((w) => !w.resetsAt || w.resetsAt > now);
  if (snapshot.allowed === false) {
    const full = future.filter((w) => (w.usedPercent ?? 0) >= 100 || /rejected/.test(w.status ?? ""));
    if (!full.length) return future.sort((a, b) => (a.resetsAt ?? Infinity) - (b.resetsAt ?? Infinity))[0] ?? null;
    const general = full.filter((w) => !/^seven_day_/.test(w.name));
    return (general.length ? general : full).sort((a, b) => (b.resetsAt ?? 0) - (a.resetsAt ?? 0))[0];
  }
  return [...future].sort((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0))[0] ?? null;
}

/** Whether a reading that says neither allowed nor refused shows room: a limit not reset yet, and none of those full. */
export function hasRoom(snapshot, now = Date.now()) {
  const live = (snapshot?.windows ?? []).filter((w) => w.usedPercent != null && (!w.resetsAt || w.resetsAt > now));
  return snapshot?.allowed !== false && live.length > 0 && live.every((w) => w.usedPercent < 100);
}

/** Near-limit signal for pre-wall checkpoints. */
export function quotaLevel(snapshot, now = Date.now()) {
  const w = blockingWindow(snapshot, now);
  if (!w) return null;
  if (snapshot.allowed === false) return { level: "blocked", reason: `${snapshot.provider} ${w.name} window is exhausted until ${w.resetsAt ? new Date(w.resetsAt).toISOString() : "an unknown time"}`, until: w.resetsAt };
  const u = w.usedPercent ?? 0;
  if (u >= 95) return { level: "critical", reason: `${snapshot.provider} ${w.name} window at ${u}%`, until: w.resetsAt };
  if (u >= 75) return { level: "warn", reason: `${snapshot.provider} ${w.name} window at ${u}%`, until: w.resetsAt };
  return null;
}

/**
 * Predicted wall time from a provider's snapshot history: the burn rate of the fullest window over
 * the last `lookbackMs` (only snapshots in the same reset period count). null when the window is
 * not filling, or would reset first.
 */
export function predictFromHistory(history, { now = Date.now(), lookbackMs = 3 * 3600000 } = {}) {
  const cur = history?.[history.length - 1];
  const w = cur && blockingWindow(cur, now);
  if (!w || cur.allowed === false) return null;
  const same = history.filter((s) => now - s.at <= lookbackMs && s.windows?.some((x) => x.name === w.name && (x.resetsAt ?? null) === (w.resetsAt ?? null) && x.usedPercent != null));
  if (same.length < 2) return null;
  return predictWall(same[0], cur);
}

/** Linear burn-rate estimate of when the fullest window hits 100%, from two snapshots. */
export function predictWall(prev, cur) {
  const a = blockingWindow(prev), b = blockingWindow(cur);
  if (!a || !b || a.name !== b.name || b.usedPercent == null || a.usedPercent == null) return null;
  const dt = cur.at - prev.at, du = b.usedPercent - a.usedPercent;
  if (!(dt > 0) || !(du > 0)) return null;
  const at = cur.at + ((100 - b.usedPercent) / du) * dt;
  return b.resetsAt && at > b.resetsAt ? null : at;
}

const RESET_WHERE = {
  codex: "in the Codex app: its profile menu, then the usage summary (\"1 reset available\")",
  claude: "in Claude Code: /usage"
};

/**
 * What to tell about unused limit resets (D-323): "Codex has 2 unused limit resets: you can use one in …; cli-baton
 * never uses one." or null. `tool`: "codex" or "claude"; `snapshot`: its last reading, which says how many.
 */
export function unusedResets(tool, snapshot) {
  const n = Number(snapshot?.resetCredits);
  if (!(n > 0) || !RESET_WHERE[tool]) return null;
  const name = tool === "codex" ? "Codex" : "Claude Code";
  return `${name} has ${n} unused limit reset${n === 1 ? "" : "s"}: you can use one ${RESET_WHERE[tool]}. cli-baton never uses one.`;
}

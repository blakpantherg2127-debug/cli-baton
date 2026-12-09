// Playbooks: map an item error (class / pattern / step) to an action.
// Actions: retry-later (after_minutes, or the gateway's retry_at for "exhausted"),
// skip (with reason), fail, pause (whole job; e.g. auth expired).

// GatewayCallError (src/client.js) -> playbook class. Codes come from cli-baton's server.
const BY_CODE = { ALL_TARGETS_COOLING: "exhausted", BUDGET_EXCEEDED: "exhausted", ALL_TARGETS_UNAVAILABLE: "auth", AUTH_REQUIRED: "auth", ALL_TARGETS_FAILED: "bad-output", GATEWAY_UNREACHABLE: "gateway", UNKNOWN_MODEL: "config", INVALID_REQUEST: "config", INVALID_SCHEMA: "config", CONTEXT_OVERFLOW: "config" };
export function errorFromGateway(e) {
  return { cls: BY_CODE[e.code] ?? (e.cls === "gateway" ? "gateway" : "other"), code: e.code ?? null, message: e.message, retryAt: e.retryAt ?? null, attempts: e.attempts ?? [] };
}

export function matchRule(rule, err) {
  const m = rule.match ?? {};
  if (m.class && m.class !== err.cls) return false;
  if (m.step && m.step !== err.step) return false;
  if (m.pattern && !new RegExp(m.pattern, "i").test(err.message ?? "")) return false;
  return true;
}

// Returns { action, at?, reason, rule }
export function decide(rules, err, { attempts = 1, now = Date.now() } = {}) {
  const rule = rules.find((r) => matchRule(r, err)) ?? { name: "builtin-default", action: "retry-later", after_minutes: 5, max_attempts: 5, then: "fail" };
  const reason = `${rule.reason ?? rule.name ?? rule.action}: ${String(err.message ?? "").split("\n")[0].slice(0, 200)}`;
  let action = rule.action;
  if (action === "retry-later" && rule.max_attempts && attempts >= rule.max_attempts) action = rule.then ?? "fail";
  if (action === "retry-later") {
    const fallback = now + (rule.after_minutes ?? 5) * 60000;
    const at = err.cls === "exhausted" && err.retryAt && err.retryAt > now ? err.retryAt : fallback;
    return { action, at, reason, rule: rule.name };
  }
  return { action, reason, rule: rule.name };
}

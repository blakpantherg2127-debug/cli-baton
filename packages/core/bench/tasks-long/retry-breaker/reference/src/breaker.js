export function createBreaker({ threshold = 5, openMs = 60000, now = Date.now } = {}) {
  let fails = 0, openedAt = null, trial = false;
  return { async run(fn) {
    if (openedAt != null && (trial || now() - openedAt < openMs)) throw Object.assign(new Error("circuit open"), { code: "CIRCUIT_OPEN" });
    const isTrial = openedAt != null; if (isTrial) trial = true;
    try { const v = await fn(); fails = 0; openedAt = null; return v; }
    catch (e) { const caller = e?.status >= 400 && e.status < 500; if (caller) { if (isTrial) { openedAt = null; fails = 0; } } else if (isTrial || ++fails >= threshold) { openedAt = now(); } throw e; }
    finally { if (isTrial) trial = false; }
  } };
}

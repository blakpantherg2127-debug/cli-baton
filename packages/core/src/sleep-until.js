// Waiting for a time on the clock (a limit's reset). A timer alone doesn't count the time the computer slept on
// Linux and macOS: a relay that slept through its reset waited the whole time again after waking (D-344). So
// the wait looks at the clock at least every `stepMs`, and ends at the first look past `until`.

/** Resolves once `now()` reaches `until`, or when `signal` aborts. */
export function sleepUntil(until, signal, { now = Date.now, stepMs = 30000 } = {}) {
  return new Promise((res) => {
    let t = null;
    const step = stepMs > 0 ? stepMs : 30000;
    const done = () => { clearTimeout(t); signal?.removeEventListener("abort", done); res(); };
    // !(left > 0): also a time that isn't a number, which looked again every millisecond, forever.
    const look = () => { const left = until - now(); if (!(left > 0) || signal?.aborted) return done(); t = setTimeout(look, Math.min(left, step)); };
    signal?.addEventListener("abort", done, { once: true });
    look();
  });
}

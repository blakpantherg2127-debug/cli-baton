// Small statistics for bench results: how far a rate from a few runs can be trusted.
// Model-free and dependency-free. Nothing here changes how a run is scored.

/**
 * Wilson score interval for k successes in n trials (95% by default). Unlike k/n ± 1.96·se it
 * stays inside 0–1 and is honest for small n and for 0/n or n/n, which is what a real-agent run
 * of a dozen tasks gives.
 */
export function wilson(k, n, z = 1.959964) {
  if (!n) return { rate: null, lo: null, hi: null };
  const p = k / n, z2 = z * z, den = 1 + z2 / n;
  const mid = (p + z2 / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / den;
  return { rate: p, lo: Math.max(0, mid - half), hi: Math.min(1, mid + half) };
}

/**
 * Exact two-sided McNemar test on paired runs: b runs only the first got right, c only the second.
 * The p-value says how often a difference at least this lopsided would show up by chance if the
 * two were equally good. With few discordant pairs it can't be small, whatever the split.
 */
export function mcnemar(b, c) {
  const n = b + c;
  if (!n) return 1;
  const k = Math.min(b, c);
  let tail = 0;
  for (let i = 0; i <= k; i++) tail += binom(n, i);
  return Math.min(1, (2 * tail) / 2 ** n);
}

function binom(n, k) {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/** "62% (95% range 41–79%)" */
export function rateText(k, n) {
  const w = wilson(k, n);
  if (w.rate == null) return "no runs";
  const pc = (x) => `${Math.round(x * 100)}%`;
  return `${pc(w.rate)} (95% range ${pc(w.lo)}–${pc(w.hi)})`;
}

// The app's sky (D-330): its colours at any hour of the day, and where the sun and the moon are.
// Plain functions, used by the app's page to paint and by the tests to check that the words drawn
// over the sky can be read at every hour, noon included (contrast of at least 4.5:1). The sky is
// deepest at the top, where the words are, and lightest at the horizon, as a real one is. No Node
// import here: the page loads this file as it is.

/** Hour of the day (0 to 24) → the sky's colours at its top, two thirds down, and its horizon. */
export const KEYS = [
  [0, ["#070b24", "#141c4c", "#2a3170"]],
  [4.5, ["#080c28", "#1a2158", "#3b3a7c"]],
  [5.5, ["#0d1440", "#2e3486", "#8c63a6"]],
  [6.5, ["#122054", "#3c4ba0", "#ef9a86"]],
  [7.5, ["#142c70", "#3f6bc0", "#ffcf9e"]],
  [9, ["#13347e", "#2f6cc4", "#b9dcff"]],
  [12, ["#10347f", "#2a6bc6", "#a6d6ff"]],
  [16, ["#12337c", "#2f69c0", "#c4e0ff"]],
  [18, ["#172a6c", "#4b55aa", "#ffb27a"]],
  [19.2, ["#1a1e58", "#5b3f8e", "#ff7d5e"]],
  [20.3, ["#0f1444", "#2e2a70", "#a0507a"]],
  [21.5, ["#080c2c", "#191e56", "#393474"]],
  [24, ["#070b24", "#141c4c", "#2a3170"]]
];
/** Where the three colours sit, from the top (0) to the horizon (1). */
export const STOPS = [0, 0.66, 1];
/** The words over the sky stay in this band, from the top. */
export const TEXT_BAND = 0.46;

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (v) => "#" + v.map((n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0")).join("");
/** Two colours mixed: t = 0 gives a, 1 gives b. */
export function mix(a, b, t) { const x = hex(a), y = hex(b); return toHex(x.map((n, i) => n + (y[i] - n) * t)); }

/** The sky's three colours at an hour of the day (fractional; wraps at 24). */
export function skyAt(hour) {
  const h = ((Number(hour) % 24) + 24) % 24;
  let i = 0;
  while (i < KEYS.length - 2 && h > KEYS[i + 1][0]) i++;
  const [h0, c0] = KEYS[i], [h1, c1] = KEYS[i + 1];
  const t = h1 === h0 ? 0 : (h - h0) / (h1 - h0);
  // Smoothstep, so dawn and dusk ease in and out.
  const s = t * t * (3 - 2 * t);
  return c0.map((c, j) => mix(c, c1[j], s));
}

/** The colour at a height y (0 top, 1 horizon) of a sky's three colours. */
export function colourAt(stops, y) {
  if (y <= STOPS[1]) return mix(stops[0], stops[1], y / STOPS[1]);
  return mix(stops[1], stops[2], (y - STOPS[1]) / (STOPS[2] - STOPS[1]));
}

/** Relative luminance (WCAG 2). */
export function luminance(c) {
  const [r, g, b] = hex(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Contrast ratio of two colours (WCAG 2): 1 to 21. */
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** How light the day is at an hour: 0 at night, 1 at noon, easing through dawn and dusk. */
export function daylight(hour) {
  const h = ((Number(hour) % 24) + 24) % 24;
  if (h < 5.5 || h > 20.5) return 0;
  if (h < 8) return (h - 5.5) / 2.5;
  if (h > 18) return (20.5 - h) / 2.5;
  return 1;
}

/**
 * Where the sun and the moon are at an hour, across (0 left, 1 right) and up (0 at the horizon,
 * 1 at the top). The sun rises at 6:00 and sets at 20:00; the moon has the night. A simple,
 * fixed arc: the app shows the time of day, not an almanac.
 */
export function bodies(hour) {
  const h = ((Number(hour) % 24) + 24) % 24;
  const arc = (t) => ({ x: 0.08 + 0.84 * t, up: Math.sin(Math.PI * t) });
  const sun = h >= 6 && h <= 20 ? { ...arc((h - 6) / 14), shown: true } : { x: 0, up: 0, shown: false };
  const n = h >= 19 ? h - 19 : h + 5; // the moon's night runs from 19:00 to 7:00
  const moon = n <= 12 ? { ...arc(n / 12), shown: true } : { x: 0, up: 0, shown: false };
  return { sun, moon };
}

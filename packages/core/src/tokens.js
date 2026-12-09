// Deterministic token estimates without a tokenizer dependency.
// One pass over UTF-16 code units, counting character classes; per-family coefficients turn the
// counts into tokens. The coefficients are deliberately conservative (they overestimate typical
// prose and code by a few percent) so that a fitted context rarely overflows the real window.
// Real usage reported by backends can refine a per-target factor (see calibrate()).

export const FAMILIES = {
  // tokens per: word run, extra word char beyond the first 4, punctuation char, whitespace run,
  // newline, CJK char, other non-ASCII char
  openai:    { word: 1.0, longWordChars: 0.26, punct: 0.62, space: 0.05, newline: 0.5, cjk: 1.05, other: 0.6 },
  anthropic: { word: 1.05, longWordChars: 0.3, punct: 0.7, space: 0.06, newline: 0.55, cjk: 1.25, other: 0.75 },
  gemini:    { word: 1.0, longWordChars: 0.25, punct: 0.6, space: 0.05, newline: 0.5, cjk: 0.95, other: 0.55 },
  generic:   { word: 1.1, longWordChars: 0.3, punct: 0.72, space: 0.06, newline: 0.6, cjk: 1.3, other: 0.8 }
};
export const SAFETY = 1.08;

/** Counts character classes in one pass. */
export function countClasses(text) {
  const s = String(text ?? "");
  let words = 0, longWordChars = 0, punct = 0, spaces = 0, newlines = 0, cjk = 0, other = 0;
  let run = 0, inSpace = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    // ASCII letters, digits, underscore
    if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95) {
      if (run === 0) words++;
      else if (run >= 4) longWordChars++;
      run++;
      inSpace = false;
      continue;
    }
    run = 0;
    if (c === 10) { newlines++; inSpace = false; continue; }
    if (c === 32 || c === 9 || c === 13) { if (!inSpace) spaces++; inSpace = true; continue; }
    inSpace = false;
    if (c < 128) { punct++; continue; }
    if (c >= 0xd800 && c <= 0xdbff) { other++; i++; continue; }                 // astral: emoji etc.
    if ((c >= 0x3040 && c <= 0x30ff) || (c >= 0x3400 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff)) { cjk++; continue; }
    other++;
  }
  return { words, longWordChars, punct, spaces, newlines, cjk, other, chars: s.length };
}

export function tokensFromCounts(k, family = "generic") {
  const f = FAMILIES[family] ?? FAMILIES.generic;
  const raw = k.words * f.word + k.longWordChars * f.longWordChars + k.punct * f.punct + k.spaces * f.space + k.newlines * f.newline + k.cjk * f.cjk + k.other * f.other;
  return Math.ceil(raw * SAFETY);
}

/** Deterministic estimate for one text. */
export function estimateTokens(text, family = "generic") {
  if (!text) return 0;
  return tokensFromCounts(countClasses(text), family);
}

/**
 * Per-target calibration: keeps a bounded ratio of real/estimated input tokens, learned from
 * reported usage. Only ever raises estimates above the deterministic floor when backends report
 * more than we guessed; never shrinks below 0.8x.
 */
export class Calibration {
  constructor() { this.factors = new Map(); }
  factor(target) { return this.factors.get(target) ?? 1; }
  observe(target, estimated, actual) {
    if (!(estimated > 200) || !(actual > 0)) return;
    const ratio = Math.min(2, Math.max(0.8, actual / estimated));
    const prev = this.factor(target);
    this.factors.set(target, prev + 0.2 * (ratio - prev));
  }
  apply(target, tokens) { return Math.ceil(tokens * this.factor(target)); }
}

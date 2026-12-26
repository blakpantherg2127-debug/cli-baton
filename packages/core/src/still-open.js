// What an agent says it left open, from its last message (D-258).
//
// Tests and the check of what was asked can only show what the code holds. Seen for real on 2026-12-26: a
// relay asked to make an app "ready to show to a real class" ended "Done, every requirement shown to
// hold", while the agent's last message listed the phone checks and the privacy policy as still open. The
// user has to read that in the report, not find it out later. Deterministic: no model call.
const HEADING = /^(?:what(?:['’]s| is) (?:still )?(?:left|open|missing|not done)|still (?:open|to do|left|missing|needed)|(?:remaining|unresolved|outstanding)\b(?: [\w-]+){0,3}|open (?:items?|points?|questions?|issues?|work|tasks?)|left (?:open|to do)|(?:not|n['’]t) (?:yet )?(?:done|finished|checked|verified|tested|covered)|(?:what )?i (?:could(?:n['’]t| not)|did(?:n['’]t| not)) (?:do|check|verify|test|finish)|blockers?)\b/i;
const SENTENCE = /\b(?:still|remains?|(?:is|are)(?: not|n['’]t)(?: yet)?|(?:is|are) not yet)\b[^.!?]{0,20}\b(?:open|unfinished|incomplete|ready|finished|complete)\b(?!-)/i;
const NOTHING = /\b(?:nothing|none|no longer|no (?:[\w-]+ ){0,3}(?:is|are|remains?|left|open))\b/i; // in a sentence
const EMPTY = /^(?:nothing|none|n\/a|no(?: (?:known|open|other|further|remaining|more))*(?: (?:issues?|items?|work|blockers?|problems?|questions?))?[.!]*$)/i; // as an item
// "The file handle is still open" is about the code.
const CODE = /\b(?:files?|handles?|connections?|sockets?|ports?|streams?|modals?|dialogs?|menus?|windows?|tabs?|popups?|panels?|drawers?|databases?|transactions?|brackets?|quotes?)\b/i;
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/;

const plain = (s) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|__/g, "").replace(/^\s*#{1,6}\s+/, "").replace(/\s+/g, " ").trim();
const clip = (s, n = 180) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : s);

/** What the message says is still open: up to `max` short items, or [] when it says nothing is. */
export function stillOpen(text, { max = 6 } = {}) {
  const lines = String(text ?? "").replace(/```[\s\S]*?(?:```|$)/g, "").split(/\r?\n/), out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = plain(lines[i]);
    if (BULLET.test(lines[i]) || !HEADING.test(line)) continue;
    const items = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      if (BULLET.test(lines[j])) items.push(plain(lines[j].replace(BULLET, "")));
      else if (lines[j].trim() && !/^\s+/.test(lines[j])) break;
    }
    if (items.length) i = j - 1;
    else { const rest = line.replace(/^[^:]*:?\s*/, ""); if (line.includes(":") && rest) items.push(rest); }
    out.push(...items);
  }
  // No list: the sentences that say so.
  if (!out.length) for (const l of lines) for (const s of plain(l.replace(BULLET, "")).split(/(?<=[.!?])\s+(?=[A-Z"'(])/)) if (SENTENCE.test(s) && !NOTHING.test(s) && !CODE.test(s)) out.push(s);
  return [...new Set(out.filter((s) => s.length > 3 && !EMPTY.test(s)).map((s) => clip(s.replace(/[.;]+$/, ""))))].slice(0, max);
}

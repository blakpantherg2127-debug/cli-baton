// A relay that stops with a question instead of a failure (D-355): the work passes its tests, and the only
// thing in the way is that it changed what existing tests expect. Whether the goal changes those
// expectations is the user's call, so the user is asked, with each change shown, old and new. Someone
// presses "Accept" on the strength of this list, so it shows everything: a check that was taken out, a test
// that is now skipped and a test file that was deleted come first.

const many = (n, one, other = `${one}s`) => `${n} ${n === 1 ? one : other}`;

/** "it changed what 4 existing tests expect and removed 2 checks" */
export function questionWords(q) {
  const changed = Number(q?.changed ?? q?.tests) || 0, removed = Number(q?.removed) || 0, skipped = Number(q?.skipped) || 0, deleted = Number(q?.deleted) || 0;
  const parts = [];
  if (changed || !(removed || skipped || deleted)) parts.push(`changed what ${many(Math.max(1, changed), "existing test")} expect${Math.max(1, changed) === 1 ? "s" : ""}`);
  if (removed) parts.push(`removed ${many(removed, "check")}`);
  if (skipped) parts.push(`skipped ${many(skipped, "test")}`);
  if (deleted) parts.push(`deleted ${many(deleted, "test file")}`);
  return `it ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}`;
}

/** The correction "Not this way" sends: keep the old expectations, change the code. */
export const NOT_THIS_WAY = "Don't change what the existing tests expect: keep them as they were, and change the code so they pass.";

// "Update the existing test for it" (D-410): the person's own plain words, so that change needs no question. The verb
// has the tests themselves as its object: "change the code so the tests pass" and "fix the tests" ask for no such thing.
const WHICH = "(?:(?:the|that|this|these|those|any|all|its|their|my|our|your|existing|old|current|relevant|related|affected|corresponding|matching|failing|broken|outdated|unit|integration|e2e|end-to-end|snapshot)\\s+)*";
const TEST_NAME = "[\\w./-]+(?:\\.(?:test|spec)\\.\\w+|_test\\.\\w+|\\.snap)|(?:[\\w.-]+/)*test_[\\w-]+\\.py";
const TESTS = `(?:tests?(?:\\s+(?:files?|cases?|suites?))?|specs?|snapshots?|golden\\s+files?|${TEST_NAME})`;
const CHANGE = new RegExp(`(?<!\\b(?:the|an?|our|my|its|their|all|these|those|of)\\s)\\b(?:update|change|adapt|adjust|rewrite|modify|regenerate|replace)\\s+${WHICH}${TESTS}(?![\\w/-])(?!\\s+(?:runner|command|script|setup|config\\w*|framework|coverage|data|names?|env\\w*)\\b)`, "i");
const NOT = /\b(?:don['’]?t|do not|never|not|without|no need to|instead of|rather than|avoid|nor)\b[^.;,]*$/i;
const KEEP = /\b(?:don['’]?t|do not|never|without|must ?n['’]?t|should ?n['’]?t)\b[^.;]*\b(?:chang|updat|edit|touch|modif|alter|break|rewrit)\w*[^.;]*\b(?:tests?|specs?|snapshots?)\b|\b(?:leave|keep)\b[^.;]*\b(?:tests?|specs?|snapshots?)\b[^.;]*\b(?:alone|unchanged|untouched|as (?:it|they) (?:is|are|were|was))\b|\b(?:tests?|specs?|snapshots?)\b[^.;]*\b(?:stay|remain)\b/i;

/**
 * Whether the person asked, in so many words, for existing tests to change: { files: the test files they named }, or
 * null. One sentence that wants them left alone, and it isn't clear any more: then they are asked, as before.
 */
export function asksToChangeTests(texts) {
  const all = (texts ?? []).map((t) => String(t ?? "")), said = all.flatMap((t) => t.split(/(?<=[.!?;])\s+|\n+/));
  if (said.some((s) => KEEP.test(s))) return null;
  const asks = said.some((s) => { const m = CHANGE.exec(s); return m && !NOT.test(s.slice(0, m.index)); });
  return asks ? { files: [...new Set(all.flatMap((t) => t.match(new RegExp(TEST_NAME, "gi")) ?? []).map((f) => f.replace(/^\.?\//, "")))] } : null;
}

/**
 * Whether what changed in the tests that were there is what the person asked for: only in the files they named, when
 * they named some, and no check taken out, skipped or deleted ("update" isn't "remove").
 * @param {string[]} texts the person's own words
 * @param {{files: string[], changes: object|null}} old what `oldTestsStillPass` found
 */
export function testsChangedAsAsked(texts, { files = [], changes = null } = {}) {
  const asked = changes && !changes.removed && !changes.skipped && !changes.deleted ? asksToChangeTests(texts) : null;
  const named = (f) => asked.files.some((n) => f === n || f.endsWith(`/${n}`) || f.split("/").at(-1) === `${n.split("/").at(-1)}.snap`);
  return Boolean(asked) && (!asked.files.length || files.every(named));
}

/** Those changes for the other agent that checks the work (D-410). */
export function changedTestsPart(c) {
  const one = (x) => `- ${x.file}${x.name ? ` (${x.name})` : ""}\n  was: ${x.old ?? ""}\n  now: ${x.new ?? ""}`;
  return `## Existing tests that changed\nThe user asked for it. What they expected before, and now:\n${c.list.map(one).join("\n")}${c.more ? `\n- and ${c.more} more: \`${c.command}\`` : ""}\nIf one of these isn't needed for what was asked, or expects less than before, the requirement that asks for the change isn't met: say which one in \`missing\`.`;
}

// Lines that check nothing: imports, comments, blank lines.
const NOISE = /^(?:import\b|export\s+\*\s+from\b|(?:const|let|var)\s+[\w{}\s,]+=\s*require\(|from\s+\S+\s+import\b|\/\/|\/\*|\*|#(?!\[)|$)/;
const SKIP = /\b(?:(?:it|test|describe)\.(?:skip|todo)|xit|xtest|xdescribe)\s*\(|@pytest\.mark\.skip|@unittest\.skip|#\[ignore\]|\bt\.Skip\(/;
const squash = (l) => l.replace(/\s+/g, "");
const unskip = (l) => squash(l.replace(/\.(?:skip|todo)\b/, "").replace(/\bx(it|test|describe)\b/, "$1"));

/** The part of two long lines that differs, with `around` characters on each side and "…" where text is left out. */
export function differingPart(a, b, around = 40, max = 160) {
  if (a.length <= max && b.length <= max) return [a, b];
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const cut = (x) => {
    const from = Math.max(0, p - around), to = Math.min(x.length, Math.max(x.length - s + around, from + 1));
    const mid = x.slice(from, to);
    const body = mid.length > max ? `${mid.slice(0, max - around)}…${mid.slice(-around)}` : mid;
    return `${from > 0 ? "…" : ""}${body}${to < x.length ? "…" : ""}`;
  };
  return [cut(a), cut(b)];
}

// A snapshot's key is the test's name and a number; the number means nothing to the person (found by hand: "step 1 1").
const snapName = (s) => /exports\[`(.+?)`\]/.exec(String(s ?? ""))?.[1]?.replace(/\s+\d+$/, "") ?? null;

// A line of markup, as the words it shows (found by hand: a snapshot line read `…nowrap"><span>+$0.00</span></div>`).
const TAG = /<\/?[a-z][^<>]*>/gi;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
export function visibleWords(line) {
  const l = String(line ?? "");
  if (!/<\/?[a-z][^<>]*>/i.test(l)) return l;
  return l.replace(/\\"/g, '"').replace(TAG, " ").replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, e) => ENTITIES[e]).replace(/\s+/g, " ").trim();
}

const markup = (line) => (String(line ?? "").match(TAG) ?? []).join("");

/** Where two lines start and stop differing, as [start, end] in each: the part the page marks. */
export function differingMarks(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return [[p, a.length - s], [p, b.length - s]];
}

/**
 * What the work changed in existing test files, from `git diff -U0 <from> HEAD -- <test files>`: each removed
 * check, newly skipped test and deleted test file, then each changed expectation, old and new. Imports,
 * comments and changes of spacing only are left out and not counted. At most `max` are listed; `more` says
 * how many were left off.
 * @returns {{ list: Array<{kind:"removed"|"skipped"|"deleted"|"changed", file:string, old?:string|null, new?:string, name?:string, oldMark?:number[], newMark?:number[]}>, changed:number, removed:number, skipped:number, deleted:number, more:number }}
 */
export function expectationChanges(diffText, { max = 20 } = {}) {
  const found = [];
  let file = null, gone = false, hunkName = null, old = [], neu = [];
  const flush = () => {
    const o = old.filter((l) => !NOISE.test(l)), n = neu.filter((l) => !NOISE.test(l));
    old = []; neu = [];
    if (!file || gone) return;
    // A test that ran before and now is skipped: one skip, not a change and a removal.
    const skipped = n.filter((l) => SKIP.test(l) && !o.some((x) => SKIP.test(x)));
    let left = o, rest = n.filter((l) => !skipped.includes(l));
    for (const l of skipped) {
      const was = left.find((x) => unskip(x) === unskip(l));
      if (was) left = left.filter((x) => x !== was);
      found.push({ kind: "skipped", file, old: was ?? null, new: l });
    }
    // Paired line by line; what is left on the old side is a check that was taken out.
    const pairs = Math.min(left.length, rest.length);
    for (let i = 0; i < pairs; i++) {
      if (squash(left[i]) === squash(rest[i])) continue; // spacing only
      // Markup is shown as its words only when it is the same on both sides: a change in it is never left out.
      let wasWords = visibleWords(left[i]), nowWords = visibleWords(rest[i]);
      if (squash(wasWords) === squash(nowWords) || markup(left[i]) !== markup(rest[i])) { wasWords = left[i]; nowWords = rest[i]; }
      const [a, b] = differingPart(wasWords, nowWords);
      const [oldMark, newMark] = differingMarks(a, b);
      const name = snapName(left[i]) ?? hunkName;
      found.push({ kind: "changed", file, old: a, new: b, oldMark, newMark, ...(name ? { name } : {}) });
    }
    for (const w of left.slice(pairs).map((l) => (file.endsWith(".snap") ? visibleWords(l) || l : l))) found.push({ kind: "removed", file, old: w.length > 160 ? `${w.slice(0, 159)}…` : w });
  };
  for (const l of String(diffText ?? "").split(/\r?\n/)) {
    if (l.startsWith("diff --git ")) { flush(); file = null; gone = false; hunkName = null; continue; }
    if (l.startsWith("deleted file mode")) { gone = true; continue; }
    if (l.startsWith("--- ")) { if (gone) { file = l.slice(4).replace(/^a\//, ""); found.push({ kind: "deleted", file }); } continue; }
    if (l.startsWith("+++ ")) { if (!gone) file = l.slice(4).replace(/^b\//, ""); continue; }
    if (/^(?:index |new file mode|similarity |rename |old mode|new mode)/.test(l)) continue;
    if (l.startsWith("@@")) { flush(); hunkName = snapName(l.replace(/^@@[^@]*@@/, "")); continue; }
    if (l.startsWith("\\")) continue; // "\ No newline at end of file"
    if (l.startsWith("-")) old.push(l.slice(1).trim());
    else if (l.startsWith("+")) neu.push(l.slice(1).trim());
  }
  flush();
  const order = { removed: 0, skipped: 1, deleted: 2, changed: 3 };
  const all = found.map((f, i) => ({ f, i })).sort((x, y) => order[x.f.kind] - order[y.f.kind] || x.i - y.i).map((x) => x.f);
  const count = (k) => all.filter((f) => f.kind === k).length;
  return { list: all.slice(0, max), changed: count("changed"), removed: count("removed"), skipped: count("skipped"), deleted: count("deleted"), more: Math.max(0, all.length - max) };
}

// A relay that stops with a question instead of a failure (D-355): the work passes its tests, and the only
// thing in the way is that it changed what existing tests expect. Whether the goal changes those
// expectations is the user's call, so the user is asked, with each change shown, old and new.

/** "it changed what 4 existing tests expect" */
export function questionWords(q) {
  const n = Math.max(1, Number(q?.tests) || q?.changes?.length || 1);
  return `it changed what ${n} existing test${n === 1 ? "" : "s"} expect${n === 1 ? "s" : ""}`;
}

/** The correction "Not this way" sends: keep the old expectations, change the code. */
export const NOT_THIS_WAY = "Don't change what the existing tests expect: keep them as they were, and change the code so they pass.";

/**
 * The changed expectations in existing test files, old and new, from `git diff -U0 <from> HEAD`: each
 * hunk that replaces lines (a hunk that only adds lines is a new test, not a changed one). At most 20.
 */
export function expectationChanges(diffText) {
  const out = [];
  let file = null, old = [], neu = [];
  const flush = () => { if (file && old.length && neu.length) out.push({ file, old: old.join("\n").slice(0, 400), new: neu.join("\n").slice(0, 400) }); old = []; neu = []; };
  for (const l of String(diffText ?? "").split(/\r?\n/)) {
    if (l.startsWith("+++ ")) { flush(); file = l.slice(4).replace(/^b\//, ""); continue; }
    if (l.startsWith("--- ") || l.startsWith("diff --git ") || l.startsWith("index ")) { flush(); continue; }
    if (l.startsWith("@@")) { flush(); continue; }
    if (l.startsWith("-")) old.push(l.slice(1).trim());
    else if (l.startsWith("+")) neu.push(l.slice(1).trim());
  }
  flush();
  return out.slice(0, 20);
}

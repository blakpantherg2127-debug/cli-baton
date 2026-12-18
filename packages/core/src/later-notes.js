// Notes the work leaves for later: a `TODO`, `FIXME`, `XXX` or `HACK` comment it adds. The agent
// knew something wasn't finished or wasn't right, and the tests passing doesn't say what. Named in
// the summary with each file, line and note, for review, not refused: a TODO can be a fair record of
// what's out of scope (D-126). A "TODO: implement" comment outside tests is a placeholder, which has
// its own note, so it isn't listed here too (D-135).

import { addedLines } from "./suppressions.js";
import { PLACEHOLDER, TESTS } from "./placeholders.js";

// The word inside a comment: after `//`, `#`, `/*`, `*`, `--` or `<!--`, as a word of its own.
export const LATER = /(\/\/|#|\/\*|^\s*\*|--|<!--).*?(^|[^A-Za-z0-9_])(TODO|FIXME|XXX|HACK)([^A-Za-z0-9_]|$)/;
const SKIP = /(^|\/)(node_modules|vendor|dist|build|fixtures?|testdata)\/|\.(md|markdown|rst|txt|json|lock|map|snap|svg|csv)$|\.min\.js$|(^|\/)CHANGELOG|(^|\/)(mocha|chai|jasmine|qunit|sinon|jquery)[^/]*\.js$/i;

/** The comments the work adds that leave something for later: [{ file, line, text }]. */
export async function addedLaterNotes(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => LATER.test(l.text) && !(PLACEHOLDER.test(l.text) && !TESTS.test(l.file)))
    .map((l) => ({ ...l, text: l.text.trim().slice(0, 100) }));
}

/** "lib/a.js:12 `// TODO: handle empty input`", for the summary. */
export function describeLaterNotes(list, max = 5) {
  return list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

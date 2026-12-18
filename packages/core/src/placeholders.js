// Placeholder code the work adds outside its tests: a stub that throws "not implemented", a
// `todo!()`, a "TODO: implement" comment. The tests pass when none of them reaches it, so the work
// can look finished with part of it missing. Abstract methods raise these on purpose, so the
// relay names them in the summary for review instead of refusing them (D-108).

import { addedLines } from "./suppressions.js";

/** A line that is placeholder code, in the languages the relay reads. */
export const PLACEHOLDER = /\bthrow\s+new\s+\w*Error\(\s*["'`](not\s+(yet\s+)?implemented|unimplemented|todo|stub)\b|\braise\s+NotImplementedError\b|\bpanic\(\s*"(not\s+(yet\s+)?implemented|unimplemented|todo)\b|\b(todo|unimplemented)!\(|\bthrow\s+new\s+(UnsupportedOperationException|NotImplementedException)\(\s*\)?|(\/\/|#|\/\*)\s*(TODO|FIXME|XXX)\b[:\s]*(implement|stub|fill\s+in|write\s+this)/i;
export const TESTS = /(^|\/)(tests?|__tests__|spec|specs|testdata|fixtures?)\/|(_test\.go|\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?|_test\.py|_spec\.rb)$|(^|\/)test_[^/]*\.py$/;
const SKIP = /(^|\/)(node_modules|vendor|dist|build)\/|\.(min\.js|map|lock|md|txt|json|rst|adoc)$/;

/** The placeholders the work adds between two revisions, outside tests: [{ file, line, text }]. */
export async function addedPlaceholders(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => !TESTS.test(l.file) && PLACEHOLDER.test(l.text))
    .map((l) => ({ ...l, text: l.text.trim().slice(0, 100) }));
}

/** "lib/x.js:12 `throw new Error(\"not implemented\")`", for the summary. */
export function describePlaceholders(list, max = 5) {
  const shown = list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

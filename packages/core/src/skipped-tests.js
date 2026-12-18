// Tests the work adds but skips: `it.skip(`, `xit(`, `test.todo(`, `@pytest.mark.skip`,
// `@unittest.skip`, `self.skipTest(`, `t.Skip(`, `#[ignore]`, `@Disabled`. A skipped test passes,
// counts for nothing and looks like coverage in review. Skipping one that was already there lowers
// the test count, which the relay already refuses; a new one doesn't, so it is named in the
// summary for review (D-117). Some tests are skipped on purpose (a platform, a slow suite).

import { addedLines } from "./suppressions.js";

/** A line that skips a test, in the test frameworks the relay reads. */
export const SKIP_TEST = /\b(it|test|describe|context|suite|specify)\.(skip|todo)\s*\(|\bx(it|describe|test|context|specify)\s*\(|@pytest\.mark\.(skip|skipif|xfail)\b|@unittest\.(skip|skipIf|skipUnless|expectedFailure)\b|\bself\.skipTest\s*\(|\bpytest\.skip\s*\(|\bt\.Skip(Now|f)?\s*\(|#\[ignore\b|@(Disabled|Ignore)\b|\bskip\s*:\s*true\b/;
const SKIP = /(^|\/)(node_modules|vendor)\/|\.(md|txt|rst|json|lock|map)$/;

/** The lines the work adds between two revisions that skip a test: [{ file, line, text }]. */
export async function addedSkippedTests(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => SKIP_TEST.test(l.text) && !/^\s*(\/\/|#(?!\[)|\*|\/\*)/.test(l.text))
    .map((l) => ({ ...l, text: l.text.trim().slice(0, 100) }));
}

/** "test/a.js:12 `it.skip(\"rotates\", …`", for the summary. */
export function describeSkippedTests(list, max = 5) {
  const shown = list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

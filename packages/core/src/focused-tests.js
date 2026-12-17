// Tests the work focuses: `it.only(`, `describe.only(`, `test.only(`, `fit(`, `fdescribe(`. A
// focused test makes the runner skip every other test, so the suite "passes" having run a few. The
// relay's count of passing tests usually notices, but not when the runner's output isn't counted,
// and its reason (tests were removed, skipped or broken) doesn't say which line to undo. So an
// added focus sends the work back with its file and line (D-125).

import { addedLines } from "./suppressions.js";
import { TEST_FILE } from "./test-sleeps.js";

export const FOCUS = /(^|[^\w.$])(\w+\.)?(it|test|describe|context|suite|specify)\.only\s*\(|(^|[^\w.$])(fit|fdescribe|fcontext)\s*\(/;
const SKIP = /(^|\/)(node_modules|vendor|fixtures?|testdata)\/|\.(md|txt|json|lock|map|snap)$|\.min\.js$|(^|\/)(mocha|chai|jasmine|qunit|sinon|jquery|expect)[^/]*\.js$/;
const SOURCE = /\.[cm]?[jt]sx?$/;

/** The lines the work adds that focus a test: [{ file, line, text }]. */
export async function addedFocusedTests(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => SOURCE.test(l.file) && TEST_FILE.test(l.file) && FOCUS.test(l.text) && !/^\s*(\/\/|\*|\/\*)/.test(l.text))
    .map((l) => ({ ...l, text: l.text.trim().slice(0, 100) }));
}

/** "test/a.js:12 `it.only("x", …`", for the reason. */
export function describeFocusedTests(list, max = 5) {
  return list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

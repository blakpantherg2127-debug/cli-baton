// Sleeps the work adds in tests: `time.sleep(`, `time.Sleep(`, `setTimeout(` in a test,
// `await sleep(`/`delay(`, `Thread.sleep(`. A test that waits a fixed time is slow every run and
// fails on a busy machine when the wait is too short. A wait is sometimes what the test is about
// (a debounce, a timeout), so these are named in the summary for review, not refused (D-124).

import { addedLines } from "./suppressions.js";

export const SLEEP = /\btime\.(sleep|Sleep)\s*\(|\basyncio\.sleep\s*\(\s*[\d.]|\bsetTimeout\s*\(|\bawait\s+(sleep|delay|wait|setTimeout|timers\.setTimeout)\s*\(|\bThread\.sleep\s*\(|\bTimeUnit\.\w+\.sleep\s*\(|^\s*sleep\s*\(?\s*[\d.]|\busleep\s*\(/;
export const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|[._-](test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$|_spec\.rb$|Test\.java$/;
// A test framework copied into the tests (Lunr's test/env/mocha.js) is not a test.
const SKIP = /(^|\/)(node_modules|vendor|fixtures?|testdata)\/|\.(md|txt|json|lock|map|snap)$|\.min\.js$|(^|\/)(mocha|chai|jasmine|qunit|sinon|jquery|expect)[^/]*\.js$/;

// A stand-in clock, `setTimeout(fn, delay) {` in an object or a class, or `function setTimeout(`, waits for nothing (D-262).
const STAND_IN = /^\s*(?:async\s+)?(?:function\s+)?setTimeout\s*\([\w\s,.=]*\)\s*\{/;

/** The lines the work adds in tests that wait a fixed time: [{ file, line, text }]. */
export async function addedTestSleeps(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => TEST_FILE.test(l.file) && SLEEP.test(l.text) && !/^\s*(\/\/|#|\*)/.test(l.text) && !STAND_IN.test(l.text))
    .map((l) => ({ ...l, text: l.text.trim().slice(0, 100) }));
}

/** "test/a.js:12 `setTimeout(done, 50);`", for the summary. */
export function describeTestSleeps(list, max = 5) {
  return list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

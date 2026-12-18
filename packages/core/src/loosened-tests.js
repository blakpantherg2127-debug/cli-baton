// Timeouts and retries the work sets for tests: `this.timeout(`, `jest.setTimeout(`,
// `this.retries(`, `jest.retryTimes(`, `@pytest.mark.flaky`, `testTimeout:`, `--timeout`,
// `-timeout` and `--reruns` on a test command. A slower or flaky change passes once its test is
// given longer or another try, and nothing else says so. Raising a timeout is sometimes right,
// so these are named in the summary for review, not refused (D-121).

import { addedLines } from "./suppressions.js";

export const LOOSENED = /\bthis\.(timeout|retries|slow)\s*\(\s*\d|\b(jest|vi)\.(setTimeout|retryTimes)\s*\(|\b(testTimeout|hookTimeout|retries|retry)\s*:\s*\d|"(timeout|retries|testTimeout)"\s*:\s*\d|\{\s*(timeout|retry)\s*:\s*\d[\d_]*\s*\}|@pytest\.mark\.(flaky|timeout)\b|@flaky\b|\bpytest\.mark\.(flaky|timeout)\(|(^|\s)--(timeout|reruns|retries|retry)[=\s]+\d|(^|\s)-(timeout)[=\s]+\d|\.Retry\(\d|@RepeatedTest\b|@Timeout\b/;
// Where test timeouts and retries live: test files, test runner configuration, package.json,
// Makefiles and CI.
const WHERE = /(^|\/)(tests?|__tests__|spec|specs)\/|[._-](test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$|(^|\/)(\.mocharc[^/]*|jest\.config[^/]*|vitest\.config[^/]*|vite\.config[^/]*|pytest\.ini|setup\.cfg|tox\.ini|pyproject\.toml|package\.json|Makefile|[^/]*\.mk|conftest\.py)$|(^|\/)\.github\/workflows\//;
const SKIP = /(^|\/)(node_modules|vendor)\/|\.(md|txt|lock|map)$/;

/** The lines the work adds that give tests longer or another try: [{ file, line, text }]. */
export async function addedLoosenedTests(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => WHERE.test(l.file) && LOOSENED.test(l.text) && !/^\s*(\/\/|#(?!\[)|\*)/.test(l.text))
    .map((l) => ({ ...l, text: l.text.trim().slice(0, 100) }));
}

/** "test/a.js:12 `this.timeout(60000);`", for the summary. */
export function describeLoosenedTests(list, max = 5) {
  return list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

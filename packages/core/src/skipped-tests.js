// Tests the work adds but skips: `it.skip(`, `xit(`, `test.todo(`, `@pytest.mark.skip`,
// `@unittest.skip`, `self.skipTest(`, `t.Skip(`, `#[ignore]`, `@Disabled`. A skipped test passes,
// counts for nothing and looks like coverage in review. Skipping one that was already there lowers
// the test count, which the relay already refuses; a new one doesn't, so it is named in the
// summary for review (D-117). Some tests are skipped on purpose (a platform, a slow suite): a skip
// that depends on a condition (`@unittest.skipIf`/`skipUnless`, `@pytest.mark.skipif`, or a
// `self.skipTest(`, `pytest.skip(` or `t.Skip(` under an `if`, `else` or `except`) runs where the
// condition allows, and isn't listed (D-135).

import { addedLines } from "./suppressions.js";
import { runProcess } from "./process.js";

/** A line that skips a test, in the test frameworks the relay reads. */
export const SKIP_TEST = /\b(it|test|describe|context|suite|specify)\.(skip|todo)\s*\(|\bx(it|describe|test|context|specify)\s*\(|@pytest\.mark\.(skip|skipif|xfail)\b|@unittest\.(skip|skipIf|skipUnless|expectedFailure)\b|\bself\.skipTest\s*\(|\bpytest\.skip\s*\(|\bt\.Skip(Now|f)?\s*\(|#\[ignore\b|@(Disabled|Ignore)\b|\bskip\s*:\s*true\b/;
const SKIP = /(^|\/)(node_modules|vendor)\/|\.(md|txt|rst|json|lock|map)$/;

/** The lines the work adds between two revisions that skip a test: [{ file, line, text }]. */
export async function addedSkippedTests(cwd, from, to = "HEAD", { signal } = {}) {
  const lines = (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => SKIP_TEST.test(l.text) && !/^\s*(\/\/|#(?!\[)|\*|\/\*)/.test(l.text) && !CONDITIONAL_SKIP.test(l.text));
  const out = [], files = new Map();
  for (const l of lines) {
    if (SKIP_CALL.test(l.text)) {
      if (!files.has(l.file)) {
        const r = await runProcess({ bin: "git", args: ["show", `${to}:${l.file}`], cwd, timeoutMs: 30000, signal }).catch(() => null);
        files.set(l.file, r?.code === 0 ? String(r.stdout).split(/\r?\n/) : null);
      }
      if (underCondition(files.get(l.file), l.line)) continue;
    }
    out.push({ ...l, text: l.text.trim().slice(0, 100) });
  }
  return out;
}

/** A skip that names its own condition. */
const CONDITIONAL_SKIP = /@unittest\.(skipIf|skipUnless)\b|@pytest\.mark\.skipif\b/;
/** A skip made by a call inside the test, which can sit under a condition. */
const SKIP_CALL = /\bself\.skipTest\s*\(|\bpytest\.skip\s*\(|\bt\.Skip(Now|f)?\s*\(/;

/**
 * Whether line `n` (1-based) of a file sits under an `if`, `elif`, `else`, `except` or `catch`:
 * the nearest line above it with less indentation opens one.
 */
export function underCondition(lines, n) {
  if (!lines || !lines[n - 1]) return false;
  const indent = (s) => s.match(/^\s*/)[0].replace(/\t/g, "    ").length;
  const own = indent(lines[n - 1]);
  for (let i = n - 2; i >= 0; i--) {
    const s = lines[i];
    if (!s.trim() || indent(s) >= own) continue;
    return /^\s*(\}\s*)?(if|elif|else|except|catch)\b/.test(s);
  }
  return false;
}

/** "test/a.js:12 `it.skip(\"rotates\", …`", for the summary. */
export function describeSkippedTests(list, max = 5) {
  const shown = list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

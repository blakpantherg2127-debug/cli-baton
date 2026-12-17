// Output the work adds that looks left over from debugging: `console.log(x)` in library code,
// `print(` in a Python module, `fmt.Println` outside a command, `dbg!`. The tests pass, and every
// caller of the library then gets the line on its own output. Programs print on purpose, so
// these are named in the summary for review, not refused, and commands, scripts, examples and
// tests aren't read (D-112).

import { addedLines } from "./suppressions.js";

/** A line that writes debug output, in the languages the relay reads. */
export const DEBUG_OUTPUT = /^\s*(console\.(log|debug|dir|trace)\s*\(|print\s*\(|pprint\s*\(|fmt\.Print(ln|f)?\s*\(|log\.Print(ln|f)?\s*\(|println!\s*\(|eprintln!\s*\(|dbg!\s*\(|System\.(out|err)\.print(ln)?\s*\(|var_dump\s*\(|print_r\s*\(|pp\s+\S|puts\s+\S)/;
/** Files that print on purpose: tests, commands, scripts, examples, benchmarks and docs. */
export const NOT_LIBRARY = /(^|\/)(tests?|__tests__|spec|specs|testdata|fixtures?|bin|cmd|cli|scripts?|tools?|examples?|demos?|bench(marks?)?|docs?)\/|(_test\.go|\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?|_test\.py|_spec\.rb)$|(^|\/)(test_[^/]*\.py|main\.go|__main__\.py|cli\.[cm]?[jt]s|setup\.py|conftest\.py|Makefile|[^/]*\.config\.[cm]?js)$/;
const SKIP = /(^|\/)(node_modules|vendor|dist|build)\/|\.(min\.js|map|lock|md|txt|json|rst|adoc|ya?ml|toml|html?|sh)$/;
/** A line inside a comment is not output. */
const COMMENT = /^\s*(\/\/|#|\*|\/\*)/;

/** The debug output the work adds between two revisions, in library code: [{ file, line, text }]. */
export async function addedDebugOutput(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => !NOT_LIBRARY.test(l.file) && !COMMENT.test(l.text) && DEBUG_OUTPUT.test(l.text))
    .map((l) => ({ ...l, text: l.text.trim().slice(0, 100) }));
}

/** "index.js:12 `console.log(x)`", for the summary. */
export function describeDebugOutput(list, max = 5) {
  const shown = list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

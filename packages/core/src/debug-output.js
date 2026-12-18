// Output the work adds that looks left over from debugging: `console.log(x)` in library code,
// `print(` in a Python module, `fmt.Println` outside a command, `dbg!`. The tests pass, and every
// caller of the library then gets the line on its own output. Programs print on purpose, so
// these are named in the summary for review, not refused, and commands, scripts, examples and
// tests aren't read (D-112). A module that reads its own command line (argparse, `sys.argv`,
// `process.argv`, `flag.Parse`, `os.Args`, commander, yargs) is a program too, and a print that
// names the stream it writes to (`file=sys.stderr`) is a message on purpose: neither is listed
// (D-135).

import { addedLines } from "./suppressions.js";
import { runProcess } from "./process.js";

/** A line that writes debug output, in the languages the relay reads. */
export const DEBUG_OUTPUT = /^\s*(console\.(log|debug|dir|trace)\s*\(|print\s*\(|pprint\s*\(|fmt\.Print(ln|f)?\s*\(|log\.Print(ln|f)?\s*\(|println!\s*\(|eprintln!\s*\(|dbg!\s*\(|System\.(out|err)\.print(ln)?\s*\(|var_dump\s*\(|print_r\s*\(|pp\s+(?!:?=)\S|puts\s+(?!:?=)\S)/;
/** Files that print on purpose: tests, commands, scripts, examples, benchmarks and docs. */
export const NOT_LIBRARY = /(^|\/)(tests?|__tests__|spec|specs|testdata|fixtures?|bin|cmd|cli|scripts?|tools?|examples?|demos?|bench(marks?)?|docs?)\/|(_test\.go|\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?|_test\.py|_spec\.rb)$|(^|\/)(test_[^/]*\.py|main\.go|__main__\.py|cli\.[cm]?[jt]s|setup\.py|conftest\.py|Makefile|[^/]*\.config\.[cm]?js)$/;
const SKIP = /(^|\/)(node_modules|vendor|dist|build)\/|\.(min\.js|map|lock|md|txt|json|rst|adoc|ya?ml|toml|html?|sh)$/;
/** A line inside a comment is not output. */
const COMMENT = /^\s*(\/\/|#|\*|\/\*)/;

/** The debug output the work adds between two revisions, in library code: [{ file, line, text }]. */
export async function addedDebugOutput(cwd, from, to = "HEAD", { signal } = {}) {
  const lines = (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => !NOT_LIBRARY.test(l.file) && !COMMENT.test(l.text) && DEBUG_OUTPUT.test(l.text));
  const out = [], files = new Map();
  for (const l of lines) {
    if (!files.has(l.file)) {
      const r = await runProcess({ bin: "git", args: ["show", `${to}:${l.file}`], cwd, timeoutMs: 30000, signal }).catch(() => null);
      files.set(l.file, r?.code === 0 ? String(r.stdout) : null);
    }
    const text = files.get(l.file);
    if (text !== null && (PROGRAM.test(text) || namesStream(text.split(/\r?\n/), l.line))) continue;
    out.push({ ...l, text: l.text.trim().slice(0, 100) });
  }
  return out;
}

/** A module that reads its own command line: a program, whose output is on purpose. */
export const PROGRAM = /\b(argparse|optparse|ArgumentParser|OptionParser|sys\.argv|process\.argv|flag\.Parse\s*\(|os\.Args\b|getopt)\b|require\(\s*["'](commander|yargs|minimist|meow)["']\s*\)|from\s+["'](commander|yargs|minimist|meow)["']/;

/** Whether the print call that starts on line `n` (1-based) names its stream, within its parentheses. */
export function namesStream(lines, n) {
  let depth = 0, call = "";
  for (let i = n - 1; i < Math.min(lines.length, n + 15); i++) {
    call += `${lines[i]}\n`;
    for (const c of lines[i]) { if (c === "(") depth++; else if (c === ")") depth--; }
    if (depth <= 0) break;
  }
  return /\bfile\s*=\s*sys\.(stderr|stdout)\b/.test(call);
}

/** "index.js:12 `console.log(x)`", for the summary. */
export function describeDebugOutput(list, max = 5) {
  const shown = list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

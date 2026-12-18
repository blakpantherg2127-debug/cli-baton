// New tests that check nothing: a test the work adds whose body has no assertion, expectation or
// failure call. It passes whatever the code does and adds to the count, like a skipped one. A
// test can assert through a helper, so these are named in the summary for review, not refused
// (D-120).

import { runProcess } from "./process.js";
import { addedLines } from "./suppressions.js";

const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|[._-](test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$/;
const SKIP = /(^|\/)(node_modules|vendor)\/|\.(md|txt|json|lock|map|snap)$/;
// Where a test starts, by language.
const JS_START = /^\s*(it|test|specify)\s*\(\s*(['"`])(.*?)\2\s*,/;
const GO_START = /^func (Test\w*)\(\s*(\w+)\s+\*testing\.T\s*\)\s*\{/;
const PY_START = /^(\s*)(?:async\s+)?def (test\w*)\s*\(/;
// What checks something inside a test body.
const CHECKS = /\b(assert\w*|expect\w*|should|must\w*|fail\w*|Fatal\w*|Error\w*|raises|throws|rejects|toThrow\w*|verify\w*)\b|\b(ok|equal|deepEqual|strictEqual|deepStrictEqual|notEqual|match|check\w*|is|same)\s*\(|\brequire\.\w+|\bthrow\b|\braise\b|\.Run\(|\bt\.(Skip|Parallel)\w*\(|\.(skip|todo)\(/;
// A helper whose name says it checks: `self._ExpectedWarnings(`, `checkList(`, `verifySorted(`.
const HELPER = /(^|[^a-z0-9])_?(assert|expect|check|verify|ensure)\w*\s*\(/i;

/** The test's body text from the line it starts on: braces for JavaScript and Go, indentation for Python. */
export function testBody(lines, i, lang) {
  if (lang === "py") {
    const indent = PY_START.exec(lines[i])[1].length, out = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() && lines[j].search(/\S/) <= indent) break;
      out.push(lines[j]);
    }
    return out.join("\n");
  }
  let depth = 0, started = false, out = "";
  for (let j = i; j < lines.length; j++) {
    const line = lines[j].replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, "");
    for (const ch of line) {
      if (ch === "{") { depth++; started = true; continue; }
      if (ch === "}") { depth--; if (started && depth === 0) return out; continue; }
      if (started && depth > 0) out += ch;
    }
    out += "\n";
  }
  return out;
}

/** The tests the work adds that check nothing: [{ file, line, name }]. */
export async function addedEmptyTests(cwd, from, to = "HEAD", { signal } = {}) {
  const added = (await addedLines(cwd, from, to, { signal, skip: SKIP })).filter((l) => TEST_FILE.test(l.file));
  const byFile = new Map();
  for (const l of added) {
    const lang = l.file.endsWith(".go") ? "go" : l.file.endsWith(".py") ? "py" : "js";
    const m = (lang === "go" ? GO_START : lang === "py" ? PY_START : JS_START).exec(l.text);
    if (m) (byFile.get(l.file) ?? byFile.set(l.file, []).get(l.file)).push({ line: l.line, lang, name: lang === "go" ? m[1] : lang === "py" ? m[2] : m[3] });
  }
  const out = [];
  for (const [file, starts] of byFile) {
    const r = await runProcess({ bin: "git", args: ["show", `${to}:${file}`], cwd, timeoutMs: 30000, signal }).catch(() => null);
    if (r?.code !== 0) continue;
    const lines = String(r.stdout).split(/\r?\n/);
    for (const s of starts) {
      const body = testBody(lines, s.line - 1, s.lang);
      // A Go test that hands t to a helper may assert there.
      if (CHECKS.test(body) || HELPER.test(body) || (s.lang === "go" && /\w\(\s*t\s*[,)]/.test(body))) continue;
      out.push({ file, line: s.line, name: s.name.slice(0, 80) });
    }
  }
  return out;
}

/** "test/a.js:12 \"rotates\"", for the summary. */
export function describeEmptyTests(list, max = 5) {
  return list.slice(0, max).map((t) => `${t.file}:${t.line} "${t.name}"`).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

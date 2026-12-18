// Public names a relay's work removes: functions, methods, classes and exports that were in the
// project's source at the start and are gone at the end, so the summary can name each one for
// review. Tests pass without them whenever nothing tests them, yet code outside the project may
// call them. Read from the files at two commits, never from an agent's words.
import { extname } from "node:path";
import { runProcess } from "./process.js";

/** Whether a path looks like a test file, in the languages whose runners the relay reads. */
export const TEST_FILE = /(^|\/)(tests?|__tests__|specs?)\/|(^|\/)tests?\.py$|[._-](test|spec)\.[cm]?[jt]sx?$|_test\.(go|py|rb|exs?)$|(^|\/)test_[^/]+\.py$|_spec\.rb$/i;
/**
 * Whether a path holds what tests compare against, outside a test folder: Jest's `__snapshots__`
 * beside the code, Go's `testdata`, fixtures and golden files.
 */
export const TEST_DATA = /(^|\/)(__snapshots__|testdata|test-?data|fixtures|goldens?|golden-?files)\/|\.(snap|golden)$/i;

const JS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"]);
const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "function", "return", "constructor"]);

/** Public names defined in a JavaScript or TypeScript file. */
export function jsNames(text) {
  const out = new Set();
  let cls = null;
  for (const line of text.split(/\r?\n/)) {
    let m;
    // Foo.prototype.bar = …, lunr.Set.prototype.bar = …, Foo.bar = function …
    if ((m = /^\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.prototype\.[A-Za-z$][\w$]*)\s*=(?!=)/.exec(line))) out.add(m[1]);
    // Foo.bar = function …, lunr.Set.complete = function …: a capitalized name before the last dot.
    else if ((m = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.[A-Za-z$][\w$]*)\s*=\s*(?:async\s+)?function\b/.exec(line)) && m[1].split(".").slice(0, -1).some((p) => /^[A-Z]/.test(p))) out.add(m[1]);
    else if ((m = /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=(?!=)/.exec(line))) out.add(m[1]);
    else if ((m = /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      out.add(m[1]);
      if (/\bclass\s/.test(line)) cls = m[1];
    } else if ((m = /^export\s*\{([^}]*)\}/.exec(line))) {
      for (const part of m[1].split(",")) { const n = part.trim().split(/\s+as\s+/).pop()?.trim(); if (n && /^[A-Za-z_$][\w$]*$/.test(n)) out.add(n); }
    } else if (/^\S/.test(line)) cls = /^(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line)?.[1] ?? (/^\}/.test(line) ? null : cls);
    // A method of a top-level class (exported, or by module.exports later): two spaces in, a name and its parameters.
    if (cls && (m = /^ {2}(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z$][\w$]*)\s*\([^)]*\)\s*\{/.exec(line)) && !KEYWORDS.has(m[1]) && !line.includes("private ")) out.add(`${cls}.${m[1]}`);
  }
  return out;
}

/** Exported names in a Go file: functions, methods (Type.Method) and types. */
export function goNames(text) {
  const out = new Set();
  for (const line of text.split(/\r?\n/)) {
    let m;
    if ((m = /^func\s+\(\s*\w*\s*\*?\s*([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*\)\s*([A-Z]\w*)\s*[[(]/.exec(line))) { if (/^[A-Z]/.test(m[1])) out.add(`${m[1]}.${m[2]}`); }
    else if ((m = /^func\s+([A-Z]\w*)\s*[[(]/.exec(line))) out.add(m[1]);
    else if ((m = /^type\s+([A-Z]\w*)\b/.exec(line))) out.add(m[1]);
  }
  return out;
}

/** Public names in a Python file: functions, classes and their methods (Class.method); names starting with _ are private, dunder methods aren't. */
export function pyNames(text) {
  const out = new Set();
  let cls = null;
  const pub = (n) => !n.startsWith("_") || /^__\w+__$/.test(n);
  for (const line of text.split(/\r?\n/)) {
    let m;
    if ((m = /^class\s+([A-Za-z_]\w*)/.exec(line))) { cls = pub(m[1]) ? m[1] : null; if (cls) out.add(cls); }
    else if ((m = /^(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(line))) { cls = null; if (pub(m[1])) out.add(m[1]); }
    else if (/^\S/.test(line) && !/^[#@)\]}]/.test(line)) cls = null;
    else if (cls && (m = /^ {4}(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(line)) && pub(m[1]) && m[1] !== "__init__") out.add(`${cls}.${m[1]}`);
  }
  return out;
}

/** Public items in a Rust file: pub fn, struct, enum and trait names. */
export function rustNames(text) {
  const out = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*pub\s+(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait)\s+([A-Za-z_]\w*)/.exec(line);
    if (m) out.add(m[1]);
  }
  return out;
}

/** The reader for a source file, or null for files whose names aren't read (tests among them). */
export function namesReader(file) {
  if (TEST_FILE.test(file) || /(^|\/)(node_modules|vendor|dist|build|docs?)\//.test(file) || /\.d\.ts$|\.min\.js$/.test(file) || /(^|\/)internal\/.*\.go$/.test(file)) return null;
  const ext = extname(file);
  if (JS.has(ext)) return jsNames;
  if (ext === ".go") return goNames;
  if (ext === ".py") return pyNames;
  if (ext === ".rs") return rustNames;
  return null;
}

const show = async (cwd, rev, file, signal) => {
  const r = await runProcess({ bin: "git", args: ["show", `${rev}:${file}`], cwd, timeoutMs: 15000, signal }).catch(() => null);
  return r?.code === 0 ? r.stdout : "";
};

/**
 * Public names that `from` defines in source files and `to` no longer defines anywhere it was
 * changed: [{ name, file }]. A name moved to another changed file isn't listed.
 */
export async function removedNames(cwd, from, to, { signal } = {}) {
  if (!from || !to) return [];
  const diff = await runProcess({ bin: "git", args: ["diff", "--name-status", "--no-renames", from, to], cwd, timeoutMs: 15000, signal }).catch(() => null);
  if (diff?.code !== 0) return [];
  const before = [], after = new Set();
  for (const line of diff.stdout.split(/\r?\n/).filter(Boolean)) {
    const [status, file] = line.split("\t");
    const read = namesReader(file);
    if (!read) continue;
    if (status !== "A") for (const name of read(await show(cwd, from, file, signal))) before.push({ name, file });
    if (status !== "D") for (const name of read(await show(cwd, to, file, signal))) after.add(name);
  }
  const seen = new Set();
  return before.filter((r) => !after.has(r.name) && !seen.has(r.name) && seen.add(r.name));
}

/** "Denque.prototype.peek (index.js), IsCygwin (pylib/gyp/common.py)" */
export function describeRemoved(list, max = 8) {
  const s = list.slice(0, max).map((r) => `${r.name} (${r.file})`).join(", ");
  return list.length > max ? `${s} and ${list.length - max} more` : s;
}

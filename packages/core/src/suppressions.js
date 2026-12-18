// Comments that silence a linter or a type checker for a line or a file. The project's checks
// (D-97) pass with them, and they are often right, so the relay doesn't refuse them: it names each
// one the work adds in the summary, for whoever reviews the branch.

import { runProcess } from "./process.js";

/** One comment that silences a check, in the languages the relay reads. */
export const SUPPRESSION = /(\/\/|\/\*|#|--)\s*(eslint-disable(-next-line|-line)?\b|@ts-(ignore|nocheck|expect-error)\b|biome-ignore\b|oxlint-disable\b|jshint\s+ignore\b|istanbul\s+ignore\b|c8\s+ignore\b|nolint\b|noqa\b|type:\s*ignore\b|pyright:\s*ignore\b|pylint:\s*disable\b|ruff:\s*noqa\b|rubocop:\s*disable\b|NOSONAR\b)|#!?\[allow\(|@SuppressWarnings\(/;
const SKIP = /(^|\/)(node_modules|vendor|dist|build)\/|\.(min\.js|map|lock|md|txt|json)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;

/** Code a project copies in rather than writes: no check reads it (D-132). Lunr keeps its own
 * copy of mocha in test/env/mocha.js, and upgrading it set off three notes. */
export const VENDORED = /(^|\/)(node_modules|vendor|third_party|bower_components)\/|\.min\.js$|(^|\/)(mocha|chai|jasmine|qunit|sinon|jquery|expect)([-.]\d[\w.]*)?\.js$/;

/**
 * Every line added between two revisions, or in the commits between them with `log`:
 * [{ file, line, text }], files the relay doesn't read (dependencies, built output, lock files) left out.
 */
export async function addedLines(cwd, from, to = "HEAD", { signal, log = false, skip = SKIP } = {}) {
  const args = log ? ["log", "-p", "-U0", "--no-renames", "--no-color", "--no-merges", "--format=", `${from}..${to}`] : ["diff", "-U0", "--no-renames", "--no-color", from, to];
  const d = await runProcess({ bin: "git", args, cwd, timeoutMs: 30000, signal }).catch(() => null);
  if (d?.code !== 0) return [];
  const out = [];
  let file = null, line = 0;
  for (const l of String(d.stdout).split(/\r?\n/)) {
    if (l.startsWith("+++ ")) { file = l.slice(4).replace(/^b\//, ""); if (file === "/dev/null" || skip.test(file) || VENDORED.test(file)) file = null; continue; }
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (h) { line = Number(h[1]); continue; }
    if (!file || !l.startsWith("+") || l.startsWith("+++")) continue;
    out.push({ file, line, text: l.slice(1) });
    line++;
  }
  return out;
}

/** The suppressions the work adds between two revisions: [{ file, line, text }]. */
export async function addedSuppressions(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal })).filter((l) => SUPPRESSION.test(l.text)).map((l) => ({ ...l, text: l.text.trim().slice(0, 120) }));
}

/** "lib/x.js:12 `// eslint-disable-next-line no-unused-vars`", for the summary. */
export function describeSuppressions(list, max = 5) {
  const shown = list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

// Comments that silence a linter or a type checker for a line or a file. The project's checks
// (D-97) pass with them, and they are often right, so the relay doesn't refuse them: it names each
// one the work adds in the summary, for whoever reviews the branch.

import { runProcess } from "./process.js";

/** One comment that silences a check, in the languages the relay reads. */
export const SUPPRESSION = /(\/\/|\/\*|#|--)\s*(eslint-disable(-next-line|-line)?\b|@ts-(ignore|nocheck|expect-error)\b|biome-ignore\b|oxlint-disable\b|jshint\s+ignore\b|istanbul\s+ignore\b|c8\s+ignore\b|nolint\b|noqa\b|type:\s*ignore\b|pyright:\s*ignore\b|pylint:\s*disable\b|ruff:\s*noqa\b|rubocop:\s*disable\b|NOSONAR\b)|#!?\[allow\(|@SuppressWarnings\(/;
const SKIP = /(^|\/)(node_modules|vendor|dist|build)\/|\.(min\.js|map|lock|md|txt|json)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;

/** The suppressions the work adds between two revisions: [{ file, line, text }]. */
export async function addedSuppressions(cwd, from, to = "HEAD", { signal } = {}) {
  const d = await runProcess({ bin: "git", args: ["diff", "-U0", "--no-renames", "--no-color", from, to], cwd, timeoutMs: 30000, signal }).catch(() => null);
  if (d?.code !== 0) return [];
  const out = [];
  let file = null, line = 0;
  for (const l of String(d.stdout).split(/\r?\n/)) {
    if (l.startsWith("+++ ")) { file = l.slice(4).replace(/^b\//, ""); if (file === "/dev/null" || SKIP.test(file)) file = null; continue; }
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (h) { line = Number(h[1]); continue; }
    if (!file || !l.startsWith("+") || l.startsWith("+++")) continue;
    const text = l.slice(1);
    if (SUPPRESSION.test(text)) out.push({ file, line, text: text.trim().slice(0, 120) });
    line++;
  }
  return out;
}

/** "lib/x.js:12 `// eslint-disable-next-line no-unused-vars`", for the summary. */
export function describeSuppressions(list, max = 5) {
  const shown = list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

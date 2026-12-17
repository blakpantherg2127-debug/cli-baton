// Code the work adds behind comment markers: three or more lines in a row that read as code once
// the `//` or `#` is taken off. It is either dead or a change the agent wasn't sure of, and the
// tests can't see it either way. Comments sometimes hold example code on purpose, so blocks are
// named in the summary for review, not refused (D-119).

import { addedLines } from "./suppressions.js";

const SKIP = /(^|\/)(node_modules|vendor|dist|build)\/|\.(md|markdown|txt|rst|json|lock|map|ya?ml|toml|ini|cfg|conf|sh|bash|zsh|ps1|bat|cmd|mk|dockerfile)$|(^|\/)(Makefile|Dockerfile|\.gitignore|\.\w+ignore|\.editorconfig|LICENSE[^/]*)$/i;
// `//` or `#` comment, not a shebang, a Go directive, a Rust attribute or a doc comment.
const COMMENT = /^\s*(\/\/(?![/!])|#(?![!\[]))\s?(.*)$/;
const DIRECTIVE = /^(go:|nolint|eslint|prettier-ignore|istanbul|c8|type:|noqa|pylint|pragma|region|endregion|-\*-)/;
// What the uncommented text looks like when it is code: ends like a statement or a block, or opens
// with a keyword, or is a call or an assignment with no sentence around it.
const CODE = /[;{}]\s*$|^\)|^(return|if|else|elif|for|while|const|let|var|function|def|class|import|from|export|func|package|try|catch|except|finally|throw|raise|await|yield|switch|case|break|continue|pass|print)\b|^[\w.$\[\]'"]+(\s*,\s*\w+)*\s*(:?=|\+=|-=|\(|\.\w+\()|^\w[\w.]*\([^)]*\)\s*,?$|^[}\])]+[),;]*$/;
const PROSE = /^[A-Z][a-z]+(\s+[a-z']+){3,}|[a-z]\.\s*$|\?\s*$|^(TODO|FIXME|XXX|NOTE|HACK)\b/;

const looksLikeCode = (text) => { const m = COMMENT.exec(text); if (!m) return false; const c = m[2].trim(); return Boolean(c) && !DIRECTIVE.test(c) && !PROSE.test(c) && CODE.test(c); };

/** Runs of three or more added lines in one file that are commented-out code: [{ file, line, lines }]. */
export async function addedCommentedCode(cwd, from, to = "HEAD", { signal, min = 3 } = {}) {
  const out = [];
  let run = null;
  const close = () => { if (run && run.lines >= min) out.push(run); run = null; };
  for (const l of await addedLines(cwd, from, to, { signal, skip: SKIP })) {
    if (!looksLikeCode(l.text)) { close(); continue; }
    if (run && run.file === l.file && run.line + run.lines === l.line) { run.lines++; continue; }
    close();
    run = { file: l.file, line: l.line, lines: 1 };
  }
  close();
  return out;
}

/** "lib/x.js:12 (4 lines)", for the summary. */
export function describeCommentedCode(list, max = 5) {
  return list.slice(0, max).map((b) => `${b.file}:${b.line} (${b.lines} lines)`).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

export { looksLikeCode };

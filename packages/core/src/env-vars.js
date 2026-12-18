// Environment variables the work starts reading in library code: `process.env.API_URL`,
// `os.environ["API_URL"]`, `os.getenv("API_URL")`, `os.Getenv("API_URL")`, `env::var("API_URL")`,
// `ENV["API_URL"]`. A new one is a setting whoever runs the code now has to know about and set,
// and the tests rarely notice: they pass with it unset, or the agent set it in its own shell. Named
// in the summary for review, not refused: a goal can ask for a new setting (D-130). A name the
// project already mentions anywhere at the start (code, docs, an `.env.example`, CI) isn't new and
// isn't named, and neither are tests, scripts, examples, comments or vendored code.

import { addedLines } from "./suppressions.js";
import { NOT_LIBRARY } from "./debug-output.js";
import { runProcess } from "./process.js";

const NAME = "([A-Z][A-Z0-9_]{1,63})";
const READS = [
  new RegExp(`\\bprocess\\.env\\.${NAME}\\b`, "g"),
  new RegExp(`\\b(?:process\\.env|import\\.meta\\.env|Deno\\.env\\.get\\s*\\()\\s*\\[?\\s*['"\`]${NAME}['"\`]`, "g"),
  new RegExp(`\\bos\\.(?:environ(?:\\.get)?\\s*[\\[(]|getenv\\s*\\(|Getenv\\s*\\(|LookupEnv\\s*\\()\\s*['"\`]${NAME}['"\`]`, "g"),
  new RegExp(`\\b(?:std::)?env::var(?:_os)?\\s*\\(\\s*"${NAME}"`, "g"),
  new RegExp(`\\bENV(?:\\.fetch\\s*\\(|\\s*\\[)\\s*['"]${NAME}['"]`, "g"),
];
const DESTRUCTURED = /\{([^}]*)\}\s*=\s*process\.env\b/;
const SKIP = /(^|\/)(node_modules|vendor|dist|build|third_party)\/|\.(min\.js|map|lock|md|txt|json|rst|adoc|ya?ml|toml|html?|sh|env|example)$/;
const COMMENT = /^\s*(\/\/|#|\*|\/\*)/;
/** Read by nearly every tool, and set by the platform, not the user. */
const PLATFORM = /^(PATH|HOME|USER|USERNAME|SHELL|TERM|PWD|TMPDIR|TEMP|TMP|LANG|LC_ALL|NODE_ENV|CI|DEBUG|NO_COLOR|FORCE_COLOR|APPDATA|USERPROFILE|LOCALAPPDATA|PROGRAMFILES|SYSTEMROOT|WINDIR|COMSPEC|PROCESSOR_ARCHITECTURE|PROCESSOR_ARCHITEW6432|USERDOMAIN|COMPUTERNAME|HOSTNAME|OS|XDG_[A-Z_]+|GOPATH|GOOS|GOARCH)$/;

/** The names read on a line, in order of first appearance. */
export function envNames(text) {
  const out = [];
  for (const re of READS) for (const m of text.matchAll(re)) out.push([m.index, m[1]]);
  const d = DESTRUCTURED.exec(text);
  if (d) for (const part of d[1].split(",")) { const n = part.split(/[:=]/)[0].trim(); if (/^[A-Z][A-Z0-9_]{1,63}$/.test(n)) out.push([d.index, n]); }
  return [...new Set(out.sort((a, b) => a[0] - b[0]).map((x) => x[1]))];
}

/** New environment variables the work reads in library code: [{ name, file, line, text }], one per name. */
export async function addedEnvReads(cwd, from, to = "HEAD", { signal } = {}) {
  const seen = new Map();
  for (const l of await addedLines(cwd, from, to, { signal, skip: SKIP })) {
    if (NOT_LIBRARY.test(l.file) || COMMENT.test(l.text)) continue;
    for (const name of envNames(l.text)) if (!PLATFORM.test(name) && !seen.has(name)) seen.set(name, { name, file: l.file, line: l.line, text: l.text.trim().slice(0, 100) });
  }
  const out = [];
  for (const e of seen.values()) {
    // Mentioned anywhere in the project before the work: not new.
    const r = await runProcess({ bin: "git", args: ["grep", "-q", "-w", "-F", e.name, from, "--"], cwd, timeoutMs: 30000, signal }).catch(() => null);
    if (r && r.code === 1) out.push(e);
  }
  return out;
}

/** "API_URL (src/client.js:4), TOKEN (lib/a.py:9)", for the summary. */
export function describeEnvReads(list, max = 5) {
  return list.slice(0, max).map((e) => `${e.name} (${e.file}:${e.line})`).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

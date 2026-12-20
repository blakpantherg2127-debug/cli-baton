// A compact repo map in the handoff (D-164). When a handoff is for a coding task in a git repo, the
// next agent gets a short "Code map": the files the session touched or named, most-touched first,
// each with its top-level symbols (functions, classes, exports) and their line numbers, read from
// the files at the current commit. No file contents beyond those names, no native dependencies:
// a few line patterns for JavaScript/TypeScript, Python, Go and Rust; other files are listed alone.
import { runProcess } from "./process.js";
import { estimateTokens } from "./tokens.js";

/** At most this share of the handoff budget, and never more than MAX_TOKENS. */
export const CODE_MAP_SHARE = 0.02;
const MAX_TOKENS = 800;
const MAX_SYMBOLS = 12;
const MAX_FILE_BYTES = 512 * 1024;

const LANGS = [
  { re: /\.(?:[cm]?[jt]sx?)$/i, patterns: [
    [/^export\s+default\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, "function"],
    [/^(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, "function"],
    [/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, "class"],
    [/^export\s+(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/, "type"],
    [/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/, "export"],
    [/^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/, "export"]
  ] },
  { re: /\.py$/i, patterns: [[/^(?:async\s+)?def\s+([A-Za-z_]\w*)/, "def"], [/^class\s+([A-Za-z_]\w*)/, "class"]] },
  { re: /\.go$/i, patterns: [[/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, "func"], [/^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/, "type"]] },
  { re: /\.rs$/i, patterns: [[/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/, "fn"], [/^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|mod)\s+([A-Za-z_]\w*)/, "type"], [/^impl(?:<[^>]*>)?\s+(?:[\w:<>, ]+\s+for\s+)?([A-Za-z_]\w*)/, "impl"]] }
];

/** Top-level symbols of a source file, with 1-based line numbers. Unknown languages give none. */
export function symbolsOf(path, text) {
  const lang = LANGS.find((l) => l.re.test(path));
  if (!lang) return [];
  const out = [];
  const seen = new Set();
  String(text).split(/\r?\n/).forEach((line, i) => {
    // Top level only: an indented line is inside something else.
    if (!line || /^\s/.test(line)) return;
    for (const [re] of lang.patterns) {
      const m = re.exec(line);
      if (m && !seen.has(m[1])) { seen.add(m[1]); out.push({ name: m[1], line: i + 1 }); break; }
    }
  });
  return out;
}

/** Files the session touched or named, most-touched first: changed files count most, then mentions. */
export function rankFiles({ named = [], changed = [], mentions = new Map() }) {
  const score = new Map();
  for (const f of changed) score.set(f, (score.get(f) ?? 0) + 100);
  for (const f of named) score.set(f, (score.get(f) ?? 0) + 1 + (mentions.get(f) ?? 0));
  return [...score.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([f]) => f);
}

async function git(cwd, args) {
  try { const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 15000, maxOutputBytes: MAX_FILE_BYTES * 2 }); return { ok: r.code === 0, out: `${r.stdout}` }; } catch { return { ok: false, out: "" }; }
}

/**
 * The "Code map" section, or null: off outside a git repo, when the session touched no files, or
 * when nothing it named is in the current commit. Its size stays within `maxTokens`.
 * @param {{ cwd: string, files: string[], maxTokens: number }} o
 */
export async function buildCodeMap({ cwd, files, maxTokens }) {
  if (!cwd || !files?.length || !(maxTokens > 20)) return null;
  const top = await git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return null;
  const root = top.out.trim();
  const listed = await git(root, ["ls-tree", "-r", "--name-only", "HEAD"]);
  if (!listed.ok) return null;
  const inHead = new Set(listed.out.split(/\r?\n/).filter(Boolean));
  // A name the session used may be a full path, a path relative to the repo, or just the file name.
  const byBase = new Map();
  for (const p of inHead) { const b = p.split("/").at(-1); byBase.set(b, byBase.has(b) ? null : p); }
  const resolved = [];
  for (const f of files) {
    const rel = String(f).replace(/\\/g, "/").replace(/^\.\//, "").replace(new RegExp(`^${root.replace(/\\/g, "/").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`), "");
    const hit = inHead.has(rel) ? rel : !rel.includes("/") ? byBase.get(rel) : [...inHead].find((p) => p.endsWith(`/${rel}`)) ?? null;
    if (hit && !resolved.includes(hit)) resolved.push(hit);
  }
  if (!resolved.length) return null;
  const head = "### Code map (files this session touched or named, top-level symbols at the current commit)";
  const lines = [head];
  // Room is kept for the closing "and N more files" line, so the map never outgrows its budget.
  const tail = (n) => `- and ${n} more file${n === 1 ? "" : "s"}`;
  const reserve = estimateTokens(tail(resolved.length)) + 1;
  let used = estimateTokens(head);
  let left = 0;
  for (const [i, p] of resolved.entries()) {
    const blob = await git(root, ["show", `HEAD:${p}`]);
    const syms = blob.ok && blob.out.length <= MAX_FILE_BYTES ? symbolsOf(p, blob.out) : [];
    const shown = syms.slice(0, MAX_SYMBOLS).map((s) => `${s.name}:${s.line}`).join(", ");
    const line = `- ${p}${shown ? `: ${shown}${syms.length > MAX_SYMBOLS ? `, +${syms.length - MAX_SYMBOLS} more` : ""}` : ""}`;
    const t = estimateTokens(line) + 1;
    const last = i === resolved.length - 1;
    if (used + t + (last ? 0 : reserve) > maxTokens) { left = resolved.length - i; break; }
    lines.push(line);
    used += t;
  }
  if (lines.length === 1) return null;
  if (left) lines.push(tail(left));
  return lines.join("\n");
}

/** The budget a code map may use: 2% of the handoff budget, at most 800 tokens. */
export const codeMapTokens = (budget) => Math.min(MAX_TOKENS, Math.floor(Math.max(0, budget) * CODE_MAP_SHARE));

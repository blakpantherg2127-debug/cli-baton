// Catching an argument the shell split in two (found for real, D-152). Windows PowerShell 5.1 drops
// the double quotes inside a single-quoted argument when it starts a program, so
//   --verify 'npx vitest run -t "^(?!slow tests)"'
// reaches cli-baton as `--verify "npx vitest run -t ^(?!slow"` plus the stray words `tests)"`, which
// used to be joined onto the goal: the relay then ran a command that could never pass.

import { readFileSync } from "node:fs";
import { GatewayError } from "./errors.js";

const COMMAND_FLAGS = ["--verify", "--check", "--hidden-check", "--setup"];

/** Whether brackets or quotes in a command are left open. */
export function unbalanced(cmd) {
  const s = String(cmd ?? "");
  const n = (re) => (s.match(re) ?? []).length;
  return n(/\(/g) !== n(/\)/g) || n(/\[/g) !== n(/\]/g) || n(/\{/g) !== n(/\}/g) || n(/"/g) % 2 === 1;
}

/**
 * A message when the arguments look split by the shell, else null: a command option whose value
 * leaves a bracket or quote open, or words after the options when the goal was already given
 * before them. `valueFlags` are the options that take a value.
 */
/**
 * The options in `rest` that aren't in `known` (D-204): a typo would otherwise be ignored, and a
 * relay would start without what was asked. Returns the message, or null.
 */
export function unknownOptions(rest, known, command) {
  const bad = [...new Set(rest.filter((a) => /^--[a-z]/i.test(a)).map((a) => a.replace(/=.*$/, "")).filter((a) => !known.has(a)))];
  if (!bad.length) return null;
  const near = (b) => [...known].map((k) => ({ k, d: distance(b, k) })).sort((x, y) => x.d - y.d)[0];
  return bad.map((b) => { const n = near(b); return `unknown option ${b} for ${command}${n && n.d <= 3 ? ` (did you mean ${n.k}?)` : ""}`; }).join("\n") + `\n\`cli-baton help ${command}\` lists every option. Nothing was started.`;
}

/** A person's own words, given as --correct=<words>, apart from the options: { words, rest } (D-365). */
export function takeWords(args) {
  const own = (a) => a.startsWith("--correct=");
  return { words: args.filter(own).map((a) => a.slice("--correct=".length)), rest: args.filter((a) => !own(a)) };
}

/** What to say to a command that doesn't exist (D-299): one line, with the nearest real one. */
export function unknownCommand(cmd, help) {
  const names = [...new Set([...String(help).matchAll(/^  ([a-z][\w-]*)\b/gm)].map((m) => m[1]))];
  const n = names.map((k) => ({ k, d: distance(cmd.toLowerCase(), k) })).sort((x, y) => x.d - y.d)[0];
  return `There is no command "${cmd}"${n && n.d <= Math.min(2, Math.floor(cmd.length / 3)) ? `. Did you mean \`cli-baton ${n.k}\`?` : "."}\n\`cli-baton help\` shows the commands. Nothing was started.`;
}

/** Edit distance, for "did you mean". */
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Every option this command line reads anywhere: the quoted "--…" literals in its source. */
export function optionsIn(source) {
  return new Set([...String(source).matchAll(/"(--[a-z][a-z0-9-]*)"/g)].map((m) => m[1]));
}

export function splitArgumentProblem(rest, valueFlags) {
  const isValue = (i) => i > 0 && rest[i - 1].startsWith("--") && valueFlags.includes(rest[i - 1]);
  const firstOpt = rest.findIndex((a) => a.startsWith("--"));
  const words = rest.map((a, i) => ({ a, i })).filter(({ a, i }) => !a.startsWith("--") && !isValue(i));
  const before = words.filter(({ i }) => firstOpt < 0 || i < firstOpt);
  const strays = firstOpt < 0 || !before.length ? [] : words.filter(({ i }) => i > firstOpt).map(({ a }) => a);
  const cut = rest.flatMap((a, i) => (COMMAND_FLAGS.includes(a) && rest[i + 1] && unbalanced(rest[i + 1]) ? [`${a} \`${rest[i + 1]}\``] : []));
  if (!strays.length && !cut.length) return null;
  const what = [cut.length ? `${cut.join(" and ")} leaves a bracket or quote open` : null, strays.length ? `\`${strays.join(" ")}\` came after the options, apart from the goal` : null].filter(Boolean).join(", and ");
  return `The arguments look split by your shell: ${what}.
Windows PowerShell 5.1 drops the double quotes inside a single-quoted argument. Use PowerShell 7 (pwsh), write inner quotes as \\", or put the command in a script (for example an npm script) and pass that. Nothing was started.`;
}

/** Options every command takes. */
export const COMMON_OPTIONS = ["--config", "--no-code-map", "--permissions", "--full-access", "--safe-permissions", "--help", "-h"];

/**
 * The options one command knows (D-218): those its own case block reads, those its lines of the help
 * text list, and the common ones. Found for real: `continue --shwo` (meant --show) ran a real agent
 * turn instead of previewing, because only relay rejected options it didn't have.
 */
export function commandOptions(source, help, cmd) {
  const src = String(source);
  const known = new Set(COMMON_OPTIONS);
  const at = src.indexOf(`case "${cmd}":`);
  if (at >= 0) {
    const open = src.indexOf("{", at);
    const next = src.slice(open).search(/\n    case "/);
    for (const o of optionsIn(src.slice(at, next < 0 ? undefined : open + next))) known.add(o);
  }
  let current = null;
  for (const line of String(help).split(/\r?\n/)) {
    const m = /^  ([a-z][\w-]*)\b/.exec(line);
    if (m) current = m[1];
    else if (!/^\s{3,}/.test(line)) current = null;
    if (current === cmd) for (const o of line.matchAll(/--[a-z][a-z0-9-]*/g)) known.add(o[0]);
  }
  return known;
}

/** One command's lines from the help text (its own line and the indented lines under it), or "". */
export function commandHelp(help, cmd) {
  const out = [];
  let current = null;
  for (const line of String(help).split(/\r?\n/)) {
    const m = /^  ([a-z][\w-]*)\b/.exec(line);
    if (m) current = m[1];
    else if (!/^\s{3,}/.test(line)) current = null;
    if (current === cmd) out.push(line);
  }
  return out.join("\n");
}

const NUMBER_FLAGS = ["--max-turns", "--max-hours", "--max-cost", "--max-tokens", "--max-crashes", "--max-restarts", "--review-rounds", "--verify-rounds", "--verify-timeout", "--switch-after", "--workers", "--limit", "--below"];

/**
 * A message when an option that takes a number got something else, or null (D-286). Read as a number,
 * `--max-cost $5` was "not a number", which no cost ever reaches: the limit was silently gone.
 */
export function numberProblem(rest) {
  for (const name of [...NUMBER_FLAGS, "--port"]) {
    const i = rest.indexOf(name);
    if (i < 0) continue;
    const v = rest[i + 1], port = name === "--port", takes = port ? "a number from 0 to 65535" : "a number";
    if (v == null || v.startsWith("--")) return `${name} takes ${takes}, like ${name} ${port ? 4120 : 10}. Nothing was started.`;
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(v.trim()) || (port && (!/^\d+$/.test(v.trim()) || Number(v) > 65535))) return `${name} takes ${takes}, not "${v}". Nothing was started.`;
  }
  return null;
}

/** The text of a file the person named, or what is wrong with the name in plain words (D-286). */
export function readNamedFile(file) {
  try { return readFileSync(file, "utf8"); } catch (e) {
    const why = { ENOENT: `there is no file ${file} in ${process.cwd()}`, ENOTDIR: `there is no file ${file}`, EISDIR: `${file} is a folder, not a file`, EACCES: `${file} can't be opened: no permission`, EPERM: `${file} can't be opened: no permission` }[e.code];
    if (!why) throw e;
    throw new GatewayError(why, { code: "INVALID_REQUEST", hint: "Check the name, or give the whole path." });
  }
}

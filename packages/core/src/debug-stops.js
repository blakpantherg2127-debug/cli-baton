// Statements that stop a program in a debugger, left in the work. Tests pass with them when no
// test reaches that line, or when no debugger is attached (`debugger;` in Node), but the program
// halts or waits on its terminal wherever it does reach it. The relay sends the work back.

import { addedLines } from "./suppressions.js";

/** Per kind of file, a line that is only a debugger stop (comments after it allowed). */
const STOPS = [
  { ext: /\.(m?js|cjs|jsx|ts|tsx|mts|cts|vue|svelte)$/, re: /^\s*debugger\s*;?\s*(\/\/.*|\/\*.*)?$/ },
  { ext: /\.pyw?$/, re: /^\s*(breakpoint\(\s*\)|(import\s+(pdb|ipdb|pudb)\s*;\s*)?(pdb|ipdb|pudb)\.set_trace\(\s*\)|from\s+(pdb|ipdb|pudb)\s+import\s+set_trace\s*;\s*set_trace\(\s*\))\s*(#.*)?$/ },
  { ext: /\.(rb|erb|rake)$/, re: /^\s*(binding\.(pry|irb)|byebug|debugger)\s*(#.*)?$/ },
  { ext: /\.go$/, re: /^\s*runtime\.Breakpoint\(\s*\)\s*(\/\/.*)?$/ },
  { ext: /\.php$/, re: /^\s*xdebug_break\(\s*\)\s*;?\s*(\/\/.*|#.*)?$/ }
];
const SKIP = /(^|\/)(node_modules|vendor|dist|build|fixtures?|testdata|__snapshots__|golden)\/|\.(min\.js|map|snap|golden|patch|diff)$/;

/** Is this added line, in this file, a debugger stop? */
export function isDebugStop(file, text) {
  return STOPS.some((s) => s.ext.test(file) && s.re.test(text));
}

/** The debugger stops the work adds between two revisions: [{ file, line, text }]. */
export async function addedDebugStops(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal, skip: SKIP })).filter((l) => isDebugStop(l.file, l.text)).map((l) => ({ ...l, text: l.text.trim().slice(0, 80) }));
}

/** "lib/x.js:12 `debugger;`", for the problem sent to the next agent. */
export function describeDebugStops(list, max = 5) {
  const shown = list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

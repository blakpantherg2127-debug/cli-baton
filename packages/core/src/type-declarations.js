// Public names the work adds to a JavaScript package that ships hand-written type declarations
// (`.d.ts`) the work doesn't add them to. The code runs and every test passes, but TypeScript users
// get "Property 'indexOf' does not exist" until someone adds the declaration. The task may not
// have asked for types, so these are named in the summary for review, not refused (D-122).

import { runProcess } from "./process.js";
import { addedLines } from "./suppressions.js";
import { NOT_LIBRARY } from "./debug-output.js";

const JS = /\.[cm]?js$/;
const SKIP = /(^|\/)(node_modules|vendor|dist|build)\//;
const NAMES = [
  [/^\s*([A-Za-z_$][\w$]*)\.prototype\.([A-Za-z$][\w$]*)\s*=(?!=)/, (m) => [m[2], `${m[1]}.prototype.${m[2]}`]],
  [/^\s*([A-Za-z_$][\w$]*)\.prototype\[\s*Symbol\.(\w+)\s*\]\s*=(?!=)/, (m) => [`Symbol.${m[2]}`, `${m[1]}.prototype[Symbol.${m[2]}]`]],
  [/^\s*(?:module\.)?exports\.([A-Za-z$][\w$]*)\s*=(?!=)/, (m) => [m[1], `exports.${m[1]}`]],
  [/^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z$][\w$]*)/, (m) => [m[1], m[1]]]
];

// Names Node and JavaScript call on their own, which declarations often leave out.
const CONVENTIONS = new Set(["inspect", "constructor", "toString", "valueOf", "toJSON"]);

const git = async (cwd, args, signal) => { const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 30000, signal }).catch(() => null); return r?.code === 0 ? String(r.stdout) : null; };

/** Public names added to a JavaScript module that its own `.d.ts` doesn't mention: [{ file, line, name }]. */
export async function undeclaredNames(cwd, from, to = "HEAD", { signal } = {}) {
  const listed = await git(cwd, ["ls-tree", "-r", "--name-only", "-z", to], signal);
  const dts = (listed ?? "").split("\0").filter((f) => f.endsWith(".d.ts") && !SKIP.test(f) && !NOT_LIBRARY.test(f));
  if (!dts.length) return [];
  // Only modules that ship declarations of their own: x.js with x.d.ts beside it.
  const typed = new Set(dts.map((f) => f.slice(0, -".d.ts".length)));
  const added = (await addedLines(cwd, from, to, { signal })).filter((l) => JS.test(l.file) && typed.has(l.file.replace(JS, "")) && !SKIP.test(l.file) && !NOT_LIBRARY.test(l.file));
  const found = [];
  for (const l of added) {
    for (const [re, pick] of NAMES) {
      const m = re.exec(l.text);
      if (!m) continue;
      const [key, name] = pick(m);
      if (!key.startsWith("_") && !CONVENTIONS.has(key)) found.push({ file: l.file, line: l.line, key, name });
      break;
    }
  }
  if (!found.length) return [];
  const texts = new Map();
  const read = async (f) => { if (!texts.has(f)) texts.set(f, (await git(cwd, ["show", `${to}:${f}`], signal)) ?? ""); return texts.get(f); };
  // A module's declarations, with those it imports from beside it (a subclass's `extends` parent).
  const declarations = async (file) => {
    const own = await read(`${file.replace(JS, "")}.d.ts`);
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "";
    const parents = [...own.matchAll(/from\s+['"]\.\/([^'"]+?)(?:\.d\.ts|\.js)?['"]/g)].map((m) => `${dir}${m[1]}.d.ts`);
    return [own, ...(await Promise.all(parents.map(read)))].join("\n");
  };
  const seen = new Set(), out = [];
  for (const n of found) {
    const has = new RegExp(`(^|[^\\w$])${n.key.replace(/[.$]/g, "\\$&")}(?![\\w$])`).test(await declarations(n.file));
    if (!has && !seen.has(n.name)) { seen.add(n.name); out.push({ file: n.file, line: n.line, name: n.name }); }
  }
  return out;
}

/** "Denque.prototype.indexOf (index.js:420)", for the summary. */
export function describeUndeclared(list, max = 5) {
  return list.slice(0, max).map((n) => `${n.name} (${n.file}:${n.line})`).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

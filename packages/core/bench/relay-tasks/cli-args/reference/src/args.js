import { ArgError } from "./errors.js";

function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

function unknown(typed, opts) {
  let best = null, bd = 3;
  for (const n of Object.keys(opts)) { const x = distance(typed, n); if (x < bd) { bd = x; best = n; } }
  return new ArgError(`unknown option ${typed.length === 1 ? "-" : "--"}${typed}${best ? `. Did you mean --${best}?` : ""}`, "UNKNOWN", typed);
}

function convert(name, def, raw) {
  if (def.type === "number") {
    const n = Number(raw);
    if (raw === undefined || raw === "" || Number.isNaN(n)) throw new ArgError(`--${name} must be a number, got ${raw}`, "TYPE", name);
    return n;
  }
  if (def.type === "boolean") return raw === undefined ? true : !(raw === "false" || raw === "0");
  if (raw === undefined) throw new ArgError(`--${name} needs a value`, "TYPE", name);
  return String(raw);
}

export function parseArgs(argv, spec) {
  let opts = { ...(spec.options ?? {}) };
  const out = {}, _ = [];
  let command = null, i = 0, rest = false;
  const byAlias = () => Object.fromEntries(Object.entries(opts).filter(([, d]) => d.alias).map(([n, d]) => [d.alias, n]));
  while (i < argv.length) {
    const a = argv[i++];
    if (rest) { _.push(a); continue; }
    if (a === "--") { rest = true; continue; }
    if (a.startsWith("--")) {
      let [name, val] = a.slice(2).split(/=(.*)/s);
      let def = opts[name];
      if (!def && name.startsWith("no-") && opts[name.slice(3)]?.type === "boolean") { out[name.slice(3)] = false; continue; }
      if (!def) throw unknown(name, opts);
      if (def.type !== "boolean" && val === undefined) val = argv[i++];
      out[name] = convert(name, def, val);
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      const letters = a.slice(1).split("");
      const aliases = byAlias();
      letters.forEach((l, k) => {
        const name = aliases[l];
        if (!name) throw unknown(l, opts);
        const def = opts[name];
        if (def.type === "boolean") out[name] = true;
        else if (k === letters.length - 1) out[name] = convert(name, def, argv[i++]);
        else throw new ArgError(`-${l} takes a value and must come last in a group`, "TYPE", name);
      });
      continue;
    }
    if (spec.commands && command === null && Object.hasOwn(spec.commands, a)) {
      command = a;
      opts = { ...opts, ...(spec.commands[a].options ?? {}) };
      continue;
    }
    _.push(a);
  }
  for (const [n, d] of Object.entries(opts)) {
    if (out[n] === undefined && d.default !== undefined) out[n] = d.default;
    if (out[n] === undefined && d.required) throw new ArgError(`missing required option --${n}`, "MISSING", n);
  }
  return { options: out, _, command };
}

export function help(spec) {
  const rows = Object.entries(spec.options ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([n, d]) => {
    const left = `${d.alias ? `-${d.alias}, ` : "    "}--${n}${d.type === "boolean" ? "" : ` <${d.type}>`}`;
    const tag = d.required ? "(required)" : d.default !== undefined ? `(default: ${d.default})` : "";
    return [left, [d.description, tag].filter(Boolean).join(" ")];
  });
  const w = Math.max(...rows.map(([l]) => l.length));
  return rows.map(([l, r]) => `  ${l.padEnd(w)}  ${r}`.trimEnd()).join("\n");
}

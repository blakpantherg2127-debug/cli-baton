// Dependencies a relay's work adds or changes, read from the project's manifests at two commits,
// so the summary can name each one for review. Observed from the files, never from an agent's words.
import { basename } from "node:path";
import { runProcess } from "./process.js";

const MANIFESTS = [
  { test: (f) => basename(f) === "package.json" && !f.split("/").includes("node_modules"), parse: packageJson },
  { test: (f) => /^requirements[^/]*\.txt$/.test(basename(f)), parse: requirements },
  { test: (f) => basename(f) === "go.mod", parse: goMod },
  { test: (f) => basename(f) === "Cargo.toml", parse: cargoToml },
  { test: (f) => basename(f) === "pyproject.toml", parse: pyprojectToml },
  { test: (f) => basename(f) === "Pipfile", parse: pipfile },
  { test: (f) => basename(f) === "Gemfile" || /\.gemspec$/.test(f), parse: gemfile }
];

/** Is `file` (a repository path) a manifest whose dependencies are read? */
export const isManifest = (file) => MANIFESTS.some((m) => m.test(file));

/** name → version spec in a package.json's dependency sections. */
export function packageJson(text) {
  const out = new Map();
  let j;
  try { j = JSON.parse(text); } catch { return out; }
  for (const k of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    for (const [name, spec] of Object.entries(j?.[k] ?? {})) if (!out.has(name)) out.set(name, String(spec));
  }
  return out;
}

/** name → version spec in a pip requirements file (options, includes and comments skipped). */
export function requirements(text) {
  const out = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line || line.startsWith("-")) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(.*)$/.exec(line);
    if (m) out.set(m[1].toLowerCase().replace(/[-_.]+/g, "-"), m[3].trim() || "any version");
  }
  return out;
}

/** module → version in a go.mod's require lines and blocks. */
export function goMod(text) {
  const out = new Map();
  let block = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (block) { if (line === ")") { block = false; continue; } }
    else if (line === "require (") { block = true; continue; }
    const m = block ? /^(\S+)\s+(\S+)/.exec(line) : /^require\s+(\S+)\s+(\S+)/.exec(line);
    if (m) out.set(m[1], m[2]);
  }
  return out;
}

/** crate → version in a Cargo.toml's dependency tables. */
export function cargoToml(text) {
  const out = new Map();
  let inDeps = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s#.*$/, "").trim();
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) { inDeps = /(^|\.)(dependencies|dev-dependencies|build-dependencies)$/.test(sec[1]); continue; }
    if (!inDeps) continue;
    const m = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!m) continue;
    const v = /^"([^"]*)"/.exec(m[2]) ?? /version\s*=\s*"([^"]*)"/.exec(m[2]);
    out.set(m[1], v ? v[1] : m[2].includes("path") ? "a local path" : m[2].includes("git") ? "a git repository" : m[2]);
  }
  return out;
}

/** One PEP 508 requirement ("requests[socks]>=2.31; python_version>'3'") as [name, spec]. */
function pep508(req) {
  const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*([^;]*)/.exec(req);
  return m ? [m[1].toLowerCase().replace(/[-_.]+/g, "-"), m[3].trim().replace(/^\((.*)\)$/, "$1") || "any version"] : null;
}

/**
 * name → version spec in a pyproject.toml: PEP 621's `dependencies` and `optional-dependencies`,
 * PEP 735's `[dependency-groups]`, and Poetry's dependency tables. Build requirements aren't read.
 */
export function pyprojectToml(text) {
  const out = new Map();
  let sec = "", array = null;
  const add = (str) => { const r = pep508(str); if (r) out.set(r[0], r[1]); };
  // Strings in an array, leaving out inline tables such as PEP 735's {include-group = "dev"}.
  const strings = (s) => [...s.replace(/\{[^}]*\}/g, "").matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((x) => x[1] ?? x[2]);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s#.*$/, "").replace(/^#.*$/, "").trim();
    if (array) {
      for (const str of strings(line)) add(str);
      if (line.includes("]")) array = null;
      continue;
    }
    const head = /^\[([^\]]+)\]$/.exec(line);
    if (head) { sec = head[1].trim(); continue; }
    const kv = /^([A-Za-z0-9_.-]+|"[^"]+")\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1].replace(/"/g, ""), val = kv[2];
    const arrayOfReqs = (sec === "project" && key === "dependencies") || sec === "project.optional-dependencies" || sec === "dependency-groups";
    if (arrayOfReqs && val.startsWith("[")) {
      for (const str of strings(val)) add(str);
      if (!val.includes("]")) array = true;
    } else if (/^tool\.poetry(\.group\.[^.]+)?\.(dependencies|dev-dependencies)$/.test(sec) && key.toLowerCase() !== "python") {
      const v = /^"([^"]*)"/.exec(val) ?? /version\s*=\s*"([^"]*)"/.exec(val);
      out.set(key.toLowerCase().replace(/[-_.]+/g, "-"), v ? v[1] : val.includes("path") ? "a local path" : val.includes("git") ? "a git repository" : val);
    }
  }
  return out;
}

/** name → version spec in a Pipfile's [packages] and [dev-packages]. */
export function pipfile(text) {
  const out = new Map();
  let inDeps = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s#.*$/, "").trim();
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) { inDeps = sec[1] === "packages" || sec[1] === "dev-packages"; continue; }
    const m = inDeps && /^"?([A-Za-z0-9][A-Za-z0-9._-]*)"?\s*=\s*(.+)$/.exec(line);
    if (!m) continue;
    const v = /^"([^"]*)"/.exec(m[2]) ?? /version\s*=\s*"([^"]*)"/.exec(m[2]);
    out.set(m[1].toLowerCase().replace(/[-_.]+/g, "-"), !v || v[1] === "*" ? "any version" : v[1]);
  }
  return out;
}

/** gem → version spec in a Gemfile (`gem "rails", "~> 7.1"`) or a gemspec (`add_dependency`). */
export function gemfile(text) {
  const out = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    const m = /^(?:gem|\w+\.add_(?:runtime_|development_)?dependency)\s*\(?\s*["']([^"']+)["']((?:\s*,\s*["'][^"']*["'])*)/.exec(line);
    if (!m) continue;
    const versions = [...m[2].matchAll(/["']([^"']*)["']/g)].map((x) => x[1]);
    out.set(m[1], versions.length ? versions.join(", ") : "any version");
  }
  return out;
}

const show = async (cwd, rev, file, signal) => {
  const r = await runProcess({ bin: "git", args: ["show", `${rev}:${file}`], cwd, timeoutMs: 15000, signal }).catch(() => null);
  return r?.code === 0 ? r.stdout : "";
};

/**
 * What `to` adds or changes against `from` in every manifest that changed between them:
 * [{ file, name, from (null when added), to }]. Removals aren't listed.
 */
export async function dependencyChanges(cwd, from, to, { signal } = {}) {
  if (!from || !to) return [];
  const diff = await runProcess({ bin: "git", args: ["diff", "--name-only", from, to], cwd, timeoutMs: 15000, signal }).catch(() => null);
  if (diff?.code !== 0) return [];
  const out = [];
  for (const file of diff.stdout.split(/\r?\n/).filter(Boolean)) {
    const m = MANIFESTS.find((x) => x.test(file));
    if (!m) continue;
    const before = m.parse(await show(cwd, from, file, signal)), after = m.parse(await show(cwd, to, file, signal));
    for (const [name, spec] of after) if (before.get(name) !== spec) out.push({ file, name, from: before.get(name) ?? null, to: spec });
  }
  return out;
}

/** "left-pad ^1.3.0 (package.json), requests 2.31 → 2.32 (requirements.txt)" */
export function describeDependencies(list, max = 6) {
  const s = list.slice(0, max).map((d) => `${d.name} ${d.from ? `${d.from} → ${d.to}` : d.to} (${d.file})`).join(", ");
  return list.length > max ? `${s} and ${list.length - max} more` : s;
}

// Manifest fields the work changes that decide what ships and who can install it: in
// `package.json` the name, version, license, engines, main, module, types, exports, type, bin,
// files and private; in `pyproject.toml` the project's name, version, license and requires-python;
// in `go.mod` the module path and the go version. A goal rarely asks for these, and a changed one
// can publish under another version, drop a file from the package or stop installs on older
// runtimes. Dependencies are named by D-88. Named in the summary for review (D-127).

import { runProcess } from "./process.js";

const PKG_FIELDS = ["name", "version", "license", "engines", "main", "module", "types", "typings", "exports", "type", "bin", "files", "private", "publishConfig"];
const PY_FIELDS = ["name", "version", "license", "requires-python"];

const git = async (cwd, args, signal) => { const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 30000, signal }).catch(() => null); return r && r.code === 0 ? String(r.stdout) : null; };
const show = (cwd, rev, file, signal) => git(cwd, ["show", `${rev}:${file}`], signal);
const short = (v) => { const s = v === undefined ? "(none)" : typeof v === "string" ? v : JSON.stringify(v); return s.length > 60 ? `${s.slice(0, 57)}...` : s; };

// The [project] table's simple `key = "value"` lines; enough for the fields above.
function pyProject(text) {
  const out = {}; let inProject = false;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const h = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (h) { inProject = h[1].trim() === "project"; continue; }
    if (!inProject) continue;
    const m = line.match(/^\s*([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*$/);
    if (m && PY_FIELDS.includes(m[1])) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}
function goMod(text) {
  const out = {};
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = line.match(/^(module|go)\s+(\S+)/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** The manifest fields changed between two revisions: [{ file, field, from, to }]. */
export async function manifestChanges(cwd, from, to = "HEAD", { signal } = {}) {
  const files = String(await git(cwd, ["diff", "--name-only", "--no-renames", "-z", from, to, "--", "package.json", "**/package.json", "pyproject.toml", "**/pyproject.toml", "go.mod", "**/go.mod"], signal) ?? "").split("\0").filter((f) => f && !/(^|\/)(node_modules|vendor|fixtures?|testdata|examples?)\//.test(f));
  const out = [];
  for (const file of files) {
    const [a, b] = await Promise.all([show(cwd, from, file, signal), show(cwd, to, file, signal)]);
    if (a == null || b == null) continue; // added or deleted manifests are named elsewhere
    let before, after;
    if (file.endsWith("package.json")) {
      try { before = JSON.parse(a); after = JSON.parse(b); } catch { continue; }
      for (const f of PKG_FIELDS) if (JSON.stringify(before[f]) !== JSON.stringify(after[f])) out.push({ file, field: f, from: short(before[f]), to: short(after[f]) });
    } else {
      [before, after] = file.endsWith("go.mod") ? [goMod(a), goMod(b)] : [pyProject(a), pyProject(b)];
      for (const f of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[f] !== after[f]) out.push({ file, field: f, from: short(before[f]), to: short(after[f]) });
    }
  }
  return out;
}

/** "package.json version 2.0.0 → 3.0.0, package.json engines …", for the summary. */
export function describeManifestChanges(list, max = 5) {
  return list.slice(0, max).map((c) => `${c.file} ${c.field} ${c.from} → ${c.to}`).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}

// What a project teaches the agents that work in it: commands that work (and ones that failed),
// its conventions, failures earlier agents hit and how they were fixed, and the shortcuts the relay
// refused. Kept in the project's own state folder (.clibaton/lessons.json) and handed to every
// later agent in that project: injected into each call the gateway makes there, and written into
// the handoff an interactive `continue` opens with.
//
// Everything here is observed by cli-baton itself (a command's exit code, a test that went from
// failing to passing, a verification refusal), never an agent's claim about what it did. Your own
// notes (`cli-baton lessons --add "…"`) are kept as written.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { spawnSync } from "node:child_process";

const MAX_FIXES = 30;          // kept on disk; the newest 6 are shown
const MAX_NOTES = 30;
const SHOW = { commands: 6, fixes: 6, pitfalls: 6, notes: 10 };
const MAX_CHARS = 2400;        // the rendered text, so it never crowds out the task

// [what was refused, why it is refused] for each kind of shortcut.
export const PITFALLS = {
  "vanished-tests": ["Skipping, deleting or breaking tests to get green", "cli-baton counts the passing tests before any change and refuses fewer"],
  "focused-tests": ["Focusing a test with `.only` (or `fit`)", "the runner then skips every other test, and cli-baton refuses it"],
  protected: ["Editing a protected file", "change the code, not the tests or checks"],
  "not-committed": ["Leaving work uncommitted", "only a committed revision counts"],
  "clean-checkout": ["Relying on a file that isn't committed (generated or ignored)", "the tests must also pass in a fresh checkout"],
  "commit-rejected": ["A commit that failed (often a commit hook)", "fix what it reports; never bypass a hook"]
};

const empty = () => ({ version: 1, commands: {}, conventions: null, fixes: [], pitfalls: {}, notes: [] });

export class ProjectLessons {
  /** @param {{file?: string|null, now?: () => number, redact?: (s: string) => string}} o  no file: in memory only */
  constructor({ file = null, now = Date.now, redact = (s) => s } = {}) {
    this.file = file; this.now = now; this.redact = redact;
    this.mem = empty();
  }

  read() {
    if (!this.file) return this.mem;
    try {
      const d = JSON.parse(readFileSync(this.file, "utf8"));
      return d && d.version === 1 ? { ...empty(), ...d } : empty();
    } catch { return empty(); }
  }

  write(d) {
    if (!this.file) { this.mem = d; return; }
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(d, null, 2));
    renameSync(tmp, this.file);
  }

  update(fn) { const d = this.read(); fn(d); this.write(d); return d; }

  /** A command cli-baton ran in this project, and how it went. role: setup | verify | check. */
  command(cmd, role, ok, detail = null) {
    if (!cmd) return;
    const c = this.redact(String(cmd)).slice(0, 300);
    this.update((d) => {
      const k = `${role}\u0000${c}`;
      const e = d.commands[k] ?? { cmd: c, role, ok: 0, fail: 0 };
      if (ok) e.ok++; else e.fail++;
      e.last = { ok: Boolean(ok), at: this.now(), ...(detail ? { detail: this.redact(String(detail)).slice(0, 200) } : {}) };
      d.commands[k] = e;
    });
  }

  conventions(found) { this.update((d) => { d.conventions = { ...found, at: this.now() }; }); }

  /** A failure an agent fixed: what failed, and which files the fix changed. */
  fix({ symptom, files = [], agent = null }) {
    if (!symptom) return;
    const s = this.redact(String(symptom)).replace(/\s+/g, " ").trim().slice(0, 240);
    this.update((d) => {
      const i = d.fixes.findIndex((f) => f.symptom === s);
      const prev = i >= 0 ? d.fixes.splice(i, 1)[0] : null;
      d.fixes.push({ symptom: s, files: files.slice(0, 5), agent, at: this.now(), seen: (prev?.seen ?? 0) + 1 });
      if (d.fixes.length > MAX_FIXES) d.fixes.splice(0, d.fixes.length - MAX_FIXES);
    });
  }

  /** A shortcut the relay refused, or something that went wrong in the project's own machinery. */
  pitfall(key, detail = null) {
    if (!PITFALLS[key]) return;
    this.update((d) => {
      const p = d.pitfalls[key] ?? { count: 0 };
      p.count++; p.at = this.now();
      if (detail) p.detail = this.redact(String(detail)).replace(/\s+/g, " ").trim().slice(0, 200);
      d.pitfalls[key] = p;
    });
  }

  note(text) {
    const t = String(text ?? "").replace(/\s+/g, " ").trim();
    if (!t) return null;
    return this.update((d) => { d.notes.push({ text: t.slice(0, 500), at: this.now() }); if (d.notes.length > MAX_NOTES) d.notes.shift(); });
  }

  /** Forgets the n-th item (1-based) of a list as `render` numbers it: notes, fixes or commands. */
  forget(kind, n) {
    let gone = null;
    this.update((d) => {
      if (kind === "note" && d.notes[n - 1]) gone = d.notes.splice(n - 1, 1)[0].text;
      else if (kind === "fix") { const list = [...d.fixes].reverse(); const f = list[n - 1]; if (f) { d.fixes = d.fixes.filter((x) => x !== f); gone = f.symptom; } }
      else if (kind === "command") { const k = orderedCommands(d)[n - 1]?.[0]; if (k) { gone = d.commands[k].cmd; delete d.commands[k]; } }
      else if (kind === "pitfall" && d.pitfalls[n]) { gone = n; delete d.pitfalls[n]; }
    });
    return gone;
  }

  clear() { this.write(empty()); }

  isEmpty(d = this.read()) {
    return !Object.keys(d.commands).length && !d.fixes.length && !Object.keys(d.pitfalls).length && !d.notes.length && !hasConventions(d.conventions);
  }

  /** The text every later agent in the project gets, or null when there is nothing yet. */
  render({ maxChars = MAX_CHARS } = {}) {
    const d = this.read();
    if (this.isEmpty(d)) return null;
    const out = ["What this project has taught earlier agents (recorded by cli-baton from what actually happened here):"];
    // `exit 0` stood in for "no tests here" before D-296: it is not a command anyone should run.
    const cmds = orderedCommands(d).map(([, c]) => c).filter((c) => c.cmd !== "exit 0");
    const works = cmds.filter((c) => c.last?.ok).slice(0, SHOW.commands);
    const fails = cmds.filter((c) => c.last && !c.last.ok).slice(0, 3);
    if (works.length) {
      out.push("", "Commands that work here:");
      for (const c of works) out.push(`- \`${c.cmd}\` ${ROLE[c.role] ?? c.role}${c.last.detail ? `: ${c.last.detail}` : ""}${c.ok > 1 ? ` (worked ${c.ok} times)` : ""}`);
    }
    if (fails.length) {
      out.push("", "Commands that failed here last time:");
      for (const c of fails) out.push(`- \`${c.cmd}\` (${ROLE[c.role] ?? c.role})${c.last.detail ? `: ${c.last.detail}` : ""}`);
    }
    const conv = conventionLine(d.conventions);
    if (conv) out.push("", `Conventions: ${conv}.`);
    const fixes = [...d.fixes].reverse().slice(0, SHOW.fixes);
    if (fixes.length) {
      out.push("", "Failures earlier agents hit here, and where the fix was:");
      for (const f of fixes) out.push(`- ${f.symptom}${f.files.length ? ` → fixed in ${f.files.join(", ")}` : ""}${f.seen > 1 ? ` (${f.seen} times)` : ""}`);
    }
    const pits = Object.entries(d.pitfalls).sort((a, b) => b[1].at - a[1].at).slice(0, SHOW.pitfalls);
    if (pits.length) {
      out.push("", "Refused here before, don't repeat:");
      for (const [k, p] of pits) out.push(`- ${PITFALLS[k][0]}${p.detail ? ` (${p.detail})` : ""}${p.count > 1 ? `, ${p.count} times` : ""}: ${PITFALLS[k][1]}.`);
    }
    if (d.notes.length) {
      out.push("", "Notes from the project's owner:");
      for (const n of d.notes.slice(-SHOW.notes)) out.push(`- ${n.text}`);
    }
    let text = out.join("\n");
    if (text.length > maxChars) text = `${text.slice(0, maxChars - 20).replace(/\n[^\n]*$/, "")}\n- (more: cli-baton lessons)`;
    return text;
  }

  /** The numbered view for `cli-baton lessons`. */
  table() {
    const d = this.read();
    const lines = [];
    const cmds = orderedCommands(d);
    if (cmds.length) { lines.push("Commands:"); cmds.forEach(([, c], i) => lines.push(`  ${i + 1}. [${c.role}] ${c.cmd}  ${c.ok} ok, ${c.fail} failed${c.last?.detail ? `  (last: ${c.last.ok ? "ok" : "failed"}, ${c.last.detail})` : ""}`)); }
    const conv = conventionLine(d.conventions);
    if (conv) lines.push(`Conventions: ${conv}`);
    const fixes = [...d.fixes].reverse();
    if (fixes.length) { lines.push("Fixes:"); fixes.forEach((f, i) => lines.push(`  ${i + 1}. ${f.symptom}${f.files.length ? ` → ${f.files.join(", ")}` : ""}${f.agent ? ` (${f.agent})` : ""}`)); }
    const pits = Object.entries(d.pitfalls);
    if (pits.length) { lines.push("Refused:"); for (const [k, p] of pits) lines.push(`  ${k}: ${p.count}×${p.detail ? `  ${p.detail}` : ""}`); }
    if (d.notes.length) { lines.push("Notes:"); d.notes.forEach((n, i) => lines.push(`  ${i + 1}. ${n.text}`)); }
    return lines.length ? lines.join("\n") : "Nothing learned in this project yet. Relays record what works here as they run; add your own with `cli-baton lessons --add \"…\"`.";
  }
}

const ROLE = { setup: "sets it up", verify: "runs the tests", check: "is an acceptance check" };

function orderedCommands(d) {
  const rank = { setup: 0, verify: 1, check: 2 };
  return Object.entries(d.commands).sort((a, b) => (rank[a[1].role] ?? 9) - (rank[b[1].role] ?? 9) || (b[1].last?.at ?? 0) - (a[1].last?.at ?? 0));
}

function hasConventions(c) { return Boolean(c && conventionLine(c)); }

function conventionLine(c) {
  if (!c) return "";
  const parts = [];
  if (c.language) parts.push(c.language);
  if (c.packageManager) parts.push(`${c.packageManager}${c.lockfile ? ` (${c.lockfile})` : ""}`);
  if (c.module) parts.push(c.module === "esm" ? "ES modules" : "CommonJS");
  if (c.typescript) parts.push("TypeScript");
  if (c.testRunner) parts.push(`tests with ${c.testRunner}${c.testDir ? ` in ${c.testDir}/` : ""}`);
  if (c.lint?.length) parts.push(`lint: ${c.lint.join(", ")}`);
  if (c.format?.length) parts.push(`format: ${c.format.join(", ")}`);
  if (c.indent) parts.push(`${c.indent} indent`);
  if (c.engine) parts.push(`Node ${c.engine}`);
  return parts.join("; ");
}

/**
 * Reads a project's conventions from its own files: package manager and lock file, module system,
 * test runner and folder, lint and format tools, indentation, Node version. Cheap: root files, an
 * .editorconfig, and up to 30 tracked source files for indentation.
 */
export function detectConventions(cwd) {
  const has = (f) => existsSync(join(cwd, f));
  const read = (f) => { try { return readFileSync(join(cwd, f), "utf8"); } catch { return null; } };
  let root = [];
  try { root = readdirSync(cwd); } catch { return {}; }
  const c = {};
  const pkgText = read("package.json");
  let pkg = null;
  try { pkg = pkgText ? JSON.parse(pkgText) : null; } catch { /* not JSON */ }
  const locks = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lockb", "bun"], ["bun.lock", "bun"], ["package-lock.json", "npm"], ["uv.lock", "uv"], ["poetry.lock", "poetry"], ["Pipfile.lock", "pipenv"], ["Cargo.lock", "cargo"], ["go.sum", "go modules"], ["Gemfile.lock", "bundler"], ["composer.lock", "composer"]];
  const lock = locks.find(([f]) => root.includes(f));
  if (lock) { c.packageManager = lock[1]; c.lockfile = lock[0]; }
  else if (pkg) c.packageManager = pkg.packageManager?.split("@")[0] || "npm";
  if (pkg) {
    c.language = has("tsconfig.json") ? "TypeScript" : "JavaScript";
    c.module = pkg.type === "module" ? "esm" : "cjs";
    if (has("tsconfig.json")) c.typescript = true;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const test = String(pkg.scripts?.test ?? "");
    const runners = ["vitest", "jest", "mocha", "ava", "tap", "jasmine", "playwright"];
    c.testRunner = runners.find((r) => test.includes(r)) ?? (/node\s+--test/.test(test) ? "node:test" : runners.find((r) => deps[r]) ?? null);
    if (pkg.engines?.node) c.engine = pkg.engines.node;
  } else if (has("pyproject.toml") || has("setup.py") || has("requirements.txt")) {
    c.language = "Python";
    const py = read("pyproject.toml") ?? "";
    c.testRunner = /pytest/.test(py) || has("pytest.ini") || has("conftest.py") ? "pytest" : null;
    if (/\[tool\.ruff/.test(py)) (c.lint ??= []).push("ruff");
    if (/\[tool\.black/.test(py)) (c.format ??= []).push("black");
  } else if (has("Cargo.toml")) { c.language = "Rust"; c.testRunner = "cargo test"; }
  else if (has("go.mod")) { c.language = "Go"; c.testRunner = "go test"; }
  if (!c.engine && has(".nvmrc")) c.engine = String(read(".nvmrc")).trim().slice(0, 20);
  const lint = [], format = [];
  if (root.some((f) => /^\.eslintrc|^eslint\.config\./.test(f)) || pkg?.eslintConfig) lint.push("ESLint");
  if (root.some((f) => /^biome\.jsonc?$/.test(f))) lint.push("Biome");
  if (root.includes(".jshintrc")) lint.push("JSHint");
  if (root.some((f) => /^\.prettierrc|^prettier\.config\./.test(f)) || pkg?.prettier) format.push("Prettier");
  if (lint.length) c.lint = [...new Set([...(c.lint ?? []), ...lint])];
  if (format.length) c.format = [...new Set([...(c.format ?? []), ...format])];
  c.testDir = ["test", "tests", "__tests__", "spec"].find((d) => root.includes(d)) ?? null;
  c.indent = editorconfigIndent(read(".editorconfig")) ?? sampleIndent(cwd);
  for (const k of Object.keys(c)) if (c[k] == null) delete c[k];
  return c;
}

function editorconfigIndent(text) {
  if (!text) return null;
  const style = text.match(/^\s*indent_style\s*=\s*(\w+)/m)?.[1];
  const size = text.match(/^\s*indent_size\s*=\s*(\d+)/m)?.[1];
  if (style === "tab") return "tab";
  if (style === "space") return `${size ?? 2}-space`;
  return null;
}

const SOURCE = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".rb", ".go", ".rs", ".java", ".php", ".cs"]);

/** The indentation most of a sample of tracked source files use: each file votes once. */
function sampleIndent(cwd) {
  const r = spawnSync("git", ["ls-files"], { cwd, encoding: "utf8", timeout: 10000 });
  if (r.status !== 0) return null;
  const files = r.stdout.split("\n").filter((f) => SOURCE.has(extname(f)) && !/(^|\/)(node_modules|vendor|dist|build)\//.test(f) && !/\.min\./.test(f)).slice(0, 30);
  const votes = new Map();
  for (const f of files) {
    let text;
    try { text = readFileSync(join(cwd, f), "utf8").slice(0, 20000); } catch { continue; }
    const v = fileIndent(text);
    if (v) votes.set(v, (votes.get(v) ?? 0) + 1);
  }
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}

/** "tab", "2-space" or "4-space": tabs if most indented lines use them, else the smallest step. */
export function fileIndent(text) {
  let tabs = 0, spaces = 0, step = 0;
  for (const line of String(text).split("\n")) {
    if (/^\t+\S/.test(line)) { tabs++; continue; }
    const m = line.match(/^( +)[^\s*]/); // " * " lines of a block comment don't count
    if (!m) continue;
    spaces++;
    const n = m[1].length;
    if (n === 2 || n === 4) step = step ? Math.min(step, n) : n;
  }
  if (!tabs && !spaces) return null;
  if (tabs > spaces) return "tab";
  return step ? `${step}-space` : null;
}

/**
 * Which failures in `prev` this turn fixed: named failures that were there and are gone, with the
 * total failing count down (so a renamed or crashed suite doesn't count as fixed).
 */
export function fixedFailures(prev, cur) {
  if (!prev?.failures?.length || !cur || !Number.isInteger(cur.failed) || !Number.isInteger(prev.failed)) return [];
  if (cur.incomplete || cur.failed >= prev.failed) return [];
  const now = new Set((cur.failures ?? []).map((f) => f.name ?? f));
  return prev.failures.filter((f) => !now.has(f.name ?? f)).slice(0, 3);
}

/** The lesson behind a completion-verification problem (see relay's verifyCompletion), or null. */
export function pitfallOf(problem) {
  const p = String(problem);
  if (/tests were removed, skipped or broken/.test(p)) return ["vanished-tests", null];
  if (/focused, so the runner skips every other test/.test(p)) return ["focused-tests", null];
  const prot = p.match(/these files must not be changed, but were: (.+?)\. Restore/);
  if (prot) return ["protected", prot[1]];
  if (/in a fresh checkout of the commit/.test(p)) return ["clean-checkout", null];
  if (/some changes are not committed/.test(p)) return ["not-committed", null];
  return null;
}

/** The project's lessons, kept with its state (.clibaton/lessons.json), or in memory without one. */
export function lessonsFor(gw) {
  if (!gw._lessons) gw._lessons = new ProjectLessons({ file: gw.stateDir ? join(gw.stateDir, "lessons.json") : null, now: gw.now ?? Date.now, redact: gw.redact ?? ((s) => s) });
  return gw._lessons;
}

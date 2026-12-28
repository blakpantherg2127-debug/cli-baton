// The brief (D-177): what a skilled user would add when handing a task to an agent, so a one-line
// goal gets the result a careful briefing would. The free part needs no model call: the project's
// own conventions, the other agent's instruction file, a short checklist chosen by what the task
// touches, and for a pickup where the work stands. The sharpen part is one cheap call, only for a
// vague goal, that reads the goal as concrete acceptance criteria. Those are guidance for the agent
// and never requirements: the checker still checks only what the user asked.
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname, basename, extname } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { estimateTokens } from "./tokens.js";
import { projectChecks } from "./project-checks.js";
import { RE } from "./handoff.js";

/** About how many tokens a brief may take. */
export const BRIEF_TOKENS = 600;
const INSTRUCTION_CHARS = 900;
export const BRIEF_MODES = ["off", "free", "full"];

// ---------------------------------------------------------------- conventions read from the repo

const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|spec|specs)\/|\.(?:test|spec)\.[A-Za-z0-9]+$|_test\.(?:go|py|rb|exs?)$|(?:^|\/)test_[^/]+\.py$|Tests?\.(?:java|kt|cs|swift)$/;
// Only code is a test: a document in a spec/ folder isn't (found for real: cli-baton's own brief said
// "Tests live in docs/spec/, named *.md").
const CODE = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|cs|swift|php|exs?|scala|c|cc|cpp|h|hpp|m|lua|dart|clj|hs|ml|sh)$/i;
const isTest = (f) => TEST_FILE.test(f) && CODE.test(f);

/** The repository's files (git's list; a short walk without git), forward slashes, at most `max`. */
export function repoFiles(cwd, max = 20000) {
  const r = spawnSync("git", ["ls-files", "-z"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (r.status === 0 && r.stdout) return r.stdout.split("\0").filter(Boolean).slice(0, max);
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= max || depth > 6) return;
    let names = [];
    try { names = readdirSync(join(cwd, dir)); } catch { return; }
    for (const n of names) {
      if (n.startsWith(".") || n === "node_modules" || n === "target" || n === "dist" || n === "build" || n === "venv") continue;
      const rel = dir ? `${dir}/${n}` : n;
      let st;
      try { st = statSync(join(cwd, rel)); } catch { continue; }
      if (st.isDirectory()) walk(rel, depth + 1); else out.push(rel);
      if (out.length >= max) return;
    }
  };
  walk("", 0);
  return out;
}

/** How test files are named here: "*.test.js", "test_*.py", "*_test.go" … from examples. */
export function testNaming(file) {
  const b = file.split("/").pop();
  let m;
  if ((m = /^(.*)\.(test|spec)(\.[A-Za-z0-9]+)$/.exec(b))) return `*.${m[2]}${m[3]}`;
  if ((m = /^test_.*(\.py)$/.exec(b))) return `test_*${m[1]}`;
  if ((m = /^.*_test(\.[A-Za-z0-9]+)$/.exec(b))) return `*_test${m[1]}`;
  if ((m = /^.*(Tests?)(\.[A-Za-z0-9]+)$/.exec(b))) return `*${m[1]}${m[2]}`;
  return `*${extname(b)}`;
}

/**
 * The existing tests nearest the files the task names: the same name stem first, then the test
 * files closest in the folder tree. Returns { folder, naming, examples }, or null with no tests.
 */
export function nearestTests(files, named = [], words = []) {
  const tests = files.filter(isTest);
  if (!tests.length) return null;
  const stem = (f) => basename(f).replace(/\.(?:test|spec)(?=\.)/, "").replace(/^test_/, "").replace(/_test(?=\.)/, "").replace(/\.[^.]+$/, "").toLowerCase();
  const common = (a, b) => { const x = a.split("/"), y = b.split("/"); let i = 0; while (i < x.length - 1 && i < y.length - 1 && x[i] === y[i]) i++; return i; };
  const score = new Map(tests.map((t) => [t, 0]));
  for (const n of named) {
    const s = stem(n);
    for (const t of tests) {
      let v = common(n, t);
      if (s && stem(t) === s) v += 10;
      if (v > score.get(t)) score.set(t, v);
    }
  }
  // A test named for a word of the goal ("the dashboard" → dashboard.test.js) is the nearest.
  const want = new Set(words.map((w) => String(w).toLowerCase()).filter((w) => w.length >= 4));
  for (const t of tests) if (want.has(stem(t))) score.set(t, score.get(t) + 20);
  const ranked = [...tests].sort((a, b) => score.get(b) - score.get(a) || a.length - b.length || (a < b ? -1 : 1));
  const top = ranked[0];
  const folder = top.includes("/") ? top.slice(0, top.lastIndexOf("/") + 1) : "./";
  return { folder, naming: testNaming(top), examples: ranked.slice(0, 2) };
}

/** The changelog and the shape of its newest entry. */
export function changelogShape(cwd) {
  for (const name of ["CHANGELOG.md", "CHANGES.md", "HISTORY.md", "changelog.md", "NEWS.md"]) {
    const f = join(cwd, name);
    if (!existsSync(f)) continue;
    let text = "";
    try { text = readFileSync(f, "utf8").slice(0, 64 * 1024); } catch { continue; }
    const lines = text.split(/\r?\n/);
    const heads = lines.map((l, i) => [l, i]).filter(([l]) => /^#{2,3}\s/.test(l));
    const head = heads[0];
    const entry = head ? lines.slice(head[1] + 1).find((l) => /^\s*[-*]\s/.test(l)) : lines.find((l) => /^\s*[-*]\s/.test(l));
    return { file: name, heading: head?.[0].trim() ?? null, entry: entry ? clip(entry.trim(), 110) : null };
  }
  return null;
}

/** A decisions or architecture log, if the project keeps one. */
export function decisionsLog(cwd, files) {
  for (const f of ["docs/DECISIONS.md", "DECISIONS.md", "docs/decisions.md", "doc/decisions.md", "docs/ADR.md"]) if (files.includes(f) || existsSync(join(cwd, f))) return { file: f };
  const adr = files.find((f) => /(?:^|\/)(?:adr|adrs|decisions)\/[^/]*\d+[^/]*\.md$/i.test(f));
  return adr ? { file: `${adr.slice(0, adr.lastIndexOf("/") + 1)} (one file per decision, like ${basename(adr)})` } : null;
}

// ---------------------------------------------------------------- the other agent's instructions

/** The instruction files each agent reads on its own. Codex never reads CLAUDE.md, Claude never AGENTS.md. */
const READS = { claude: ["CLAUDE.md"], codex: ["AGENTS.md"], gemini: ["GEMINI.md"], "gemini-cli": ["GEMINI.md"], agy: ["AGENTS.md"], opencode: ["AGENTS.md"], pi: ["AGENTS.md"] };
const INSTRUCTION_FILES = ["CLAUDE.md", "AGENTS.md", "GEMINI.md"];

/** Instruction files the receiving agent won't read by itself: an excerpt, or a pointer when long. */
export function otherInstructions(cwd, tool) {
  const reads = READS[tool] ?? [];
  const own = reads.map((f) => { try { return readFileSync(join(cwd, f), "utf8"); } catch { return ""; } }).join("\n");
  const out = [];
  for (const f of INSTRUCTION_FILES) {
    if (reads.includes(f)) continue;
    let text;
    try { text = readFileSync(join(cwd, f), "utf8"); } catch { continue; }
    // A file cli-baton generated from the same memory as the agent's own says nothing new.
    const body = text.replace(/<!--[\s\S]*?-->/g, "").trim();
    if (!body || (own && own.replace(/<!--[\s\S]*?-->/g, "").trim() === body)) continue;
    if (body.length <= INSTRUCTION_CHARS) out.push({ file: f, excerpt: body });
    else out.push({ file: f, excerpt: `${clip(body, 400)}\n(${f} goes on: read it before you start)`, long: true });
  }
  return out;
}

// ---------------------------------------------------------------- the expert checklist

export const CHECKLIST = [
  { id: "always", always: true, items: [
    "Write tests that fail without the change and pass with it.",
    "Never weaken, skip or delete existing tests.",
    "Keep the change to what the goal asks.",
    "Where the goal is open, choose, and say what you chose."] },
  { id: "http", re: /\b(?:https?|endpoints?|routes?|servers?|api|rest|express|fastify|flask|fastapi|django|koa|middleware|status code|requests?)\b/i,
    items: ["HTTP: require authentication, answer errors with a clear status and a reason, listen on loopback only unless asked, and limit request size."] },
  { id: "spawn", re: /\b(?:spawn|child_process|exec(?:File)?|subprocess|processes?|daemons?|workers?|launch(?:es|ing)?|start(?:s|ing)? (?:a|the) (?:server|process))\b/i,
    items: ["Processes: make the launcher injectable so tests never start real ones, never start the same thing twice, and detach and clean up what you start."] },
  { id: "time", re: /\b(?:dates?|times?|timezones?|time zones?|utc|iso[- ]?8601|weekdays?|calendar|parse|parsing|parser|durations?|timestamps?)\b/i,
    items: ["Dates, times and parsing: test the boundaries, time zones and invalid input."] },
  { id: "paths", re: /\b(?:paths?|files?|folders?|director(?:y|ies)|fs|filesystem|windows|macos|crlf|symlinks?)\b|[\w-]+\.(?:txt|csv|json|ya?ml)\b/i,
    items: ["Paths and files: work on Windows and macOS (separators, /var vs /private/var, long paths, CRLF line endings)."] },
  { id: "cli", re: /\b(?:cli|flags?|options?|argv|arguments?|command[- ]line|subcommands?)\b|--[a-z][\w-]+/i,
    items: ["CLI flags: update the help text and validate the arguments."] },
  { id: "concurrency", re: /\b(?:concurren(?:t|cy)|race|races|parallel|locks?|mutex|async|queue|retr(?:y|ies)|double[- ]click|at once|simultaneous)\b/i,
    items: ["Concurrency: guard against races and double clicks."] },
  { id: "secrets", re: /\b(?:secrets?|tokens?|api[- ]?keys?|passwords?|credentials?|auth(?:entication)?|\.env)\b/i,
    items: ["Secrets: never log or commit them."] }
];

const NO_TESTS = "This project has no tests. Don't add any unless the goal asks for them: read or run what you made to check it.";

/** The checklist sections the task's words and files call for. */
export function checklistFor(signal) {
  return CHECKLIST.filter((c) => c.always || c.re.test(signal));
}

// ---------------------------------------------------------------- the brief

/**
 * The free part of a brief. `goal` is the task's words; `texts` other words from the session;
 * `files` the files it names or touched; `verify` and `verifyFrom` the relay's test command;
 * `tool` the receiving agent; `handoff` its sections for a pickup ({ done, open, inProgress, next });
 * `handoffText` what the handoff already says, so nothing is said twice.
 * Returns { text, parts, tokens }.
 */
export function freeBrief(o) {
  const { sections, parts } = briefSections(o);
  return renderBrief(sections, { handoffText: o.handoffText, parts });
}

/** The free brief's sections and the names of its parts, before rendering. */
export function briefSections({ cwd, goal = "", texts = [], files = [], verify = null, verifyFrom = null, noTests = false, tool = null, handoff = null, variant = "standard" }) {
  const repo = cwd ? repoFiles(cwd) : [];
  const named = [...new Set([...files, ...[goal, ...texts].flatMap((t) => [...String(t ?? "").matchAll(RE.file)].map((m) => m[1].replace(/^\.\//, "")))])];
  const sections = [];
  const parts = [];
  // Conventions.
  const conv = [];
  if (verify) conv.push(`The test command is \`${verify}\`${verifyFrom ? ` (${verifyFrom})` : ""}.`);
  if (variant !== "lean" && cwd) {
    const t = nearestTests(repo, named, String(goal ?? "").split(/[^A-Za-z0-9_-]+/));
    if (t) conv.push(`Tests live in ${t.folder}, named ${t.naming}; the nearest are ${t.examples.join(" and ")}.`);
    for (const c of projectChecks(cwd, verify ?? "").slice(0, 3)) conv.push(`\`${c}\` must keep passing too.`);
    const cl = changelogShape(cwd);
    if (cl) conv.push(`Add a ${cl.file} entry${cl.heading ? ` under "${cl.heading.replace(/^#+\s*/, "")}"` : ""}${cl.entry ? `, shaped like: ${cl.entry}` : ""}.`);
    const d = decisionsLog(cwd, repo);
    if (d) conv.push(`Decisions are logged in ${d.file}; add one for a choice worth explaining.`);
  }
  if (conv.length) { sections.push({ id: "conventions", title: "This project", lines: conv, priority: 3 }); parts.push("conventions"); }
  // The other agent's instruction file.
  if (variant !== "lean" && cwd && tool) {
    for (const o of otherInstructions(cwd, tool)) {
      sections.push({ id: `instructions-${o.file}`, title: `From ${o.file} (written for another agent; you don't read it by yourself)`, lines: [o.excerpt], priority: 2, raw: true });
      parts.push(o.file);
    }
  }
  // Where a pickup stands.
  if (handoff) {
    const done = (handoff.done ?? []).slice(-3);
    const todo = [handoff.inProgress, ...(handoff.open ?? []), handoff.next].filter(Boolean).slice(0, 3);
    const lines = [];
    if (done.length) lines.push(`Done so far: ${done.map((x) => clip(x, 140)).join("; ")}.`);
    if (todo.length) lines.push(`Still to do: ${todo.map((x) => clip(x, 140)).join("; ")}.`);
    if (lines.length) { sections.push({ id: "pickup", title: "Where it stands", lines, priority: 5 }); parts.push("where it stands"); }
  }
  // The checklist.
  const signal = [goal, ...texts, ...named].join("\n");
  const chosen = checklistFor(signal);
  // Asked for tests in a project that has none, an agent adds a test file nobody wanted (D-296).
  const lines = chosen.flatMap((c) => (variant === "lean" && !c.always ? [] : noTests && c.always ? [NO_TESTS, ...c.items.slice(2)] : c.items));
  sections.push({ id: "checklist", title: "Before you call it done", lines, priority: 4 });
  parts.push(`checklist${chosen.length > 1 && variant !== "lean" ? ` (${chosen.filter((c) => !c.always).map((c) => c.id).join(", ")})` : ""}`);
  return { sections, parts };
}

/** Renders sections within the cap, without lines the handoff already says or repeats. */
export function renderBrief(sections, { handoffText = "", parts = [], cap = BRIEF_TOKENS } = {}) {
  const said = norm(handoffText);
  const seen = new Set();
  const kept = sections.map((s) => ({ ...s, lines: s.lines.filter((l) => { const k = norm(l); if (!k || seen.has(k) || (said && said.includes(k))) return false; seen.add(k); return true; }) })).filter((s) => s.lines.length);
  const render = (list) => list.length ? `## Brief from cli-baton\n${list.map((s) => `### ${s.title}\n${s.raw ? s.lines.join("\n") : s.lines.map((l) => `- ${l}`).join("\n")}`).join("\n")}` : "";
  let list = kept;
  let text = render(list);
  // Over the cap: drop whole sections, least valuable first, then trim the last lines.
  while (estimateTokens(text) > cap && list.length) {
    const lowest = [...list].sort((a, b) => a.priority - b.priority)[0];
    if (lowest.lines.length > 1 && !lowest.raw) list = list.map((s) => (s === lowest ? { ...s, lines: s.lines.slice(0, -1) } : s));
    else list = list.filter((s) => s !== lowest);
    text = render(list);
  }
  return { text, parts, tokens: text ? estimateTokens(text) : 0 };
}

const norm = (s) => String(s ?? "").toLowerCase().replace(/[`*_"'.,;:()]/g, "").replace(/\s+/g, " ").trim();
function clip(s, n) { const x = String(s ?? "").replace(/\s+/g, " ").trim(); return x.length > n ? `${x.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : x; }

// ---------------------------------------------------------------- sharpen: one cheap call

/** A goal too short or vague to say when it's done: under about 40 words, with no concrete criteria. */
export function isVague(goal) {
  const g = String(goal ?? "").trim();
  if (!g) return false;
  const words = g.split(/\s+/).length;
  if (words >= 40) return false;
  const concrete = /\d|`|\b(?:must|should|exactly|at least|at most|returns?|outputs?|equals?|given|when .+ then|so that|so it)\b|^\s*[-*]\s|\n\s*[-*\d]/im;
  return !concrete.test(g);
}

export const SHARPEN_SCHEMA = {
  type: "object", additionalProperties: false, required: ["criteria"],
  properties: { criteria: { type: "array", minItems: 3, maxItems: 8, items: { type: "string", minLength: 3, maxLength: 200 } } }
};

/** The one prompt the sharpen call sends: the goal, the language, a few file names, nothing else. */
export function sharpenPrompt(goal, { lang = null, files = [] } = {}) {
  return [
    "Read this coding task as a careful engineer would, and list 3 to 8 concrete acceptance criteria and edge cases that a finished change should meet.",
    "Each item: one short, checkable sentence. Stay within what the task asks; add no new features. Answer only with the JSON object.",
    // It hasn't seen the code (found for real: "written in CommonJS style" for an ES-module project).
    "You haven't seen the code: say only what the change must do, nothing about its style, files or tests.",
    lang ? `Project language: ${lang}.` : null,
    files.length ? `Files it names: ${files.slice(0, 6).join(", ")}.` : null,
    `Task: ${String(goal).trim().slice(0, 1200)}`
  ].filter(Boolean).join("\n");
}

const goalHash = (goal) => createHash("sha256").update(String(goal).trim().replace(/\s+/g, " ").toLowerCase()).digest("hex").slice(0, 20);

/** A reading of this goal made earlier (by a relay or --show-brief), with no call; null without one. */
export function cachedReading(gw, goal) {
  if (!gw.stateDir || !goal) return null;
  try { const c = JSON.parse(readFileSync(join(gw.stateDir, "brief-cache", `${goalHash(goal)}.json`), "utf8")); return Array.isArray(c.criteria) && c.criteria.length ? c.criteria : null; } catch { return null; }
}

/** The balanced model of a ready agent for the sharpen call: never the best tier. */
export function sharpenTarget(gw) {
  const ready = gw.status().targets.filter((t) => t.state === "ready");
  const tier = (id) => gw.config.targets[id]?.tier;
  return ready.find((t) => tier(t.target) === "balanced")?.target ?? ready.find((t) => tier(t.target) === "fast")?.target ?? null;
}

/**
 * The goal read as concrete criteria: { criteria, cached, target, usage, cost, promptTokens } or
 * null (no target, or the call failed: the brief goes on without it). Cached per goal in the state
 * folder, so a resume or a second relay on the same goal pays nothing.
 */
export async function sharpen(gw, goal, { lang = null, files = [], signal, run = (m, p, o) => gw.run(m, p, o) } = {}) {
  const dir = gw.stateDir ? join(gw.stateDir, "brief-cache") : null;
  const file = dir ? join(dir, `${goalHash(goal)}.json`) : null;
  if (file && existsSync(file)) {
    try { const c = JSON.parse(readFileSync(file, "utf8")); if (Array.isArray(c.criteria) && c.criteria.length) return { ...c, cached: true }; } catch { /* rewrite it */ }
  }
  const target = sharpenTarget(gw);
  if (!target) return null;
  const prompt = sharpenPrompt(goal, { lang, files });
  let r;
  try { r = await run(`@${target}`, prompt, { schema: SHARPEN_SCHEMA, signal, checkpoint: false, cache: false, maxTokens: 600 }); } catch { return null; }
  const criteria = (r?.data?.criteria ?? []).map((c) => String(c).trim()).filter(Boolean).slice(0, 8);
  if (criteria.length < 3) return null;
  const out = { criteria, target, usage: r.usage ?? null, cost: r.cost ?? null, promptTokens: estimateTokens(prompt) };
  if (file) { try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ criteria, target, promptTokens: out.promptTokens })); } catch { /* not cached */ } }
  return { ...out, cached: false };
}

/** The sharpened criteria as a brief section, labelled as cli-baton's reading. */
export function criteriaSection(criteria) {
  return { id: "criteria", title: "cli-baton's reading of the goal (guidance, not extra requirements: where the goal says otherwise, the goal wins)", lines: criteria, priority: 2.5 };
}

/** Which brief a setting asks for: "off", "free" or "full" (the default: sharpen only a vague goal). */
export function briefMode(o = {}, settings = {}, env = process.env) {
  if (o.brief === false || o.noBrief) return "off";
  const v = String(o.brief ?? env.CLI_BATON_BRIEF ?? settings.brief ?? "full").toLowerCase();
  return BRIEF_MODES.includes(v) ? v : "full";
}

/** Prepends a brief to a prompt (an empty brief leaves it as it is). */
export function withBrief(prompt, brief) {
  return brief?.text ? `${brief.text}\n\n## The task\n${prompt}` : prompt;
}

/** A one-line description of what a brief added. */
export function briefLine(brief) {
  if (!brief?.text) return null;
  return `Brief added (${brief.tokens} tokens): ${brief.parts.join(", ")}.`;
}


/**
 * The whole brief for one agent: the free part, and the criteria a sharpen call found (kept in the
 * relay's state, so they're asked for once). `criteria` null: none.
 */
export function composeBrief(o, criteria = null) {
  const { sections, parts } = briefSections(o);
  if (criteria?.length) { sections.push(criteriaSection(criteria)); parts.push(`a reading of the goal (${criteria.length} criteria)`); }
  return renderBrief(sections, { handoffText: o.handoffText, parts });
}

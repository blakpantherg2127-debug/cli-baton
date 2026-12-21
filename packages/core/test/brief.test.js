// The brief (D-177): what a skilled user adds when handing a task to an agent. The free part reads
// the repository; the sharpen part is one cheap call, only for a vague goal, whose criteria guide
// the agent and are never checked. Agents are scripted and the sharpen call is a stand-in: no model
// calls. Temporary folders only; never the real home folder or the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway, estimateTokens } from "../src/index.js";
import { relay, readRelay, spentNote } from "../src/relay.js";
import { freeBrief, composeBrief, nearestTests, testNaming, changelogShape, decisionsLog, otherInstructions, checklistFor, isVague, sharpen, sharpenPrompt, sharpenTarget, renderBrief, briefMode, withBrief, briefLine, cachedReading, BRIEF_TOKENS, SHARPEN_SCHEMA } from "../src/brief.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "brief-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), text); }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const PROJECT = {
  "package.json": JSON.stringify({ scripts: { test: "node --test", lint: "eslint ." } }),
  "src/export.js": "export function exportCsv() {}\n",
  "src/server.js": "export function start() {}\n",
  "test/export.test.js": "// test\n",
  "test/server.test.js": "// test\n",
  "CHANGELOG.md": "# Changelog\n\n## 1.2.0 (unreleased)\n\n- **Streaming export** (`test/export.test.js`): rows stream.\n- Older entry.\n",
  "docs/DECISIONS.md": "- **D-1 Use streams.** Because.\n",
  "CLAUDE.md": "Always run npm test before finishing.\nUse 2-space indents.\n"
};

test("conventions: the nearest existing tests and how they're named, the changelog's shape, the decisions log", () => {
  const dir = repo(PROJECT);
  const files = git(dir, "ls-files").split("\n");
  const t = nearestTests(files, ["src/export.js"]);
  assert.deepEqual(t, { folder: "test/", naming: "*.test.js", examples: ["test/export.test.js", "test/server.test.js"] });
  assert.equal(nearestTests(files, ["src/server.js"]).examples[0], "test/server.test.js", "the same name stem first");
  assert.equal(testNaming("pkg/parse_test.go"), "*_test.go");
  assert.equal(testNaming("tests/test_cal.py"), "test_*.py");
  assert.equal(nearestTests(["src/a.js"], ["src/a.js"]), null);
  assert.deepEqual(changelogShape(dir), { file: "CHANGELOG.md", heading: "## 1.2.0 (unreleased)", entry: "- **Streaming export** (`test/export.test.js`): rows stream." });
  assert.deepEqual(decisionsLog(dir, files), { file: "docs/DECISIONS.md" });
});

test("the other agent's instruction file: Codex gets CLAUDE.md, Claude gets AGENTS.md, a long one is pointed to", () => {
  const dir = repo({ ...PROJECT, "AGENTS.md": "Codex: prefer small commits.\n" });
  assert.deepEqual(otherInstructions(dir, "codex").map((o) => o.file), ["CLAUDE.md"]);
  assert.match(otherInstructions(dir, "codex")[0].excerpt, /Always run npm test before finishing\./);
  assert.deepEqual(otherInstructions(dir, "claude").map((o) => o.file), ["AGENTS.md"]);
  writeFileSync(join(dir, "CLAUDE.md"), `${"Rule. ".repeat(400)}\n`);
  const long = otherInstructions(dir, "codex")[0];
  assert.equal(long.long, true);
  assert.match(long.excerpt, /CLAUDE\.md goes on: read it before you start/);
  // A file cli-baton generated from the same memory as the agent's own says nothing new.
  writeFileSync(join(dir, "CLAUDE.md"), "<!-- generated -->\nSame rules.\n");
  writeFileSync(join(dir, "AGENTS.md"), "<!-- generated -->\nSame rules.\n");
  assert.deepEqual(otherInstructions(dir, "codex"), []);
});

test("the checklist: always the basics, plus what the task's words and files call for", () => {
  const ids = (s) => checklistFor(s).map((c) => c.id);
  assert.deepEqual(ids("Rename a variable."), ["always"]);
  assert.deepEqual(ids("Add a POST /export endpoint to the server."), ["always", "http"]);
  assert.ok(ids("Parse ISO 8601 dates in the importer").includes("time"));
  assert.ok(ids("spawn the worker with child_process").includes("spawn"));
  assert.ok(ids("Add a --dry-run flag").includes("cli"));
  assert.ok(ids("Store the API key from .env").includes("secrets"));
  assert.ok(ids("Fix the race when two requests save at once").includes("concurrency"));
  const all = checklistFor("").flatMap((c) => c.items).join(" ");
  assert.match(all, /fail without the change and pass with it/);
  assert.match(all, /Never weaken, skip or delete existing tests/);
});

test("the free brief: the test command and where it came from, conventions, the checklist; within its cap", () => {
  const dir = repo(PROJECT);
  const b = freeBrief({ cwd: dir, goal: "Add a /health endpoint to src/server.js.", verify: "npm test", verifyFrom: "the project's own test command", tool: "codex" });
  assert.match(b.text, /^## Brief from cli-baton/);
  assert.match(b.text, /The test command is `npm test` \(the project's own test command\)\./);
  assert.match(b.text, /Tests live in test\/, named \*\.test\.js; the nearest are test\/server\.test\.js/);
  assert.match(b.text, /`npm run -s lint` must keep passing too\./);
  assert.match(b.text, /Add a CHANGELOG\.md entry under "1\.2\.0 \(unreleased\)"/);
  assert.match(b.text, /From CLAUDE\.md[\s\S]*Always run npm test before finishing\./);
  assert.match(b.text, /HTTP: require authentication/);
  assert.ok(b.tokens <= BRIEF_TOKENS, `${b.tokens} tokens`);
  assert.deepEqual(b.parts, ["conventions", "CLAUDE.md", "checklist (http)"]);
  assert.equal(briefLine(b), `Brief added (${b.tokens} tokens): conventions, CLAUDE.md, checklist (http).`);
  // The lean variant: the test command and the basics only.
  const lean = freeBrief({ cwd: dir, goal: "Add a /health endpoint.", verify: "npm test", tool: "codex", variant: "lean" });
  assert.doesNotMatch(lean.text, /HTTP|CLAUDE\.md|Tests live/);
  assert.ok(lean.tokens < b.tokens);
});

test("a brief over its cap drops the least valuable lines first, and never repeats what the handoff says", () => {
  const long = Array.from({ length: 80 }, (_, i) => `Line ${i} with enough words to cost several tokens each time.`);
  const r = renderBrief([{ id: "a", title: "Keep", lines: ["Keep this one."], priority: 5 }, { id: "b", title: "Drop", lines: long, priority: 1 }], { cap: 120 });
  assert.ok(r.tokens <= 120);
  assert.match(r.text, /Keep this one\./);
  const d = renderBrief([{ id: "a", title: "T", lines: ["Done so far: the parser.", "Write tests that fail without the change and pass with it."], priority: 1 }], { handoffText: "Done so far: the parser." });
  assert.doesNotMatch(d.text, /Done so far/);
  const twice = renderBrief([{ id: "a", title: "A", lines: ["Same line."], priority: 1 }, { id: "b", title: "B", lines: ["Same line."], priority: 1 }]);
  assert.equal(twice.text.match(/Same line/g).length, 1);
});

test("a pickup says plainly what is done and what is still to do", () => {
  const dir = repo(PROJECT);
  const b = freeBrief({ cwd: dir, goal: "Stream the export.", verify: "npm test", tool: "claude", handoff: { done: ["Added the streaming writer."], open: ["Wire it into the route."], inProgress: "Fixing the header row.", next: null } });
  assert.match(b.text, /Done so far: Added the streaming writer\./);
  assert.match(b.text, /Still to do: Fixing the header row\.; Wire it into the route\./);
});

test("vague goals: short and without concrete criteria", () => {
  assert.equal(isVague("Add dark mode."), true);
  assert.equal(isVague("Make the export faster"), true);
  assert.equal(isVague("Add dark mode; the toggle must persist across reloads."), false);
  assert.equal(isVague("Return 429 when a key makes more than 10 requests a minute."), false);
  assert.equal(isVague(`Add dark mode ${"word ".repeat(45)}`), false, "40 words or more says enough");
  assert.equal(isVague("Fix `parseDate`."), false);
  assert.equal(isVague(""), false);
});

function gwWithTiers(states) {
  const a = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }), async invoke() { return { text: "x" }; } });
  return createGateway({ adapters: Object.keys(states).map(a), detect: false, stateDir: join(mkdtempSync(join(tmpdir(), "brief-gw-")), ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(Object.entries(states).map(([id, tier]) => [id, { adapter: id, provider: id, tier }])) } });
}

test("sharpen: one call on a balanced model, never the best; its prompt is small; cached per goal", async () => {
  const gw = await gwWithTiers({ opus: "best", sonnet: "balanced", haiku: "fast" });
  try {
    assert.equal(sharpenTarget(gw), "sonnet");
    const calls = [];
    const run = async (model, prompt, opts) => { calls.push({ model, prompt, opts }); return { data: { criteria: ["The toggle is in Settings.", "The choice persists across reloads.", "Defaults to the system theme."] }, usage: { input: 180, output: 60 }, cost: { apiUsd: 0.0012 } }; };
    const r = await sharpen(gw, "Add dark mode.", { lang: "js", run });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].model, "@sonnet");
    assert.deepEqual(calls[0].opts.schema, SHARPEN_SCHEMA);
    assert.ok(r.promptTokens < 150, `the sharpen prompt is ${r.promptTokens} tokens`);
    assert.equal(r.cached, false);
    assert.equal(r.criteria.length, 3);
    const again = await sharpen(gw, "  add dark mode. ", { run });
    assert.equal(calls.length, 1, "the same goal is read once");
    assert.equal(again.cached, true);
    assert.deepEqual(cachedReading(gw, "Add dark mode."), r.criteria);
    // Fewer than 3 criteria or a failed call: no reading, and the brief goes on without one.
    assert.equal(await sharpen(gw, "Add light mode.", { run: async () => ({ data: { criteria: ["One."] } }) }), null);
    assert.equal(await sharpen(gw, "Add sepia mode.", { run: async () => { throw new Error("down"); } }), null);
  } finally { await gw.close(); }
  const onlyBest = await gwWithTiers({ opus: "best" });
  try { assert.equal(sharpenTarget(onlyBest), null, "never the best tier"); } finally { await onlyBest.close(); }
  console.log(`# the sharpen prompt for "Add dark mode." is ${estimateTokens(sharpenPrompt("Add dark mode.", { lang: "js" }))} tokens`);
});

test("settings: off, free or full (the default), from the option, CLI_BATON_BRIEF or the config", () => {
  assert.equal(briefMode({}, {}, {}), "full");
  assert.equal(briefMode({ brief: "off" }, {}, {}), "off");
  assert.equal(briefMode({ brief: false }, {}, {}), "off");
  assert.equal(briefMode({}, { brief: "free" }, {}), "free");
  assert.equal(briefMode({}, {}, { CLI_BATON_BRIEF: "off" }), "off");
  assert.equal(briefMode({ brief: "nonsense" }, {}, {}), "full");
  assert.equal(withBrief("Do it.", { text: "" }), "Do it.");
  assert.equal(withBrief("Do it.", { text: "## Brief from cli-baton\n- x" }), "## Brief from cli-baton\n- x\n\n## The task\nDo it.");
  assert.equal(composeBrief({ goal: "x" }, ["A.", "B.", "C."]).parts.at(-1), "a reading of the goal (3 criteria)");
});

// ---------------------------------------------------------------- in a relay

function relayRepo() {
  return repo({
    "package.json": "{}\n",
    "steps.txt": "",
    "check.js": "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nif (n >= 2) { console.log('# pass 2\\n# fail 0'); } else { console.log('# pass ' + n + '\\n# fail ' + (2 - n)); process.exit(1); }\n",
    "CLAUDE.md": "Keep functions small.\n"
  });
}

/** Writes one step per turn and keeps the prompts it got; its tier and whether it answers a sharpen call. */
function agent(id, prompts) {
  return {
    id, kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, structuredOutput: "native" }),
    async invoke(req) {
      const text = String(req.messages.at(-1)?.content ?? "");
      if (req.schema) { const data = { criteria: ["The step file gains one line per turn.", "check.js passes.", "No other file changes."] }; return { text: JSON.stringify(data), data, usage: { input: 150, output: 40 } }; }
      prompts.push({ id, text });
      const f = join(req.cwd, "steps.txt");
      writeFileSync(f, `${readFileSync(f, "utf8")}${id} step\n`);
      return { text: `${id} did a step`, usage: { input: 10, output: 5 } };
    }
  };
}

async function relayGateway(dir, agents) {
  return createGateway({ adapters: agents, detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id, tier: "balanced" }])) } });
}

test("relay: the first turn and a switch to another agent get the brief; a turn on the same agent doesn't", async () => {
  const dir = relayRepo(), prompts = [];
  const gw = await relayGateway(dir, [agent("codex", prompts), agent("claude", prompts)]);
  try {
    const info = [];
    const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: (s) => info.push(s), cwd: dir, goal: "Add two steps.", verify: "node check.js", on: ["codex", "claude"], maxRollbacks: 0 });
    assert.equal(r.status, "done");
    assert.match(prompts[0].text, /^## Brief from cli-baton[\s\S]*From CLAUDE\.md[\s\S]*Keep functions small\.[\s\S]*## The task\nAdd two steps\./);
    assert.doesNotMatch(prompts[1].text, /Brief from cli-baton/, "the same agent's next turn carries on without it");
    assert.ok(info.some((s) => /Brief added \(\d+ tokens\)/.test(s)), info.join("\n"));
    const st = readRelay(gw);
    assert.equal(st.brief.variant, "standard+sharpen", "a vague goal is read once");
    assert.match(prompts[0].text, /cli-baton's reading of the goal \(guidance, not extra requirements/);
    assert.match(prompts[0].text, /- The step file gains one line per turn\./);
    // Its tokens are the brief's own part of what the relay spent.
    assert.deepEqual({ input: st.spentBy.brief.input, output: st.spentBy.brief.output }, { input: 150, output: 40 });
    assert.match(spentNote(st), /on the brief/);
    // The criteria never become requirements the checker enforces.
    assert.ok(!JSON.stringify(st.ledger).includes("one line per turn"));
  } finally { await gw.close(); }
});

test("relay: a switch to another agent brings the brief, written for that agent", async () => {
  const dir = relayRepo(), prompts = [];
  // codex stops after one turn (a usage limit), so claude takes over.
  const codex = agent("codex", prompts);
  let n = 0;
  const limited = { ...codex, async invoke(req) { if (!req.schema && ++n > 1) { const { GatewayError } = await import("../src/errors.js"); throw new GatewayError("limit", { code: "QUOTA_LIMIT" }); } return codex.invoke(req); } };
  const gw = await relayGateway(dir, [limited, agent("claude", prompts)]);
  writeFileSync(join(dir, "AGENTS.md"), "Prefer small commits.\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "agents");
  try {
    const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Add two steps; check.js must pass.", verify: "node check.js", on: ["codex", "claude"], maxRollbacks: 0, sleep: async () => {} });
    assert.equal(r.status, "done");
    assert.deepEqual(prompts.map((p) => p.id), ["codex", "claude"]);
    assert.match(prompts[0].text, /From CLAUDE\.md/, "Codex gets Claude's file");
    assert.match(prompts[1].text, /^## Brief from cli-baton[\s\S]*From AGENTS\.md[\s\S]*Prefer small commits\./, "Claude, on the switch, gets Codex's");
    assert.equal(readRelay(gw).brief.variant, "standard", "a concrete goal isn't sharpened");
  } finally { await gw.close(); }
});

test("relay --no-brief: no brief and no call", async () => {
  const dir = relayRepo(), prompts = [];
  const gw = await relayGateway(dir, [agent("codex", prompts)]);
  try {
    await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Add two steps.", verify: "node check.js", on: ["codex"], brief: "off" });
    assert.ok(prompts.every((p) => !p.text.includes("Brief from cli-baton")));
    const st = readRelay(gw);
    assert.equal(st.brief.variant, "off");
    assert.equal(st.spentBy?.brief, undefined);
  } finally { await gw.close(); }
});

test("relay --show-brief prints the brief and runs nothing", () => {
  const dir = relayRepo();
  const head = git(dir, "rev-parse", "HEAD");
  const r = spawnSync(process.execPath, [CLI, "relay", "Add two steps; check.js must pass.", "--verify", "node check.js", "--show-brief"], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: dir, USERPROFILE: dir, CLI_BATON_NO_TIP: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^## Brief from cli-baton/);
  assert.match(r.stdout, /The test command is `node check\.js`/);
  assert.match(r.stdout, /variant: standard/);
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(git(dir, "branch", "--list", "baton/*"), "", "no branch made");
});

test("brief, found for real on cli-baton's own repo: tests are code, the goal's words find the nearest, the checklist outlasts the reading, and the reading is told it hasn't seen the code", async () => {
  const { nearestTests, renderBrief, sharpenPrompt, criteriaSection } = await import("../src/brief.js");
  const files = ["docs/spec/session-v1.md", "docs/spec/handoff.md", "packages/core/test/pr.test.js", "packages/core/test/dashboard.test.js", "packages/core/src/dashboard.js"];
  // "Tests live in docs/spec/, named *.md" was what it said.
  const t = nearestTests(files, [], ["Add", "a", "dark", "mode", "toggle", "to", "the", "dashboard"]);
  assert.equal(t.folder, "packages/core/test/");
  assert.equal(t.naming, "*.test.js");
  assert.equal(t.examples[0], "packages/core/test/dashboard.test.js");
  // Over the cap, the reading of the goal is trimmed before the checklist goes.
  const long = Array.from({ length: 8 }, (_, i) => `Criterion ${i} ${"word ".repeat(30)}`);
  const r = renderBrief([
    { id: "conventions", title: "This project", lines: ["The test command is `npm test`."], priority: 3 },
    { id: "checklist", title: "Before you call it done", lines: ["Write tests that fail without the change and pass with it."], priority: 4 },
    criteriaSection(long)
  ], { cap: 300 });
  assert.match(r.text, /Write tests that fail without the change/);
  assert.match(r.text, /npm test/);
  assert.match(sharpenPrompt("Add dark mode."), /You haven't seen the code/);
});

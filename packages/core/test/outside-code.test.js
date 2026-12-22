// D-197: an agent that says a test which failed before the relay started fails for a reason outside
// the code (a missing tool, a broken install, no network) is heard: the relay records it, the stuck
// summary and the needs-you event carry it, and the dashboard card shows it. Stand-in agents, a real
// git repo, a temp state folder; no real agent runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay, outsideCodeIn, outsideCodeWords } from "../src/relay.js";
import { readEvents, makeEvent } from "../src/events.js";
import { dashboardReport, serveDashboard } from "../src/dashboard.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

// Two tests that fail before any change: the task's own ("needs 3 steps") and one that needs a tool.
function repo() {
  const dir = tmp("outside-code-");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "tests.js"), `const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;
const fail = []; if (n < 3) fail.push('needs 3 steps'); if (!require('fs').existsSync('tool.ok')) fail.push('the tool is installed');
for (const f of fail) console.log('not ok 1 - ' + f);
console.log('# pass ' + (2 - fail.length) + '\\n# fail ' + fail.length); process.exit(fail.length ? 1 : 0);
`);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

/** A stand-in agent that writes the steps and ends its turn on `text`. */
const agent = (text) => ({ id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
  writeFileSync(join(req.cwd, "steps.txt"), "a\nb\nc\n");
  return { text, usage: { input: 1, output: 1 } };
} });

async function runRelay(text) {
  const dir = repo(), events = tmp("outside-events-");
  const clock = { t: Date.parse("2026-12-22T10:00:00Z") };
  const a = agent(text);
  const gw = await createGateway({ adapters: [a], detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  try {
    const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Write three steps.", verify: "node tests.js", setup: "none", maxTurns: 2, eventsDir: events, now: () => clock.t, sleep: async () => assert.fail("no wait"), notifyPhone: async () => [] });
    return { r, st: readRelay(gw), events: readEvents(events), dir };
  } finally { await gw.close(); }
}

const SAYS = "I wrote the three steps. `the tool is installed` fails because jq isn't installed here, so I left it alone.";

test("a turn that says a test fails because a tool is missing is recorded, and the stuck summary and the needs-you event carry it", async () => {
  const { r, st, events } = await runRelay(SAYS);
  assert.notEqual(r.status, "done");
  assert.deepEqual(st.failingBefore.sort(), ["needs 3 steps", "the tool is installed"]);
  assert.equal(st.outsideCode.length, 1, "deduped by test: two turns said it, the latest is kept");
  assert.deepEqual({ ...st.outsideCode[0] }, { test: "the tool is installed", reason: "jq isn't installed here, so I left it alone.", turn: 2, agent: "aa" });
  assert.match(st.summary, /aa says `the tool is installed` fails because jq isn't installed here, so I left it alone\./);
  const ny = events.filter((e) => e.type === "needs-you").at(-1);
  assert.equal(ny.reason, r.status);
  assert.deepEqual(ny.outsideCode, [{ test: "the tool is installed", reason: "jq isn't installed here, so I left it alone.", agent: "aa" }]);
});

test("a turn that names no such test records nothing", async () => {
  const { st, events } = await runRelay("I wrote the three steps. The tool test still fails; I'm not sure why.");
  assert.equal(st.outsideCode, undefined);
  assert.doesNotMatch(st.summary, /fails because/);
  assert.equal(events.filter((e) => e.type === "needs-you").at(-1).outsideCode, undefined);
});

test("the rules: a reason outside the code next to a failing test, 200 characters, no code, short names only in backticks", () => {
  const tests = ["the tool is installed", "parses input", "a"];
  assert.deepEqual(outsideCodeIn(SAYS, tests), [{ test: "the tool is installed", reason: "jq isn't installed here, so I left it alone." }]);
  // Named without a reason, or with a reason that isn't about it failing: nothing.
  assert.deepEqual(outsideCodeIn("`parses input` now passes.", tests), []);
  assert.deepEqual(outsideCodeIn("`parses input` was missing a semicolon; fixed.", tests), []);
  // A bug in the code is not a reason outside it (found in review): bare "missing", "not found", "network".
  assert.deepEqual(outsideCodeIn("`parses input` fails because parseDate is missing.", tests), []);
  // Found on a real agent (Claude Haiku, D-199): the test in one sentence, the reason in the next.
  const REAL = "- `slug collapses runs of spaces` (`\"a  b   c\"` → `\"a-b-c\"`): now passes. It failed before the change.\n- `config parses with jq`: still fails, for a reason outside the code. `jq` is not installed on this machine, so `execFileSync(\"jq\", ...)` throws. I did not install it.";
  assert.deepEqual(outsideCodeIn(REAL, ["slug collapses runs of spaces", "config parses with jq"]), [{ test: "config parses with jq", reason: "jq is not installed on this machine, so execFileSync(\"jq\", ...) throws." }]);
  // The prompt's own words with no reason given still count, and say so.
  assert.deepEqual(outsideCodeIn("`parses input` still fails, for a reason outside the code.", tests), [{ test: "parses input", reason: "a reason outside the code (the agent named none)" }]);
  // The next sentence about another of the tests doesn't lend its reason.
  assert.deepEqual(outsideCodeIn("`parses input` still fails. `a` fails because jq is not installed.", tests).map((x) => x.test), ["a"]);
  assert.deepEqual(outsideCodeIn("`parses input` fails: the fixture file was not found.", tests), []);
  assert.deepEqual(outsideCodeIn("`parses input` fails because the network mock returns 500.", tests), []);
  assert.deepEqual(outsideCodeIn("`parses input` fails because jq: command not found.", tests), [{ test: "parses input", reason: "jq: command not found." }]);
  // A short name counts only in backticks.
  assert.deepEqual(outsideCodeIn("a test fails: no network here.", tests), []);
  assert.deepEqual(outsideCodeIn("`a` fails because there is no network here.", tests), [{ test: "a", reason: "there is no network here." }]);
  // Code blocks are dropped, and the reason is kept to 200 characters.
  assert.deepEqual(outsideCodeIn("```\n`parses input` fails because permission denied\n```", tests), []);
  const long = outsideCodeIn(`\`parses input\` fails because the network is down ${"x".repeat(400)}`, tests)[0].reason;
  assert.equal(long.length, 200);
  assert.deepEqual(outsideCodeIn("", tests), []);
  assert.deepEqual(outsideCodeIn(SAYS, []), []);
  assert.equal(outsideCodeWords({}), "");
  // The event keeps the field, and only that kind of event does.
  assert.deepEqual(makeEvent("needs-you", { reason: "stuck", outsideCode: [{ test: "t", reason: "r", agent: "aa" }] }).outsideCode, [{ test: "t", reason: "r", agent: "aa" }]);
  assert.equal(makeEvent("done", { outsideCode: [{ test: "t" }] }).outsideCode, undefined);
});

test("the dashboard card shows what the agent said, escaped", async () => {
  const { st, dir } = await runRelay(SAYS);
  const gw = { env: { HOME: tmp("outside-home-") }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const d = await dashboardReport(gw, { cwds: [dir], quota: false, sessions: false, learnMerges: false, events: false });
  const row = [...d.relays, ...d.finished].find((x) => x.goal === "Write three steps." && x.status === st.status);
  assert.deepEqual(row.outsideCode, [{ test: "the tool is installed", reason: "jq isn't installed here, so I left it alone.", agent: "aa" }]);
  // The page's own oc() and esc(), run on a hostile reason.
  const s = await serveDashboard({ gateway: gw, token: "outside-token-0123456789abcdef", port: 0, cwds: () => [] });
  let html;
  try { html = await (await fetch(s.url + "/")).text(); } finally { await s.close(); }
  const pick = (start) => { const i = html.indexOf(start); assert.ok(i >= 0, start); return html.slice(i, html.indexOf("\n", i)); };
  const oc = new Function(`${pick("const esc=")}; ${pick("function oc(")}; return oc;`)();
  const out = oc({ outsideCode: [{ agent: "aa", test: "t<1>", reason: "<img src=x onerror=alert(1)> missing" }] });
  assert.match(out, /aa says <code>t&lt;1&gt;<\/code> fails because &lt;img src=x onerror=alert\(1\)&gt; missing/);
  assert.doesNotMatch(out, /<img/);
  assert.equal(oc({}), "");
  // The stuck card in "Needs you" uses it.
  assert.match(html, /carries on from its branch<\/div>'\+oc\(r\)\+'<div class="act">/);
});

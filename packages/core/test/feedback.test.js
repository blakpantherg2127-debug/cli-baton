// D-211: `cli-baton feedback` prints a ready-to-paste issue body with the tester's words, versions, the
// agents found and their modes, the last relay in this folder (no code or diffs) and the last crash, all
// redacted; --save writes it to a file; nothing is sent. Fixture relays and crashes in temp folders;
// the CLI runs with the fake Claude Code; no model runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeRelay } from "../src/relay.js";
import { saveCrash } from "../src/crash.js";
import { feedbackBody, relayFacts } from "../src/feedback.js";
import { FAKE_CLI_PATH } from "../src/testing/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
// Built at run time so the repository holds no key-shaped string (the secret scan reads history).
const SECRET = ["sk", "proj", "notarealkey".repeat(4)].join("-");
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

function setup() {
  const home = tmp("feedback-home-"), state = join(home, "state"), proj = join(home, "my project");
  mkdirSync(proj, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: proj });
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: state, CLI_BATON_NO_TIP: "1", CLAUDE_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "claude", OPENAI_API_KEY: SECRET };
  return { home, state, proj, env };
}
function finishedRelay(proj, home) {
  const now = Date.now();
  writeRelay({ stateDir: join(proj, ".clibaton") }, {
    version: 1, id: "r1", repo: proj, goal: `Add --json (key ${SECRET})`, branch: "baton/relay-r1", into: "main", status: "stuck", startedAt: now - 3600000, endedAt: now - 60000,
    summary: `Stuck after 2 turns: \`npm test\` still fails in ${join(home, "my project")}.\nThe diff was:\n+const secret = 1`,
    turns: [
      { n: 1, target: "claude-opus", at: now - 3000000, tests: { passed: 3, failed: 2, failures: [{ name: "parses --json" }, { name: "keeps order" }] } },
      { n: 2, target: "codex", at: now - 120000, tests: { passed: 4, failed: 1, failures: [{ name: "keeps order" }] } }
    ]
  });
}
const run = (env, cwd, ...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8", timeout: 120000 }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; };

test("feedback: the body has every part, and no secret or home folder", () => {
  const s = setup();
  finishedRelay(s.proj, s.home);
  saveCrash(new TypeError(`boom with ${SECRET}`), { stateDir: s.state, argv: ["relay", "--token", SECRET], env: s.env, version: "0.2.0", home: s.home });
  const r = run(s.env, s.proj, "feedback", "the relay stopped and I don't know why");
  assert.equal(r.status, 0, r.stderr);
  const b = r.stdout;
  for (const h of ["## What happened", "## Versions", "## Agents found", "## The last relay in this folder", "## The last unexpected crash"]) assert.ok(b.includes(h), h);
  assert.match(b, /the relay stopped and I don't know why/);
  assert.match(b, /- cli-baton \d+\.\d+\.\d+\n- Node \d+/);
  assert.match(b, /- claude-[\w-]+: \w+/, "the fake Claude Code was found");
  assert.match(b, /relay r1: stuck after 2 turn\(s\) on claude-opus, codex/);
  assert.match(b, /- Stuck after 2 turns: `npm test` still fails in ~/, "the stop line, home folder scrubbed");
  assert.match(b, /last test run: 4 passed, 1 failed: keeps order/);
  assert.match(b, /TypeError: boom with <redacted>/);
  assert.ok(!b.includes(SECRET), "no secret anywhere");
  assert.ok(!b.includes(s.home), "no home folder");
  assert.ok(!b.includes("+const secret"), "no code or diff from the summary");
  assert.ok(!/Add --json/.test(b), "the goal isn't included either: it can hold anything");
  assert.match(r.stderr, /Nothing was saved or sent/);
  assert.deepEqual(readdirSync(s.proj).filter((f) => f.startsWith("cli-baton-feedback")), [], "printed only");
});

test("feedback --save writes the same body to a file", () => {
  const s = setup();
  const r = run(s.env, s.proj, "feedback", "--save", "--out", "fb.md");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(s.proj, "fb.md"), "utf8"), r.stdout);
  assert.match(r.stderr, /saved fb\.md/);
});

test("with no relay and no crash it says so instead of failing", () => {
  const s = setup();
  const r = run(s.env, s.proj, "feedback");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /No relay has run in this folder\./);
  assert.match(r.stdout, /None saved on this machine\./);
  assert.match(r.stdout, /_\(say what happened/);
});

test("relayFacts and the body from data: no agents, a relay with no tests yet", () => {
  assert.equal(relayFacts(null), null);
  const f = relayFacts({ id: "x", status: "running", turns: [{ target: "a" }], summary: "" });
  assert.deepEqual([f.turns, f.agents, f.tests, f.line], [1, ["a"], null, ""]);
  const b = feedbackBody({ words: "hi", agents: [], relay: { id: "x", status: "running", turns: [] }, env: {}, home: "/nowhere" });
  assert.match(b, /- none: `cli-baton doctor` says why/);
  assert.match(b, /relay x: running after 0 turn\(s\)/);
});

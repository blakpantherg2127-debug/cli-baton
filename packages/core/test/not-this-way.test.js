// "Not this way" (D-365): what should be different, in the person's own words, on finished work and on a question.
// The work carries on from its branch with those words, passed to cli-baton as one argument, never through a shell.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveDashboard, launchResume } from "../src/dashboard.js";
import { writeRelay } from "../src/relay.js";
import { appView } from "../src/app-view.js";
import { NOT_THIS_WAY } from "../src/question.js";
import { takeWords } from "../src/cli-args.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const token = "words-token-0123456789abcdef";
const WORDS = `Keep the old button; only change its colour. Not "this" & not $(that) | \`either\` % !x`;

async function server(st) {
  const dir = tmp("words-"), launched = [];
  writeRelay({ stateDir: join(dir, ".clibaton") }, { version: 1, id: "w1", branch: "baton/relay-w1", into: "main", repo: dir, worktree: join(dir, "gone"), goal: "Change the button", startedAt: 1, endedAt: Date.now(), turns: [{ n: 1 }], ...st });
  const gw = { env: { HOME: tmp("h-") }, stateDir: null, sharedDir: tmp("s-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] };
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [dir], alive: () => false, launch: async (x) => { launched.push(x); return { pid: 4242 }; } });
  const post = (path, body) => fetch(s.url + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: s.url }, body: JSON.stringify({ project: dir, id: "w1", ...body }) });
  return { s, dir, launched, post };
}

test("on finished work, the person's own words carry it on from its branch, exactly as typed, as one argument", async () => {
  const { s, launched, post } = await server({ status: "done" });
  try {
    const r = await post("/correct", { words: `  ${WORDS}\n` });
    assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
    assert.deepEqual(launched[0].extra, [`--correct=${WORDS}`]);
    assert.equal((await post("/correct", { words: "   " })).status, 400, "no words: nothing starts");
    assert.equal((await post("/correct", { words: "x".repeat(4001) })).status, 400, "too long");
    assert.equal((await post("/correct", { words: "a\u0007b" })).status, 400, "no control characters");
    assert.equal(launched.length, 1);
  } finally { await s.close(); }
});

test("on a question, Not this way takes the person's words, and says it plainly when there are none", async () => {
  const question = { kind: "test-changes", tests: 1, changed: 1, removed: 0, skipped: 0, deleted: 0, more: 0, changes: [] };
  const { s, launched, post } = await server({ status: "stuck", question });
  try {
    assert.equal((await post("/answer", { answer: "refuse", words: WORDS })).status, 200);
    assert.deepEqual(launched[0].extra, [`--correct=${WORDS}`]);
  } finally { await s.close(); }
  const b = await server({ status: "stuck", question });
  try {
    assert.equal((await b.post("/answer", { answer: "refuse" })).status, 200);
    assert.deepEqual(b.launched[0].extra, [`--correct=${NOT_THIS_WAY}`]);
  } finally { await b.s.close(); }
});

test("the relay starts without a shell: the words reach it as one argument", () => {
  const calls = [];
  const fake = (bin, args, o) => { calls.push({ bin, args, o }); return { on() {}, unref() {}, pid: 1 }; };
  const r = launchResume({ cwd: tmp("lr-"), id: "w1", extra: [`--correct=${WORDS}`], spawnFn: fake });
  assert.equal(r.pid, 1);
  assert.deepEqual(calls[0].args.slice(-1), [`--correct=${WORDS}`]);
  assert.ok(!calls[0].o.shell, "no shell");
});

test("the app's page offers the box on finished work and on a question", () => {
  const now = Date.now();
  const row = { ref: "w1", path: "/p", project: "p", goal: "Change the button", status: "done", phase: "finished", branch: "baton/relay-w1", merge: { into: "main" }, merged: false, endedAt: now, turns: 1 };
  const v = appView({ at: now, relays: [], agents: [], finished: [row, { ...row, ref: "w2", status: "stuck", question: { tests: 1, changed: 1, removed: 0, skipped: 0, deleted: 0, more: 0, changes: [] } }] }, { now });
  assert.deepEqual(v.finished[0].words, { path: "/correct", body: { project: "/p", id: "w1" }, label: "Not this way", about: "“Change the button”", run: now });
  const q = v.needs.find((n) => n.kind === "question");
  assert.deepEqual(q.words, { path: "/answer", body: { project: "/p", id: "w2", answer: "refuse" }, label: "Not this way", about: "“Change the button”", run: now });
  // "Received" belongs to the run the words started: a later run of the same work is another one.
  const later = appView({ at: now, relays: [], agents: [], finished: [{ ...row, endedAt: now + 60000 }] }, { now }).finished[0].words;
  assert.notEqual(later.run, v.finished[0].words.run);
  assert.ok(!q.actions.some((a) => a.label === "Not this way"), "the box takes the button's place");
});

test("words that look like options stay words, on every system: one --correct=… argument, taken before any option is looked for", async () => {
  const cli = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url)), dir = tmp("words-real-"), home = tmp("words-home-");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "cfg"), CLI_BATON_NO_TIP: "1" };
  // What a started program is really given, written down by a small one of our own.
  const seen = join(home, "seen.json"), echo = join(home, "echo.mjs");
  writeFileSync(echo, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)));`);
  for (const words of ["--help", "--full-access", "-- like this", "two\nlines", `say "this" and 'that' \\ "\\"`, `${"long ".repeat(799)}end.`]) {
    assert.deepEqual(await launchResume({ cwd: dir, id: "nope", extra: [`--correct=${words}`], entry: echo, env, waitMs: 20000 }).started, { ok: true });
    assert.deepEqual(takeWords(JSON.parse(readFileSync(seen, "utf8"))), { words: [words], rest: ["relay", "--resume", "--id", "nope"] }, JSON.stringify(words.slice(0, 20)));
  }
  // The real cli-baton: --help as words is no option, so it looks for the work, and says that there is none.
  const r = await launchResume({ cwd: dir, id: "nope", extra: ["--correct=--help"], entry: cli, env, waitMs: 20000 }).started;
  assert.equal(r.ok, false);
  assert.match(r.why, /no relay to resume/, JSON.stringify(r));
});

test("a resume that ends at once with an error is said so, and the words come back; Received only once it runs", async () => {
  const dir = tmp("words-fail-"), gw = { env: { HOME: tmp("h-") }, stateDir: null, sharedDir: tmp("s-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] };
  writeRelay({ stateDir: join(dir, ".clibaton") }, { version: 1, id: "w1", branch: "baton/relay-w1", into: "main", repo: dir, worktree: join(dir, "gone"), goal: "Change the button", startedAt: 1, endedAt: Date.now(), turns: [{ n: 1 }], status: "done" });
  let ok = false;
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [dir], alive: () => false, launch: async () => ({ pid: 1, started: Promise.resolve(ok ? { ok: true } : { ok: false, why: "the agent isn't signed in" }) }) });
  const post = () => fetch(s.url + "/correct", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: s.url }, body: JSON.stringify({ project: dir, id: "w1", words: WORDS }) });
  try {
    const r = await post();
    assert.equal(r.status, 502);
    assert.match((await r.json()).reason, /didn't start: the agent isn't signed in/);
    ok = true;
    assert.equal((await post()).status, 200, "and it can be sent again");
  } finally { await s.close(); }
});

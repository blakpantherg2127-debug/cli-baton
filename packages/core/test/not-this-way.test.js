// "Not this way" (D-365): what should be different, in the person's own words, on finished work and on a question.
// The work carries on from its branch with those words, passed to cli-baton as one argument, never through a shell.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveDashboard, launchResume } from "../src/dashboard.js";
import { writeRelay } from "../src/relay.js";
import { appView } from "../src/app-view.js";
import { NOT_THIS_WAY } from "../src/question.js";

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
    assert.deepEqual(launched[0].extra, ["--correct", WORDS]);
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
    assert.deepEqual(launched[0].extra, ["--correct", WORDS]);
  } finally { await s.close(); }
  const b = await server({ status: "stuck", question });
  try {
    assert.equal((await b.post("/answer", { answer: "refuse" })).status, 200);
    assert.deepEqual(b.launched[0].extra, ["--correct", NOT_THIS_WAY]);
  } finally { await b.s.close(); }
});

test("the relay starts without a shell: the words reach it as one argument", () => {
  const calls = [];
  const fake = (bin, args, o) => { calls.push({ bin, args, o }); return { on() {}, unref() {}, pid: 1 }; };
  const r = launchResume({ cwd: tmp("lr-"), id: "w1", extra: ["--correct", WORDS], spawnFn: fake });
  assert.equal(r.pid, 1);
  assert.deepEqual(calls[0].args.slice(-2), ["--correct", WORDS]);
  assert.ok(!calls[0].o.shell, "no shell");
});

test("the app's page offers the box on finished work and on a question", () => {
  const now = Date.now();
  const row = { ref: "w1", path: "/p", project: "p", goal: "Change the button", status: "done", phase: "finished", branch: "baton/relay-w1", merge: { into: "main" }, merged: false, endedAt: now, turns: 1 };
  const v = appView({ at: now, relays: [], agents: [], finished: [row, { ...row, ref: "w2", status: "stuck", question: { tests: 1, changed: 1, removed: 0, skipped: 0, deleted: 0, more: 0, changes: [] } }] }, { now });
  assert.deepEqual(v.finished[0].words, { path: "/correct", body: { project: "/p", id: "w1" }, label: "Not this way", about: "“Change the button”" });
  const q = v.needs.find((n) => n.kind === "question");
  assert.deepEqual(q.words, { path: "/answer", body: { project: "/p", id: "w2", answer: "refuse" }, label: "Not this way", about: "“Change the button”" });
  assert.ok(!q.actions.some((a) => a.label === "Not this way"), "the box takes the button's place");
});

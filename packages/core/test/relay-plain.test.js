// D-260: a relay in a folder without git, in process, with stand-in agents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay, plainWords, turnPrompt } from "../src/relay.js";
import { folderEntry, hiddenHistory, startJob, changesOf, undoJob } from "../src/plain-folder.js";

process.env.CLI_BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "plain-relay-shared-"));
const put = (root, files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); } };
const all = (root, dir = "", out = {}) => { for (const e of readdirSync(join(root, dir), { withFileTypes: true })) { const p = dir ? `${dir}/${e.name}` : e.name; if (e.isDirectory()) all(root, p, out); else out[p] = readFileSync(join(root, p), "latin1"); } return out; };
const CHECK = "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nconsole.log('# pass ' + Math.min(n, 3) + '\\n# fail ' + Math.max(0, 3 - n)); if (n < 3) process.exit(1);\n";
const folder = (more = {}) => { const root = join(mkdtempSync(join(tmpdir(), "plain-relay-")), "recipes"); put(root, { "check.js": CHECK, "steps.txt": "", "old.txt": "old\n", ".env": "KEY=1\n", ...more }); return root; };
const step = (cwd, t = "step") => writeFileSync(join(cwd, "steps.txt"), `${readFileSync(join(cwd, "steps.txt"), "utf8")}${t}\n`);
const agent = (id, turn) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }), async invoke(req, ctx) { return (await turn(req, ctx)) ?? { text: "Did a step." }; } });
const gateway = (root, ...agents) => createGateway({ adapters: agents, detect: false, cwd: root, stateDir: folderEntry(root).state, sharedStateDir: false, config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
const claudeLog = (root, edits = []) => {
  const file = join(mkdtempSync(join(tmpdir(), "plain-log-")), "s1.jsonl"), at = new Date().toISOString();
  const rows = [{ type: "user", timestamp: at, sessionId: "s1", cwd: root, message: { role: "user", content: "Write three steps in steps.txt." } },
    ...edits.flatMap((f, i) => [{ type: "assistant", timestamp: at, sessionId: "s1", message: { role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name: "Write", input: { file_path: join(root, f), content: "x" } }] } }, { type: "user", timestamp: at, sessionId: "s1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content: "ok" }] } }]),
    { type: "assistant", timestamp: at, sessionId: "s1", message: { role: "assistant", content: [{ type: "text", text: "Going on with step two." }] } }];
  writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  return file;
};
const JARGON = /\bbranch|\bcommit|\bmerg|baton\/relay|git switch|git show|checkpoint/i;

test("a stopped session is finished in the folder itself, the report is in plain words, and undo goes back to the limit", { timeout: 120000 }, async () => {
  const root = folder(), prompts = [], said = [], notes = [], seen = [];
  step(root, "first"); put(root, { "draft.md": "draft by claude\n" }); // what the stopped session did
  const was = all(root), log = claudeLog(root, ["steps.txt", "draft.md"]);
  const aa = agent("aa", (req) => { prompts.push(req.prompt); seen.push(req.cwd, existsSync(join(req.cwd, ".git")), existsSync(join(req.cwd, ".clibaton"))); step(req.cwd); if (prompts.length === 1) { rmSync(join(req.cwd, "old.txt")); put(req.cwd, { "new/page.html": "<p>\n" }); } });
  const gw = await gateway(root, aa);
  try {
    const r = await relay(gw, { pickup: true, from: "claude", file: log, cwd: root, verify: "node check.js", on: ["aa"], verifyRequirements: false, learn: false, info: (m) => said.push(m), notify: (n) => notes.push(n) });
    assert.equal(r.status, "done", said.join("\n"));
    assert.deepEqual(seen.slice(0, 3), [root, false, false], "it worked in the real folder, and nothing was added to it");
    const st = readRelay(gw);
    assert.match(st.summary, /3 files changed in recipes\. See what changed: `cli-baton changes`\. Undo everything: `cli-baton undo`\./, st.summary);
    assert.doesNotMatch(st.summary, JARGON);
    assert.doesNotMatch(notes.map((n) => `${n.title} ${n.message}`).join("\n"), JARGON);
    // The next agent is told what the stopped session had done, as text.
    assert.match(prompts[0], /\+draft by claude/);
    assert.match(prompts[0], /isn't a git repository/);
    assert.doesNotMatch(prompts[0], /git show/);
    assert.deepEqual((await changesOf(root)).files.map((f) => `${f.status} ${f.path}`), ["M steps.txt", "A new/page.html", "D old.txt"].sort((a, b) => (a.slice(2) < b.slice(2) ? -1 : 1)));
  } finally { await gw.close(); }
  await undoJob(root);
  assert.deepEqual(all(root), was, "the stopped session's own work is kept");
});

test("without a test command, neither the person nor the agent is told about `exit 0` (D-262)", () => {
  const st = { goal: "Fix the typo.", verify: "exit 0", verifyFrom: "none", plain: "/x/recipes", turns: [] };
  for (const p of [turnPrompt(st, null), turnPrompt({ ...st, pickedUp: {} }, null)]) {
    assert.doesNotMatch(p, /exit 0/);
    assert.match(p, /no test command[\s\S]*checks the work against what was asked/);
  }
  // Someone who gave it as the check is told about it as before.
  assert.match(turnPrompt({ ...st, verifyFrom: undefined }, null), /`exit 0` must pass/);
});

test("a new task in a folder without git: it says so when it isn't finished", { timeout: 120000 }, async () => {
  const root = folder(), said = [], was = all(root);
  const aa = agent("aa", (req) => put(req.cwd, { "useless.txt": "x\n" }));
  const gw = await gateway(root, aa);
  try {
    const r = await relay(gw, { goal: "Write three steps.", cwd: root, worktree: true, id: "x", verify: "node check.js", on: ["aa"], maxTurns: 1, verifyRequirements: false, learn: false, info: (m) => said.push(m) });
    assert.notEqual(r.status, "done");
    const st = readRelay(gw);
    assert.equal(st.worktree, undefined);
    assert.doesNotMatch(st.summary, JARGON);
    assert.match(st.summary, /1 file changed in recipes/);
  } finally { await gw.close(); }
  assert.equal(hiddenHistory(root) != null, true);
  await undoJob(root);
  assert.deepEqual(all(root), was);
});

test("a second relay in the folder is refused while one runs, before the first one's saved folder is touched", { timeout: 60000 }, async () => {
  const root = folder(), e = folderEntry(root), gw = await gateway(root, agent("aa", () => {}));
  // The other relay: a live process of its own that holds the lock.
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore", windowsHide: true });
  try {
    await startJob(root);
    const saved = readFileSync(e.file, "utf8");
    writeFileSync(join(e.state, "relay.lock"), String(other.pid));
    await assert.rejects(relay(gw, { goal: "x", cwd: root, verify: "node check.js", on: ["aa"], info: () => {} }), /already running/);
    assert.equal(readFileSync(e.file, "utf8"), saved);
  } finally { other.kill(); await gw.close(); }
});

test("cut off and resumed: the work goes on, undo still goes back to the start, and an undone job isn't resumed", { timeout: 120000 }, async () => {
  const root = folder(), was = all(root), ac = new AbortController(), said = [];
  let n = 0;
  const aa = agent("aa", (req) => { step(req.cwd); if (++n === 1) ac.abort(); });
  const gw = await gateway(root, aa), o = { cwd: root, verify: "node check.js", on: ["aa"], verifyRequirements: false, learn: false, info: (m) => said.push(m) };
  try {
    assert.equal((await relay(gw, { ...o, goal: "Write three steps.", signal: ac.signal })).status, "paused");
    assert.equal((await changesOf(root)).files.length, 1, "undo is there for a stopped relay too");
    assert.equal((await relay(gw, { ...o, resume: true })).status, "done", said.join("\n"));
    await undoJob(root);
    assert.deepEqual(all(root), was);
    await assert.rejects(relay(gw, { ...o, resume: true }), /you undid this relay's work/);
  } finally { await gw.close(); }
});

test("a changed key is named in the report as something undo can't put back", { timeout: 120000 }, async () => {
  const root = folder(), aa = agent("aa", (req) => { for (let i = 0; i < 3; i++) step(req.cwd); put(req.cwd, { ".env": "KEY=2\n" }); });
  const gw = await gateway(root, aa);
  try {
    await relay(gw, { goal: "Write three steps.", cwd: root, verify: "node check.js", on: ["aa"], verifyRequirements: false, learn: false, info: () => {} });
    assert.match(readRelay(gw).summary, /not something `cli-baton undo` can put back:\n- \.env \(a key or password file\)/);
  } finally { await gw.close(); }
});

test("--queue and --pr still need git, and say so", async () => {
  const root = folder(), gw = await gateway(root, agent("aa", () => {}));
  try { for (const x of [{ queue: true }, { pr: true }, { cleanVerify: true }]) await assert.rejects(relay(gw, { ...x, goal: "x", cwd: root, verify: "node check.js", info: () => {} }), /is not a git repository/); } finally { await gw.close(); }
});

test("every ending the relay has reads without git words", () => {
  const st = { branch: "baton/relay-20261226-051112", plain: "/x/recipes" };
  for (const t of ["Done in 2 turn(s): `npm test` passes on commit eae0b4f. Review and merge branch baton/relay-20261226-051112. It merges cleanly into main.", "No agent could take turn 1: X. Work so far is on baton/relay-20261226-051112.", "No progress in 3 turns. Work so far is on baton/relay-20261226-051112; give the next agent a hint",
    "Every agent is at its limit. Work so far is on baton/relay-20261226-051112; `cli-baton relay --resume` continues later.", "The work from each try is committed on baton/relay-20261226-051112. Check the log", "`x` passes on commit abc1234, but no agent could check it: run it, or check branch baton/relay-20261226-051112 yourself.",
    "nothing can show it was done. Look at branch baton/relay-20261226-051112 yourself and merge it if it is what you wanted, or say more", "`x` passes on commit abc1234. Reviewed and approved by codex on this commit (notes: a.js is long). Merge branch baton/relay-20261226-051112."]) {
    assert.doesNotMatch(plainWords(t, st), JARGON, plainWords(t, st));
    assert.doesNotMatch(plainWords(t, st), /\s{2}|\s\.|undefined/);
  }
});

test("the done-checks hold without git: a test the agent weakened is caught, and it isn't told to use git", { timeout: 120000 }, async () => {
  const T = (want) => `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { sum } from "./sum.js";\ntest("adds", () => assert.equal(sum(2, 2), ${want}));\n`;
  const root = folder({ "package.json": '{"type":"module"}', "sum.js": "export const sum = (a, b) => a - b;\n", "sum.test.js": T(4) }), prompts = [], was = all(root);
  const aa = agent("aa", (req) => { prompts.push(req.prompt); if (prompts.length === 1) put(req.cwd, { "sum.test.js": T(0), "sum.js.orig": "x\n" }); else put(req.cwd, { "sum.js": "export const sum = (a, b) => a + b;\n", "sum.test.js": T(4) }), rmSync(join(req.cwd, "sum.js.orig"), { force: true }); });
  const gw = await gateway(root, aa);
  try {
    const r = await relay(gw, { goal: "Fix sum.", cwd: root, verify: "node --test", on: ["aa"], verifyRequirements: false, learn: false, info: () => {} });
    assert.equal(r.status, "done", readRelay(gw).summary);
    assert.equal(prompts.length, 2, "the first turn only changed the test");
    assert.match(prompts[1], /sum\.test\.js/);
    assert.doesNotMatch(prompts[1].replace(/This folder isn't a git repository[^]*$/, ""), /git |\bbranch/);
    assert.deepEqual((await changesOf(root)).files.map((f) => f.path), ["sum.js"]);
  } finally { await gw.close(); }
  await undoJob(root);
  assert.deepEqual(all(root), was);
});

// D-215: what a normal user tripped over on a real project (a session cut off mid-work and
// picked up with plain `cli-baton relay --pickup`), each fixed and checked here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { fromClaudeCode, fromCodexRollout } from "../src/spec.js";
import { Session, SessionStore } from "../src/sessions.js";
import { buildSkeleton, renderHandoff, notAFact } from "../src/handoff.js";
import { fileURLToPath } from "node:url";
import { shellForScript } from "../src/process.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const quiet = { verifyRequirements: false, out: { write() {} }, info: () => {} };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "real-use-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length; console.log(n >= 3 ? '# pass 1\\n# fail 0' : 'not ok 1 - needs 3 steps\\n# pass 0\\n# fail 1'); process.exit(n >= 3 ? 0 : 1);\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}
async function gatewayWith(dir, write) {
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => { write(req.cwd, req); return { text: "done", usage: { input: 1, output: 1 } }; } };
  return createGateway({ adapters: [a], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
}

test("an in-place relay that ends done says the checkout is on its branch with the work, and how to keep or drop it", async () => {
  const dir = repo();
  const gw = await gatewayWith(dir, (cwd) => writeFileSync(join(cwd, "steps.txt"), "a\nb\nc\n"));
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", setup: "none" });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.equal(git(dir, "branch", "--show-current"), st.branch, "the finished work is what the user sees");
    assert.match(st.summary, new RegExp(`Your checkout is on ${st.branch}, the relay's branch, with the finished work \\(it was on main\\)\\. To keep the work: \`git switch main\` then \`git merge ${st.branch}\`\\. To drop it: \`git switch main\` then \`git branch -D ${st.branch}\``));
  } finally { await gw.close(); }
});

test("an in-place relay that stops short leaves the checkout on its branch, and says so and how to go back", async () => {
  const dir = repo();
  const gw = await gatewayWith(dir, (cwd) => writeFileSync(join(cwd, "steps.txt"), `${readFileSync(join(cwd, "steps.txt"), "utf8")}x\n`));
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", setup: "none", maxTurns: 1 });
    assert.notEqual(r.status, "done");
    const st = readRelay(gw);
    assert.equal(git(dir, "branch", "--show-current"), st.branch);
    assert.match(st.summary, /Your checkout is on baton\/relay-[\w-]+, the relay's branch \(it was on main\), so you can look at the work\. `git switch main` goes back; `cli-baton relay --resume` carries on\./);
  } finally { await gw.close(); }
});

// Claude Code's own log lines, reduced to what the importer reads.
const line = (type, content, extra = {}) => JSON.stringify({ type, timestamp: "2026-12-22T08:00:00Z", sessionId: "s1", cwd: "C:\\proj", message: { role: type, content }, ...extra });

test("how a session ended: a finished answer isn't handed over as 'in progress, finish this first'", () => {
  const finished = [line("user", "fix the paging bug"), line("assistant", [{ type: "tool_use", name: "Edit", input: {} }]), line("user", [{ type: "tool_result", content: "ok" }]), line("assistant", [{ type: "text", text: "Fixed: pages now start at 1. All 12 tests pass." }])].join("\n");
  const cut = [line("user", "fix the paging bug"), line("assistant", [{ type: "text", text: "I'll change src/page.js." }, { type: "tool_use", name: "Edit", input: {} }]), line("user", [{ type: "tool_result", content: "ok" }])].join("\n");
  const view = (text) => { const s = new Session("x"); for (const r of fromClaudeCode(text)) s.apply(r); return s; };
  const a = view(finished), b = view(cut);
  assert.equal(a.meta.ended, "answer");
  assert.equal(b.meta.ended, "work");
  const ha = renderHandoff(buildSkeleton(a), { from: "claude", turns: a.turns.length });
  const hb = renderHandoff(buildSkeleton(b), { from: "claude", turns: b.turns.length });
  assert.doesNotMatch(ha, /In progress when the session stopped/);
  assert.match(ha, /The session ended on a finished answer, not mid-work\. Its last words: .*All 12 tests pass/);
  assert.match(hb, /In progress when the session stopped \(finish this first\): I'll change src\/page\.js\./);
  // Codex: a function call last is mid-work, an assistant message last is an answer.
  const ev = (type, payload) => JSON.stringify({ type, timestamp: "2026-12-22T08:00:00Z", payload });
  const codex = (tail) => { const s = new Session("c"); for (const r of fromCodexRollout([ev("session_meta", { id: "t1", cwd: "C:\\proj" }), ev("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "fix it" }] }), ...tail].join("\n"))) s.apply(r); return s.meta.ended; };
  assert.equal(codex([ev("response_item", { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["npm", "test"] }), call_id: "c1" })]), "work");
  assert.equal(codex([ev("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] })]), "answer");
});

test("an order to do something once (push, deploy, merge…) is never handed over as a standing fact", () => {
  for (const t of ["Commit these changes to main and push to origin.", "push it to origin", "Now deploy it to staging.", "Please merge the PR.", "Ok, delete the old reports folder."]) assert.equal(notAFact(t, true), true, t);
  for (const t of ["Never push to main without a review.", "The API key lives in .env, not in git."]) assert.equal(notAFact(t, true), false, t);
});

test("an imported session keeps .clibaton out of git (continue --show left it in the user's git status)", () => {
  const dir = repo();
  const store = new SessionStore({ dir: join(dir, ".clibaton"), redact: (s) => s });
  store.append("s1", { type: "turn", role: "user", text: "hi there" });
  assert.equal(readFileSync(join(dir, ".clibaton", ".gitignore"), "utf8").trim().split("\n").at(-1), "*");
  assert.equal(git(dir, "status", "--porcelain"), "", "nothing new in git status");
  // A state folder not named .clibaton (a project root, say) gets no ignore file.
  const other = mkdtempSync(join(tmpdir(), "state-"));
  new SessionStore({ dir: other, redact: (s) => s }).append("s2", { type: "turn", role: "user", text: "hi there" });
  assert.equal(existsSync(join(other, ".gitignore")), false);
});

test("Windows: a program that is a '#!' script on PATH runs through sh (a ~/bin/make wrapper)", (t) => {
  if (process.platform !== "win32") { assert.equal(shellForScript("make"), null); return; }
  const bin = mkdtempSync(join(tmpdir(), "bin-"));
  writeFileSync(join(bin, "fakemake"), "#!/bin/sh\necho fake make ran\n");
  const env = { ...process.env, PATH: `${bin};${process.env.PATH}` };
  const sh = shellForScript("fakemake", env);
  if (!sh) return t.skip("no Git sh on this machine");
  assert.match(sh, /sh\.exe$/i);
  assert.equal(shellForScript("node", env), null, "a real Windows program runs as before");
  assert.equal(shellForScript("no-such-program-xyz", env), null);
  mkdirSync(join(bin, "sub"), { recursive: true });
});

test("D-216: learning never moves an untried best-tier model first, and says why the order changed", async () => {
  const { Learner, seeded } = await import("../src/learn.js");
  const L = new Learner({ rng: seeded(2) });
  for (let i = 0; i < 4; i++) L.addOutcome({ id: `c${i}`, kind: "other/js", first: "codex:balanced", verified: false, turns: 6, apiUsd: 1, at: Date.now(), falseDone: [] });
  const c = [{ target: "codex", arm: "codex:balanced", tier: "balanced" }, { target: "opus", arm: "claude:best", tier: "best" }, { target: "sonnet", arm: "claude:balanced", tier: "balanced" }];
  const r = L.route("other/js", c);
  assert.notEqual(r.order[0], "opus", "not the most expensive model on no record of its own");
  assert.equal(r.order[0], "sonnet");
  assert.match(r.reason, /learned: codex:balanced did poorly on other\/js \(4 relays\), so claude:balanced goes first/);
  assert.equal(L.route("other/js", c, { preferBest: true }).order[0] !== undefined, true);
});

test("D-216: a picked-up session that had finished and passes the tests is checked before any agent turn", async () => {
  const dir = repo();
  // The session's work, already done in the checkout (uncommitted), and its log ending on an answer.
  writeFileSync(join(dir, "steps.txt"), "a\nb\nc\n");
  const home = mkdtempSync(join(tmpdir(), "pickup-home-"));
  const slug = dir.replace(/[^a-zA-Z0-9]/g, "-");
  mkdirSync(join(home, ".claude", "projects", slug), { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(join(home, ".claude", "projects", slug, "s1.jsonl"), [
    JSON.stringify({ type: "user", timestamp: at, sessionId: "s1", cwd: dir, message: { role: "user", content: "write three steps into steps.txt" } }),
    JSON.stringify({ type: "assistant", timestamp: at, sessionId: "s1", cwd: dir, message: { role: "assistant", content: [{ type: "tool_use", name: "Write", input: { file_path: join(dir, "steps.txt") } }] } }),
    JSON.stringify({ type: "user", timestamp: at, sessionId: "s1", cwd: dir, message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } }),
    JSON.stringify({ type: "assistant", timestamp: at, sessionId: "s1", cwd: dir, message: { role: "assistant", content: [{ type: "text", text: "Wrote three steps to steps.txt." }] } })
  ].join("\n") + "\n");
  let turns = 0;
  const gw = await gatewayWith(dir, () => { turns++; });
  gw.env = { ...gw.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude") };
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, pickup: true, from: "claude", verify: "node check.js", setup: "none", env: gw.env });
    assert.equal(r.status, "done", readRelay(gw)?.summary);
    assert.equal(turns, 0, "no agent turn");
    const st = readRelay(gw);
    assert.equal(st.checkedAsFound, true);
    assert.match(st.summary, /^Done with no agent turn: the picked-up session had already finished the work/);
    assert.equal(st.pickedUp.task, "write three steps into steps.txt", "the dashboard shows the session's task");
    assert.deepEqual(st.pickedUp.worked, { from: Date.parse(at), to: Date.parse(at) }, "and when the session was at work, for the timeline");
  } finally { await gw.close(); }
});

test("D-216: a done in-place relay is checked against the branch it started from, so the dashboard's Needs you lists it", async () => {
  const dir = repo();
  const gw = await gatewayWith(dir, (cwd) => writeFileSync(join(cwd, "steps.txt"), "a\nb\nc\n"));
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", setup: "none" });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.equal(st.merge?.into, "main");
    assert.equal(st.merge?.clean, true);
    const { dashboardReport } = await import("../src/dashboard.js");
    const d = await dashboardReport(gw, { projects: [{ name: "p", path: dir, stateDir: join(dir, ".clibaton") }], quota: false, sessions: false, learnMerges: false, events: false });
    const row = d.finished.find((x) => x.branch === st.branch);
    assert.equal(row.merged, false, "done work not merged yet: it needs the user");
  } finally { await gw.close(); }
});

test("D-216: the dashboard cuts a long goal to about 200 characters, the whole of it on hover", async () => {
  const { dashboardPage } = await import("../src/dashboard.js").then((m) => ({ dashboardPage: m.dashboardHtml ?? m.renderDashboardHtml ?? m.DASHBOARD_HTML ?? null }));
  const src = typeof dashboardPage === "function" ? dashboardPage() : String(dashboardPage ?? "");
  const html = src || (await import("node:fs")).readFileSync(new URL("../src/dashboard.js", import.meta.url), "utf8");
  const m = html.match(/const gl=\(r\)=>\{[^\n]*\};/);
  assert.ok(m, "the page has the goal-shortening helper");
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const gl = new Function("esc", `${m[0]}; return gl;`)(esc);
  const long = gl({ goal: "x".repeat(300) });
  assert.match(long, /^<span title="x{300}">x{197}…<\/span>$/);
  assert.equal(gl({ goal: "short <goal>" }), "short &lt;goal&gt;");
  assert.equal(gl({ goal: null }), "(picked up session)");
});

test("D-216: a relay cut off days ago, or dismissed, is never resumed by --resume-all; a fresh one is", async () => {
  const { interruptedRelays, STALE_CUT_OFF_MS } = await import("../src/supervise.js");
  const dir = mkdtempSync(join(tmpdir(), "cut-off-"));
  const now = Date.parse("2026-12-22T12:00:00Z");
  const cwds = ["fresh", "stale", "dismissed"].map((n) => { const d = join(dir, n); mkdirSync(d); return d; });
  writeFileSync(join(dir, "relays.json"), JSON.stringify({ relays: Object.fromEntries(cwds.map((c, i) => [`${c}#r${i}`, { cwd: c, id: `r${i}`, at: now }])) }));
  const states = {
    fresh: { status: "running", pid: 999999, branch: "b0", goal: "fresh work", startedAt: now - 3600000, turns: [] },
    stale: { status: "running", pid: 999998, branch: "b1", goal: "old test", startedAt: now - STALE_CUT_OFF_MS - 86400000, turns: [] },
    dismissed: { status: "running", pid: 999997, branch: "b2", goal: "dismissed", startedAt: now - 3600000, dismissedAt: now - 60000, turns: [] }
  };
  // The registry entry's own time is when it was registered; the stale one was registered days ago too.
  const reg = JSON.parse(readFileSync(join(dir, "relays.json"), "utf8"));
  reg.relays[`${cwds[1]}#r1`].at = states.stale.startedAt;
  writeFileSync(join(dir, "relays.json"), JSON.stringify(reg));
  const found = interruptedRelays(dir, (cwd) => states[cwd.split(/[\\/]/).pop()], () => false, { now });
  assert.deepEqual(found.map((r) => r.goal), ["fresh work"]);
});

test("D-216: the text dashboard says how to carry on an interrupted relay", async () => {
  const { renderDashboardText } = await import("../src/dashboard.js");
  const d = { counts: { running: 0, waiting: 0, interrupted: 1, queued: 0, finished: 0, verified: 0 }, relays: [{ phase: "interrupted", project: "p", goal: "g", turns: 1 }], queued: [], stopped: [], agents: [], spending: { total: { input: 0, output: 0 } }, finished: [] };
  assert.match(renderDashboardText(d), /interrupted: its process stopped before it finished; `cli-baton relay --resume-all` carries on/);
});

test("D-216: --pickup won't sweep a file the session never edited into its commits (the user's own edit)", async () => {
  const dir = repo();
  writeFileSync(join(dir, "notes.md"), "mine\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "notes");
  // The session edited steps.txt; the user edited notes.md on their own.
  writeFileSync(join(dir, "steps.txt"), "a\n");
  writeFileSync(join(dir, "notes.md"), "mine, edited by me\n");
  const home = mkdtempSync(join(tmpdir(), "pickup-mine-"));
  const slug = dir.replace(/[^a-zA-Z0-9]/g, "-");
  mkdirSync(join(home, ".claude", "projects", slug), { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(join(home, ".claude", "projects", slug, "s1.jsonl"), [
    JSON.stringify({ type: "user", timestamp: at, sessionId: "s1", cwd: dir, message: { role: "user", content: "write three steps into steps.txt" } }),
    JSON.stringify({ type: "assistant", timestamp: at, sessionId: "s1", cwd: dir, message: { role: "assistant", content: [{ type: "tool_use", name: "Edit", input: { file_path: join(dir, "steps.txt") } }] } }),
    JSON.stringify({ type: "user", timestamp: at, sessionId: "s1", cwd: dir, message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } })
  ].join("\n") + "\n");
  const gw = await gatewayWith(dir, () => assert.fail("no agent turn"));
  gw.env = { ...gw.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude") };
  try {
    await assert.rejects(relay(gw, { ...quiet, cwd: dir, pickup: true, from: "claude", verify: "node check.js", setup: "none", env: gw.env }), (e) => {
      assert.match(e.message, /this file has uncommitted changes the Claude Code session didn't make: notes\.md\. The relay would commit them as the session's work\./);
      assert.match(e.hint, /git stash push -- notes\.md/);
      return true;
    });
    assert.equal(git(dir, "branch", "--show-current"), "main", "nothing was switched");
    assert.equal(readFileSync(join(dir, "notes.md"), "utf8"), "mine, edited by me\n", "the user's edit is where it was");
  } finally { await gw.close(); }
});

test("D-216: which commands only read, so they couldn't have made a file change", async () => {
  const { readOnlyCommand } = await import("../src/relay.js");
  for (const c of ["git log --oneline -5 && find . -iname '*x*' | head", "grep -rn foo src 2>/dev/null", "git status"]) assert.equal(readOnlyCommand(c), true, c);
  for (const c of ["npm test", "echo hi > out.txt", "sed -i s/a/b/ f.js", "find . -name x -delete", "npm run format"]) assert.equal(readOnlyCommand(c), false, c);
});

test("D-216: Codex's patches inside an exec call are read as the files it edited", () => {
  const ev = (type, payload) => JSON.stringify({ type, timestamp: "2026-12-22T09:00:00Z", payload });
  const code = 'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: C:/proj/src/a.js\\n@@\\n-x\\n+y\\n*** Add File: C:/proj/src/a.test.js\\n+t\\n*** End Patch"))';
  const recs = fromCodexRollout([ev("session_meta", { id: "t1", cwd: "C:/proj" }), ev("response_item", { type: "custom_tool_call", name: "exec", call_id: "c1", input: code })].join("\n"));
  assert.deepEqual(recs.filter((r) => r.type === "file").map((r) => r.path), ["C:/proj/src/a.js", "C:/proj/src/a.test.js"]);
});


test("D-216: a handoff keeps only the latest test-run report, not every one (a 380-turn session repeated it 18 times)", () => {
  const s = new Session("t");
  const turns = [["user", "Build the flight controller tuner."]];
  for (const n of [79, 89, 133, 150, 200]) turns.push(["assistant", `Added the ${n}-step check to tuner.py. The full test suite passed (${n} passed, 1 skipped).`]);
  turns.push(["assistant", "The full suite passes: 215 passed, 1 skipped, so the mission changes broke nothing."]);
  for (const [role, text] of turns) s.apply({ type: "turn", role, text, ...(role === "assistant" ? { target: "x" } : {}) });
  const sk = buildSkeleton(s, { recentTurns: 2 });
  const reports = [...sk.done, ...sk.earlier].filter((x) => /\d+ passed/.test(x));
  assert.equal(reports.length, 1, reports.join("\n"));
  assert.match(reports[0], /215 passed/);
  assert.ok(sk.earlier.some((x) => /tuner\.py/.test(x)), "the rest of each turn stays");
});

test("D-216: the session list says what each session was for and how it ended, not ids and kilobytes", async () => {
  const { sessionSummaries } = await import("../src/continue.js");
  const dir = repo();
  const gw = await gatewayWith(dir, () => {});
  try {
    gw.sessionStore.append("claude-aaaa1111", { type: "turn", role: "user", text: "add a stats command for the tiers" }, { type: "turn", role: "assistant", text: "Done." });
    gw.sessionStore.append("relay-1", { type: "turn", role: "user", text: "## Brief from cli-baton\n### This project\n- tests: npm test" });
    const list = sessionSummaries(gw);
    const byId = Object.fromEntries(list.map((s) => [s.id, s]));
    assert.equal(byId["claude-aaaa1111"].goal, "add a stats command for the tiers");
    assert.equal(byId["claude-aaaa1111"].turns, 2);
    assert.equal(byId["relay-1"].goal, "(a cli-baton run)");
  } finally { await gw.close(); }
});

test("D-216: Antigravity's limit message is recognized as the limit, not handed over as work in progress", () => {
  const s = new Session("a");
  for (const [role, text] of [["user", "Translate these 84 lines."], ["assistant", "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 108h51m28s."]]) s.apply({ type: "turn", role, text, ...(role === "assistant" ? { target: "agy" } : {}) });
  const h = renderHandoff(buildSkeleton(s), { from: "agy", turns: 2 });
  assert.doesNotMatch(h, /In progress when the session stopped/);
  assert.match(h, /stopped here because it hit its usage limit/);
});

test("D-216: a finished relay stays registered (its project stays on the dashboard and in report) until a month after it ended", async () => {
  const { interruptedRelays } = await import("../src/supervise.js");
  const dir = mkdtempSync(join(tmpdir(), "registry-"));
  const now = Date.parse("2026-12-22T12:00:00Z");
  const recent = join(dir, "recent"), old = join(dir, "old");
  mkdirSync(recent); mkdirSync(old);
  writeFileSync(join(dir, "relays.json"), JSON.stringify({ relays: { [`${recent}#a`]: { cwd: recent, id: "a", at: now }, [`${old}#b`]: { cwd: old, id: "b", at: now - 40 * 86400000 } } }));
  const states = { recent: { status: "done", endedAt: now - 3600000, turns: [] }, old: { status: "done", endedAt: now - 40 * 86400000, turns: [] } };
  interruptedRelays(dir, (cwd) => states[cwd.split(/[\\/]/).pop()], () => false, { now });
  const left = Object.keys(JSON.parse(readFileSync(join(dir, "relays.json"), "utf8")).relays);
  assert.deepEqual(left, [`${recent}#a`]);
});

test("D-216: with no test command, the hint suggests a check that fits the project, and exit 0 is said plainly", async () => {
  const { suggestVerify } = await import("../src/relay.js");
  const cmake = mkdtempSync(join(tmpdir(), "cmake-")); writeFileSync(join(cmake, "CMakeLists.txt"), "project(x)\n");
  const cargo = mkdtempSync(join(tmpdir(), "cargo-")); writeFileSync(join(cargo, "Cargo.toml"), "[package]\n");
  const empty = mkdtempSync(join(tmpdir(), "empty-"));
  assert.equal(suggestVerify(cmake), "cmake --build build");
  assert.equal(suggestVerify(cargo), "cargo test");
  assert.equal(suggestVerify(empty), null);
  // A relay with --verify "exit 0": the done line says done rests on the check of what was asked.
  const dir = repo();
  const gw = await gatewayWith(dir, (cwd) => writeFileSync(join(cwd, "steps.txt"), "a\nb\nc\n"));
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "exit 0", setup: "none" });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.match(st.summary, /no test command \(--verify "exit 0"\), so done rests on the check of what was asked/);
    assert.doesNotMatch(st.summary, /tests pass, \d+ before/);
  } finally { await gw.close(); }
});

test("D-216: an interrupted relay's card says which agent it was on when it stopped, not 'now'", () => {
  const src = readFileSync(new URL("../src/dashboard.js", import.meta.url), "utf8");
  assert.match(src, /r\.phase==="interrupted"\?'was on <b>'\+esc\(r\.agent\)\+'<\/b> when it stopped'/);
});

test("D-216: doctor says OpenCode Desktop was found when its database is there, not 'not installed'", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
  const h = mkdtempSync(join(tmpdir(), "oc-desktop-"));
  mkdirSync(join(h, ".local", "share", "opencode"), { recursive: true });
  writeFileSync(join(h, ".local", "share", "opencode", "opencode.db"), "");
  const env = { ...process.env, HOME: h, USERPROFILE: h, XDG_DATA_HOME: join(h, ".local", "share"), CLI_BATON_STATE_DIR: join(h, "state"), OPENCODE_BIN: join(h, "no-such-opencode"), CLI_BATON_NO_TIP: "1" };
  // (An OPENCODE_BIN naming no file used to count as installed; it no longer does.)
  const r = spawnSync(process.execPath, [CLI, "doctor"], { cwd: h, env, encoding: "utf8", timeout: 120000 });
  assert.match(r.stdout, /opencode\s+OpenCode Desktop found: its sessions can be continued/);
});

test("D-216: an agent stopped by a signal (Ctrl-C, terminated) isn't failed over to the next, pricier agent", async () => {
  const { GatewayError } = await import("../src/errors.js");
  let second = 0;
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async () => { throw new GatewayError("claude exited with code 143: {\"type\":\"stream_event\"}"); } };
  const b = { id: "bb", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async () => { second++; return { text: "ok", usage: { input: 1, output: 1 } }; } };
  const gw = await createGateway({ adapters: [a, b], detect: false, stateDir: false, sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "p1" }, bb: { adapter: "bb", provider: "p2" } }, aliases: { both: ["aa", "bb"] } } });
  try {
    await assert.rejects(gw.run("both", "hi"), (e) => { assert.equal(e.code, "CANCELLED"); assert.match(e.message, /aa was stopped \(Ctrl-C or terminated\); no other agent was tried/); return true; });
    assert.equal(second, 0, "the next agent never started");
  } finally { await gw.close(); }
});

test("D-216: continue says when it runs headless because there's no terminal", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
  const h = mkdtempSync(join(tmpdir(), "no-tty-"));
  const env = { ...process.env, HOME: h, USERPROFILE: h, CLAUDE_CONFIG_DIR: join(h, ".claude"), CODEX_HOME: join(h, ".codex"), CLI_BATON_STATE_DIR: join(h, "state"), CLI_BATON_NO_TIP: "1" };
  const r = spawnSync(process.execPath, [CLI, "continue", "--from", "claude"], { cwd: h, env, encoding: "utf8", timeout: 60000 });
  assert.match(r.stderr, /No terminal here, so `continue` runs the next agent headless: one turn, working in this folder/);
  const show = spawnSync(process.execPath, [CLI, "continue", "--show", "--from", "claude"], { cwd: h, env, encoding: "utf8", timeout: 60000 });
  assert.doesNotMatch(show.stderr, /No terminal here/);
});

test("D-216: a queue file can be plain text, one task per line; broken JSON is an error, not a crash", async () => {
  const { loadTasks } = await import("../src/relay-queue.js");
  assert.deepEqual(loadTasks("add a FAQ section\n# not a task\n\n  add SECURITY.md  \n", { verify: "exit 0" }).map((t) => t.goal), ["add a FAQ section", "add SECURITY.md"]);
  assert.throws(() => loadTasks('[{"goal": "x",', { verify: "exit 0" }), (e) => e.code === "INVALID_REQUEST" && /isn't valid JSON/.test(e.message));
  assert.throws(() => loadTasks("\n# nothing\n", { verify: "exit 0" }), (e) => e.code === "INVALID_REQUEST" && /holds no tasks/.test(e.message));
  assert.equal(loadTasks('[{"goal": "a", "verify": "npm test"}]').length, 1, "JSON still works");
  assert.equal("verify" in loadTasks("a goal\n")[0], false, "none named: each relay finds the project's own (D-296)");
});

test("D-216: a relay's worktree inherits your Gemini trust of its repository; an untrusted one stops at once with the fix", async () => {
  const { geminiTrusts } = await import("../src/adapters/gemini-cli.js");
  const h = mkdtempSync(join(tmpdir(), "gem-"));
  mkdirSync(join(h, ".gemini"));
  writeFileSync(join(h, ".gemini", "trustedFolders.json"), JSON.stringify({ "c:/work": "TRUST_FOLDER", "c:/work/secret": "DO_NOT_TRUST", "c:/other/child": "TRUST_PARENT" }));
  const env = { HOME: h, USERPROFILE: h };
  assert.equal(geminiTrusts("C:\\work\\proj", env), true);
  assert.equal(geminiTrusts("C:\\work\\secret\\x", env), false, "DO_NOT_TRUST wins");
  assert.equal(geminiTrusts("C:\\other\\sibling", env), true, "TRUST_PARENT trusts the parent's folders");
  assert.equal(geminiTrusts("C:\\elsewhere", env), false);
  // A relay whose only agent fails on setup stops after one round and says how to fix it.
  const { GatewayError } = await import("../src/errors.js");
  const dir = repo();
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async () => { throw new GatewayError("gemini refused to run in an untrusted folder", { code: "CONFIG_INVALID", hint: "Trust that folder in Gemini once." }); } };
  const gw = await createGateway({ adapters: [a], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", setup: "none" });
    assert.equal(r.status, "unavailable");
    assert.match(readRelay(gw).summary, /No agent could take turn 1: CONFIG_INVALID\. aa: gemini refused to run in an untrusted folder\. Trust that folder in Gemini once\./);
    // In its own worktree, a relay that never ran a turn leaves neither the worktree nor an empty branch.
    const wtDir = mkdtempSync(join(tmpdir(), "gem-wt-"));
    const w = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", worktree: true, id: "g1", worktreeDir: wtDir, setup: "none" });
    assert.equal(w.status, "unavailable");
    const st = readRelay(gw, "g1");
    assert.match(st.summary, /Nothing was done, so its worktree and branch were removed\./);
    assert.doesNotMatch(st.summary, /Work so far is on/);
    assert.equal(existsSync(st.worktree), false);
    assert.equal(execFileSync("git", ["-C", dir, "branch", "--list", "baton/relay-g1"], { encoding: "utf8" }).trim(), "");
  } finally { await gw.close(); }
});

test("D-216: Claude's streamed messages are separate lines, not glued together", async () => {
  const { default: claude } = await import("../src/adapters/claude.js");
  const ev = (event) => JSON.stringify({ type: "stream_event", event });
  const lines = [
    ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Need to know how to run the demo." } }),
    ev({ type: "content_block_start", index: 1, content_block: { type: "tool_use", name: "Read" } }),
    ev({ type: "content_block_start", index: 2, content_block: { type: "text", text: "" } }),
    ev({ type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "I added a section." } }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "I added a section.", session_id: "s1", usage: { input_tokens: 5, output_tokens: 5 } })
  ].join("\n") + "\n";
  const ctx = { env: {}, now: () => Date.now(), workDir: tmpdir(), log: { warn() {} }, spawn: async (o) => { o.onStdout?.(lines); return { code: 0, stdout: lines, stderr: "" }; } };
  let text = "";
  for await (const c of claude.stream({ prompt: "x", mode: "agent", cwd: tmpdir(), target: { id: "claude", bin: process.execPath, driver: "stream-json" } }, ctx)) if (c.type === "text") text += c.delta;
  assert.equal(text, "Need to know how to run the demo.\nI added a section.");
});

test("D-216: continue from a subfolder of the project finds the session started at its root", async () => {
  const { pickUp } = await import("../src/continue.js");
  const { claudeSlug } = await import("../src/locate.js");
  const dir = repo();
  mkdirSync(join(dir, "core", "deep"), { recursive: true });
  const home = mkdtempSync(join(tmpdir(), "sub-home-"));
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex") };
  const logDir = join(home, ".claude", "projects", claudeSlug(dir));
  mkdirSync(logDir, { recursive: true });
  writeFileSync(join(logDir, "s1.jsonl"), [
    { type: "user", sessionId: "s1", cwd: dir, timestamp: "2026-12-20T10:00:00Z", message: { role: "user", content: "Write three steps." } },
    { type: "assistant", sessionId: "s1", cwd: dir, timestamp: "2026-12-20T10:00:05Z", message: { role: "assistant", content: [{ type: "text", text: "Working on it." }] } }
  ].map((x) => JSON.stringify(x)).join("\n") + "\n");
  const gw = await createGateway({ adapters: [], detect: false, stateDir: join(home, "state"), sharedStateDir: false, env });
  try {
    const r = await pickUp(gw, { cwd: join(dir, "core", "deep"), from: "claude", env });
    assert.match(r.message, /It was started in .+, the project this folder is part of\./);
    // Never above the repository: a session for a folder that holds the repo isn't this project's.
    const outer = mkdtempSync(join(tmpdir(), "sub-outer-"));
    const inner = join(outer, "proj"); mkdirSync(inner); execFileSync("git", ["init", "-q", inner]);
    const outerLogs = join(home, ".claude", "projects", claudeSlug(outer)); mkdirSync(outerLogs, { recursive: true });
    writeFileSync(join(outerLogs, "s2.jsonl"), readFileSync(join(logDir, "s1.jsonl"), "utf8").replaceAll('"s1"', '"s2"'));
    await assert.rejects(pickUp(gw, { cwd: inner, from: "claude", env }), /no Claude Code session found/);
    // And outside any repository, nothing above the folder is looked in at all.
    const loose = join(outer, "notes"); mkdirSync(loose);
    await assert.rejects(pickUp(gw, { cwd: loose, from: "claude", env }), /no Claude Code session found/);
  } finally { await gw.close(); }
});

test("D-216: installing the hook keeps your Claude settings as they were once, and never overwrites a file it can't read", async () => {
  const { installHook, uninstallHook, settingsBackup } = await import("../src/wall.js");
  const d = mkdtempSync(join(tmpdir(), "hook-"));
  const file = join(d, "settings.json");
  const original = '{\n    "model": "opus",\n    "hooks": { "Stop": [] }\n}\n';
  writeFileSync(file, original);
  assert.equal(installHook({ file, command: "node cli-baton.js wall --hook" }).added, true);
  assert.equal(readFileSync(settingsBackup(file), "utf8"), original, "the original, byte for byte");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).model, "opus");
  installHook({ file, command: "node cli-baton.js wall --hook" }); // already there: the file isn't rewritten
  uninstallHook({ file });
  assert.equal(readFileSync(file, "utf8"), original, "nothing else changed: the original is back, formatting and all");
  assert.equal(existsSync(settingsBackup(file)), false, "and the backup is gone with it");
  installHook({ file, command: "node cli-baton.js wall --hook" });
  const edited = JSON.parse(readFileSync(file, "utf8")); edited.theme = "dark"; writeFileSync(file, JSON.stringify(edited));
  uninstallHook({ file });
  assert.equal(JSON.parse(readFileSync(file, "utf8")).theme, "dark", "your later edit is kept");
  assert.equal(readFileSync(settingsBackup(file), "utf8"), original, "and the original stays beside it");
  const broken = '{ "model": "opus", // my note\n}';
  writeFileSync(file, broken);
  assert.throws(() => installHook({ file, command: "node cli-baton.js wall --hook" }), /isn't valid JSON .*left it alone/);
  assert.equal(readFileSync(file, "utf8"), broken);
});

test("D-217: relay --pickup from a subfolder works from the repository root; a session with no request is refused; an empty import is read again", async () => {
  const { spawnSync } = await import("node:child_process");
  const { pickUp } = await import("../src/continue.js");
  const dir = repo();
  mkdirSync(join(dir, "core", "deep"), { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), "d217-"));
  const log = join(scratch, "s.jsonl");
  writeFileSync(log, "");
  const cli = join(process.cwd(), "bin", "cli-baton.js");
  const r = spawnSync(process.execPath, [cli, "relay", "--pickup", "--file", log, "--from", "claude", "--verify", "exit 0"], { cwd: join(dir, "core", "deep"), encoding: "utf8", env: { ...process.env, CLI_BATON_NO_TIP: "1" } });
  assert.match(r.stderr, /working from the repository's root/);
  assert.match(r.stderr + r.stdout, /session has no request in it, so there is nothing to finish/);
  assert.equal(existsSync(join(dir, "core", "deep", ".clibaton")), false, "no state in the subfolder");
  assert.equal(execFileSync("git", ["-C", dir, "branch", "--show-current"], { encoding: "utf8" }).trim(), "main", "nothing was started");
  // A log written with spaces around the colons (another tool, a hand edit) is still read.
  const rec = (o) => JSON.stringify(o, null, 0).replace(/":/g, '": ');
  writeFileSync(log, [
    rec({ type: "user", sessionId: "x1", cwd: dir, timestamp: "2026-12-20T10:00:00Z", message: { role: "user", content: "Write three steps." } }),
    rec({ type: "assistant", sessionId: "x1", cwd: dir, timestamp: "2026-12-20T10:00:05Z", message: { role: "assistant", content: [{ type: "text", text: "Working on it." }] } })
  ].join("\n") + "\n");
  assert.equal(fromClaudeCode(readFileSync(log, "utf8")).filter((x) => x.type === "turn").length, 2);
  // The empty import made by the refused run above doesn't hide what the log holds now.
  const gw = await createGateway({ adapters: [], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false });
  try {
    const p = await pickUp(gw, { cwd: dir, from: "claude", file: log });
    assert.match(p.message, /Imported your Claude Code session .*\(2 turns\)/);
  } finally { await gw.close(); }
});

test("D-217: the pickup guard knows the session's new folders and files with spaces or accents in their names", async () => {
  const { notTheSessions, zPaths } = await import("../src/relay.js");
  assert.deepEqual(zPaths("M CONTRIBUTING.md\0?? docs/my notes.md\0R  new.js\0old.js\0?? café.md\0"), ["CONTRIBUTING.md", "docs/my notes.md", "new.js", "café.md"]);
  const dir = repo();
  mkdirSync(join(dir, "newdir")); mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "newdir", "feature.js"), "x"); writeFileSync(join(dir, "docs", "my notes.md"), "y"); writeFileSync(join(dir, "café.md"), "z");
  const out = execFileSync("git", ["-C", dir, "-c", "core.quotepath=false", "status", "--porcelain", "-z", "--untracked-files=all"], { encoding: "utf8" }).trim();
  const recs = [{ type: "turn", role: "user", content: "make it" }, ...["newdir/feature.js", "docs/my notes.md", "café.md"].map((f) => ({ type: "file", path: join(dir, f) }))];
  assert.deepEqual(notTheSessions(dir, zPaths(out), recs, "claude"), []);
  assert.deepEqual(notTheSessions(dir, zPaths(out), recs.slice(0, 3), "claude"), ["café.md"], "a file it didn't make is still named");
});

test("D-217: Codex's patched files are known by full path, so a session run in a subfolder is still recognised from the root", async () => {
  const { notTheSessions } = await import("../src/relay.js");
  const dir = repo();
  const sub = join(dir, "core");
  mkdirSync(sub);
  writeFileSync(join(sub, "x.js"), "1");
  const lines = [
    { timestamp: "2026-12-20T10:00:00Z", type: "session_meta", payload: { id: "t1", cwd: sub, timestamp: "2026-12-20T10:00:00Z" } },
    { timestamp: "2026-12-20T10:00:01Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Add x.js." }] } },
    { timestamp: "2026-12-20T10:00:02Z", type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch\n*** Add File: x.js\n+1\n*** End Patch" } }
  ].map((x) => JSON.stringify(x)).join("\n");
  const recs = fromCodexRollout(lines);
  assert.deepEqual(notTheSessions(dir, ["core/x.js"], recs, "codex"), []);
});

test("D-217: tests that can't load their packages stop the relay before any turn, and leave no worktree; a task about the dependencies goes on", async () => {
  const { missingModules } = await import("../src/relay.js");
  assert.deepEqual(missingModules("E   ModuleNotFoundError: No module named 'usaddress'\n!!! Interrupted: 9 errors during collection !!!"), { kind: "Python package", names: ["usaddress"] });
  assert.deepEqual(missingModules("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'zod' imported from x"), { kind: "package", names: ["zod"] });
  assert.equal(missingModules("Error: Cannot find module './util.js'"), null, "a missing file of the project is the agent's to fix");
  const dir = repo();
  writeFileSync(join(dir, "t.js"), "console.log(\"E   ModuleNotFoundError: No module named 'rapidfuzz'\"); console.log('1 error during collection'); process.exit(1);");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "t");
  let turns = 0;
  const gw = await gatewayWith(dir, () => { turns++; });
  try {
    await assert.rejects(relay(gw, { ...quiet, cwd: dir, repo: dir, goal: "Write three steps.", verify: "node t.js", worktree: true, id: "m1", worktreeDir: mkdtempSync(join(tmpdir(), "mm-wt-")), setup: "none" }),
      /can't run here before any change: the tests fail to load Python packages that aren't installed, such as `rapidfuzz`\. No agent turn would fix that, so none was started\. Its worktree and branch were removed\./);
    assert.equal(turns, 0);
    assert.equal(execFileSync("git", ["-C", dir, "branch", "--list", "baton/relay-m1"], { encoding: "utf8" }).trim(), "");
    // The task is the dependencies: the agent gets its turn.
    await relay(gw, { ...quiet, cwd: dir, repo: dir, goal: "Add rapidfuzz to the project's dependencies.", verify: "node t.js", worktree: true, id: "m2", worktreeDir: mkdtempSync(join(tmpdir(), "mm-wt-")), setup: "none", maxTurns: 1 }).catch(() => {});
    assert.equal(turns, 1);
  } finally { await gw.close(); }
});

test("D-218: --resume --correct reopens the latest finished worktree relay without its id; plain --resume says it finished", async () => {
  const dir = repo();
  let calls = 0;
  const gw = await gatewayWith(dir, (cwd) => { calls++; writeFileSync(join(cwd, "steps.txt"), "a\nb\nc\n" + "d\n".repeat(calls - 1)); });
  try {
    const wt = () => mkdtempSync(join(tmpdir(), "corr-wt-"));
    const first = await relay(gw, { ...quiet, cwd: dir, repo: dir, goal: "Write three steps.", verify: "node check.js", worktree: true, id: "c1", worktreeDir: wt(), setup: "none" });
    assert.equal(first.status, "done");
    const again = await relay(gw, { ...quiet, cwd: dir, repo: dir, resume: true, setup: "none" });
    assert.equal(again.status, "done", "without a correction, done stays done");
    assert.equal(calls, 1);
    const fixed = await relay(gw, { ...quiet, cwd: dir, repo: dir, resume: true, correct: "Also write a fourth step.", setup: "none" });
    assert.equal(calls, 2, "the correction reopened it");
    assert.equal(fixed.branch, "baton/relay-c1");
  } finally { await gw.close(); }
});

test("D-218: dashboard rejects an option it doesn't have, takes --text for --once, and a busy port is explained, not a crash", async () => {
  const { spawnSync, spawn } = await import("node:child_process");
  const net = await import("node:net");
  const cli = join(process.cwd(), "bin", "cli-baton.js");
  const env = { ...process.env, CLI_BATON_NO_TIP: "1" };
  const bad = spawnSync(process.execPath, [cli, "dashboard", "--txt"], { encoding: "utf8", env });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown option --txt for dashboard \(did you mean --text\?\)/);
  const text = spawnSync(process.execPath, [cli, "dashboard", "--text"], { encoding: "utf8", env });
  assert.equal(text.status, 0, text.stderr);
  const srv = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const port = srv.address().port;
  try {
    const child = spawn(process.execPath, [cli, "dashboard", "--port", String(port)], { env });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    const code = await new Promise((r) => child.on("exit", r));
    assert.equal(code, 1);
    assert.match(err, new RegExp(`Port ${port} is already in use, most likely by a cli-baton dashboard you started earlier`));
    assert.doesNotMatch(err, /bug it didn't expect/);
    // Any command that opens a port says the same, not "a bug it didn't expect".
    const served = spawnSync(process.execPath, [cli, "serve", "--port", String(port)], { encoding: "utf8", env, timeout: 60000 });
    assert.equal(served.status, 1);
    assert.match(served.stderr, new RegExp(`Port ${port} on 127\\.0\\.0\\.1 is already in use`));
  } finally { srv.close(); }
});

test("D-218: a misspelled option stops every command before it does anything; documented options all pass", async () => {
  const { spawnSync } = await import("node:child_process");
  const { commandOptions } = await import("../src/cli-args.js");
  const cli = join(process.cwd(), "bin", "cli-baton.js");
  const env = { ...process.env, CLI_BATON_NO_TIP: "1" };
  const dir = repo();
  const r = spawnSync(process.execPath, [cli, "continue", "--shwo"], { cwd: dir, encoding: "utf8", env, input: "" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown option --shwo for continue \(did you mean --show\?\)[\s\S]*Nothing was started/);
  assert.doesNotMatch(r.stdout, /Continuing on/);
  const src = readFileSync(cli, "utf8");
  const help = spawnSync(process.execPath, [cli, "help", "all"], { encoding: "utf8", env }).stdout;
  for (const [cmd, opts] of [["continue", ["--show", "--print", "--from", "--file", "--on"]], ["watch", ["--install"]], ["status", []], ["doctor", []]]) {
    const known = commandOptions(src, help, cmd);
    for (const o of [...opts, "--config", "--permissions"]) assert.ok(known.has(o), `${cmd} ${o}`);
  }
});

test("D-218: `cli-baton usage` and `limits` show the quota, with the no-signal note once", async () => {
  const { spawnSync } = await import("node:child_process");
  const cli = join(process.cwd(), "bin", "cli-baton.js");
  for (const c of ["usage", "limits"]) {
    const r = spawnSync(process.execPath, [cli, c, "--cached"], { encoding: "utf8", env: { ...process.env, CLI_BATON_NO_TIP: "1" } });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /The main path/, "not the general help");
    assert.ok((r.stdout.match(/no signal yet: Claude Code, Codex and Antigravity/g) ?? []).length <= 1);
  }
});

test("D-218: Codex's own review sub-sessions are never taken for your latest session", async () => {
  const { latestSession, codexSubSession } = await import("../src/locate.js");
  const home = mkdtempSync(join(tmpdir(), "cx-home-"));
  const proj = mkdtempSync(join(tmpdir(), "cx-proj-"));
  const now = new Date();
  const day = join(home, ".codex", "sessions", String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0"));
  mkdirSync(day, { recursive: true });
  const meta = (id, extra) => JSON.stringify({ timestamp: now.toISOString(), type: "session_meta", payload: { id, cwd: proj, timestamp: now.toISOString(), ...extra } }) + "\n";
  writeFileSync(join(day, "rollout-a-mine.jsonl"), meta("mine", {}));
  await new Promise((r) => setTimeout(r, 30));
  writeFileSync(join(day, "rollout-b-review.jsonl"), meta("review", { source: { subagent: { other: "guardian" } }, thread_source: "guardian_review", parent_thread_id: "mine" }));
  const env = { HOME: home, USERPROFILE: home, CODEX_HOME: join(home, ".codex") };
  assert.equal(latestSession(proj, { from: "codex", env }).id, "mine");
  assert.equal(codexSubSession({ thread_source: "user" }), false);
});

test("D-218: agy sessions a program opened (a repeated 'You are …' opening, health pings) aren't taken for yours", async () => {
  const { peopleSessions } = await import("../src/acp-sessions.js");
  const worker = (i) => ({ sessionId: `w${i}`, title: "You are the transliteration engine for a karaoke app." });
  const kept = peopleSessions([worker(1), worker(2), worker(3), { sessionId: "p1", title: "Reply with just: ok" }, { sessionId: "p2", title: "Reply with exactly the JSON {\"ok\":true} and nothing else." }, { sessionId: "me", title: "Karaoke Lyrics Transliteration Engine" }, { sessionId: "me2", title: "You are right, fix the parser then" }]);
  assert.deepEqual(kept.map((s) => s.sessionId), ["me", "me2"]);
});

test("D-218: Gemini's error JSON between warnings and a stack trace is read as one line, not printed raw", async () => {
  const { geminiError } = await import("../src/adapters/gemini-cli.js");
  const stderr = "Warning: True color (24-bit) support not detected.\nRipgrep is not available. Falling back to GrepTool.\n{\n  \"session_id\": \"x\",\n  \"error\": {\n    \"type\": \"Error\",\n    \"message\": \"exception TypeError: fetch failed sending request\",\n    \"code\": 1\n  }\n}\nAn unexpected critical error occurred:\n    at x (y.js:1:1)";
  const e = geminiError({ code: 1, stdout: "", stderr });
  assert.equal(e.message, "gemini: exception TypeError: fetch failed sending request");
});

test("D-219: the agents picked with --on stay picked when the relay is resumed", async () => {
  const dir = repo();
  const used = [];
  const mk = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => { used.push(id); writeFileSync(join(req.cwd, "steps.txt"), "a\n"); return { text: "one step", usage: { input: 1, output: 1 } }; } });
  const gw = await createGateway({ adapters: [mk("aa"), mk("bb")], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "pa" }, bb: { adapter: "bb", provider: "pb" } }, aliases: { best: ["bb", "aa"] } } });
  const lines = [];
  try {
    await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa"], maxTurns: 1 }).catch(() => {});
    await relay(gw, { ...quiet, info: (l) => lines.push(l), cwd: dir, resume: true, maxTurns: 2 }).catch(() => {});
    assert.ok(used.length >= 2, `turns: ${used}`);
    assert.deepEqual([...new Set(used)], ["aa"], "bb was never asked");
    assert.ok(lines.some((l) => /agents: aa, as the relay was started with --on/.test(l)));
  } finally { await gw.close(); }
});

test("D-219: the permission mode a relay started with is kept on --resume", async () => {
  const dir = repo();
  const seen = [];
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => { seen.push(req.permissions ?? null); writeFileSync(join(req.cwd, "steps.txt"), "a\n"); return { text: "one step", usage: { input: 1, output: 1 } }; } };
  const gw = await createGateway({ adapters: [a], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, env: { ...process.env, CLI_BATON_PERMISSIONS: "" }, config: { targets: { aa: { adapter: "aa", provider: "pa" } } } });
  try {
    await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", permissions: "safe", maxTurns: 1 }).catch(() => {});
    await relay(gw, { ...quiet, cwd: dir, resume: true, maxTurns: 2 }).catch(() => {});
    assert.ok(seen.length >= 2, String(seen));
    assert.deepEqual([...new Set(seen)], ["safe"]);
  } finally { await gw.close(); }
});

test("D-219: --max-cost and --max-tokens stay with the relay on --resume", async () => {
  const dir = repo();
  const gw = await gatewayWith(dir, (cwd) => writeFileSync(join(cwd, "steps.txt"), "a\n"));
  const lines = [];
  try {
    await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", maxCost: 3, maxTokens: 900000, maxTurns: 1 }).catch(() => {});
    assert.deepEqual(readRelay(gw).caps, { maxCost: 3, maxTokens: 900000 });
    await relay(gw, { ...quiet, info: (l) => lines.push(l), cwd: dir, resume: true, maxTurns: 2 }).catch(() => {});
    assert.ok(lines.some((l) => /--max-cost 3, as the relay was started/.test(l)));
    assert.ok(lines.some((l) => /--max-tokens 900000, as the relay was started/.test(l)));
  } finally { await gw.close(); }
});

test("D-220: a daily Gemini quota cools the agent until midnight Pacific, not for a guessed half hour", async () => {
  const { dailyQuotaReset } = await import("../src/adapters/gemini-cli.js");
  const { default: api } = await import("../src/adapters/gemini-api.js");
  const { classifyError, GatewayError } = await import("../src/errors.js");
  const now = new Date("2026-12-23T05:26:00Z"); // 9:26 PM Pacific
  assert.equal(new Date(dailyQuotaReset("gemini: You have exhausted your daily quota on this model.", now)).toISOString(), "2026-12-23T08:00:00.000Z");
  assert.equal(dailyQuotaReset("rate limit: too many requests per minute", now), null, "a per-minute limit keeps its own reset");
  const c = classifyError(new GatewayError("Quota exceeded for metric: GenerateRequestsPerDay. Please retry in 20s.", { code: "QUOTA_LIMIT" }), { now: now.getTime(), parseReset: api.parseReset });
  assert.equal(new Date(c.untilMs).toISOString(), "2026-12-23T08:00:00.000Z", "per day wins over the short retry delay");
});

test("D-221: `cooldowns` alone lists them, an empty `queue` says so, and a pickup's start event carries its task", async () => {
  const { spawnSync } = await import("node:child_process");
  const cli = join(process.cwd(), "bin", "cli-baton.js");
  const env = { ...process.env, CLI_BATON_NO_TIP: "1" };
  const dir = repo();
  const c = spawnSync(process.execPath, [cli, "cooldowns"], { cwd: dir, encoding: "utf8", env });
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, /No agent is cooling down or unavailable\.|cooldowns clear <target>/);
  const q = spawnSync(process.execPath, [cli, "queue"], { cwd: dir, encoding: "utf8", env });
  assert.match(q.stdout, /No queued prompts\./);
  const src = readFileSync(join(process.cwd(), "src", "relay.js"), "utf8");
  assert.match(src, /emit\("relay-started", \{ goal: st\.goal \?\? st\.pickedUp\?\.task/);
});

test("D-222: a very long session's earlier turns are capped: first request, real requests, most recent work", async () => {
  const { capEarlier, EARLIER_MAX_CHARS } = await import("../src/handoff.js");
  const list = ["User: rewrite the project in rust and finish the job"];
  for (let i = 0; i < 1500; i++) list.push(i % 50 === 0 ? (i % 100 === 0 ? "User: continue" : `User: turn on gmail sync number ${i} in the settings`) : `Assistant: ported module ${i} and its tests pass with the new fixtures`);
  const out = capEarlier(list);
  assert.ok(out.join("\n").length <= EARLIER_MAX_CHARS + 300, `${out.join("\n").length}`);
  assert.match(out[0], /^\(\d+ of 1501 earlier turns left out/);
  assert.equal(out[1], list[0], "the first request is kept");
  assert.ok(out.includes("User: turn on gmail sync number 1450 in the settings"));
  assert.ok(!out.includes("User: continue"), "bare one-word messages are dropped when cutting");
  assert.equal(out.at(-1), list.at(-1), "the most recent work is kept");
  const short = ["User: a b c", "Assistant: done"];
  assert.deepEqual(capEarlier(short), short, "under the limit, unchanged");
});

test("D-222: `<command> --help` shows that command's help and does nothing else, for every command", async () => {
  const { spawnSync } = await import("node:child_process");
  const cli = join(process.cwd(), "bin", "cli-baton.js");
  const env = { ...process.env, CLI_BATON_NO_TIP: "1" };
  const dir = repo();
  const all = spawnSync(process.execPath, [cli, "help", "all"], { encoding: "utf8", env }).stdout;
  const cmds = [...new Set([...all.matchAll(/^  ([a-z][\w-]*)\b/gm)].map((m) => m[1]))];
  assert.ok(cmds.length > 20, cmds.join(" "));
  for (const c of cmds) {
    const r = spawnSync(process.execPath, [cli, c, "--help"], { cwd: dir, encoding: "utf8", env, input: "", timeout: 20000 });
    assert.equal(r.status, 0, `${c} --help: ${r.stderr || r.stdout}`.slice(0, 300));
    assert.match(r.stdout, new RegExp(`\\b${c}\\b`), `${c} --help shows its own help`);
    assert.doesNotMatch(r.stdout, /Continuing on|Imported your|started in its own worktree/, `${c} --help did something`);
  }
  assert.equal(execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" }).trim(), "", "nothing changed in the folder");
});

test("D-223: a session compacted twice hands over only the latest summary's pending list", async () => {
  const summary = (pending) => ({ role: "system", text: `This session is being continued from a previous conversation that ran out of context.\n\n1. Primary Request and Intent:\n   Rebuild the app in Rust.\n\n7. Pending Tasks:\n${pending.map((p) => `   - ${p}`).join("\n")}\n\n8. Current Work:\n   Working through the list.\n` });
  const turns = (last) => [{ role: "user", text: "Rebuild the app in Rust and record a demo." }, summary(["Recreate the demo script rust/scripts/demo-video.mjs"]), { role: "assistant", text: "Recorded the demo." }, last, { role: "assistant", text: "Reading the config next." }];
  const open = (t) => buildSkeleton({ turns: t, notes: [], meta: {} }).open.join("\n");
  const both = open(turns(summary(["Raise the 500-row cap in src/ingest.rs"])));
  assert.match(both, /500-row cap/);
  assert.doesNotMatch(both, /demo-video/, "done since: the later list no longer has it");
  assert.doesNotMatch(open(turns(summary(["None"]))), /demo-video/, "a later empty list clears it too");
  assert.match(open(turns({ role: "assistant", text: "No summary here." })), /demo-video/, "with one summary, its list is kept");
});

test("D-224: a relay stopped mid-turn keeps the new file its --check names; the check's existing files stay protected", async () => {
  const dir = repo();
  writeFileSync(join(dir, "accept.js"), "require('./new.js');");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "accept");
  const ac = new AbortController(), prompts = [];
  let calls = 0;
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => {
    prompts.push(req.prompt);
    if (++calls === 1) { writeFileSync(join(req.cwd, "new.js"), "// half done\n"); ac.abort(); throw new Error("stopped"); }
    writeFileSync(join(req.cwd, "steps.txt"), "a\nb\nc\n");
    return { text: "Finished the rest.", usage: { input: 1, output: 1 } };
  } };
  const gw = await createGateway({ adapters: [a], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "pa" } } } });
  const o = { ...quiet, cwd: dir, repo: dir, setup: "none", worktreeDir: mkdtempSync(join(tmpdir(), "d224-wt-")) };
  try {
    await relay(gw, { ...o, goal: "Write three steps and new.js.", verify: "node check.js", check: ["node accept.js", "node new.js"], worktree: true, id: "p1", signal: ac.signal });
    assert.equal(readRelay(gw, "p1").partials.length, 1, "stopped with the new file saved");
    const r = await relay(gw, { ...o, resume: true, id: "p1", maxTurns: 3 });
    const st = readRelay(gw, "p1");
    assert.deepEqual(st.protect, ["accept.js"], "the file that was there at the start, not the agent's new one");
    assert.ok(!prompts.some((p) => /must not be changed/.test(p)), prompts.at(-1));
    assert.equal(r.status, "done", st.summary);
    assert.equal(git(dir, "show", "baton/relay-p1:new.js"), "// half done");
  } finally { await gw.close(); }
});

test("D-226: a picked-up relay checks the task that was interrupted, not the session's first one", async () => {
  const { askedFor, ledgerFrom } = await import("../src/relay.js");
  const A = "Add a CSV export to the reports page.", B = "Build a login form with email and password fields.";
  const items = (texts, st = {}) => ledgerFrom({ sessionStore: { load: () => ({ turns: texts.flatMap((text) => [{ role: "user", text }, { role: "assistant", text: "Done." }]) }) } }, { sessionId: "s", ...st }).items.map((i) => i.text);
  assert.deepEqual(items([A, B]), [B], "B was cut off, so B is what has to be shown");
  assert.deepEqual(items([A, B], { keepGoing: true }), [A, B], "--keep-going: everything asked for");
  // A message that only adds to the one before keeps that one: leaving it out could call it done unchecked.
  assert.deepEqual(items([A, B, "Also show an error when the password is wrong."]), [B, "Also show an error when the password is wrong."]);
  assert.deepEqual(items([B, "The email must be trimmed."]), [B, "The email must be trimmed."]);
  assert.deepEqual(items([A, B, "continue", "done?"]), [B], "neither a new task");
  assert.deepEqual(askedFor([A, "How does the export work?"]), [A], "a question isn't work");
  assert.deepEqual(askedFor([A, "Can you build a login form too?"]), ["Can you build a login form too?"]);
  assert.deepEqual(askedFor(["fix it"]), ["fix it"], "all there is");
  // cli-baton's own prompts are in the session too, and are not the user's request (D-235).
  const own = ["### System\n## Project memory\n- Add the tests to src/.", B, "## Brief from cli-baton\n### This project\n- Add tests next to the code.", "Continue the task. `npm test` passes, but fix this: add a header."];
  assert.deepEqual(items(own), [B]);
  assert.deepEqual(items(own, { keepGoing: true }), [B]);
  // Postponed work: with --keep-going it is due, so "leave that for later" isn't a rule to check against it.
  const later = ["Add multiply(a, b) to calc.py with a test.", "Leave that for later. Add subtract(a, b) to calc.py with a test first."];
  assert.deepEqual(items(later, { keepGoing: true }), ["Add multiply(a, b) to calc.py with a test.", "Add subtract(a, b) to calc.py with a test first."]);
  assert.ok(items(later).includes("Leave that for later."), "without it, multiply stays put off");
  assert.deepEqual(items(["Later I'll need a summary function in src/export.js. Don't write it yet.", "Now write the summary function."]), ["Later I'll need a summary function in src/export.js.", "Now write the summary function."], "the user moved on to it");
  for (const put of ["Leave that for later.", "Don't write it yet.", "Do it later.", "Only this for now.", "Stop after that.", "But don't start on it yet.", "Not yet."]) assert.deepEqual(items([`Add a login form. ${put}`], { keepGoing: true }), ["Add a login form."], put);
  // A rule or a feature that sounds like a delay is kept: dropping it could call the work done without it.
  for (const keep of ["Let users save articles for later.", "Stop after 3 failed tries.", "Don't show items that haven't shipped yet.", "Show a note when the order has not shipped yet.", "Retry it five minutes later.", "Only admins can see the page for now."]) assert.deepEqual(items([keep], { keepGoing: true }), [keep], "kept");
});

test("D-226: by default the next agent finishes the interrupted task and stops; --keep-going does the rest you asked for", async () => {
  const { firstMessage } = await import("../src/interactive.js");
  assert.match(firstMessage(), /Finish only the task that was interrupted, then stop/);
  assert.match(firstMessage(undefined, { keepGoing: true }), /everything else the user asked for[^]*don't invent work[^]*deletes data/);
  assert.doesNotMatch(firstMessage("do step 4"), /then stop/, "what the user says to do is the scope");
  const dir = repo(), logDir = mkdtempSync(join(tmpdir(), "d226-")), log = join(logDir, "s.jsonl");
  const line = (type, content, i) => JSON.stringify({ type, sessionId: "d226", cwd: dir, timestamp: new Date(1766480000000 + i * 1000).toISOString(), message: { role: type, content: type === "user" ? content : [{ type: "text", text: content }] } });
  writeFileSync(log, `${[line("user", "Create the notes file for the release.", 0), line("assistant", "Created it.", 1), line("user", "Write three steps into steps.txt, one per line.", 2)].join("\n")}\n`);
  for (const keepGoing of [false, true]) {
    const prompts = [], a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => { prompts.push(req.prompt); writeFileSync(join(req.cwd, "steps.txt"), "a\nb\nc\n"); return { text: "ok", usage: { input: 1, output: 1 } }; } };
    const gw = await createGateway({ adapters: [a], detect: false, stateDir: mkdtempSync(join(tmpdir(), "d226-st-")), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "pa" } } } });
    try {
      git(dir, "switch", "-q", "main");
      await relay(gw, { ...quiet, cwd: dir, pickup: true, from: "claude", file: log, verify: "node check.js", setup: "none", keepGoing, maxTurns: 1 });
      const st = readRelay(gw);
      assert.equal(Boolean(st.keepGoing), keepGoing, "kept with the relay for --resume");
      assert.match(prompts[0], keepGoing ? /work through everything else/ : /then stop/);
      await assert.rejects(relay(gw, { ...quiet, cwd: dir, resume: true, keepGoing: true }), /--keep-going goes with --pickup/);
    } finally { await gw.close(); }
  }
});

test("D-242: files the session renamed or deleted with a shell command are its own, not the user's", async () => {
  const { notTheSessions } = await import("../src/relay.js");
  const dir = repo();
  const recs = [{ type: "turn", role: "user", content: "add the functions, rename the notes and drop obsolete.js" }, { type: "file", path: join(dir, "lib.js") },
    { type: "command", command: 'mv "old name.txt" "new name.txt" && rm obsolete.js' }, { type: "command", command: "git mv docs/a.md docs/b.md" }];
  assert.deepEqual(notTheSessions(dir, ["lib.js", "new name.txt", "old name.txt", "obsolete.js", "docs/a.md", "docs/b.md"], recs, "claude"), []);
  // A file no command names is still the user's, and a read-only command names nothing it changed.
  assert.deepEqual(notTheSessions(dir, ["lib.js", "README.md", "obsolete.js"], [...recs.slice(0, 2), { type: "command", command: "cat obsolete.js" }], "claude"), ["README.md", "obsolete.js"]);
});

test("D-250: a file the session only ran, tested or named isn't its own; one it moved or removed is", async () => {
  const { notTheSessions } = await import("../src/relay.js");
  const mine = (command, dirty) => !notTheSessions("/p", [dirty], [{ type: "file", path: "/p/lib.js" }, { type: "command", command }], "claude").length;
  assert.equal(mine("node check.js", "check.js"), false, "running a file doesn't change it");
  assert.equal(mine("npx vitest run tests/a.test.ts", "tests/a.test.ts"), false);
  assert.equal(mine("rm src/index.js", "other/index.js"), false, "another file of the same name");
  assert.equal(mine("npm test && node build.js; git commit -m 'fix check.js'", "check.js"), false);
  for (const c of ["rm obsolete.js", "npm test && git mv obsolete.js b.js", ...(process.platform === "win32" ? ["Remove-Item .\\obsolete.js"] : []), "sed -i 's/a/b/' obsolete.js", "echo x > obsolete.js", "rm '/p/obsolete.js'"]) assert.equal(mine(c, "obsolete.js"), true, c);
  assert.equal(mine("mv old\\ name.js new.js", "old name.js"), true, "a space escaped as bash does");
  assert.equal(mine('cd pkg && rm "old name.js"', "pkg/old name.js"), true); assert.equal(mine("rm -rf old", "old/deep/a.js"), true);
});

test("D-252: the agent that picks a session up is told what it left: new, renamed and deleted files, and the commit", async () => {
  const dir = repo(); writeFileSync(join(dir, "notes.txt"), "keep these notes\n"); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "notes");
  const home = mkdtempSync(join(tmpdir(), "pickup-home-")), logs = join(home, ".claude", "projects", dir.replace(/[^a-zA-Z0-9]/g, "-")), at = new Date().toISOString();
  git(dir, "mv", "notes.txt", "shop notes.txt"); writeFileSync(join(dir, "steps.txt"), "one\n"); writeFileSync(join(dir, "tax table.txt"), "20%\n");
  const rec = (role, content) => JSON.stringify({ type: role, timestamp: at, sessionId: "s1", cwd: dir, message: { role, content } });
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "s1.jsonl"), [rec("user", "write three steps into steps.txt"), rec("assistant", [{ type: "tool_use", name: "Write", input: { file_path: join(dir, "steps.txt") } }, { type: "tool_use", name: "Write", input: { file_path: join(dir, "tax table.txt") } }, { type: "tool_use", name: "Bash", input: { command: 'mv notes.txt "shop notes.txt"' } }])].join("\n") + "\n");
  let prompt = "";
  const gw = await gatewayWith(dir, (cwd, req) => { prompt ||= req.prompt; writeFileSync(join(cwd, "steps.txt"), "a\nb\nc\n"); });
  gw.env = { ...gw.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude") };
  try {
    await relay(gw, { ...quiet, cwd: dir, pickup: true, from: "claude", verify: "node check.js", setup: "none", env: gw.env });
    const sha = git(dir, "log", "--all", "--format=%h", "--abbrev=8", "--grep=work in progress from the claude session");
    for (const x of ["shop notes.txt", "tax table.txt", "steps.txt", `git show ${sha}`]) assert.ok(prompt.includes(x), `${x} is missing: ${prompt.slice(-1500)}`);
  } finally { await gw.close(); }
});

test("dropping a takeover's work keeps what you had not saved: the lines it prints bring it back, and undo prints them too (D-293)", async () => {
  const { mkdirSync, rmSync, readFileSync, existsSync } = await import("node:fs");
  for (const verify of ["node check.js", "node never.js"]) {
    const dir = repo();
    git(dir, "config", "core.autocrlf", "false");
    writeFileSync(join(dir, "never.js"), "console.log('not ok 1\\n# pass 0\\n# fail 1'); process.exit(1)"); writeFileSync(join(dir, "old.txt"), "old\n");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "more");
    const gw = await gatewayWith(dir, (cwd) => writeFileSync(join(cwd, "steps.txt"), "a\nb\nc\n"));
    try {
      // Yours, not in git yet: a changed file, a new one, a deleted one.
      writeFileSync(join(dir, "steps.txt"), "my own half\n"); mkdirSync(join(dir, "new")); writeFileSync(join(dir, "new", "mine.txt"), "only here\n"); rmSync(join(dir, "old.txt"));
      const log = join(mkdtempSync(join(tmpdir(), "real-use-log-")), "11111111-aaaa-bbbb-cccc-000000000000.jsonl"), at = (ms) => new Date(Date.now() - ms).toISOString();
      writeFileSync(log, [{ type: "user", sessionId: "11111111-aaaa", cwd: dir, timestamp: at(60000), message: { role: "user", content: "Write three steps into steps.txt." } }, { type: "assistant", sessionId: "11111111-aaaa", cwd: dir, timestamp: at(30000), message: { role: "assistant", content: [{ type: "text", text: "Wrote the first." }] } }].map((x) => JSON.stringify(x)).join("\n") + "\n");
      const r = await relay(gw, { ...quiet, cwd: dir, pickup: true, from: "claude", file: log, verify, maxTurns: 1, setup: "none" });
      assert.equal(r.status === "done", verify === "node check.js", r.status);
      const said = readRelay(gw).summary;
      assert.match(said, /Your own changes that weren't in git yet/);
      const hint = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url)), "undo"], { cwd: dir, encoding: "utf8", timeout: 60000 }).stdout;
      for (const text of [said, hint]) assert.match(text, /`git switch main`[\s\S]*`git cherry-pick --no-commit [0-9a-f]{8,}`/, text);
      // Doing exactly what it says.
      for (const [, line] of said.slice(said.indexOf("Your checkout")).slice(said.slice(said.indexOf("Your checkout")).search(/To drop|goes back|To go back/)).matchAll(/`git ([^`]+)`/g)) if (/^(?:switch|cherry-pick|branch -D)/.test(line)) git(dir, ...line.split(" "));
      assert.equal(git(dir, "branch", "--show-current"), "main");
      assert.equal(readFileSync(join(dir, "steps.txt"), "utf8"), "my own half\n");
      assert.equal(readFileSync(join(dir, "new", "mine.txt"), "utf8"), "only here\n");
      assert.equal(existsSync(join(dir, "old.txt")), false);
    } finally { await gw.close(); }
  }
});

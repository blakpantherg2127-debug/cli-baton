import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { stoppedSessions } from "../src/stopped-sessions.js";
import { renderDashboardText, dashboardReport, serveDashboard, mergedInto } from "../src/dashboard.js";
import { writeRelay } from "../src/relay.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString().trim();
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));

/** A home with one Claude Code log and one Codex rollout, each ending at a usage wall. */
function agentHome(now) {
  const home = tmp("needs-home-"), project = tmp("needs-proj-"), other = tmp("needs-proj2-");
  const claudeDir = join(home, ".claude", "projects", "p1");
  mkdirSync(claudeDir, { recursive: true });
  const ts = (ms) => new Date(ms).toISOString();
  const resets = Math.round((now + 3 * 3600000) / 1000);
  // Stopped: the user's ask, then the wall, and nothing after it.
  writeFileSync(join(claudeDir, "aaaa1111.jsonl"), [
    { type: "user", timestamp: ts(now - 20 * 60000), cwd: project, sessionId: "aaaa1111", message: { role: "user", content: "Add retries to the uploader and test them." } },
    { type: "assistant", timestamp: ts(now - 2 * 60000), cwd: project, sessionId: "aaaa1111", error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: resets }, message: { content: [{ type: "text", text: "Claude usage limit reached" }] } }
  ].map((x) => JSON.stringify(x)).join("\n") + "\n");
  // Carried on after its wall: the limit reset and the user went on, so it isn't stopped.
  writeFileSync(join(claudeDir, "bbbb2222.jsonl"), [
    { type: "assistant", timestamp: ts(now - 5 * 3600000), cwd: other, sessionId: "bbbb2222", error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: resets }, message: { content: [] } },
    { type: "user", timestamp: ts(now - 60000), cwd: other, sessionId: "bbbb2222", message: { role: "user", content: "go on" } }
  ].map((x) => JSON.stringify(x)).join("\n") + "\n");
  // Codex: the folder is only in the first line; a long log's tail doesn't have it.
  const d = new Date(now);
  const codexDir = join(home, ".codex", "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  mkdirSync(codexDir, { recursive: true });
  const filler = Array.from({ length: 3000 }, (_, i) => JSON.stringify({ timestamp: ts(now - 30 * 60000), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `step ${i} ${"x".repeat(80)}` }] } }));
  writeFileSync(join(codexDir, "rollout-2026-12-20T10-00-00-cccc3333.jsonl"), [
    JSON.stringify({ timestamp: ts(now - 40 * 60000), type: "session_meta", payload: { id: "cccc3333", cwd: other } }),
    JSON.stringify({ timestamp: ts(now - 39 * 60000), type: "event_msg", payload: { type: "user_message", message: "Port the parser to streams." } }),
    ...filler,
    JSON.stringify({ timestamp: ts(now - 60000), type: "event_msg", payload: { type: "token_count", rate_limits: { primary: { used_percent: 100, window_minutes: 300, resets_at: resets } } } })
  ].join("\n") + "\n");
  for (const f of [join(claudeDir, "aaaa1111.jsonl"), join(claudeDir, "bbbb2222.jsonl")]) execFileSync(process.execPath, ["-e", `require('fs').utimesSync(${JSON.stringify(f)}, ${now / 1000}, ${now / 1000})`]);
  return { home, project, other, env: { HOME: home, USERPROFILE: home } };
}

test("stopped sessions: a session whose last activity is its usage wall is offered; one that went on after it isn't; Codex's folder comes from its first line (D-174)", () => {
  const now = Date.now();
  const { env, project, other } = agentHome(now);
  const list = stoppedSessions({ env, now });
  assert.deepEqual(list.map((x) => [x.tool, x.sessionId, x.cwd]).sort(), [["claude", "aaaa1111", project], ["codex", "cccc3333", other]].sort());
  const c = list.find((x) => x.tool === "claude");
  assert.equal(c.window, "five_hour");
  assert.equal(c.ask, "Add retries to the uploader and test them.");
  assert.equal(list.find((x) => x.tool === "codex").ask, "Port the parser to streams.");
  // One cli-baton already picked up, or ran itself, isn't offered.
  assert.deepEqual(stoppedSessions({ env, now, handled: (tool, id) => id === "aaaa1111" }).map((x) => x.sessionId), ["cccc3333"]);
});

test("merge state: a done branch in its target, not yet, or gone (D-174)", async () => {
  const r = tmp("needs-merge-");
  git(r, "init", "-q", "-b", "main"); git(r, "config", "user.name", "T"); git(r, "config", "user.email", "t@example.invalid");
  writeFileSync(join(r, "a"), "1"); git(r, "add", "-A"); git(r, "commit", "-qm", "a");
  git(r, "switch", "-qc", "baton/one"); writeFileSync(join(r, "b"), "2"); git(r, "add", "-A"); git(r, "commit", "-qm", "b"); git(r, "switch", "-q", "main");
  assert.equal(await mergedInto(r, "baton/one", "main"), false);
  git(r, "merge", "-q", "--ff-only", "baton/one");
  assert.equal(await mergedInto(r, "baton/one", "main"), true);
  assert.equal(await mergedInto(r, "baton/gone", "main"), null);
});

test("Needs you: Finish it starts relay --pickup for a listed session only, once, behind the token; Dismiss leaves it out (D-174)", async () => {
  const now = Date.now();
  const { env, project, other } = agentHome(now);
  git(project, "init", "-q");
  const state = tmp("needs-state-");
  const gw = { env, stateDir: state, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const started = [];
  const live = new Set();
  const token = "needs-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [], alive: (pid) => live.has(pid), launchPickup: async (o) => { started.push(o); live.add(4242); return { pid: 4242 }; } });
  const post = (path, body, auth = `Bearer ${token}`) => fetch(s.url + path, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) });
  try {
    assert.equal((await post("/pickup", { cwd: project, tool: "claude", session: "aaaa1111" }, null)).status, 401);
    assert.equal((await post("/pickup", { cwd: project, tool: "claude", session: "nope" })).status, 404, "only a session the dashboard lists");
    const ok = await post("/pickup", { cwd: project, tool: "claude", session: "aaaa1111" });
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()), { ok: true, pid: 4242 });
    assert.equal(started.length, 1);
    assert.equal(started[0].tool, "claude");
    assert.equal(realpathSync(started[0].cwd), project);
    assert.match(started[0].file, /aaaa1111\.jsonl$/);
    assert.equal((await post("/pickup", { cwd: project, tool: "claude", session: "aaaa1111" })).status, 409, "never started twice");
    // A folder without git: no relay can finish it, and it says what to do (D-295).
    const no = await post("/pickup", { cwd: other, tool: "codex", session: "cccc3333" });
    assert.equal(no.status, 409);
    assert.match((await no.json()).reason, /isn't a git project.*git init/);
    assert.equal(started.length, 1);
    const shown = await render(s, token, await (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json());
    assert.equal((shown.needs.innerHTML.match(/class="pickup"/g) ?? []).length, 1, "the button only where it can work");
    assert.match(shown.needs.innerHTML, /cli-baton can&#39;t finish it by itself: [^<]*isn&#39;t a git project/);
    assert.match(shown.needs.innerHTML, /Claude Code stopped at its 5-hour limit/);
    const text = renderDashboardText(await dashboardReport(gw, { quota: false }));
    assert.match(text, /at its 5-hour limit in .*\(finish it: cli-baton relay --pickup --from claude\)/);
    assert.match(text, /Codex at its .*isn't a git project.*To carry on yourself: cli-baton continue\)/, "no command that can only refuse");
    // Dismissed: no longer listed.
    assert.equal((await post("/dismiss", { session: "codex|cccc3333" })).status, 200);
    const d = await (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json();
    assert.deepEqual(d.stopped.map((x) => x.sessionId), ["aaaa1111"]);
  } finally { await s.close(); }
});

test("Needs you: an answer that git is missing isn't kept, so the page offers setup once git is installed (D-393)", async () => {
  const now = Date.now();
  const { env, project, other } = agentHome(now);
  git(project, "init", "-q");
  writeFileSync(join(other, "parser.js"), "export const parse = (s) => s;\n");
  const gw = { env, stateDir: tmp("needs-state-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const token = "needs-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [] });
  const report = async () => (await (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json()).stopped.find((x) => x.sessionId === "cccc3333");
  const wait = async (ok) => { let row = await report(); for (let i = 0; i < 100 && !ok(row); i++) { await new Promise((r) => setTimeout(r, 50)); row = await report(); } return row; };
  const path = process.env.PATH;
  try {
    // No git on the PATH (as before Install Git): the look says so.
    process.env.PATH = tmp("no-git-path-");
    const before = await wait((r) => r.gitSetup);
    assert.equal(before.gitSetup?.git, false, "it says git is missing");
    // Git installed: the next looks find it, without restarting cli-baton.
    process.env.PATH = path;
    const after = await wait((r) => r.gitSetup && r.gitSetup.git !== false);
    assert.notEqual(after.gitSetup?.git, false, "with git there, setup is offered");
    assert.equal(after.gitSetup.files, 1);
  } finally { process.env.PATH = path; await s.close(); }
});

test("Needs you: a session stopped in a folder without git can be set up from the page, behind the token, only for a listed folder", async () => {
  // Found reading the README as someone who only uses the desktop apps: the page could only say "run git init".
  const now = Date.now();
  const { env, project, other } = agentHome(now);
  git(project, "init", "-q");
  writeFileSync(join(other, "parser.js"), "export const parse = (s) => s;\n");
  writeFileSync(join(other, ".env"), "KEY=1\n");
  const gw = { env, stateDir: tmp("needs-state-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const token = "needs-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [] });
  const post = (body, headers = { authorization: `Bearer ${token}` }) => fetch(s.url + "/git-setup", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const report = async () => (await (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json()).stopped.find((x) => x.sessionId === "cccc3333");
  try {
    // Looked at once, in the background: the first answer doesn't wait for it, and it is kept.
    const first = await report();
    assert.equal(first.noGit, true);
    assert.equal(first.gitSetup, null, "the page doesn't wait while the folder is looked at");
    let row = first;
    for (let i = 0; i < 100 && !row.gitSetup; i++) { await new Promise((ok) => setTimeout(ok, 50)); row = await report(); }
    assert.equal(row.gitSetup.files, 1, "a count, not the names");
    assert.ok(row.gitSetup.leftOut.some((x) => x.path === ".env"));
    const shown = { files: row.gitSetup.files, leftOut: row.gitSetup.leftOut.map((x) => x.path) };
    assert.equal((await post({ cwd: other, ...shown }, {})).status, 401, "no token, no button");
    assert.equal((await post({ cwd: other, ...shown }, { authorization: `Bearer ${token}`, origin: "https://evil.example" })).status, 403, "another site's page can't press it");
    assert.equal((await post({ cwd: tmp("needs-unlisted-"), ...shown })).status, 404, "only a folder of a session the page lists");
    assert.equal((await post({ cwd: project, ...shown })).status, 404, "a folder already in git isn't offered");
    // Changed since it was shown: shown again, not committed.
    writeFileSync(join(other, "new.js"), "1\n");
    const changed = await post({ cwd: other, ...shown });
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).changed, true);
    assert.equal((await report()).gitSetup.files, 2, "the page now shows what is there");
    const ok = await post({ cwd: other, files: 2, leftOut: shown.leftOut });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, files: 3 });
    assert.equal(git(other, "ls-files"), ".gitignore\nnew.js\nparser.js");
    const after = await report();
    assert.ok(!after.why && !after.noGit, "now a relay can finish it");
    assert.equal((await post({ cwd: other, files: 3, leftOut: shown.leftOut })).status, 404, "never twice");
  } finally { await s.close(); }
});

test("Needs you: a done relay not merged yet offers review and merge commands, and Dismiss on it is written to its state (D-174)", async () => {
  const r = tmp("needs-repo-");
  git(r, "init", "-q", "-b", "main"); git(r, "config", "user.name", "T"); git(r, "config", "user.email", "t@example.invalid");
  writeFileSync(join(r, "a"), "1"); git(r, "add", "-A"); git(r, "commit", "-qm", "a");
  git(r, "branch", "baton/relay-x");
  git(r, "switch", "-q", "baton/relay-x"); writeFileSync(join(r, "b"), "2"); git(r, "add", "-A"); git(r, "commit", "-qm", "b"); git(r, "switch", "-q", "main");
  const view = { stateDir: join(r, ".clibaton") };
  writeRelay(view, { version: 1, id: "x", worktree: join(r, "wt"), repo: r, goal: "Add b.", branch: "baton/relay-x", status: "done", startedAt: Date.now() - 5000, endedAt: Date.now(), turns: [{ n: 1, target: "aa" }], merge: { into: "main", clean: true, conflicts: [] }, verification: { ok: true, problems: [], note: "", checks: [{ command: "node t.js", exitCode: 0 }] } });
  const gw = { env: { HOME: tmp("needs-empty-home-") }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const d = await dashboardReport(gw, { cwds: [r], quota: false });
  assert.equal(d.finished[0].merged, false);
  const token = "needs-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [r] });
  let page;
  try {
    page = await (await fetch(s.url + "/")).text();
    // The page's own script, with just enough of a browser around it.
    const els = {};
    const sandbox = {
      document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }) },
      location: { hash: `#token=${token}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
      URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0, navigator: {},
      fetch: async () => ({ status: 200, json: async () => d })
    };
    const run = new Function(...Object.keys(sandbox), `return (async () => { ${page.split("<script>")[1].split("</script>")[0].replace("load().catch", "await load().catch")} })();`);
    await run(...Object.values(sandbox));
    assert.match(els.needs.innerHTML, /Add b\.[\s\S]*not merged yet[\s\S]*diff main\.\.\.baton\/relay-x[\s\S]*merge baton\/relay-x[\s\S]*Dismiss/);
    const res = await fetch(s.url + "/dismiss", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ project: r, id: "x" }) });
    assert.equal(res.status, 200);
    const after = await dashboardReport(gw, { cwds: [r], quota: false });
    assert.equal(after.finished[0].dismissed, true);
  } finally { await s.close(); }
});

test("Needs you: a dismissed interrupted relay is gone from the running list too, and isn't counted (D-174)", async () => {
  const r = tmp("needs-dis-");
  const view = { stateDir: join(r, ".clibaton") };
  writeRelay(view, { version: 1, id: "old", worktree: join(r, "wt"), goal: "Broken old relay.", status: "running", pid: 999999991, startedAt: 1, turns: [], dismissedAt: Date.now() });
  const gw = { env: { HOME: tmp("needs-dis-home-") }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const d = await dashboardReport(gw, { cwds: [r], quota: false, alive: () => false });
  assert.equal(d.counts.interrupted, 0);
  const token = "needs-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [r] });
  try {
    const page = await (await fetch(s.url + "/")).text();
    const els = {};
    const sandbox = {
      document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }) },
      location: { hash: `#token=${token}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
      URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0, navigator: {},
      fetch: async () => ({ status: 200, json: async () => d })
    };
    await new Function(...Object.keys(sandbox), `return (async () => { ${page.split("<script>")[1].split("</script>")[0].replace("load().catch", "await load().catch")} })();`)(...Object.values(sandbox));
    assert.ok(!/Broken old relay/.test(els.relays.innerHTML), els.relays.innerHTML);
    assert.ok(!/Broken old relay/.test(els.needs.innerHTML));
  } finally { await s.close(); }
});

/** The page's own script, with just enough of a browser around it. */
async function render(s, token, d) {
  const page = await (await fetch(s.url + "/")).text(), els = {};
  const sandbox = {
    document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }) },
    location: { hash: `#token=${token}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
    URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0, navigator: {},
    fetch: async () => ({ status: 200, json: async () => d })
  };
  await new Function(...Object.keys(sandbox), `return (async () => { ${page.split("<script>")[1].split("</script>")[0].replace("load().catch", "await load().catch")} })();`)(...Object.values(sandbox));
  return els;
}

test("a takeover in your checkout has no id: its card still has Dismiss, Create PR and Resume, by its branch (D-297)", async () => {
  const token = "needs-token-0123456789abcdef", b = "baton/relay-20261227-101010", started = [];
  const make = (extra) => {
    const r = tmp("needs-inplace-");
    git(r, "init", "-q", "-b", "main"); git(r, "config", "user.name", "T"); git(r, "config", "user.email", "t@example.invalid");
    writeFileSync(join(r, "a"), "1"); git(r, "add", "-A"); git(r, "commit", "-qm", "a");
    git(r, "switch", "-q", "-c", b); writeFileSync(join(r, "b"), "2"); git(r, "add", "-A"); git(r, "commit", "-qm", "b");
    writeRelay({ stateDir: join(r, ".clibaton") }, { version: 1, repo: r, branch: b, startBranch: "main", pickedUp: { tool: "claude", nativeId: "s1", task: "Add b." }, startedAt: Date.now() - 5000, turns: [{ n: 1, target: "aa" }], ...extra });
    return r;
  };
  const done = make({ status: "done", endedAt: Date.now(), verification: { ok: true, problems: [], checks: [] } }), cut = make({ status: "running", pid: 999999991 }), stuck = make({ status: "stuck", endedAt: Date.now(), summary: "One test still fails." });
  const gw = { env: { HOME: tmp("needs-inplace-home-") }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (x) => x, config: { targets: {} } };
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [done, cut, stuck], alive: () => false, launch: async (o) => { started.push(["resume", o]); return { pid: 1 }; }, launchPr: async (o) => { started.push(["pr", o]); return { pid: 2 }; } });
  const post = (path, body) => fetch(s.url + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const report = async () => (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json();
  try {
    const { needs } = await render(s, token, await report());
    assert.equal((needs.innerHTML.match(new RegExp(`class="dismiss"[^>]*data-id="${b}"`, "g")) ?? []).length, 3, needs.innerHTML);
    assert.match(needs.innerHTML, new RegExp(`class="askpr"[^>]*data-id="${b}"`));
    assert.match(needs.innerHTML, new RegExp(`relay --resume --id ${b} --correct`));
    assert.equal((await post("/resume", { project: cut, id: b })).status, 200);
    assert.equal((await post("/pr", { project: done, id: b })).status, 200);
    assert.deepEqual(started, [["resume", { cwd: cut, id: b }], ["pr", { cwd: done, id: b }]]);
    assert.equal((await post("/dismiss", { project: stuck, id: b })).status, 200);
    assert.equal((await report()).finished.find((r) => r.path === stuck).dismissed, true);
  } finally { await s.close(); }
});

test("the dashboard `cli-baton dashboard` runs: Dismiss on a stopped session works, and Finish it says cli-baton is paused instead of 'started' (D-313)", async () => {
  const now = Date.now();
  const { env, project } = agentHome(now);
  git(project, "init", "-q");
  const shared = tmp("needs-shared-");
  // As the CLI builds it: no project state folder, only the shared one.
  const gw = { env, stateDir: null, sharedDir: shared, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const started = [];
  const token = "needs-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [], alive: () => false, launchPickup: async (o) => { started.push(o); return { pid: 4343 }; } });
  const post = (path, body) => fetch(s.url + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  try {
    const { pause, unpause } = await import("../src/pause.js");
    pause(shared);
    const held = await post("/pickup", { cwd: project, tool: "claude", session: "aaaa1111" });
    assert.equal(held.status, 409, "nothing is started while cli-baton is paused");
    assert.match((await held.json()).reason, /paused.*cli-baton resume/);
    assert.equal(started.length, 0);
    unpause(shared);
    const r = await post("/dismiss", { session: "claude|aaaa1111" });
    assert.equal(r.status, 200, "Dismiss works without a project state folder");
    const d = await (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${token}` } })).json();
    assert.ok(!d.stopped.some((x) => x.sessionId === "aaaa1111"), "and the session is no longer listed");
  } finally { await s.close(); }
});

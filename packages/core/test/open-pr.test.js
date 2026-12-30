import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { writeRelay, readRelay, relayNamed } from "../src/relay.js";
import { openPrFor, reviewNotes } from "../src/open-pr.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString().trim();
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));

function doneRelay(extra = {}) {
  const r = tmp("openpr-");
  git(r, "init", "-q", "-b", "main"); git(r, "config", "user.name", "T"); git(r, "config", "user.email", "t@example.invalid");
  writeFileSync(join(r, "a"), "1"); git(r, "add", "-A"); git(r, "commit", "-qm", "a");
  git(r, "switch", "-q", "-c", "baton/relay-x"); writeFileSync(join(r, "b"), "2"); git(r, "add", "-A"); git(r, "commit", "-qm", "b"); git(r, "switch", "-q", "main");
  const gw = { stateDir: join(r, ".clibaton"), cwd: r, env: process.env };
  const summary = "Done: b is added and the tests pass.\n\nReview before you merge:\n- a.txt was deleted outside the tests\n- a fixed wait was added";
  writeRelay(gw, { version: 1, id: "x", worktree: join(r, "wt"), repo: r, goal: "Add b.", branch: "baton/relay-x", into: "main", status: "done", summary, turns: [{ n: 1, target: "claude", tests: { passed: 3, failed: 0, command: "npm test" } }], ...extra });
  return { r, gw };
}

test("Create PR: a done relay gets one draft pull request with the relay's evidence, and a second ask gives back the same one (D-185)", async () => {
  const { r, gw } = doneRelay();
  const calls = [];
  const openPr = async (a) => { calls.push(a); return { url: "https://github.com/o/r/pull/7", branch: "baton/pr-x", pushed: true }; };
  const first = await openPrFor(gw, { id: "x", openPr });
  assert.deepEqual(first, { ok: true, url: "https://github.com/o/r/pull/7", branch: "baton/pr-x" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].repo, r);
  assert.equal(calls[0].branch, "baton/relay-x");
  assert.equal(calls[0].into, "main");
  assert.equal(calls[0].summary, "Done: b is added and the tests pass.", "the commit body is the done line, not the review notes");
  assert.match(calls[0].body, /## Goal\n\nAdd b\./);
  assert.match(calls[0].body, /3 passing, 0 failing after \(`npm test`\)/);
  assert.match(calls[0].body, /- a\.txt was deleted outside the tests\n- a fixed wait was added/, "the review notes go into the pull request");
  assert.equal(readRelay(gw, "x").pr.url, "https://github.com/o/r/pull/7", "saved, so the dashboard shows it");
  const again = await openPrFor(gw, { id: "x", openPr });
  assert.equal(again.already, true);
  assert.equal(calls.length, 1, "never a second pull request");
});

test("Create PR and --resume --id take the branch of a relay in your checkout, which has no id (D-297)", async () => {
  const { gw } = doneRelay({ id: undefined, worktree: undefined });
  assert.equal((await openPrFor(gw, { id: "baton/relay-x", openPr: async () => ({ url: "https://github.com/o/r/pull/8", branch: "baton/pr-x" }) })).url, "https://github.com/o/r/pull/8");
  assert.match((await openPrFor(gw, { id: "baton/relay-other" })).reason, /no relay baton\/relay-other/);
  assert.equal(relayNamed(gw, "baton/relay-x").branch, "baton/relay-x");
  assert.equal(relayNamed(gw, "../../x"), null);
});

test("Create PR: only for done work with turns, and a problem is said plainly and kept (D-185)", async () => {
  const never = async () => { throw new Error("must not be called"); };
  for (const [extra, why] of [[{ status: "stuck" }, /is stuck, not done/], [{ turns: [] }, /made no turns/]]) {
    const { gw } = doneRelay(extra);
    const r = await openPrFor(gw, { id: "x", openPr: never });
    assert.equal(r.ok, false);
    assert.match(r.reason, why);
  }
  const { gw } = doneRelay();
  assert.match((await openPrFor(gw, { id: "nope", openPr: never })).reason, /no relay nope/);
  const r = await openPrFor(gw, { id: "x", openPr: async () => ({ branch: "baton/pr-x", problem: "gh isn't signed in, so baton/pr-x wasn't pushed. Run gh auth login" }) });
  assert.deepEqual(r, { ok: false, branch: "baton/pr-x", reason: "gh isn't signed in, so baton/pr-x wasn't pushed. Run gh auth login" });
  assert.match(readRelay(gw, "x").pr.problem, /gh isn't signed in/);
  assert.deepEqual(reviewNotes("x"), []);
});

// The dashboard's Create PR button (D-185): POST /pr, behind #163's auth and Origin check.
import { serveDashboard, dashboardReport } from "../src/dashboard.js";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TOKEN = "openpr-token-0123456789abcdef";
const fakeGw = () => ({ env: { HOME: tmp("openpr-home-") }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } });
/** A done relay whose branch isn't merged into main, with a merge state, as the dashboard lists it. */
function unmerged(extra = {}) {
  const made = doneRelay({ startedAt: Date.now() - 5000, endedAt: Date.now(), merge: { into: "main", clean: true, conflicts: [] }, ...extra });
  return made;
}

test("Create PR on the dashboard: needs auth, this dashboard's Origin, a known folder and a done unmerged relay; one at a time (D-185)", async () => {
  const { r } = unmerged();
  const { r: stuck } = unmerged({ status: "stuck" });
  const started = [], live = new Set();
  const s = await serveDashboard({ gateway: fakeGw(), token: TOKEN, port: 0, cwds: () => [r, stuck], alive: (pid) => live.has(pid), launchPr: async (o) => { started.push(o); live.add(5151); return { pid: 5151 }; } });
  const post = (body, headers = { authorization: `Bearer ${TOKEN}` }) => fetch(s.url + "/pr", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ project: r, id: "x" }, {})).status, 401, "no token, no device: refused");
    assert.equal((await post({ project: r, id: "x" }, { authorization: `Bearer ${TOKEN}`, origin: "https://evil.example" })).status, 403, "another site's page can't press it");
    assert.equal((await post({ project: tmp("openpr-other-"), id: "x" })).status, 404, "a folder the dashboard doesn't know");
    assert.equal((await post({ project: r, id: "nope" })).status, 404, "an unknown relay");
    const notDone = await post({ project: stuck, id: "x" });
    assert.equal(notDone.status, 409);
    assert.match((await notDone.json()).reason, /stuck/);
    assert.deepEqual(started, []);
    const ok = await post({ project: r, id: "x" }, { authorization: `Bearer ${TOKEN}`, origin: new URL(s.url).origin });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, pid: 5151 });
    assert.deepEqual(started, [{ cwd: r, id: "x" }]);
    const twice = await post({ project: r, id: "x" });
    assert.equal(twice.status, 409, "a double click while it runs");
    assert.match((await twice.json()).reason, /already being opened/);
    assert.equal(started.length, 1);
  } finally { await s.close(); }
});

test("Create PR on the dashboard: two clicks at the same moment start one process (D-185)", async () => {
  const { r } = unmerged();
  let n = 0;
  const s = await serveDashboard({ gateway: fakeGw(), token: TOKEN, port: 0, cwds: () => [r], alive: () => true, launchPr: async () => { n++; await new Promise((res) => setTimeout(res, 50)); return { pid: 6000 + n }; } });
  try {
    const both = await Promise.all([1, 2].map(() => fetch(s.url + "/pr", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ project: r, id: "x" }) })));
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
    assert.equal(n, 1);
  } finally { await s.close(); }
});

test("Create PR on the dashboard: the button shows on done unmerged work, and a relay with a pull request shows its link instead (D-185)", async () => {
  const { r } = unmerged();
  const { r: withPr } = unmerged({ pr: { branch: "baton/pr-x", url: "https://github.com/o/r/pull/9" } });
  const gw = fakeGw();
  const s = await serveDashboard({ gateway: gw, token: TOKEN, port: 0, cwds: () => [r, withPr] });
  try {
    const d = await dashboardReport(gw, { cwds: [r, withPr], quota: false, sessions: false });
    assert.deepEqual(d.finished.map((x) => x.pr).sort(), [null, "https://github.com/o/r/pull/9"].sort());
    const page = await (await fetch(s.url + "/")).text();
    const els = {};
    const sandbox = {
      document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }) },
      location: { hash: `#token=${TOKEN}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
      URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0, navigator: {},
      fetch: async () => ({ status: 200, json: async () => d })
    };
    const run = new Function(...Object.keys(sandbox), `return (async () => { ${page.split("<script>")[1].split("</script>")[0].replace("load().catch", "await load().catch")} })();`);
    await run(...Object.values(sandbox));
    assert.equal((els.needs.innerHTML.match(/class="askpr"/g) ?? []).length, 1, "one Create PR button");
    assert.match(els.needs.innerHTML, /<a class="prlink" href="https:\/\/github\.com\/o\/r\/pull\/9" target="_blank" rel="noopener noreferrer">pull request<\/a>/);
    // A pr value that isn't an https link is never shown as one.
    const { r: bad } = unmerged({ pr: { url: "javascript:alert(1)" } });
    assert.equal((await dashboardReport(gw, { cwds: [bad], quota: false, sessions: false })).finished[0].pr, null);
  } finally { await s.close(); }
});

test("cli: relay --open-pr needs --id, and says plainly why there is no pull request and what to run (D-185)", () => {
  const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
  const { r } = doneRelay({ status: "stuck" });
  const env = { ...process.env, HOME: tmp("openpr-clihome-"), USERPROFILE: tmp("openpr-clihome-") };
  const noId = spawnSync(process.execPath, [CLI, "relay", "--open-pr"], { cwd: r, encoding: "utf8", env });
  assert.equal(noId.status, 2);
  assert.match(noId.stderr, /usage: cli-baton relay --open-pr --id <id>/);
  const stuck = spawnSync(process.execPath, [CLI, "relay", "--open-pr", "--id", "x"], { cwd: r, encoding: "utf8", env });
  assert.equal(stuck.status, 1);
  assert.match(stuck.stderr, /No pull request: relay x is stuck, not done/);
  assert.match(stuck.stderr, /run this again in .*: cli-baton relay --open-pr --id x/);
  const help = spawnSync(process.execPath, [CLI, "help", "relay"], { encoding: "utf8", env });
  assert.match(help.stdout + help.stderr, /relay --open-pr --id <id>/);
});

test("Create PR on the dashboard: when opening one failed, the card says why (found for real)", async () => {
  // The button runs `relay --open-pr` in the background; the reason (no GitHub remote …) was only in relay.log.
  const problem = "this repository has no GitHub remote, so baton/pr-x wasn't pushed. Add one (git remote add origin https://github.com/<owner>/<repo>.git), then run: git push -u origin baton/pr-x";
  const { r } = unmerged({ pr: { branch: "baton/pr-x", problem } });
  const { r: opened } = unmerged({ pr: { branch: "baton/pr-x", url: "https://github.com/o/r/pull/9", problem: "an old one" } });
  const gw = fakeGw();
  const d = await dashboardReport(gw, { cwds: [r, opened], quota: false, sessions: false });
  const byPr = Object.fromEntries(d.finished.map((x) => [x.pr ?? "none", x.prProblem]));
  assert.equal(byPr.none, problem);
  assert.equal(byPr["https://github.com/o/r/pull/9"], null, "a relay that has its pull request shows no old problem");
  const s = await serveDashboard({ gateway: gw, token: TOKEN, port: 0, cwds: () => [r, opened] });
  try {
    const page = await (await fetch(s.url + "/")).text();
    const els = {};
    const sandbox = {
      document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }) },
      location: { hash: `#token=${TOKEN}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
      URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0, navigator: {},
      fetch: async () => ({ status: 200, json: async () => d })
    };
    const run = new Function(...Object.keys(sandbox), `return (async () => { ${page.split("<script>")[1].split("</script>")[0].replace("load().catch", "await load().catch")} })();`);
    await run(...Object.values(sandbox));
    assert.match(els.needs.innerHTML, /<div class="muted prproblem">No pull request yet: this repository has no GitHub remote, so baton\/pr-x wasn&#39;t pushed\. Add one \(git remote add origin https:\/\/github\.com\/&lt;owner&gt;\/&lt;repo&gt;\.git\)/, "said, and escaped");
    assert.equal((els.needs.innerHTML.match(/prproblem/g) ?? []).length, 1);
  } finally { await s.close(); }
});

test("a project without GitHub isn't offered a pull request: the report says why, and lists the changed files", async () => {
  // Found by hand: in a project without GitHub, "Open a pull request" said "Opening the pull request…" and nothing more.
  const { r } = unmerged();
  const d = await dashboardReport(fakeGw(), { cwds: [r], quota: false, sessions: false });
  const row = d.finished[0];
  assert.equal(row.prReady, false);
  assert.match(row.prWhy, /^This project has no GitHub remote/);
  // "Review" shows which files changed and by how much.
  assert.deepEqual(row.changed, { files: [{ file: "b", added: 1, removed: 0 }], added: 1, removed: 0, more: 0, tip: git(r, "rev-parse", "baton/relay-x") });
  git(r, "remote", "add", "origin", "https://github.com/example/shop.git");
  const noGh = await dashboardReport({ ...fakeGw(), env: { ...fakeGw().env, PATH: tmp("nogh-") } }, { cwds: [r], quota: false, sessions: false });
  assert.match(noGh.finished[0].prWhy, /GitHub's command gh isn't installed/);
});

test("Review reads which branch the folder is on, and reads a task's changes once until it runs again (found by hand)", async () => {
  // Every 15 seconds `git diff` ran again for every unmerged task; and "Keep the work" merged into whatever was checked out.
  const { r, gw } = unmerged();
  git(r, "switch", "-q", "baton/relay-x");
  const first = (await dashboardReport(fakeGw(), { cwds: [r], quota: false, sessions: false })).finished[0];
  assert.equal(first.checkedOut, "baton/relay-x", "the folder is still on the task's own branch");
  writeFileSync(join(r, "c"), "3"); git(r, "add", "-A"); git(r, "commit", "-qm", "c");
  // The branch moved: read again, so the work Keep it puts in is the work shown (D-362).
  const again = (await dashboardReport(fakeGw(), { cwds: [r], quota: false, sessions: false })).finished[0];
  assert.equal(again.changed.files.length, 2, "the branch moved, so it is read again");
  assert.equal(again.changed.tip, git(r, "rev-parse", "baton/relay-x"));
  const relay = readRelay(gw, "x");
  writeRelay(gw, { ...relay, endedAt: relay.endedAt + 1000 });
  const ranAgain = (await dashboardReport(fakeGw(), { cwds: [r], quota: false, sessions: false })).finished[0];
  assert.equal(ranAgain.changed.files.length, 2, "the task ran again, so it is read again");
});

test("the button follows what it started: opening while it runs, and the reason once it stopped without one", async () => {
  const { r } = unmerged();
  const live = new Set();
  const s = await serveDashboard({ gateway: fakeGw(), token: TOKEN, port: 0, cwds: () => [r], alive: (pid) => live.has(pid), launchPr: async () => { live.add(6161); return { pid: 6161 }; } });
  const get = async () => (await (await fetch(s.url + "/dashboard.json", { headers: { authorization: `Bearer ${TOKEN}` } })).json()).finished[0];
  try {
    await fetch(s.url + "/pr", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", origin: s.url }, body: JSON.stringify({ project: r, id: "x" }) });
    assert.equal((await get()).prOpening, true);
    live.delete(6161);
    assert.equal((await get()).prOpening, false, "it stopped");
  } finally { await s.close(); }
});

test("Open the folder: only a project folder this dashboard knows, from this computer's own page", async () => {
  const { r } = unmerged();
  const opened = [];
  const s = await serveDashboard({ gateway: fakeGw(), token: TOKEN, port: 0, cwds: () => [r], openFolder: async (p) => { opened.push(p); } });
  const post = (body, headers = { authorization: `Bearer ${TOKEN}` }) => fetch(s.url + "/open-folder", { method: "POST", headers: { ...headers, "content-type": "application/json", origin: s.url }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ project: r }, {})).status, 401);
    assert.equal((await post({ project: tmp("other-") })).status, 404);
    assert.equal((await post({ project: r })).status, 200);
    assert.deepEqual(opened, [r]);
  } finally { await s.close(); }
});

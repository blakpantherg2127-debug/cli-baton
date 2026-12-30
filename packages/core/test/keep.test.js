// Keep it and Undo it (D-362), with real git repositories: the work goes into the person's own branch and back out,
// and whenever that can't be done cleanly nothing of theirs changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, chmodSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { keepWork, undoKeep, keepCheck, undoCheck, finishHalfway } from "../src/keep.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" } }).trim();
const home = () => mkdtempSync(join(tmpdir(), "keep-home-"));
const env = (h = home()) => ({ ...process.env, HOME: h, USERPROFILE: h, CLAUDE_CONFIG_DIR: join(h, ".claude"), CODEX_HOME: join(h, ".codex") });

/** A project with git, and a finished relay's branch with one commit of work on it. Folder names have spaces. */
function project({ inPlace = false, crlf = false } = {}) {
  const dir = join(mkdtempSync(join(tmpdir(), "keep it ")), "my shop");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test"); git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "core.autocrlf", "false");
  writeFileSync(join(dir, "cart.js"), crlf ? "let items = [];\r\nexport default items;\r\n" : "let items = [];\nexport default items;\n");
  writeFileSync(join(dir, "notes.txt"), "mine\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "start");
  const base = git(dir, "rev-parse", "HEAD");
  const branch = "baton/relay-k1";
  let st;
  if (inPlace) {
    // As a hand-over leaves it: on the relay's branch, the stopped session's unsaved work in its first commit.
    git(dir, "switch", "-q", "-c", branch);
    writeFileSync(join(dir, "half.js"), "// begun by the session that stopped\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "relay: work in progress from the claude session");
    const left = git(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "cart.js"), "let items = [];\nexport const add = (x) => items.push(x);\nexport default items;\n");
    git(dir, "commit", "-q", "-am", "relay: turn 1");
    st = { version: 1, branch, base, startBranch: "main", status: "done", goal: "Add to the cart", pickedUp: { tool: "claude", left: { commit: left } } };
  } else {
    const wt = join(dir, "..", "wt");
    git(dir, "worktree", "add", "-q", "-b", branch, wt, "main");
    writeFileSync(join(wt, "cart.js"), crlf ? "let items = [];\r\nexport const add = (x) => items.push(x);\r\nexport default items;\r\n" : "let items = [];\nexport const add = (x) => items.push(x);\nexport default items;\n");
    git(wt, "commit", "-q", "-am", "relay: turn 1");
    git(dir, "worktree", "remove", "--force", wt);
    st = { version: 1, id: "k1", branch, base, into: "main", repo: dir, worktree: wt, worktreeRemoved: true, status: "done", goal: "Add to the cart" };
  }
  const box = { st };
  box.save = (next) => { box.st = JSON.parse(JSON.stringify(next)); };
  return { dir, box };
}
const run = (fn, p, extra = {}) => fn(p.box.st, p.dir, { save: p.box.save, env: env(), ...extra });

test("Keep it puts finished work into the branch it was for, and Undo it takes exactly that back out", async () => {
  const p = project();
  const before = git(p.dir, "rev-parse", "main");
  const k = await run(keepWork, p);
  assert.equal(k.ok, true, k.why);
  assert.match(readFileSync(join(p.dir, "cart.js"), "utf8"), /add/, "the work is in the folder");
  assert.equal(git(p.dir, "branch", "--show-current"), "main");
  assert.equal(p.box.st.kept.before, before);
  assert.equal(p.box.st.kept.how, "fast-forward");
  assert.equal((await run(keepCheck, p)).ok, false, "kept once");
  const u = await run(undoKeep, p);
  assert.equal(u.ok, true, u.why);
  assert.equal(git(p.dir, "rev-parse", "main"), before, "main is where it was");
  assert.ok(!readFileSync(join(p.dir, "cart.js"), "utf8").includes("add"));
  assert.ok(git(p.dir, "rev-parse", "baton/relay-k1"), "the relay's branch stays, so it can be kept again");
  assert.equal(p.box.st.kept, undefined);
  assert.equal((await run(keepWork, p)).ok, true, "and kept again");
});

test("when the branch moved on, Keep it makes one merge commit with no editor and no hooks; Undo takes that out", async () => {
  const p = project();
  writeFileSync(join(p.dir, "notes.txt"), "mine, later\n"); git(p.dir, "commit", "-q", "-am", "my own later work");
  const hooks = join(p.dir, ".git", "hooks");
  for (const h of ["pre-merge-commit", "commit-msg", "post-merge", "pre-commit"]) { writeFileSync(join(hooks, h), `#!/bin/sh\necho ran > "${join(p.dir, "..", `hook-${h}`)}"\nexit 1\n`); chmodSync(join(hooks, h), 0o755); }
  const k = await run(keepWork, p, { env: { ...env(), GIT_EDITOR: "false", EDITOR: "false", VISUAL: "false" } });
  assert.equal(k.ok, true, k.why);
  assert.equal(p.box.st.kept.how, "merge");
  assert.equal(git(p.dir, "rev-list", "--parents", "-n", "1", "main").split(" ").length, 3, "one merge commit");
  for (const h of ["pre-merge-commit", "commit-msg", "post-merge"]) assert.ok(!existsSync(join(p.dir, "..", `hook-${h}`)), `the ${h} hook didn't run`);
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "mine, later\n");
  const u = await run(undoKeep, p);
  assert.equal(u.ok, true, u.why);
  assert.ok(!readFileSync(join(p.dir, "cart.js"), "utf8").includes("add"), "the work is out");
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "mine, later\n", "and the person's own work is still there");
});

test("Keep it changes nothing, and says why, when the folder isn't ready", async (t) => {
  const cases = [
    ["changes not saved in git", (p) => writeFileSync(join(p.dir, "notes.txt"), "unsaved\n"), /not saved in git/],
    ["another branch checked out", (p) => git(p.dir, "switch", "-q", "-c", "other"), /on the branch other/],
    ["a merge under way", (p) => { git(p.dir, "switch", "-q", "-c", "side"); writeFileSync(join(p.dir, "notes.txt"), "side\n"); git(p.dir, "commit", "-q", "-am", "side"); git(p.dir, "switch", "-q", "main"); writeFileSync(join(p.dir, "notes.txt"), "main\n"); git(p.dir, "commit", "-q", "-am", "main"); try { git(p.dir, "merge", "side"); } catch { /* conflict: the merge stays under way */ } }, /middle of a merge/],
    ["conflicts with the branch", (p) => { writeFileSync(join(p.dir, "cart.js"), "let items = [1];\nexport default items;\n"); git(p.dir, "commit", "-q", "-am", "my change"); }, /changed in both \(cart\.js\)/],
    ["a relay running there", null, /still running/],
    ["an agent working there", null, /Claude Code has been working/]
  ];
  for (const [name, set, why] of cases) {
    await t.test(name, async () => {
      const p = project();
      if (set) set(p);
      const h = home();
      if (name === "an agent working there") {
        const logs = join(h, ".claude", "projects", "x"); mkdirSync(logs, { recursive: true });
        writeFileSync(join(logs, "s.jsonl"), JSON.stringify({ type: "user", cwd: p.dir }) + "\n");
      }
      const head = git(p.dir, "rev-parse", "HEAD"), status = git(p.dir, "status", "--porcelain");
      const r = await keepWork(p.box.st, p.dir, { save: p.box.save, env: env(h), running: name === "a relay running there" ? [{ path: p.dir }] : [] });
      assert.equal(r.ok, false);
      assert.match(r.why, why);
      assert.equal(git(p.dir, "rev-parse", "HEAD"), head, "nothing moved");
      assert.equal(git(p.dir, "status", "--porcelain"), status, "nothing changed in the folder");
      assert.equal(p.box.st.keeping, undefined);
    });
  }
});

test("Keep it refuses work that changed since it was shown", async () => {
  const p = project();
  const shown = git(p.dir, "rev-parse", "baton/relay-k1");
  git(p.dir, "branch", "-f", "baton/relay-k1", "main");
  const r = await run(keepWork, p, { tip: shown });
  assert.equal(r.ok, false);
});

test("work done in place: Keep it leaves the person on their branch with the work in, and the stopped session's work too", async () => {
  const p = project({ inPlace: true });
  assert.equal(git(p.dir, "branch", "--show-current"), "baton/relay-k1");
  const k = await run(keepWork, p);
  assert.equal(k.ok, true, k.why);
  assert.equal(git(p.dir, "branch", "--show-current"), "main", "back on their branch");
  assert.ok(existsSync(join(p.dir, "half.js")), "the work held in the hand-over's commit is in");
  assert.match(readFileSync(join(p.dir, "cart.js"), "utf8"), /add/);
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "mine\n");
  assert.equal(git(p.dir, "status", "--porcelain"), "");
  assert.equal((await run(undoKeep, p)).ok, true);
  assert.ok(!existsSync(join(p.dir, "half.js")) && git(p.dir, "branch", "--show-current") === "main");
});

test("Undo it never drops work made after Keep it, and never moves back what was already pushed", async () => {
  const p = project();
  assert.equal((await run(keepWork, p)).ok, true);
  writeFileSync(join(p.dir, "notes.txt"), "after keeping\n"); git(p.dir, "commit", "-q", "-am", "my work after keeping");
  const c = await run(undoCheck, p);
  assert.equal(c.how, "take out");
  assert.match(c.text, /1 commit came after it/);
  assert.equal((await run(undoKeep, p)).ok, true);
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "after keeping\n", "what came after stays");
  assert.ok(!readFileSync(join(p.dir, "cart.js"), "utf8").includes("add"), "the work is out");

  const q = project();
  const remote = mkdtempSync(join(tmpdir(), "keep-remote-")); git(remote, "init", "-q", "--bare");
  git(q.dir, "remote", "add", "origin", remote);
  assert.equal((await run(keepWork, q)).ok, true);
  git(q.dir, "push", "-q", "origin", "main");
  const head = git(q.dir, "rev-parse", "HEAD");
  assert.equal((await run(undoCheck, q)).how, "take out", "pushed: never moved back");
  assert.equal((await run(undoKeep, q)).ok, true);
  assert.equal(git(q.dir, "rev-parse", "HEAD~1"), head, "a new commit on top; the pushed history is as it was");
  assert.equal(git(remote, "rev-parse", "main"), head, "nothing was sent");
});

test("a Keep it stopped halfway is finished or put back at the next look", async () => {
  // Stopped after the merge, before the record said so: finished.
  const p = project();
  const before = git(p.dir, "rev-parse", "main"), tip = git(p.dir, "rev-parse", "baton/relay-k1");
  git(p.dir, "merge", "-q", "--ff-only", tip);
  p.box.st = { ...p.box.st, keeping: { at: 1, dir: p.dir, into: "main", branch: "baton/relay-k1", from: "main", tip, before, how: "fast-forward" } };
  assert.equal(await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() }), "finished");
  assert.equal(p.box.st.kept.after, tip);
  assert.equal(p.box.st.keeping, undefined);

  // Work done in place, stopped after going back to main, before the merge: put back on the relay's branch.
  const q = project({ inPlace: true });
  const qtip = git(q.dir, "rev-parse", "baton/relay-k1"), qbefore = git(q.dir, "rev-parse", "main");
  git(q.dir, "switch", "-q", "main");
  q.box.st = { ...q.box.st, keeping: { at: 1, dir: q.dir, into: "main", branch: "baton/relay-k1", from: "baton/relay-k1", tip: qtip, before: qbefore, how: "fast-forward" } };
  assert.equal(await finishHalfway(q.box.st, q.dir, { save: q.box.save, env: env() }), "put back");
  assert.equal(git(q.dir, "branch", "--show-current"), "baton/relay-k1");
  assert.equal(git(q.dir, "rev-parse", "main"), qbefore);
  assert.equal(git(q.dir, "status", "--porcelain"), "");

  // A merge commit left under way: called off, and nothing of the person's changed.
  const r = project();
  writeFileSync(join(r.dir, "notes.txt"), "mine, later\n"); git(r.dir, "commit", "-q", "-am", "later");
  const rbefore = git(r.dir, "rev-parse", "main"), rtip = git(r.dir, "rev-parse", "baton/relay-k1");
  git(r.dir, "merge", "--no-commit", "--no-ff", rtip);
  r.box.st = { ...r.box.st, keeping: { at: 1, dir: r.dir, into: "main", branch: "baton/relay-k1", from: "main", tip: rtip, before: rbefore, how: "merge" } };
  assert.equal(await finishHalfway(r.box.st, r.dir, { save: r.box.save, env: env() }), "put back");
  assert.equal(git(r.dir, "rev-parse", "main"), rbefore);
  assert.equal(git(r.dir, "status", "--porcelain"), "");
  assert.equal(readFileSync(join(r.dir, "notes.txt"), "utf8"), "mine, later\n");
});

test("line endings are kept as the work has them", async () => {
  const p = project({ crlf: true });
  assert.equal((await run(keepWork, p)).ok, true);
  assert.match(readFileSync(join(p.dir, "cart.js"), "utf8"), /add = \(x\) => items\.push\(x\);\r\n/);
});

test("on Windows, a file another program holds open: nothing is left half done, and it says what to close", { skip: process.platform !== "win32" }, async () => {
  const p = project();
  const file = join(p.dir, "cart.js");
  const hold = spawn("powershell", ["-NoProfile", "-Command", `$f=[System.IO.File]::Open('${file.replace(/'/g, "''")}','Open','Read','None'); Write-Output held; Start-Sleep 60`], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((ok) => hold.stdout.once("data", ok));
    const head = git(p.dir, "rev-parse", "HEAD");
    const r = await run(keepWork, p);
    assert.equal(r.ok, false);
    assert.match(r.why, /open|couldn't/i);
    assert.equal(git(p.dir, "rev-parse", "HEAD"), head);
  } finally { hold.kill(); }
  await new Promise((r) => setTimeout(r, 500));
  if (p.box.st.keeping) assert.ok(await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() }));
  assert.equal(git(p.dir, "status", "--porcelain"), "", "once it is closed the folder is clean");
});

test("a folder that is itself a git worktree: kept and taken out there, the main checkout untouched", async () => {
  const p = project();
  const linked = join(p.dir, "..", "feature tree");
  git(p.dir, "worktree", "add", "-q", "-b", "feature", linked, "main");
  const st = { ...p.box.st, into: "feature", repo: linked };
  const box = { st, save: (n) => { box.st = JSON.parse(JSON.stringify(n)); } };
  const mainBefore = git(p.dir, "rev-parse", "main");
  const k = await keepWork(box.st, linked, { save: box.save, env: env() });
  assert.equal(k.ok, true, k.why);
  assert.match(readFileSync(join(linked, "cart.js"), "utf8"), /add/);
  assert.equal(git(p.dir, "rev-parse", "main"), mainBefore, "the main checkout's branch is as it was");
  writeFileSync(join(linked, "notes.txt"), "unsaved\n");
  const u = await undoKeep(box.st, linked, { save: box.save, env: env() });
  assert.equal(u.ok, false, "unsaved work there: nothing changed");
  assert.match(u.why, /not saved in git/);
});

test("the app's page offers Keep it on finished work and Undo it after, and folds the commands away; only this computer's own page can press them", async () => {
  const { appView } = await import("../src/app-view.js");
  const row = { ref: "k1", path: "/p", repo: "/p", project: "p", goal: "Add to the cart", status: "done", phase: "finished", branch: "baton/relay-k1", merge: { into: "main", clean: true, conflicts: [] }, merged: false, changed: { files: [], added: 1, removed: 0, more: 0, tip: "a".repeat(40) }, checkedOut: "main", endedAt: Date.now(), turns: 1 };
  const view = (r) => appView({ at: Date.now(), relays: [], agents: [], finished: [r] }, { now: Date.now() }).finished[0];
  assert.deepEqual(view(row).actions[0], { label: "Keep it", path: "/keep", body: { project: "/p", id: "k1", tip: "a".repeat(40) } });
  assert.ok(!view({ ...row, merged: true, kept: { into: "main", at: 1 } }).actions.some((a) => a.label === "Keep it"));
  assert.equal(view({ ...row, merged: true, kept: { into: "main", at: 1 } }).actions[0].label, "Undo it");
  assert.ok(!view({ ...row, halfway: true }).actions.some((a) => /Keep|Undo/.test(a.label)), "nothing to press while it is being finished");
  assert.match(view({ ...row, halfway: true }).prState, /stopped halfway/);
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.match(app, /el\("details", \{ class: "byhand"/, "the commands stay, folded away");

  const { serveDashboard } = await import("../src/dashboard.js");
  const { writeRelay } = await import("../src/relay.js");
  const p = project();
  writeRelay({ stateDir: join(p.dir, ".clibaton") }, p.box.st);
  git(p.dir, "status"); // .clibaton is left out of git by cli-baton itself
  const gw = { env: env(), stateDir: null, sharedDir: home(), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] };
  const token = "keep-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [p.dir] });
  const post = (path, headers) => fetch(s.url + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ project: p.dir, id: "k1" }) });
  try {
    assert.equal((await post("/keep", {})).status, 401, "no token");
    assert.equal((await post("/keep", { authorization: `Bearer ${token}`, origin: "https://evil.example" })).status, 403, "another site");
    const k = await post("/keep", { authorization: `Bearer ${token}`, origin: s.url });
    const kj = await k.json();
    assert.equal(k.status, 200, JSON.stringify(kj));
    assert.match(kj.text, /in main/);
    assert.match(readFileSync(join(p.dir, "cart.js"), "utf8"), /add/);
    const u = await post("/undo", { authorization: `Bearer ${token}`, origin: s.url });
    assert.equal(u.status, 200, JSON.stringify(await u.clone().json()));
    assert.ok(!readFileSync(join(p.dir, "cart.js"), "utf8").includes("add"));
  } finally { await s.close(); }
});

test("a paired phone can see the work but can't keep it or take it out", async () => {
  const { serveDashboard } = await import("../src/dashboard.js");
  const { writeRelay } = await import("../src/relay.js");
  const { DevicePairing } = await import("../src/remote-access.js");
  const p = project();
  writeRelay({ stateDir: join(p.dir, ".clibaton") }, p.box.st);
  const gw = { env: env(), stateDir: null, sharedDir: home(), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] };
  const token = "keep-token-0123456789abcdef", pairing = new DevicePairing({ dir: home() });
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [p.dir], remote: { lanHosts: [], httpsOrigins: [], urls: [], pairing } });
  try {
    const code = (await (await fetch(`${s.url}/pair/code`, { method: "POST", headers: { authorization: `Bearer ${token}`, origin: s.url } })).json()).code;
    const paired = await fetch(`${s.url}/pair`, { method: "POST", headers: { origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ code, name: "Android" }) });
    const cookie = paired.headers.get("set-cookie").split(";")[0];
    assert.equal((await fetch(`${s.url}/dashboard.json`, { headers: { cookie } })).status, 200, "the phone reads the page");
    for (const path of ["/keep", "/undo"]) {
      const r = await fetch(s.url + path, { method: "POST", headers: { cookie, origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ project: p.dir, id: "k1" }) });
      assert.equal(r.status, 403, path);
    }
    assert.ok(!readFileSync(join(p.dir, "cart.js"), "utf8").includes("add"), "nothing changed");
  } finally { await s.close(); }
});


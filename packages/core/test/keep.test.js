// Keep it and Undo it (D-362), with real git repositories: the work goes into the person's own branch and back out,
// and whenever that can't be done cleanly nothing of theirs changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, chmodSync, symlinkSync, utimesSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { keepWork, undoKeep, keepCheck, undoCheck, finishHalfway, stopsForTests } from "../src/keep.js";
import { geminiSession } from "./fakes/gemini-store.mjs";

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
    ["their own unsaved changes in a file the work changes", (p) => writeFileSync(join(p.dir, "cart.js"), "unsaved\n"), /Your own changes to cart\.js/],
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

test("Keep it works right after the work is done: the relay's own agents, finished with it, aren't someone working there", async (t) => {
  const claude = (cwd, text) => ["projects/x/s.jsonl", [{ type: "queue-operation" }, { type: "user", cwd, message: { role: "user", content: text } }]];
  const codex = (cwd, text) => { const d = new Date(), z = (n) => String(n).padStart(2, "0"); return [`sessions/${d.getFullYear()}/${z(d.getMonth() + 1)}/${z(d.getDate())}/rollout-a.jsonl`, [{ type: "session_meta", payload: { id: "a", cwd, base_instructions: { text: "x".repeat(20000) } } }, { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "x".repeat(110000) }] } }, { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions" }] } }, { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } }]]; };
  const own = "### System\n## Project memory\nWhat this project has taught earlier agents", mine = "Add a search box to the shop page please", ago = (ms) => Date.now() - ms;
  for (const [name, tool, text, endedAt, ok] of [
    ["its own Claude Code", claude, own, () => ago(0), true],
    ["its own Codex", codex, own, () => ago(0), true],
    ["what checked its Codex's commands", codex, "The following is the Codex agent history whose request action you are assessing.", () => ago(0), true],
    ["the person's own Claude Code", claude, mine, () => ago(0), false],
    ["the person's own Codex", codex, mine, () => ago(0), false],
    ["its own Claude Code, taken further by the person since", claude, own, () => ago(60000), false],
    ["its own Claude Code, no end written down", claude, own, () => undefined, false]
  ]) await t.test(name, async () => {
    const p = project({ inPlace: true }), h = home(), [file, rows] = tool(p.dir, text);
    const log = join(h, tool === claude ? ".claude" : ".codex", file); mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    p.box.st.endedAt = endedAt();
    const r = await keepWork(p.box.st, p.dir, { save: p.box.save, env: env(h) });
    assert.equal(r.ok, ok, r.why);
    if (!ok) assert.match(r.why, /has been working in this folder/);
  });
});

test("whichever agent is at work there, Keep it waits and names it", async () => {
  const p = project(), h = home();
  geminiSession(h, { id: "aaaaaaaa-1", cwd: p.dir, steps: [{ at: Date.now(), asked: "Show the delivery date" }] });
  const r = await keepWork(p.box.st, p.dir, { save: p.box.save, env: env(h) });
  assert.match(r.why ?? "kept", /^Gemini CLI has been working in this folder in the last two minutes/);
});

test("an agent at work in the folder above makes Keep it wait, and it says which folder", async () => {
  const p = project(), h = home(), above = dirname(p.dir), logs = join(h, ".claude", "projects", "x");
  mkdirSync(logs, { recursive: true }); writeFileSync(join(logs, "s.jsonl"), JSON.stringify({ type: "user", cwd: above }) + "\n");
  const r = await keepWork(p.box.st, p.dir, { save: p.box.save, env: env(h) });
  assert.equal(r.ok, false);
  assert.ok(r.why.includes(`has been working in ${above} in the last two minutes`), r.why);
});

test("an agent at work there by another name of the folder (a link, a short name) makes Keep it wait too", async () => {
  const p = project(), h = home(), other = join(dirname(p.dir), "by another name"), logs = join(h, ".claude", "projects", "x");
  symlinkSync(p.dir, other, process.platform === "win32" ? "junction" : "dir");
  mkdirSync(join(p.dir, "src")); mkdirSync(logs, { recursive: true });
  for (const [cwd, where] of [[other, "this folder"], [join(other, "src"), join(other, "src")]]) {
    writeFileSync(join(logs, "s.jsonl"), JSON.stringify({ type: "user", cwd }) + "\n");
    const r = await keepWork(p.box.st, p.dir, { save: p.box.save, env: env(h) });
    assert.ok((r.why ?? "kept").startsWith(`Claude Code has been working in ${where} in the last two minutes`), r.why ?? "kept");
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
  // Stopped after the step, before the record said so: finished.
  const p = project();
  const before = git(p.dir, "rev-parse", "main"), tip = git(p.dir, "rev-parse", "baton/relay-k1");
  git(p.dir, "merge", "-q", "--ff-only", tip);
  p.box.st = { ...p.box.st, keeping: { at: 1, dir: p.dir, into: "main", branch: "baton/relay-k1", from: "main", tip, before, head: before, commit: tip, how: "fast-forward" } };
  assert.equal(await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() }), "finished");
  assert.equal(p.box.st.kept.after, tip);
  assert.equal(p.box.st.keeping, undefined);

  // Stopped before the step: nothing of it is in git, and nothing in the folder is touched.
  const q = project({ inPlace: true });
  const qtip = git(q.dir, "rev-parse", "baton/relay-k1"), qbefore = git(q.dir, "rev-parse", "main");
  q.box.st = { ...q.box.st, keeping: { at: 1, dir: q.dir, into: "main", branch: "baton/relay-k1", from: "baton/relay-k1", tip: qtip, before: qbefore, head: qtip, commit: qtip, how: "fast-forward" } };
  assert.equal(await finishHalfway(q.box.st, q.dir, { save: q.box.save, env: env() }), "put back");
  assert.equal(git(q.dir, "branch", "--show-current"), "baton/relay-k1");
  assert.equal(git(q.dir, "rev-parse", "main"), qbefore);
  assert.equal(git(q.dir, "status", "--porcelain"), "");

  // Stopped while writing the files of a merge: what the step wrote is put back, and only that.
  const r = project();
  writeFileSync(join(r.dir, "notes.txt"), "mine, later\n"); git(r.dir, "commit", "-q", "-am", "later");
  const rc = await run(keepCheck, r);
  const rtip = rc.tip, rhead = rc.head;
  writeFileSync(join(r.dir, "cart.js"), git(r.dir, "show", `${rtip}:cart.js`) + "\n"); // as the step writes it
  r.box.st = { ...r.box.st, keeping: { at: 1, dir: r.dir, into: "main", branch: "baton/relay-k1", from: "main", tip: rtip, before: rhead, head: rhead, commit: rtip, how: "fast-forward" } };
  assert.equal(await finishHalfway(r.box.st, r.dir, { save: r.box.save, env: env() }), "put back");
  assert.equal(git(r.dir, "rev-parse", "main"), rhead);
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
  writeFileSync(join(linked, "cart.js"), "unsaved\n");
  const u = await undoKeep(box.st, linked, { save: box.save, env: env() });
  assert.equal(u.ok, false, "unsaved work in a file it would take out: nothing changed");
  assert.match(u.why, /cart\.js/);
  assert.equal(readFileSync(join(linked, "cart.js"), "utf8"), "unsaved\n");
});

test("the app's page offers Keep it on finished work and Undo it after, and folds the commands away; only this computer's own page can press them", async () => {
  const { appView } = await import("../src/app-view.js");
  const now = new Date(2026, 11, 30, 9, 0).getTime();
  const row = { ref: "k1", path: "/p", repo: "/p", project: "p", goal: "Add to the cart", status: "done", phase: "finished", branch: "baton/relay-k1", merge: { into: "main", clean: true, conflicts: [] }, merged: false, changed: { files: [], added: 1, removed: 0, more: 0, tip: "a".repeat(40) }, checkedOut: "main", endedAt: now, turns: 1 };
  const view = (r) => appView({ at: now, relays: [], agents: [], finished: [r] }, { now }).finished[0];
  assert.deepEqual(view(row).actions[0], { label: "Keep it", path: "/keep", body: { project: "/p", id: "k1", tip: "a".repeat(40) } });
  assert.ok(!view({ ...row, merged: true, kept: { into: "main", at: 1 } }).actions.some((a) => a.label === "Keep it"));
  const kept = view({ ...row, merged: true, kept: { into: "main", at: new Date(2026, 11, 30, 8, 10).getTime() } });
  assert.deepEqual(kept.actions.map((a) => a.label).slice(0, 2), ["Open the folder", "Undo it"], "once kept: the folder first, Undo the quiet one");
  assert.match(kept.card, /is in main/, "Home says where it is, not that it is ready");
  assert.match(kept.line, /^In main since 8:10/);
  assert.ok(!view({ ...row, halfway: true }).actions.some((a) => /Keep|Undo/.test(a.label)), "nothing to press while it is being done");
  assert.match(view({ ...row, halfway: true }).prState, /close cli-baton and start it again/, "says what to do when it stays");
  assert.match(view({ ...row, stopped: { what: "keep", left: ["cart.js"] } }).prState, /Keep it stopped halfway\. cart\.js changed since, so it was left as it is/);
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
    // A refusal is asked again, and holds until it doesn't: the page keeps it beside the button till then.
    writeFileSync(join(p.dir, "cart.js"), "mine\n");
    const refused = await post("/keep", { authorization: `Bearer ${token}`, origin: s.url });
    assert.equal(refused.status, 409);
    assert.match((await refused.json()).reason, /cart\.js/);
    assert.equal((await (await post("/keep/check", { authorization: `Bearer ${token}`, origin: s.url })).json()).ok, false, "still holds");
    git(p.dir, "checkout", "--", "cart.js");
    assert.equal((await (await post("/keep/check", { authorization: `Bearer ${token}`, origin: s.url })).json()).ok, true, "no longer holds");
    assert.match(readFileSync(new URL("../app/app.js", import.meta.url), "utf8"), /class: "refused", role: "status"/, "shown beside the button");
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
    for (const path of ["/keep", "/undo", "/keep/check"]) {
      const r = await fetch(s.url + path, { method: "POST", headers: { cookie, origin: s.url, "content-type": "application/json" }, body: JSON.stringify({ project: p.dir, id: "k1" }) });
      assert.equal(r.status, 403, path);
    }
    assert.ok(!readFileSync(join(p.dir, "cart.js"), "utf8").includes("add"), "nothing changed");
  } finally { await s.close(); }
});


// ---- What the reviewer found on real repositories (each failed before the change) ----

/** Adds a commit to the relay's branch, as the agent would: `files` is { path: content or null to delete }. */
function onRelay(p, files, msg = "relay: turn 2") {
  const wt = join(p.dir, "..", `wt-${Math.random().toString(36).slice(2, 8)}`);
  git(p.dir, "worktree", "add", "-q", wt, "baton/relay-k1");
  for (const [f, c] of Object.entries(files)) { if (c === null) git(wt, "rm", "-q", f); else { mkdirSync(join(wt, f, ".."), { recursive: true }); writeFileSync(join(wt, f), c); } }
  git(wt, "add", "-A"); git(wt, "commit", "-q", "-m", msg);
  git(p.dir, "worktree", "remove", "--force", wt);
}

test("an untracked file of the person's where the work adds one: refused, named, and theirs is untouched", async () => {
  const p = project();
  onRelay(p, { "notes.md": "the agent's notes\n" });
  writeFileSync(join(p.dir, "notes.md"), "my own notes\n");
  const r = await run(keepWork, p);
  assert.equal(r.ok, false);
  assert.match(r.why, /notes\.md/);
  assert.equal(readFileSync(join(p.dir, "notes.md"), "utf8"), "my own notes\n");
  assert.equal(p.box.st.keeping, undefined);
});

test("an ignored file of the person's where the work adds one: refused, named, and theirs is untouched", async () => {
  const p = project();
  writeFileSync(join(p.dir, ".gitignore"), "local.env\n"); git(p.dir, "add", ".gitignore"); git(p.dir, "commit", "-q", "-m", "ignore");
  onRelay(p, { "local.env": "FROM=agent\n" });
  writeFileSync(join(p.dir, "local.env"), "MINE=1\n");
  const r = await run(keepWork, p);
  assert.equal(r.ok, false);
  assert.match(r.why, /local\.env/);
  assert.equal(readFileSync(join(p.dir, "local.env"), "utf8"), "MINE=1\n");
});

test("unsaved changes in other files come through Keep it and Undo it byte for byte; in the same file, it refuses and names it", async () => {
  const p = project();
  writeFileSync(join(p.dir, "notes.txt"), "staged by me\n"); git(p.dir, "add", "notes.txt");
  writeFileSync(join(p.dir, "notes.txt"), "staged by me, then more\r\n");
  writeFileSync(join(p.dir, "draft.md"), "untracked of mine\n");
  const status = git(p.dir, "status", "--porcelain");
  const k = await run(keepWork, p);
  assert.equal(k.ok, true, k.why);
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "staged by me, then more\r\n");
  assert.equal(git(p.dir, "show", ":notes.txt"), "staged by me", "what was staged is still staged");
  assert.equal(readFileSync(join(p.dir, "draft.md"), "utf8"), "untracked of mine\n");
  const u = await run(undoKeep, p);
  assert.equal(u.ok, true, u.why);
  assert.equal(git(p.dir, "status", "--porcelain"), status, "exactly as it was");
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "staged by me, then more\r\n");

  const q = project();
  writeFileSync(join(q.dir, "cart.js"), "my own edit\n");
  const r = await run(keepWork, q);
  assert.equal(r.ok, false);
  assert.match(r.why, /cart\.js/);
  assert.equal(readFileSync(join(q.dir, "cart.js"), "utf8"), "my own edit\n");
});

test("a stop halfway: the person's edits made since are never put back, and a merge or a branch of theirs is left alone", async () => {
  // keeping saved, nothing done yet; then the person edits two files the work also touches.
  const p = project();
  onRelay(p, { "notes.txt": "the agent's notes\n" });
  const c = await run(keepCheck, p);
  p.box.st = { ...p.box.st, keeping: { at: 1, dir: p.dir, into: "main", branch: "baton/relay-k1", from: "main", tip: c.tip, before: c.before, head: c.before, commit: c.tip, how: c.how } };
  writeFileSync(join(p.dir, "cart.js"), "mine, after the stop\n");
  writeFileSync(join(p.dir, "notes.txt"), "mine too\n");
  await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() });
  assert.equal(readFileSync(join(p.dir, "cart.js"), "utf8"), "mine, after the stop\n");
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "mine too\n");
  assert.equal(p.box.st.keeping, undefined);

  // A merge of their own under way, on a branch they switched to since: called off by nobody, and they stay there.
  const q = project();
  const qc = await run(keepCheck, q);
  q.box.st = { ...q.box.st, keeping: { at: 1, dir: q.dir, into: "main", branch: "baton/relay-k1", from: "main", tip: qc.tip, before: qc.before, head: qc.before, commit: qc.tip, how: qc.how } };
  git(q.dir, "switch", "-q", "-c", "mine"); writeFileSync(join(q.dir, "notes.txt"), "a\n"); git(q.dir, "commit", "-q", "-am", "a");
  git(q.dir, "switch", "-q", "-c", "side", "main"); writeFileSync(join(q.dir, "notes.txt"), "b\n"); git(q.dir, "commit", "-q", "-am", "b");
  git(q.dir, "switch", "-q", "mine");
  try { git(q.dir, "merge", "-q", "side"); } catch { /* a conflict: their merge is under way */ }
  await finishHalfway(q.box.st, q.dir, { save: q.box.save, env: env() });
  assert.equal(git(q.dir, "branch", "--show-current"), "mine");
  assert.ok(existsSync(join(q.dir, ".git", "MERGE_HEAD")), "their merge is still under way");
});

test("Undo it takes out work that has a merge commit in it, with work of the person's after it", async () => {
  const p = project();
  writeFileSync(join(p.dir, "notes.txt"), "main moved\n"); git(p.dir, "commit", "-q", "-am", "main moved");
  // The relay merged main in, then went on.
  const wt = join(p.dir, "..", "wt-m"); git(p.dir, "worktree", "add", "-q", wt, "baton/relay-k1");
  git(wt, "merge", "-q", "--no-edit", "main"); writeFileSync(join(wt, "more.js"), "more\n"); git(wt, "add", "-A"); git(wt, "commit", "-q", "-m", "relay: turn 2");
  git(p.dir, "worktree", "remove", "--force", wt);
  assert.equal((await run(keepWork, p)).ok, true);
  writeFileSync(join(p.dir, "later.txt"), "later\n"); git(p.dir, "add", "-A"); git(p.dir, "commit", "-q", "-m", "mine after");
  const u = await run(undoKeep, p);
  assert.equal(u.ok, true, u.why);
  assert.ok(!existsSync(join(p.dir, "more.js")) && !readFileSync(join(p.dir, "cart.js"), "utf8").includes("add"), "the work is out");
  assert.equal(readFileSync(join(p.dir, "later.txt"), "utf8"), "later\n");
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "main moved\n");
  assert.equal(git(p.dir, "status", "--porcelain"), "");
});

test("two finished tasks for one folder, kept at the same moment: one goes in, the other waits its turn", async () => {
  const p = project();
  const second = { ...p.box.st, id: "k2", branch: "baton/relay-k2" };
  git(p.dir, "branch", "baton/relay-k2", "main");
  const wt = join(p.dir, "..", "wt-2"); git(p.dir, "worktree", "add", "-q", wt, "baton/relay-k2");
  writeFileSync(join(wt, "other.js"), "other\n"); git(wt, "add", "-A"); git(wt, "commit", "-q", "-m", "relay: other"); git(p.dir, "worktree", "remove", "--force", wt);
  const box2 = { st: second, save: (n) => { box2.st = n; } };
  const [a, b] = await Promise.all([run(keepWork, p), keepWork(box2.st, p.dir, { save: box2.save, env: env() })]);
  assert.equal([a, b].filter((r) => r.ok).length, 1, JSON.stringify([a, b]));
  assert.match([a, b].find((r) => !r.ok).why, /already being/);
  assert.equal(git(p.dir, "status", "--porcelain"), "");
});

test("Undo after a hand-over in place says that the person's own unsaved work from before goes out too, and where it still is", async () => {
  const p = project({ inPlace: true });
  assert.equal((await run(keepWork, p)).ok, true);
  const c = await run(undoCheck, p);
  assert.match(c.text, /your own unsaved changes from before the hand-over/);
  assert.match(c.text, /baton\/relay-k1/);
});

test("work that was kept and then corrected offers Keep it again, for the new part", async () => {
  const p = project();
  assert.equal((await run(keepWork, p)).ok, true);
  onRelay(p, { "cart.js": "let items = [];\nexport const add = (x) => items.push(x);\nexport const clear = () => (items.length = 0);\nexport default items;\n" }, "relay: corrected");
  const c = await run(keepCheck, p);
  assert.equal(c.ok, true, c.why);
  assert.equal((await run(keepWork, p)).ok, true);
  assert.match(readFileSync(join(p.dir, "cart.js"), "utf8"), /clear/);
  const { appView } = await import("../src/app-view.js");
  const row = { ref: "k1", path: "/p", repo: "/p", project: "p", goal: "Add to the cart", status: "done", phase: "finished", branch: "baton/relay-k1", merge: { into: "main", clean: true, conflicts: [] }, merged: false, kept: { into: "main", at: 1 }, endedAt: Date.now(), turns: 2 };
  const v = appView({ at: Date.now(), relays: [], agents: [], finished: [row] }, { now: Date.now() }).finished[0];
  assert.equal(v.actions[0].label, "Keep it", "the new part can be kept");
  assert.doesNotMatch(v.card, /is in main/, "and it doesn't say it is all in");
});

test("a name that only changes its case, and a file that becomes a folder, are the work's own: kept, and taken back out", async () => {
  for (const change of [(d) => git(d, "mv", "-f", "notes.txt", "Notes.txt"), (d) => { git(d, "rm", "-q", "notes.txt"); mkdirSync(join(d, "notes.txt")); writeFileSync(join(d, "notes.txt", "one.md"), "one\n"); }]) {
    const p = project();
    git(p.dir, "switch", "-q", "baton/relay-k1"); change(p.dir); git(p.dir, "add", "-A"); git(p.dir, "commit", "-q", "-m", "relay: turn 2"); git(p.dir, "switch", "-q", "main");
    const before = git(p.dir, "rev-parse", "main");
    const k = await run(keepWork, p); assert.equal(k.ok, true, k.why);
    assert.equal(git(p.dir, "status", "--porcelain"), "");
    const u = await run(undoKeep, p); assert.equal(u.ok, true, u.why);
    assert.equal(git(p.dir, "rev-parse", "main"), before);
    assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "mine\n");
    assert.equal(git(p.dir, "status", "--porcelain"), "");
  }
});

test("a stop halfway while the case of a name changes never leaves the file gone", async () => {
  for (const [from, to] of [["notes.txt", "Notes.txt"], ["Read.txt", "read.txt"]]) {
    const p = project();
    if (from !== "notes.txt") { git(p.dir, "mv", "notes.txt", from); git(p.dir, "commit", "-q", "-m", "name"); git(p.dir, "switch", "-q", "baton/relay-k1"); git(p.dir, "merge", "-q", "--no-edit", "main"); } else git(p.dir, "switch", "-q", "baton/relay-k1");
    git(p.dir, "mv", "-f", from, to); git(p.dir, "commit", "-q", "-m", "case"); git(p.dir, "switch", "-q", "main");
    const head = git(p.dir, "rev-parse", "main"), tip = git(p.dir, "rev-parse", "baton/relay-k1");
    p.box.st.keeping = { at: 1, dir: p.dir, into: "main", branch: "baton/relay-k1", from: "main", tip, before: head, head, commit: tip, how: "fast-forward" };
    assert.equal(await run(finishHalfway, p), "put back");
    assert.equal(readFileSync(join(p.dir, from), "utf8"), "mine\n");
    assert.equal(git(p.dir, "status", "--porcelain"), "");
  }
});

test("a folder that becomes a file again is left alone while something of the person's is in it", async () => {
  const p = project();
  git(p.dir, "switch", "-q", "baton/relay-k1"); git(p.dir, "rm", "-q", "notes.txt"); mkdirSync(join(p.dir, "notes.txt")); writeFileSync(join(p.dir, "notes.txt", "one.md"), "one\n");
  writeFileSync(join(p.dir, ".gitignore"), "*.env\n"); git(p.dir, "add", "-A"); git(p.dir, "commit", "-q", "-m", "relay: turn 2"); git(p.dir, "switch", "-q", "main");
  assert.equal((await run(keepWork, p)).ok, true);
  writeFileSync(join(p.dir, "notes.txt", "my.env"), "KEY\n");
  const u = await run(undoKeep, p);
  assert.equal(u.ok, false); assert.match(u.why, /notes\.txt/);
  assert.equal(readFileSync(join(p.dir, "notes.txt", "my.env"), "utf8"), "KEY\n");
});

// ---- Found by trying to make it lose something (test/keep-fuzz.test.js, D-367) ----

/** Runs `fn` with a stop just before the first git step whose name is `at`; `wrote` is what the stop left written. */
async function stopped(at, fn, wrote = () => {}) {
  let done = false;
  stopsForTests(async ({ cwd, args }) => { if (!done && args[0] === at) { done = true; wrote(cwd, args); throw new Error("the computer stopped"); } });
  try { await fn(); } catch (e) { if (!/computer stopped/.test(e.message)) throw e; } finally { stopsForTests(null); }
  assert.ok(done, `it stopped at ${at}`);
}

test("a stop while the work turns a file into a folder: the next start puts the file back, and nothing is called the person's", async () => {
  const p = project();
  onRelay(p, { "notes.txt": null, "notes.txt/inner.txt": "inside\n" });
  await stopped("merge", () => run(keepWork, p), (cwd) => { rmSync(join(cwd, "notes.txt")); mkdirSync(join(cwd, "notes.txt")); writeFileSync(join(cwd, "notes.txt", "inner.txt"), "inside\n"); });
  assert.equal(await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() }), "put back");
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "mine\n");
  assert.equal(p.box.st.stopped, undefined);
  assert.equal(git(p.dir, "status", "--porcelain"), "");
});

test("a stop after Undo wrote the files but before it moved the branch: the next start leaves git with nothing to show", async () => {
  const p = project();
  onRelay(p, { "notes.txt": null, "notes.txt/inner.txt": "inside\n" });
  assert.equal((await run(keepWork, p)).ok, true);
  await stopped("update-ref", () => run(undoKeep, p));
  assert.equal(await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() }), "put back");
  assert.equal(git(p.dir, "status", "--porcelain"), "", "no file staged as taken out, and none left over");
  assert.ok(existsSync(join(p.dir, "notes.txt", "inner.txt")));
});

test("a file put back where git changes line endings isn't shown as changed afterwards", async () => {
  const p = project();
  writeFileSync(join(p.dir, ".gitattributes"), "*.txt text eol=crlf\n"); git(p.dir, "add", "-A"); git(p.dir, "commit", "-q", "-m", "crlf");
  git(p.dir, "rm", "-q", "--cached", "notes.txt"); git(p.dir, "add", "notes.txt"); git(p.dir, "checkout", "--", "notes.txt");
  onRelay(p, { "notes.txt": "the agent's\n" });
  await stopped("merge", () => run(keepWork, p), (cwd) => { writeFileSync(join(cwd, "notes.txt"), "the agent's\r\n"); }); // as the step writes it
  assert.equal(await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() }), "put back");
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "mine\r\n");
  assert.equal(git(p.dir, "status", "--porcelain"), "");
});

test("a stop before Undo of a file that became a folder: the folder is as it was, and isn't called the person's", async () => {
  const p = project();
  onRelay(p, { "notes.txt": null, "notes.txt/inner.txt": "inside\n" });
  assert.equal((await run(keepWork, p)).ok, true);
  await stopped("read-tree", () => run(undoKeep, p));
  assert.equal(await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() }), "put back");
  assert.equal(p.box.st.stopped, undefined, "nothing named as the person's");
  assert.equal(git(p.dir, "status", "--porcelain"), "");
});

test("after a stop, a file the person wrote where a folder of the work would go back is never replaced", async () => {
  const p = project();
  onRelay(p, { "notes.txt": null, "notes.txt/inner.txt": "inside\n" });
  assert.equal((await run(keepWork, p)).ok, true);
  await stopped("update-ref", () => run(undoKeep, p)); // the files are back as before (notes.txt a file), the branch not yet
  writeFileSync(join(p.dir, "notes.txt"), "mine, written after the stop\n");
  assert.equal(await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() }), "put back");
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "mine, written after the stop\n");
  assert.ok(p.box.st.stopped.left.includes("notes.txt"), "and it is named as theirs");
});

test("with a sparse checkout, a stop while a folder becomes a file again leaves git with nothing to show", async () => {
  const p = project();
  mkdirSync(join(p.dir, "docs")); writeFileSync(join(p.dir, "docs", "guide.md"), "guide\n"); git(p.dir, "add", "-A"); git(p.dir, "commit", "-q", "-m", "docs");
  git(p.dir, "branch", "-f", "baton/relay-k1", "main");
  onRelay(p, { "docs/guide.md": null, docs: "docs as one file\n" });
  git(p.dir, "sparse-checkout", "set", "--no-cone", "/*", "!/docs/");
  assert.equal((await run(keepWork, p)).ok, true);
  await stopped("update-ref", () => run(undoKeep, p));
  await finishHalfway(p.box.st, p.dir, { save: p.box.save, env: env() });
  assert.equal(git(p.dir, "status", "--porcelain"), "");
});

test("a stop while a file changes both the case of its name and its content: put back, not taken for the person's", async () => {
  const p = project();
  git(p.dir, "switch", "-q", "baton/relay-k1"); git(p.dir, "mv", "-f", "notes.txt", "Notes.txt"); writeFileSync(join(p.dir, "Notes.txt"), "the work's\n"); git(p.dir, "commit", "-q", "-am", "relay: turn 2"); git(p.dir, "switch", "-q", "main");
  const head = git(p.dir, "rev-parse", "main"), tip = git(p.dir, "rev-parse", "baton/relay-k1");
  p.box.st.keeping = { at: 1, dir: p.dir, into: "main", branch: "baton/relay-k1", from: "main", tip, before: head, head, commit: tip, how: "fast-forward" };
  writeFileSync(join(p.dir, "Notes.txt"), "the work's\n"); // as far as the step got
  assert.equal(await run(finishHalfway, p), "put back");
  assert.equal(p.box.st.stopped, undefined, JSON.stringify(p.box.st.stopped));
  assert.equal(readFileSync(join(p.dir, "notes.txt"), "utf8"), "mine\n");
  assert.equal(git(p.dir, "status", "--porcelain"), "");
});

test("an Undo it finished at the next start leaves no old note about files behind", async () => {
  const p = project();
  assert.equal((await run(keepWork, p)).ok, true);
  const k = p.box.st.kept;
  assert.equal((await run(undoKeep, p)).ok, true);
  Object.assign(p.box.st, { kept: k, undone: undefined, undoing: { at: 1, how: "move back", head: k.after, commit: k.before, onInto: true }, stopped: { at: 1, what: "keep", left: ["cart.js"] } });
  assert.equal(await run(finishHalfway, p), "finished");
  assert.equal(p.box.st.stopped, undefined);
});

test("a stop before a folder became a file again, under a name in the other case: the folder is not the person's", async () => {
  const p = project();
  git(p.dir, "switch", "-q", "baton/relay-k1"); git(p.dir, "rm", "-q", "notes.txt"); mkdirSync(join(p.dir, "Notes.txt")); writeFileSync(join(p.dir, "Notes.txt", "one.md"), "one\n"); git(p.dir, "add", "-A"); git(p.dir, "commit", "-q", "-m", "relay: turn 2"); git(p.dir, "switch", "-q", "main");
  assert.equal((await run(keepWork, p)).ok, true);
  const k = p.box.st.kept;
  p.box.st.undoing = { at: 1, how: "move back", head: k.after, commit: k.before, onInto: true };
  assert.equal(await run(finishHalfway, p), "put back");
  assert.equal(p.box.st.stopped, undefined, JSON.stringify(p.box.st.stopped));
  assert.equal(readFileSync(join(p.dir, "Notes.txt", "one.md"), "utf8"), "one\n");
  assert.equal(git(p.dir, "status", "--porcelain"), "");
});

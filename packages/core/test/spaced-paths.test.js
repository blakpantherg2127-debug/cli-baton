// D-207: a whole relay in folders with spaces (the project, its home, cli-baton's state and so the
// worktree), and on Windows the same project reached by its 8.3 short name: setup command, baseline,
// worktree, a turn that edits the project, checkpoint, verify, the done line, the dashboard's row and
// `report`. Everything runs through the real CLI; the agent is the fake Claude Code, whose turns add a
// line to a file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FAKE_CLI_PATH } from "../src/testing/index.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));

function setup() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "spaced paths ")));
  const proj = join(root, "my projects", "a repo with spaces");
  const home = join(root, "home dir");
  mkdirSync(proj, { recursive: true });
  mkdirSync(home);
  const git = (...a) => execFileSync("git", a, { cwd: proj, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "spaced", private: true }));
  writeFileSync(join(proj, ".gitignore"), "setup ran.txt\n");
  writeFileSync(join(proj, "steps.txt"), "");
  writeFileSync(join(proj, "set up.js"), "const fs = require('fs');\nfs.writeFileSync('setup ran.txt', 'yes');\nfs.appendFileSync(process.env.SPACED_SETUP_LOG, process.cwd() + '\\n');\n");
  writeFileSync(join(proj, "check it.js"), [
    "const fs = require('fs');",
    "const ok = fs.existsSync('setup ran.txt') && fs.readFileSync('steps.txt', 'utf8').includes('fake step');",
    "console.log(ok ? 'ok 1 - a step was added\\n# pass 1\\n# fail 0' : 'not ok 1 - a step was added\\n# pass 0\\n# fail 1');",
    "process.exit(ok ? 0 : 1);"
  ].join("\n") + "\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  const scenario = join(root, "scenario.json");
  writeFileSync(scenario, JSON.stringify({ claude: { default: { mode: "ok", append: "steps.txt" } } }));
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "xdg state"), LOCALAPPDATA: join(home, "local app data"),
    CLI_BATON_STATE_DIR: join(root, "state dir"), CLI_BATON_NO_TIP: "1", SPACED_SETUP_LOG: join(root, "setup log.txt"),
    CLAUDE_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "claude", FAKE_CLI_SCENARIO: scenario, FAKE_CLI_STATE: join(root, "fake state")
  };
  return { root, proj, env, git, setupLog: env.SPACED_SETUP_LOG };
}

const baton = (cwd, env, ...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8", timeout: 180000 }); return { status: r.status, out: `${r.stdout}${r.stderr}` }; };

/** The whole relay from `cwd` (the project, spelled one way or another), then the dashboard and report. */
function wholeRelay({ proj, env, git, setupLog }, cwd) {
  const r = baton(cwd, env, "relay", "Add a step to steps.txt", "--verify", 'node "check it.js"', "--setup", 'node "set up.js"', "--on", "claude", "--max-turns", "3", "--brief", "off", "--no-verify-requirements");
  assert.equal(r.status, 0, r.out);
  const id = r.out.match(/baton\/relay-([\w-]+)/)?.[1];
  assert.ok(id, r.out);
  // The worktree lives under the state folder, whose path has spaces.
  const wt = r.out.match(/started in its own worktree on branch \S+, from main: (.+)/)?.[1];
  assert.ok(wt && wt.includes(join("state dir", "worktrees", "a repo with spaces-")), r.out);
  assert.match(r.out, /setting up the worktree: node "set up\.js"/);
  assert.match(r.out, /baseline before any change: `node "check it\.js"` 1 failed, 0 passed/);
  assert.match(r.out, /turn 1 on claude/);
  assert.match(r.out, /✓ node "check it\.js": 0 failed, 1 passed · checkpoint [0-9a-f]+/);
  assert.match(r.out, /✓ Done in 1 turn\(s\)[^\n]*`node "check it\.js"` passes on commit [0-9a-f]+\. Review and merge branch baton\/relay-[\w-]+\. It merges cleanly into main\./, "the done line");
  // Setup ran inside that worktree.
  assert.deepEqual(readFileSync(setupLog, "utf8").trim().split("\n").map((p) => resolve(p).toLowerCase() === resolve(wt).toLowerCase()), [true]);

  // The checkpoint commit on the relay's branch holds the agent's edit; your checkout is untouched.
  assert.match(git("show", `baton/relay-${id}:steps.txt`), /fake step/);
  assert.equal(readFileSync(join(proj, "steps.txt"), "utf8"), "");
  assert.equal(git("status", "--porcelain"), "", "nothing left in your checkout");

  // The dashboard's row, and report.
  const d = JSON.parse(baton(cwd, env, "dashboard", "--json").out);
  const row = [...d.relays, ...d.finished].find((x) => x.id === id);
  assert.ok(row, JSON.stringify(d.finished.map((x) => x.id)));
  assert.equal(row.status, "done");
  const rep = baton(cwd, env, "report");
  assert.equal(rep.status, 0, rep.out);
  assert.match(rep.out, /1 relay\(s\) started/);
  assert.match(rep.out, /Add a step to steps\.txt/);
  return id;
}

test("a whole relay in folders with spaces", () => {
  const s = setup();
  wholeRelay(s, s.proj);
});

test("the same project reached through a link with another name", () => {
  const s = setup();
  const link = join(s.root, "link to the repo");
  symlinkSync(s.proj, link, process.platform === "win32" ? "junction" : "dir");
  wholeRelay(s, link);
});

test("on Windows, the same project reached by its 8.3 short name", (t) => {
  if (process.platform !== "win32") return t.skip("Windows only");
  const s = setup();
  let short = "";
  // Verbatim: Node's own quoting would wrap the quotes cmd needs in backslashes.
  try { short = execFileSync("cmd", ["/d", "/s", "/c", `"for %I in ("${s.proj}") do @echo %~sI"`], { encoding: "utf8", windowsVerbatimArguments: true }).trim(); } catch { /* no cmd */ }
  if (!short || short.toLowerCase() === s.proj.toLowerCase()) return t.skip("this drive has no 8.3 short names");
  wholeRelay(s, short);
});

test("the dashboard and report list one project once, whichever way its folder is spelled", async () => {
  const { projectFolders } = await import("../src/dashboard.js");
  const { registerRelay } = await import("../src/supervise.js");
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "spaced paths ")));
  const real = join(root, "a project");
  mkdirSync(join(real, ".clibaton"), { recursive: true });
  const link = join(root, "link to it");
  symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
  const registry = join(root, "state dir");
  registerRelay(registry, real, { id: "r1" });
  assert.deepEqual(projectFolders({ registryDir: registry, cwd: link }), [link], "the current folder's spelling, once");
  assert.deepEqual(projectFolders({ registryDir: registry, cwd: real }), [real]);
});

test("report counts a relay once when the folder's name (a short name) differs from its repository's", async () => {
  const { overnightReport } = await import("../src/overnight.js");
  const { writeRelay } = await import("../src/relay.js");
  const { appendEvent, makeEvent } = await import("../src/events.js");
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "spaced paths ")));
  const repo = join(root, "a repo with spaces");
  const stateDir = join(repo, ".clibaton");
  const now = Date.now();
  writeRelay({ stateDir }, { version: 1, id: "r1", repo, goal: "Add a step", branch: "baton/relay-r1", into: "main", status: "done", startedAt: now - 60000, endedAt: now - 1000, turns: [], verification: { ok: true } });
  const events = join(root, "state dir");
  appendEvent(events, makeEvent("relay-started", { relay: "r1", project: "a repo with spaces", goal: "Add a step" }, now - 60000));
  appendEvent(events, makeEvent("done", { relay: "r1", project: "a repo with spaces", verified: true, turns: 1 }, now - 1000));
  // As `report` run from C:\...\AREPOW~1 names it: by the folder as the user reached it.
  const r = await overnightReport({ projects: [{ name: "AREPOW~1", path: repo, stateDir }], eventsDir: events, since: now - 3600000, now, merged: async () => false });
  assert.equal(r.relays.started, 1);
  assert.deepEqual(r.needing.map((n) => n.project), ["a repo with spaces"]);
});

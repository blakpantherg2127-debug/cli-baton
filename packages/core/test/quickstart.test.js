// docs/QUICKSTART.md is followed as written: every `cli-baton …` command and option on the page is in
// the CLI's help, and the commands run in a temp git repo with the fake Claude Code CLI (no real agent,
// no model). A renamed flag is caught. README links the page first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { docCommands, docProblems } from "./helpers/doc-commands.js";
import { FAKE_CLI_PATH } from "../src/testing/index.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const PAGE = readFileSync(join(ROOT, "docs", "QUICKSTART.md"), "utf8");
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

const home = tmp("quickstart-home-");
const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "s"), LOCALAPPDATA: join(home, "l"), CLI_BATON_STATE_DIR: join(home, "state") };
const helpOf = (...a) => { const r = spawnSync(process.execPath, [CLI, "help", ...a], { cwd: home, encoding: "utf8", env }); return `${r.stdout}\n${r.stderr}`; };

test("the page has five to seven steps, each saying what you should see, and README links it first", () => {
  const steps = [...PAGE.matchAll(/^## \d+\. /gm)];
  assert.ok(steps.length >= 5 && steps.length <= 7, `${steps.length} steps`);
  assert.equal((PAGE.match(/\*\*You should see\*\*/g) ?? []).length, steps.length, "one 'You should see' per step");
  for (const s of ["scripts/install.sh", "scripts/install.ps1"]) {
    assert.ok(PAGE.includes(s), `the page installs with ${s}`);
    assert.ok(existsSync(join(ROOT, s)), `${s} exists`);
  }
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  const firstDocLink = readme.match(/\]\((docs\/[A-Z]+\.md)\)/)?.[1];
  assert.equal(firstDocLink, "docs/QUICKSTART.md", "the first doc README links to is the quickstart");
});

test("every command and option on the page is in the CLI's help", () => {
  const all = helpOf("all");
  const cmds = docCommands(PAGE);
  for (const c of ["doctor", "continue --show", "continue", "dashboard", "dashboard --once", "report --since 12h"]) assert.ok(cmds.includes(c), `the page shows cli-baton ${c}`);
  assert.ok(cmds.some((c) => c.startsWith("relay ")), "the page shows a relay");
  assert.deepEqual(docProblems(PAGE, all, (sub) => helpOf(sub)), []);
});

test("a renamed flag or command on the page is caught", () => {
  const all = helpOf("all");
  const broken = PAGE.replace("report --since 12h", "report --sinse 12h").replace("cli-baton doctor", "cli-baton doktor");
  const problems = docProblems(broken, all, (sub) => helpOf(sub));
  assert.ok(problems.includes('no command "doktor" in help all (cli-baton doktor)'), problems.join("\n"));
  assert.ok(problems.includes('no option --sinse for "report" in its help (cli-baton report --sinse 12h)'), problems.join("\n"));
  assert.equal(problems.length, 2);
});

/** Runs `cli-baton <args>` in `cwd`, with a time limit; resolves early when `until` matches the output. */
function run(cwd, runEnv, args, { until, ms = 120000 } = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: runEnv });
    let out = "";
    let ended = false;
    const end = (status) => { if (ended) return; ended = true; clearTimeout(timer); child.kill(); done({ status, out }); };
    const on = (d) => { out += d; if (until && until.test(out)) end("matched"); };
    child.stdout.on("data", on);
    child.stderr.on("data", on);
    const timer = setTimeout(() => end("timeout"), ms);
    child.on("close", (code) => end(code));
  });
}

test("the page's commands run with the fake Claude Code: in a folder without git where the page says so, else in a small git repo", async () => {
  const proj = tmp("quickstart-proj-");
  const git = (...a) => spawnSync("git", a, { cwd: proj, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node t.js" } }));
  writeFileSync(join(proj, "t.js"), "console.log('not ok 1 - json flag'); console.log('# pass 0\\n# fail 1'); process.exit(1);\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init");
  // A Claude Code session in this project that stopped partway, for `continue --show`.
  const real = git("rev-parse", "--show-toplevel").stdout.trim();
  const logDir = join(home, ".claude", "projects", real.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(logDir, { recursive: true });
  const t0 = Date.now() - 60000;
  writeFileSync(join(logDir, "22222222-aaaa-bbbb-cccc-000000000000.jsonl"), [
    { type: "user", sessionId: "s1", cwd: real, timestamp: new Date(t0).toISOString(), message: { role: "user", content: "Add a --json flag to the report command." } },
    { type: "assistant", sessionId: "s1", cwd: real, timestamp: new Date(t0 + 5000).toISOString(), message: { role: "assistant", model: "claude-sonnet", content: [{ type: "text", text: "Added the flag; the tests are still to write." }] } }
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  const runEnv = { ...env, CLAUDE_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: tmp("quickstart-fake-") };
  // The page's first relay, `changes` and `undo` are in an ordinary folder, one without git (D-290).
  const plain = tmp("quickstart-plain-");
  writeFileSync(join(plain, "index.html"), "<h1>Our shop</h1>\n");
  const inPlain = (args) => ["changes", "undo"].includes(args[0]) || /opening hours/.test(args[1] ?? "");
  const ran = [], relays = docCommands(PAGE).filter((c) => c.startsWith("relay ")).length;
  for (const c of docCommands(PAGE)) {
    const args = c.match(/"[^"]*"|\S+/g).map((a) => a.replace(/^"|"$/g, ""));
    let r;
    if (args[0] === "continue" && !args.includes("--show")) continue; // opens an agent in the terminal: --show is the same handoff
    else if (args[0] === "dashboard" && !args.includes("--once")) r = await run(proj, runEnv, [...args, "--port", "0"], { until: /http:\/\/127\.0\.0\.1:\d+\/#token=/ });
    else if (args[0] === "relay") r = await run(inPlain(args) ? plain : proj, runEnv, [...args, "--max-turns", "1", "--setup", "none"]);
    else r = await run(inPlain(args) ? plain : proj, runEnv, args, { ms: 60000 });
    ran.push(c);
    const ok = {
      setup: () => r.status === 0 && /✓ claude/.test(r.out) && /Ready\. Next:/.test(r.out),
      doctor: () => r.status === 0 && /✓ claude/.test(r.out) && /permissions: auto/.test(r.out) && /State:/.test(r.out),
      continue: () => r.status === 0 && /## Session handoff/.test(r.out) && /tests are still to write/.test(r.out),
      changes: () => r.status === 0 && /quickstart-plain-/.test(r.out),
      undo: () => r.status === 0 && /quickstart-plain-/.test(r.out),
      relay: () => inPlain(args) ? r.status === 1 && /The folder is saved as it was/.test(r.out) && /turn 1 on claude/.test(r.out) : r.status === 1 && /started in its own worktree on branch baton\/relay-/.test(r.out) && /turn 1 on claude/.test(r.out) && /It merges cleanly into/.test(r.out),
      dashboard: () => args.includes("--once") ? r.status === 0 && r.out.includes(`${relays} finished`) : r.status === "matched",
      report: () => r.status === 0 && r.out.includes(`${relays} relay(s) started`) && !/waiting for a usage reset/.test(r.out)
    }[args[0]];
    assert.ok(ok, `no check for cli-baton ${c}`);
    assert.ok(ok(), `cli-baton ${c} (exit ${r.status}):\n${r.out.slice(-1500)}`);
  }
  assert.ok(ran.length >= 6, `ran ${ran.join(" | ")}`);
});

test("README's first screen: the pitch, the quickstart link and an honest status, in its first 40 lines", () => {
  const first = readFileSync(join(ROOT, "README.md"), "utf8").split("\n").slice(0, 40).join("\n");
  assert.match(first, /\[docs\/QUICKSTART\.md\]\(docs\/QUICKSTART\.md\)/, "links the quickstart");
  assert.match(first, /\*\*Status:\*\* beta, and not on npm yet\./, "says what state it's in");
  assert.match(first, /stand-in agents/, "and what was tested with fakes");
  assert.equal((first.match(/^- \*\*/gm) ?? []).length, 3, "three bullets");
});

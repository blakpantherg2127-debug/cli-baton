// D-295: a relay needs a git project, and says so plainly; D-296: it needs no tests. For real: the command itself,
// with stand-in agents in processes of their own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { verificationPrompt } from "../src/requirements.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const put = (root, files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); } };
const all = (root, dir = "", out = {}) => { for (const e of readdirSync(join(root, dir), { withFileTypes: true })) { const p = dir ? `${dir}/${e.name}` : e.name; if (e.isDirectory()) all(root, p, out); else out[p] = readFileSync(join(root, p), "latin1"); } return out; };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (f, ms = 40000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return f(); };
const CHECK = "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nconsole.log('# pass ' + Math.min(n, 2) + '\\n# fail ' + Math.max(0, 2 - n)); if (n < 2) process.exit(1);\n";

/** A computer of its own: a home, a Codex that does `script`'s turns, and a Claude Code session stopped at its limit in `cwd`. */
function machine(script = "") {
  // The name a program started in it sees: agents record that one.
  const h = realpathSync.native(mkdtempSync(join(tmpdir(), "plain-cli-"))), none = join(h, "no-such-agent"), pids = join(h, "agents.txt"), shared = join(h, "shared");
  put(h, { ".codex/auth.json": JSON.stringify({ tokens: { access_token: "not-real" } }), "codex.mjs": `import { appendFileSync, writeFileSync, existsSync, rmSync, readFileSync } from "node:fs";
const a = process.argv.slice(2), log = ${JSON.stringify(pids)};
if (a[0] !== "exec" || a.includes("--help")) { console.log(a.includes("--version") ? "codex-cli 0.150.0" : "Usage: codex exec [--json] [-m model] [--sandbox mode] [--skip-git-repo-check] [-o file] resume login"); process.exit(0); }
const turn = existsSync(log) ? readFileSync(log, "utf8").trim().split("\\n").length + 1 : 1;
appendFileSync("steps.txt", "step\\n"); appendFileSync(${JSON.stringify(join(h, "prompts.txt"))}, a.join(" ") + readFileSync(0, "utf8") + "\\n");
${script}
appendFileSync(log, process.pid + " " + process.cwd() + "\\n");
if (globalThis.hang) setInterval(() => {}, 1000);
else for (const e of [{ type: "thread.started", thread_id: "t1" }, { type: "item.completed", item: { type: "agent_message", text: "Did a step." } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }]) console.log(JSON.stringify(e));
` });
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_API_KEY$|^OPENAI_|^ANTHROPIC_/.test(k))), HOME: h, USERPROFILE: h, APPDATA: join(h, "a"), LOCALAPPDATA: join(h, "l"), XDG_CONFIG_HOME: join(h, "c"), XDG_STATE_HOME: join(h, "s"), CLI_BATON_STATE_DIR: shared, CODEX_HOME: join(h, ".codex"), CLAUDE_CONFIG_DIR: join(h, ".claude"),
    CLAUDE_BIN: none, GEMINI_CLI_BIN: none, AGY_BIN: none, OPENCODE_BIN: none, PI_BIN: none, CODEX_BIN: join(h, "codex.mjs"), CLI_BATON_NO_TIP: "1", CLIBATON_NO_SERVICE_START: "1" };
  const start = (cwd, ...a) => { const c = spawn(process.execPath, [CLI, ...a], { cwd, env, stdio: ["ignore", "pipe", "pipe"] }); c.out = ""; for (const s of [c.stdout, c.stderr]) s.on("data", (d) => { c.out += d; }); c.ended = new Promise((r) => c.on("close", r)); return c; };
  const cli = async (cwd, ...a) => { const c = start(cwd, ...a), code = await c.ended; return { code, out: c.out }; };
  /** A Claude Code session in `cwd` that edited `edits` and then hit its limit; returns its log. */
  const session = (cwd, edits) => {
    const file = join(h, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), "s1.jsonl"), at = new Date().toISOString();
    put(h, { [file.slice(h.length + 1).replace(/\\/g, "/")]: [{ type: "user", timestamp: at, sessionId: "s1", cwd, message: { role: "user", content: "write two steps in steps.txt" } },
      ...edits.flatMap((f, i) => [{ type: "assistant", timestamp: at, sessionId: "s1", message: { role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name: "Write", input: { file_path: f, content: "x" } }] } }, { type: "user", timestamp: at, sessionId: "s1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content: "ok" }] } }])].map((r) => `${JSON.stringify(r)}\n`).join("") });
    return file;
  };
  const agents = () => (existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n").map((l) => ({ pid: Number(l.split(" ")[0]), cwd: l.slice(l.indexOf(" ") + 1) })) : []);
  return { h, env, cli, start, session, agents, shared, stop: () => { for (const a of agents()) if (alive(a.pid)) process.kill(a.pid); } };
}
const OPTS = ["--verify", "node check.js", "--no-verify-requirements", "--no-brief", "--no-learn"];
const project = (m, name = "recipes", files = {}) => { const root = join(m.h, name); put(root, { "check.js": CHECK, "steps.txt": "", "index.html": "<h1>\r\n", ...files }); return root; };

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" });
const makeGit = (d) => { git(d, "init", "-q", "-b", "main"); git(d, "config", "user.name", "T"); git(d, "config", "user.email", "t@example.invalid"); git(d, "add", "-A"); git(d, "commit", "-qm", "start"); };

test("a folder without git: every way to start a relay says what to do, and touches nothing", { timeout: 110000 }, async () => {
  const m = machine(), root = project(m), was = all(root);
  m.session(root, [join(root, "steps.txt")]);
  for (const a of [["relay", "write two steps"], ["relay", "--pickup"], ["relay", "--pickup", "--verify", "auto"]]) {
    const r = await m.cli(root, ...a);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /recipes isn't a git project, and a relay needs one/);
    assert.match(r.out, /run `git init`, then `git add -A`, then `git commit -m start`/);
    assert.match(r.out, /\.gitignore/);
  }
  assert.match((await m.cli(root, "relay", "write two steps", "--plan")).out, /isn't a git project/);
  assert.match((await m.cli(m.h, "relay", "write two steps")).out, /can't be made one: it is your home folder/);
  assert.deepEqual(all(root), was);
  assert.equal(m.agents().length, 0);
});

test("what an older cli-baton kept of a relay without git breaks nothing", { timeout: 110000 }, async () => {
  const m = machine(), root = project(m), old = join(m.shared, "folders", "recipes-0123456789ab");
  put(old, { "folder.json": JSON.stringify({ root, state: join(old, "state"), running: true, job: { at: Date.now() } }), "state/relay.json": JSON.stringify({ version: 1, plain: root, status: "running", pid: 1, startedAt: Date.now(), branch: "main", turns: [] }) });
  put(m.shared, { "relays.json": JSON.stringify({ relays: { [root]: { cwd: root, at: Date.now() }, [`${root}#x`]: { cwd: root, id: "x", at: Date.now() } } }) });
  for (const a of [["status"], ["dashboard", "--text"], ["relay", "--resume-all"], ["back"], ["undo"], ["changes"]]) { const r = await m.cli(root, ...a); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /at .*\.js:\d+/, r.out); }
  // After an upgrade, `back`, `undo` and `changes` there don't say no relay ever worked here (D-316).
  for (const a of ["back", "undo", "changes"]) {
    const r = await m.cli(root, a);
    assert.doesNotMatch(r.out, /No relay has worked in this folder/, `${a}: ${r.out}`);
    assert.match(r.out, /An older cli-baton worked in this folder without git/, `${a}: ${r.out}`);
    assert.ok(r.out.includes(old), `${a} says where its copies are: ${r.out}`);
    assert.match(r.out, /run `git init`, then `git add -A`, then `git commit -m start`/, a);
  }
  assert.equal(existsSync(join(old, "folder.json")), true, "its saved copies stay");
});

test("a git project without tests starts by itself, and the agent hears of no stand-in test command (D-296)", { timeout: 110000 }, async () => {
  const m = machine(), root = join(m.h, "bakery"); put(root, { "index.html": "<h1>Bread</h1>\n" }); makeGit(root);
  const r = await m.cli(root, "relay", "write a step", "--no-verify-requirements");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /no test command found, so the work is checked against what you asked/);
  assert.doesNotMatch(r.out, /exit 0/);
  const again = await m.cli(root, "relay", "write another step", "--no-verify-requirements"); // now with what the first one taught
  assert.equal(again.code, 0, again.out);
  const said = readFileSync(join(m.h, "prompts.txt"), "utf8");
  assert.match(said, /This project has no tests\. Don't add any unless the goal asks/);
  assert.doesNotMatch(said, /exit 0|Write tests that fail/);
  assert.match(verificationPrompt({ items: [], verify: null, stat: "", diff: "" }), /## Tests\nThis project has none\./, "nor does the agent that checks");
  const back = await m.cli(root, "back");
  assert.doesNotMatch(back.out, /passing/);
  // `undo`, typed from habit: where the work is.
  const undo = await m.cli(root, "undo");
  assert.match(undo.out, /on a branch of its own, baton\/relay-\S+, so your files are as you left them/);
  assert.match(undo.out, /git diff main\.\.\.baton\/relay-/);
});

test("for real: a session opened above the project is finished in the project it worked on", { timeout: 110000 }, async () => {
  const m = machine(), above = join(m.h, "code");
  const app = project(m, "code/app"), other = project(m, "code/other");
  for (const d of [app, other]) makeGit(d);
  m.session(above, [join(app, "steps.txt")]);
  const r = await m.cli(above, "relay", "--pickup", ...OPTS);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /that session's work is in .*app/);
  assert.match(git(app, "branch", "--show-current"), /^baton\/relay-/, "a git project gets a branch as always");
  // Two projects: refused, with both named, and nothing touched.
  m.session(above, [join(app, "steps.txt"), join(other, "steps.txt")]);
  const two = await m.cli(above, "relay", "--pickup", ...OPTS);
  assert.equal(two.code, 1);
  assert.match(two.out, /worked on 2 git projects in .* \(app, other\)/);
  assert.equal(git(other, "status", "--porcelain"), "");
});

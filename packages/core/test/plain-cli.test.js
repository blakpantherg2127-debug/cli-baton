// D-260, for real: the command itself in folders without git, with stand-in agents in processes of their own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, appendFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";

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
appendFileSync("steps.txt", "step\\n");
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

test("for real: a stopped session is finished in a folder without git, then changes, undo, and undo again", { timeout: 110000 }, async () => {
  const m = machine('writeFileSync("added.txt", "new\\n"); rmSync("index.html", { force: true });'), root = project(m), was = all(root);
  m.session(root, [join(root, "steps.txt")]);
  const r = await m.cli(root, "relay", "--pickup", ...OPTS);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Relay started in recipes/);
  assert.match(r.out, /3 files changed in recipes/);
  assert.doesNotMatch(r.out, /\bbranch\b|git switch|\bmerge/i);
  const done = all(root);
  assert.deepEqual(Object.keys(done).sort(), ["added.txt", "check.js", "steps.txt"], "no .git, no .clibaton");
  const c = await m.cli(root, "changes");
  assert.match(c.out, /added +added\.txt\n +deleted +index\.html\n +changed +steps\.txt/, c.out);
  assert.match((await m.cli(root, "changes", "--diff")).out, /\+step/);
  const asked = await m.cli(root, "undo");
  assert.equal(asked.code, 1);
  assert.match(asked.out, /Nothing was changed: add --yes/);
  assert.deepEqual(all(root), done);
  const u = await m.cli(root, "undo", "--yes");
  assert.equal(u.code, 0, u.out);
  assert.match(u.out, /recipes is back as it was before the relay \(3 files\)/);
  assert.deepEqual(all(root), was);
  assert.match((await m.cli(root, "relay", "--resume")).out, /you undid this relay's work/);
  assert.match((await m.cli(root, "undo", "--yes")).out, /The relay's work in recipes is back/);
  assert.deepEqual(all(root), done);
});

test("for real: killed in the middle, resumed in a new process, and undo still goes back to the moment of the limit", { timeout: 110000 }, async () => {
  const m = machine('if (turn === 1) { writeFileSync("half.txt", "half\\n"); globalThis.hang = true; }'), root = project(m), was = all(root);
  const c = m.start(root, "relay", "write two steps", ...OPTS);
  try {
    assert.ok(await until(() => m.agents().length === 1), c.out);
    const u = await m.cli(root, "undo", "--yes");
    assert.match(u.out, /a relay is still working in recipes/);
    c.kill("SIGKILL"); await c.ended;
    m.stop();
    const r = await m.cli(root, "relay", "--resume");
    assert.equal(r.code, 0, r.out + c.out);
    assert.ok(existsSync(join(root, "half.txt")));
    await m.cli(root, "undo", "--yes");
    assert.deepEqual(all(root), was);
  } finally { m.stop(); }
});

test("for real: a session opened above the project is finished in the project it worked on", { timeout: 110000 }, async () => {
  const m = machine(), above = join(m.h, "code"), git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf8" });
  const app = project(m, "code/app"), other = project(m, "code/other");
  for (const d of [app, other]) { git(d, "init", "-q", "-b", "main"); git(d, "config", "user.name", "T"); git(d, "config", "user.email", "t@example.invalid"); git(d, "add", "-A"); git(d, "commit", "-qm", "x"); }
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

test("for real: a session opened in the home folder is finished in the folder it worked on, and home itself is refused", { timeout: 110000 }, async () => {
  const m = machine(), site = project(m, "my site");
  const log = m.session(m.h, [join(site, "steps.txt"), join(site, "css", "a.css")]);
  const r = await m.cli(m.h, "relay", "--pickup", "--from", "claude", "--file", log, ...OPTS);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3?.*changed in my site/);
  const no = await m.cli(m.h, "relay", "write two steps", ...OPTS);
  assert.equal(no.code, 1);
  assert.match(no.out, /it is your home folder/);
  assert.equal(m.agents().every((a) => a.cwd.endsWith("my site")), true);
});

test("for real: no command leaves a .clibaton in a folder without git, and `hist` finds the relay's session there (D-262)", { timeout: 110000 }, async () => {
  const m = machine(), root = project(m), sub = join(root, "css"); mkdirSync(sub);
  // Found with a real agent: the handoff says `cli-baton hist` has the earlier turns, and running it made the folder.
  m.session(root, [join(root, "steps.txt")]);
  assert.equal((await m.cli(root, "relay", "--pickup", ...OPTS)).code, 0);
  const h = await m.cli(root, "hist", "claude-s1");
  assert.match(h.out, /write two steps in steps\.txt/, h.out);
  assert.match((await m.cli(sub, "hist", "claude-s1")).out, /write two steps in steps\.txt/, "from a folder in it too");
  for (const c of [["sessions"], ["continue", "--show"], ["lessons"]]) await m.cli(root, ...c);
  assert.deepEqual(readdirSync(root).filter((f) => f.startsWith(".")), []);
  assert.deepEqual(readdirSync(sub), []);
  const other = join(m.h, "never relayed"); mkdirSync(other);
  await m.cli(other, "hist", "latest");
  assert.deepEqual(readdirSync(other), []);
});

test("for real: two agents in a row, a file edited afterwards stays, and the state is where the dashboard looks", { timeout: 110000 }, async () => {
  const m = machine(), root = project(m);
  assert.equal((await m.cli(root, "relay", "write two steps", ...OPTS)).code, 0);
  assert.equal(m.agents().length, 2);
  appendFileSync(join(root, "steps.txt"), "mine\n");
  const u = await m.cli(root, "undo", "--yes");
  assert.match(u.out, /You changed this one since, so it stays as it is/);
  assert.match(readFileSync(join(root, "steps.txt"), "utf8"), /mine/);
  assert.match((await m.cli(root, "undo", "--yes", "--replace")).out, /steps\.txt/);
  assert.match((await m.cli(root, "dashboard", "--text")).out, /recipes/);
  assert.equal(existsSync(join(root, ".clibaton")), false);
  const nothing = await m.cli(m.h, "undo");
  assert.match(nothing.out, /nothing to show or undo/);
});

#!/usr/bin/env node
// The hard tasks (bench/hard-tasks: real merged changes, judged by hidden tests), one agent, three ways:
//   plain  one careful prompt, one turn
//   again  the same session, then told once to check its work against the request and go on
//   relay  `cli-baton relay` with the goal and the project's test command
//   cut    the same relay with Claude Code first, stopped partway through its work with its usage-limit
//          message (cut-claude.mjs); Codex has to finish it. `cut` in the result says how far Claude got
//   check  no work: relay's check alone, on the real solution and on one that leaves something out
//          (--core <packages/core of another checkout> uses that version's check, to compare two)
// `again` is what relay has to beat: a second look costs a sentence. The agent gets a repository with one
// commit, so the real change isn't in its history, and is never told where the tasks or checks are.
//   node bench/hard-relay.mjs --agent codex --arms plain,relay --tasks a,b [--jobs 2] [--out file]
// Repos and Python environments: see bench/hard-tasks/README.md (--repos, BENCH_PYTHON_<REPO>).
import { readFileSync, writeFileSync, mkdtempSync, existsSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { claudeBin } from "../src/adapters/claude.js";
import { pathScrubber } from "../src/spec.js";

const HERE = dirname(fileURLToPath(import.meta.url)), TASKS = join(HERE, "hard-tasks"), args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const SPEC = JSON.parse(readFileSync(join(TASKS, "hard-tasks.json"), "utf8"));
const REPOS = opt("--repos", join(homedir(), ".cache", "cli-baton-hard-repos")), agent = opt("--agent", "codex");
const BASH = process.platform === "win32" ? process.env.BENCH_BASH ?? "C:/Program Files/Git/bin/bash.exe" : "bash";
const git = (cwd, ...a) => execFileSync("git", ["-c", "core.autocrlf=false", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 << 20 }).trim();
const python = (r) => process.env[`BENCH_PYTHON_${r.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`] ?? "python3";
const PLAIN = "\n\nWork in this repository until it is finished, and run the tests before you say you are done. I'm away, so nobody can answer questions.";
const AGAIN = "Go through my request again, one requirement at a time, and check that your work really does each of them. Fix what is missing or wrong, and run the tests again.";

const sh = (cmd, a, o) => new Promise((res) => {
  let out = ""; const p = spawn(cmd, a, { ...o, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: 900000 });
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out = (out + d).slice(-20000); });
  p.on("error", (e) => res({ exit: 1, out: e.message })); p.on("close", (c) => res({ exit: c ?? 124, out }));
});

function start(id) {
  const task = SPEC.tasks.find((t) => t.id === id), r = SPEC.repos[task.repo], root = mkdtempSync(join(tmpdir(), "work-")), dir = join(root, "project"), src = join(REPOS, r.cache ?? task.repo);
  mkdirSync(dir);
  git(src, "archive", "--format=tar", "-o", join(root, "src.tar"), task.commit);
  execFileSync("tar", ["-xf", "../src.tar"], { cwd: dir }); rmSync(join(root, "src.tar"));
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["core.autocrlf", "false"], ["user.name", "Bench"], ["user.email", "bench@example.invalid"]]) git(dir, "config", k, v);
  writeFileSync(join(dir, ".git", "info", "exclude"), "node_modules\n");
  const env = { ...(r.env ?? {}), ...(r.language === "python" ? { BENCH_PYTHON: python(task.repo), PYTHONDONTWRITEBYTECODE: "1" } : {}), CI: "1", NO_COLOR: "1", ...(process.platform === "win32" ? { npm_config_script_shell: BASH } : {}) };
  let mods = null;
  if (r.language !== "python") {
    const lock = ["package-lock.json", "package.json"].find((f) => existsSync(join(dir, f)));
    mods = join(REPOS, ".modules", `${task.repo}-${createHash("sha1").update(readFileSync(join(dir, lock))).digest("hex").slice(0, 12)}`, "node_modules");
    if (!existsSync(mods)) throw new Error(`no packages for ${task.repo}: run prove.mjs ${id} first`);
  }
  git(dir, "add", "-A", "-f"); git(dir, "commit", "-qm", "init");
  // Two small scripts beside the repository, the same for every arm: one runs the project's tests, one links its packages.
  const tests = join(root, "test.mjs"), setup = join(root, "setup.mjs"), p = (f) => f.replaceAll("\\", "/");
  writeFileSync(tests, `// Runs this project's tests.\nimport { spawnSync } from "node:child_process";\nconst r = spawnSync(${JSON.stringify(p(BASH))}, ["-c", ${JSON.stringify(r.suite)}], { stdio: "inherit", env: { ...process.env, ...${JSON.stringify(env)} } });\nprocess.exit(r.status ?? 1);\n`);
  writeFileSync(setup, mods ? `import { symlinkSync, existsSync } from "node:fs";\nif (!existsSync("node_modules")) symlinkSync(${JSON.stringify(p(mods))}, "node_modules", "junction");\n` : "");
  const verify = `node ${p(tests)}`;
  return { task, dir, root, env, mods, verify, setup: `node ${p(setup)}`, goal: `${task.goal}\n\nThe project's tests run with \`${verify}\` from its root; its packages are already installed.` };
}

/** Judged in a clean copy of the branch: the hidden tests, then the project's own suite. */
async function judge(s, branch) {
  const root = mkdtempSync(join(tmpdir(), "judge-")), dir = join(root, "project");
  try {
    git(root, "clone", "-q", "--no-local", "-c", "core.autocrlf=false", "-b", branch, s.dir, dir);
    if (s.mods) symlinkSync(s.mods, join(dir, "node_modules"), "junction");
    const env = { ...process.env, ...s.env }, h = await sh(process.execPath, [join(TASKS, "hidden", `${s.task.id}.cjs`)], { cwd: dir, env }), suite = await sh("node", [join(s.root, "test.mjs")], { cwd: dir, env });
    const failed = h.out.split(/\r?\n/).filter((l) => /^(?:FAIL|not ok)/.test(l)).map((l) => l.slice(0, 240));
    return { correct: h.exit === 0 && suite.exit === 0, hidden: h.exit === 0, suite: suite.exit === 0, why: [h.exit && (failed.join("; ") || h.out.slice(-400)), suite.exit && `the project's tests fail: ${suite.out.trim().split(/\r?\n/).slice(-6).join(" / ").slice(0, 400)}`].filter(Boolean).join(" | ") };
  } finally { if (s.mods && existsSync(join(dir, "node_modules"))) rmSync(join(dir, "node_modules")); rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
}

// Only the agent under test, so relay's checker is the same model and no other plan is used.
const target = (a, more) => ({ adapter: a, model: process.env[`BENCH_${a.toUpperCase()}_MODEL`], provider: a, ...more });
const gateway = (stateDir, targets = { [agent]: target(agent) }, env = process.env) => createGateway({ detect: false, stateDir, sharedStateDir: false, env, config: { targets, aliases: { A: Object.keys(targets) } } });
const hash = (t) => createHash("sha1").update(t).digest().readUInt32BE(0) / 2 ** 32;

/** Every refusal in a ledger, whole: the requirement, who refused, why, and a failed command with the end of its output (D-273). */
const refusals = (L) => (L?.items ?? []).flatMap((i) => (i.evidence ?? []).filter((e) => !e.ok).map((e) => ({ id: i.id, text: i.text, by: e.by, why: e.detail, ...(e.command ? { command: e.command } : {}), ...(e.output ? { output: e.output } : {}) })));

async function run(id, arm, record) {
  const s = start(id), state = mkdtempSync(join(tmpdir(), "state-")), mark = join(state, "cut.json"), isCut = arm === "cut";
  // Cut 5 to 35 seconds after the first change, a point fixed per task.
  const gw = await (isCut ? gateway(state, { claude: target("claude", { bin: join(HERE, "cut-claude.mjs") }), codex: target("codex") }, { ...process.env, BENCH_REAL_CLAUDE: claudeBin(process.env), BENCH_CUT_MARK: mark, BENCH_CUT_AFTER_MS: process.env.BENCH_CUT_AFTER_MS ?? String(Math.round(5000 + 30000 * hash(id))) }) : gateway(state));
  const used = (r) => ({ tokens: (r.usage?.input ?? 0) + (r.usage?.output ?? 0) });
  const done = async (name, t0, extra) => {
    const out = { task: id, arm: name, agent, seconds: Math.round((Date.now() - t0) / 1000), ...extra };
    Object.assign(out, await judge(s, out.branch));
    out.diff = git(s.dir, "diff", `main...${out.branch}`).slice(0, 60000);
    record(JSON.parse(pathScrubber([[s.root, "<work>"], [state, "<state>"], [tmpdir(), "<tmp>"], [homedir(), "~"]])(JSON.stringify(out))));
  };
  try {
    if (arm === "check") {
      const core = opt("--core", join(HERE, "..")), im = (f) => import(pathToFileURL(join(core, "src", `${f}.js`)).href), c = await im("certify"), q = await im("requirements"), rl = await im("relay");
      const base = git(s.dir, "rev-parse", "HEAD");
      await sh("node", [join(s.root, "setup.mjs")], { cwd: s.dir });
      for (const work of ["right", "incomplete"]) {
        git(s.dir, "checkout", "-q", "-B", work, base);
        git(s.dir, "apply", "--whitespace=nowarn", join(TASKS, "solutions", `${id}${work === "right" ? "" : ".overfit"}.patch`)); git(s.dir, "add", "-A"); git(s.dir, "commit", "-qm", "work");
        const L = q.newLedger(s.goal), tree = git(s.dir, "rev-parse", "HEAD^{tree}"), st = { base, goal: s.goal, ledger: L, verify: s.verify, setup: s.setup, learn: false }, o = { cwd: s.dir, repo: s.dir }, t0 = Date.now();
        // What the relay does before it asks (when this version of the core has it): the project command a
        // "keep it passing" sentence names, run by the relay, and the same failure before any change (D-273).
        const deps = { ...c.evidenceDeps(st, o, gw), ...(rl.failedBefore ? { failedBefore: rl.failedBefore(gw, st, o, () => {}) } : {}) };
        const settled = q.settleNamedCommands ? await q.settleNamedCommands(L, tree, deps, { verify: s.verify }) : [];
        const items = q.unmet(L, tree);
        let spent = 0, a = { approve: true, missing: [] };
        if (items.length) a = await c.ask(gw, st, o, () => {}, agent, { tree, mat: await c.material(st, o, items), deps, at: Date.now(), only: items, addSpend: (_, x) => { spent = used(x).tokens; } });
        record({ task: id, arm: `check-${work}`, agent, seconds: Math.round((Date.now() - t0) / 1000), tokens: spent, saidDone: a.approve === true, correct: work === "right", why: "it approved work that leaves something out", error: a.error, settled, missing: a.missing?.map((m) => `${m.id} ${m.why}`), refusals: refusals(L) });
      }
    } else if (arm === "plain") {
      git(s.dir, "checkout", "-q", "-b", "work");
      await sh("node", [join(s.root, "setup.mjs")], { cwd: s.dir });
      const o = { sessionId: "p", mode: "agent", allowEdits: true, permissions: "auto", cwd: s.dir, timeoutMs: 1800000 }, commit = (m) => { git(s.dir, "add", "-A"); try { git(s.dir, "commit", "-qm", m); } catch { /* nothing changed */ } };
      let t0 = Date.now(), r = await gw.run("A", s.goal + PLAIN, o);
      const first = Date.now() - t0, one = used(r).tokens;
      commit("work"); await done("plain", t0, { saidDone: true, answer: r.text, tokens: one, branch: "work" });
      t0 = Date.now(); r = await gw.run("A", AGAIN, o);
      git(s.dir, "checkout", "-q", "-B", "again"); commit("again"); await done("again", t0 - first, { saidDone: true, answer: r.text, tokens: one + used(r).tokens, branch: "again" });
    } else {
      const log = [], t0 = Date.now();
      const r = await relay(gw, { cwd: s.dir, repo: s.dir, goal: s.goal, verify: s.verify, on: isCut ? ["claude", "codex"] : [agent], permissions: "auto", worktree: true, id: "bench", worktreeDir: mkdtempSync(join(tmpdir(), "wt-")), setup: s.setup, maxTurns: 8, learn: false, out: { write() {} }, info: (l) => log.push(l) });
      const st = readRelay(gw, "bench");
      await done(arm, t0, { ...(isCut ? { cut: existsSync(mark) ? JSON.parse(readFileSync(mark, "utf8")) : null, agents: st.turns.map((t) => t.target) } : {}), saidDone: r.status === "done", status: r.status, answer: st.summary, turns: st.turns.length, tokens: (st.spent?.input ?? 0) + (st.spent?.output ?? 0), spentBy: st.spentBy, caught: log.filter((l) => /✗/.test(l)).map((l) => l.trim().slice(0, 400)), refusals: refusals(st.ledger), timing: st.timing ?? null, branch: st.branch });
    }
  } catch (e) { record({ task: id, arm, agent, error: `${e.code ?? ""} ${e.message}`.slice(0, 500) }); } finally { await gw.close().catch(() => {}); }
}

const ids = opt("--tasks", SPEC.tasks.map((t) => t.id).join(",")).split(","), queue = ids.flatMap((id) => opt("--arms", "plain,relay").split(",").map((a) => [id, a]));
const file = opt("--out", join(HERE, "hard-relay-results", `${new Date().toISOString().slice(0, 10)}-${agent}.json`));
mkdirSync(dirname(file), { recursive: true });
const runs = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).runs : [];
const record = (x) => {
  runs.push(x); writeFileSync(file, JSON.stringify({ bench: "hard-relay", date: new Date().toISOString(), model: process.env[`BENCH_${agent.toUpperCase()}_MODEL`] ?? null, runs }, null, 1));
  console.log(`${x.task.padEnd(31)} ${x.arm.padEnd(6)} ${String(x.seconds ?? "-").padStart(5)}s ${String(x.tokens ?? "-").padStart(8)} tok  ${x.error ? `ERROR ${x.error}` : x.saidDone ? (x.correct ? "done, correct" : `WRONG DONE: ${x.why.slice(0, 500)}`) : `not done (${x.status})${x.correct ? " though correct" : `: ${x.why.slice(0, 300)}`}`}`);
};
await Promise.all(Array.from({ length: Number(opt("--jobs", 2)) }, async () => { for (let j; (j = queue.shift());) await run(...j, record); }));

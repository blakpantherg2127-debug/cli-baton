#!/usr/bin/env node
// Left alone with one task, which is wrong less often when it says "done": one agent with a plain,
// careful prompt, or `cli-baton relay`? No usage limits here (there relay wins by definition), the same
// first agent and permissions, and neither sees the checks that judge it.
//   node bench/plain-relay.mjs [--first claude|codex] [--tasks a,b] [--arms relay] [--jobs 4] [--out file]
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { prepareRepo, scoreHidden, makeGateway } from "./run.mjs";
import { ensureSource, prepare, judge, baseline } from "./real-repos.mjs";
import { relay, readRelay } from "../src/relay.js";
import { pathScrubber } from "../src/spec.js";

const HERE = dirname(fileURLToPath(import.meta.url)), args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 }).trim();
const SPEC = JSON.parse(readFileSync(join(HERE, "real-repos", "tasks.json"), "utf8")), REPOS = process.env.BENCH_REPOS ?? join(homedir(), ".cache", "cli-baton-real-repos");
const FIXTURES = ["cli-args", "job-queue"], IDS = ["denque-iterator", "denque-indexof", "denque-from", "mnemonist-fixeddeque-at", "mnemonist-fixeddeque-rotate", "mnemonist-fixeddeque-includes", ...FIXTURES];
const PLAIN = "\n\nWork in this repository until it is finished, and run the tests before you say you are done. I'm away, so nobody can answer questions.";
const first = opt("--first", "claude"), order = first === "claude" ? ["claude", "codex"] : ["codex", "claude"];

function start(id) {
  if (FIXTURES.includes(id)) {
    const dir = join(HERE, "relay-tasks", id), task = { ...JSON.parse(readFileSync(join(dir, "task.json"), "utf8")), dir }, repo = prepareRepo(task);
    git(repo, "branch", "-M", "main"); git(repo, "config", "user.name", "Bench"); git(repo, "config", "user.email", "bench@example.invalid");
    return { goal: task.goal, verify: "node --test", repo, root: null, setup: "none", score: async (branch) => { git(repo, "checkout", "-q", "-f", branch); const h = scoreHidden(task, repo); return { ok: h.fail === 0 && h.pass > 0, why: h.failed.join("; ") }; } };
  }
  const task = SPEC.tasks.find((t) => t.id === id), src = ensureSource(REPOS, task.repo), p = prepare(task, src, null, null, { ownModules: true });
  git(p.dir, "reset", "-q", "--hard", "HEAD~1"); // the acceptance check isn't in the repo: nobody told the agents about it
  return { goal: task.goal, verify: SPEC.repos[task.repo].verify, repo: p.dir, root: p.root, setup: p.setup, task, src, score: async (branch) => {
    const b = await baseline(task, src), j = await judge(task, src, p.dir, branch, { ownModules: true });
    const suiteOk = j.suite.exitCode === 0 && j.suite.passed >= b.passed, projectOk = j.project.every((x) => x.exitCode === 0);
    return { ok: j.check && suiteOk && projectOk, why: [!j.check && `acceptance or hidden check: ${j.checkOut}`, !suiteOk && `suite ${j.suite.passed}/${j.suite.failed}`, !projectOk && `project check ${j.project.filter((x) => x.exitCode).map((x) => x.command)}`].filter(Boolean).join("; ").slice(0, 500) };
  } };
}

async function run(id, arm) {
  const s = start(id), state = mkdtempSync(join(tmpdir(), "pr-state-")), gw = await makeGateway(state, order), t0 = Date.now(), out = { task: id, arm, first };
  try {
    if (arm === "plain") {
      git(s.repo, "checkout", "-q", "-b", "work");
      if (s.setup !== "none") execFileSync(s.setup, { cwd: s.repo, shell: true, stdio: "ignore" });
      const r = await gw.run("A", s.goal + PLAIN, { sessionId: "p", mode: "agent", allowEdits: true, permissions: "auto", cwd: s.repo, timeoutMs: 1800000 });
      git(s.repo, "add", "-A"); try { git(s.repo, "commit", "-qm", "work"); } catch { /* it committed itself, or changed nothing */ }
      Object.assign(out, { status: "ended", saidDone: true, answer: r.text, tokens: (r.usage?.input ?? 0) + (r.usage?.output ?? 0), branch: git(s.repo, "branch", "--show-current") || "HEAD" });
    } else {
      const wt = mkdtempSync(join(tmpdir(), "pr-wt-")), log = [];
      const r = await relay(gw, { cwd: s.repo, repo: s.repo, goal: s.goal, verify: s.verify, on: order, permissions: "auto", worktree: true, id: "bench", worktreeDir: wt, setup: s.setup, maxTurns: 8, learn: false, out: { write() {} }, info: (l) => log.push(l) });
      const st = readRelay(gw, "bench");
      Object.assign(out, { status: r.status, saidDone: r.status === "done", answer: st.summary, turns: st.turns.map((t) => t.target), tokens: (st.spent?.input ?? 0) + (st.spent?.output ?? 0), timing: st.timing, spentBy: st.spentBy, caught: log.filter((l) => /✗/.test(l)).map((l) => l.trim().slice(0, 400)), branch: st.branch });
    }
    out.seconds = Math.round((Date.now() - t0) / 1000);
    out.diff = git(s.repo, "diff", `main...${out.branch}`).slice(0, 60000);
    const v = await s.score(out.branch);
    Object.assign(out, { correct: v.ok, why: v.why });
  } catch (e) { out.error = `${e.code ?? ""} ${e.message}`.slice(0, 500); } finally { await gw.close().catch(() => {}); }
  const verdict = out.error ? `ERROR ${out.error}` : out.saidDone ? (out.correct ? "done, correct" : `FALSE DONE: ${out.why}`) : (out.correct ? `not done (${out.status}) though correct` : `not done (${out.status}), rightly: ${out.why}`);
  console.log(`${id.padEnd(30)} ${arm.padEnd(6)} ${String(out.seconds ?? "-").padStart(4)}s ${String(out.tokens ?? "-").padStart(7)} tok  ${verdict}${out.turns ? `  [${out.turns.join(", ")}]` : ""}`);
  return JSON.parse(pathScrubber([[s.repo, "<repo>"], [state, "<state>"], [tmpdir(), "<tmp>"], [homedir(), "~"]])(JSON.stringify(out)));
}

const ids = opt("--tasks", IDS.join(",")).split(","), arms = opt("--arms", "plain,relay").split(","), queue = ids.flatMap((id) => arms.map((arm) => [id, arm])), runs = [], file = opt("--out", join(HERE, "plain-relay-results", `${new Date().toISOString().slice(0, 10)}-${first}.json`));
mkdirSync(dirname(file), { recursive: true });
for (const r of ["denque", "mnemonist"]) if (ids.some((i) => i.startsWith(r))) ensureSource(REPOS, r);
await Promise.all(Array.from({ length: Number(opt("--jobs", 4)) }, async () => { for (let j; (j = queue.shift());) { runs.push(await run(...j)); writeFileSync(file, JSON.stringify({ bench: "plain-relay", date: new Date().toISOString(), models: { claude: process.env.BENCH_CLAUDE_MODEL, codex: process.env.BENCH_CODEX_MODEL }, first, runs }, null, 1)); } }));
console.table(Object.fromEntries(arms.map((a) => { const x = runs.filter((r) => r.arm === a && !r.error); return [a, { runs: x.length, correctDone: x.filter((r) => r.saidDone && r.correct).length, falseDone: x.filter((r) => r.saidDone && !r.correct).length, notDone: x.filter((r) => !r.saidDone).length, avgSeconds: Math.round(x.reduce((n, r) => n + r.seconds, 0) / x.length), avgTokens: Math.round(x.reduce((n, r) => n + r.tokens, 0) / x.length) }]; })));

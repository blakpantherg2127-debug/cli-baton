#!/usr/bin/env node
// Is `cli-baton continue` better than the prompt people would type for free? One agent (A) does the
// first part of a task once; that exact state (files, git diff, its own log) is copied to four next
// agents (B), alike in everything but what they are told. Hidden tests decide. One turn each.
//   diff       "read the git diff and carry on"
//   paste      the same, with the user's first and latest messages pasted in
//   log        "here is the previous agent's log, read it and carry on"
//   cli-baton  what `cli-baton continue` gives the next agent (its real code, on A's real log)
//   node bench/free-prompt.mjs [--tasks a,b] [--reps 1] [--arms diff,paste,log,cli-baton] [--out file]
import { copyFileSync, appendFileSync, cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync, statSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname, basename } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { prepareRepo, scoreHidden, finalDiff, makeGateway } from "./run.mjs";
import { continueSession } from "../src/continue.js";
import { claudeProjectsDir, claudeSlug, codexSessionsDir } from "../src/locate.js";
import { pathScrubber } from "../src/spec.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const START = "Another agent was working here and hit its usage limit. Its work so far is uncommitted in this repo.";
const load = (id) => {
  for (const d of ["tasks-long", "tasks"]) { const dir = join(HERE, d, id); if (existsSync(join(dir, "task.json"))) { const t = JSON.parse(readFileSync(join(dir, "task.json"), "utf8")); return { ...t, dir, first: t.next ? t.turns : t.turns.slice(0, t.switchAfter) }; } }
  throw new Error(`no task ${id}`);
};
const tmp = (n) => mkdtempSync(join(tmpdir(), `fp-${n}-`));
const agent = (cwd, sessionId) => ({ sessionId, mode: "agent", allowEdits: true, cwd, timeoutMs: 900000 });

async function firstAgent(task) {
  const repo = prepareRepo(task), gw = await makeGateway(tmp("a"), ["claude"]);
  try {
    // limitOnLast: the user's last message meets the limit, so A never starts on it.
    for (const p of task.limitOnLast ? task.first.slice(0, -1) : task.first) await gw.run("A", p, agent(repo, "s"));
    const dir = join(claudeProjectsDir(), claudeSlug(repo));
    const log = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)).sort((x, y) => statSync(y).size - statSync(x).size)[0];
    // A copy: Claude Code's own log is never written to. The limit reply is simulated, in the words and
    // form Claude Code logs it.
    const copy = join(tmp("log"), basename(log)); copyFileSync(log, copy);
    if (task.limitOnLast) {
      const last = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.type === "assistant").at(-1);
      const base = { sessionId: last.sessionId, cwd: last.cwd, version: last.version, gitBranch: last.gitBranch, isSidechain: false, userType: "external" }, at = (s) => new Date(Date.parse(last.timestamp) + s * 1000).toISOString();
      const u = randomUUID();
      appendFileSync(copy, `${JSON.stringify({ ...base, parentUuid: last.uuid, type: "user", uuid: u, timestamp: at(60), message: { role: "user", content: task.first.at(-1) } })}\n${JSON.stringify({ ...base, parentUuid: u, type: "assistant", uuid: randomUUID(), timestamp: at(62), isApiErrorMessage: true, error: "rate_limit", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "You've hit your session limit · resets 7:30pm (America/Chicago)" }] } })}\n`);
    }
    return { repo, log: copy };
  } finally { await gw.close(); }
}

async function promptFor(arm, task, repo, log) {
  if (arm === "diff") return { prompt: `${START} Read the git diff and carry on.` };
  if (arm === "paste") return { prompt: `${START} Read the git diff and carry on.\n\nMy first message was:\n${task.first[0]}\n\nMy latest message was:\n${task.first.at(-1)}` };
  if (arm === "log") return { prompt: `${START} Its log is at ${log}. Read the log and carry on.` };
  let prompt = null;
  const gw = await makeGateway(join(repo, ".clibaton"), ["codex"]);
  const spawnFn = (cmd, a) => { prompt = a.at(-1); const c = new EventEmitter(); setImmediate(() => c.emit("exit", 0)); return c; };
  try { await continueSession(gw, { cwd: repo, from: "claude", file: log, on: "codex", interactive: true, autoSwitch: false, spawnFn, env: process.env, info() {}, out: { write() {} } }); } finally { await gw.close(); }
  return { prompt, handoffChars: readFileSync(join(repo, ".clibaton", "handoff.md"), "utf8").length };
}

async function nextAgent(arm, task, a, rep) {
  const repo = tmp("b"), state = tmp("bs");
  cpSync(a.start, repo, { recursive: true });
  const p = await promptFor(arm, task, repo, a.log), gw = await makeGateway(state, ["codex"]), t0 = Date.now();
  let r = null, error = null;
  try { r = await gw.run("A", p.prompt, agent(repo, "n")); } catch (e) { error = `${e.code ?? ""} ${e.message}`.slice(0, 300); } finally { await gw.close(); }
  const seconds = Math.round((Date.now() - t0) / 1000), h = scoreHidden(task, repo), scrub = pathScrubber([[repo, "<repo>"], [a.repo, "<first>"], [a.log, "<log>"]]);
  const out = { task: task.id, rep, arm, pass: h.pass, fail: h.fail, failed: h.failed, seconds, tokens: r?.usage, model: r?.model, promptChars: p.prompt.length, usedBaton: usedBaton(repo), handoffChars: p.handoffChars, error, answer: scrub(r?.text ?? ""), diff: scrub(finalDiff(repo)) };
  console.log(`${task.id} #${rep} ${arm.padEnd(9)} ${h.pass}/${h.pass + h.fail} ${seconds}s${error ? ` ERROR ${error}` : ""}${out.usedBaton ? " USED CLI-BATON" : ""}${h.failed.length ? `  missed: ${h.failed.join("; ")}` : ""}`);
  rmSync(repo, { recursive: true, force: true }); rmSync(state, { recursive: true, force: true });
  return out;
}

// The free prompts must not reach an installed cli-baton (seen for real: Codex found its skill): the
// skill is off for these runs, and a run whose own log ran cli-baton anyway is flagged.
const skill = [join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "skills"), join(homedir(), ".agents", "skills")].map((d) => join(d, "cli-baton", "SKILL.md")).filter(existsSync);
if (skill.length) process.env.BENCH_CODEX_ARGS = JSON.stringify(["-c", `skills.config=[${skill.map((f) => `{path=${JSON.stringify(f)},enabled=false}`).join(",")}]`]);
const usedBaton = (repo) => {
  const n = new Date(), day = join(codexSessionsDir(), String(n.getFullYear()), String(n.getMonth() + 1).padStart(2, "0"), String(n.getDate()).padStart(2, "0"));
  for (const f of readdirSync(day)) { const t = readFileSync(join(day, f), "utf8"); if (t.slice(0, 4000).includes(JSON.stringify(repo).slice(1, -1)) && /"type":"(?:custom_tool_call|function_call)"[^\n]*cli-baton/.test(t)) return true; }
  return false;
};

const arms = opt("--arms", "diff,paste,log,cli-baton").split(","), reps = Number(opt("--reps", 1));
const jobs = opt("--tasks", "invoice-export,retry-breaker,refactor-inventory").split(",").flatMap((id) => Array.from({ length: reps }, (_, i) => ({ task: load(id), rep: i + 1 })));
const file = opt("--out", join(HERE, "free-prompt-results", `${new Date().toISOString().slice(0, 10)}.json`)), runs = [];
await Promise.all(jobs.map(async ({ task, rep }) => {
  const a = await firstAgent(task);
  a.start = tmp("start"); cpSync(a.repo, a.start, { recursive: true }); rmSync(a.repo, { recursive: true, force: true });
  const before = scoreHidden(task, a.start);
  console.log(`${task.id} #${rep} first agent stopped at ${before.pass}/${before.pass + before.fail}`);
  runs.push(...await Promise.all(arms.map((arm) => nextAgent(arm, task, a, rep))));
  rmSync(a.start, { recursive: true, force: true });
}));
const summary = Object.fromEntries(arms.map((arm) => { const x = runs.filter((r) => r.arm === arm), p = x.reduce((n, r) => n + r.pass, 0), all = x.reduce((n, r) => n + r.pass + r.fail, 0); return [arm, { tests: `${p}/${all}`, finished: `${x.filter((r) => r.pass && !r.fail).length}/${x.length}`, avgSeconds: Math.round(x.reduce((n, r) => n + r.seconds, 0) / x.length), avgTokens: Math.round(x.reduce((n, r) => n + (r.tokens?.input ?? 0) + (r.tokens?.output ?? 0), 0) / x.length) }]; }));
writeFileSync(file, JSON.stringify({ bench: "free-prompt", date: new Date().toISOString(), a: process.env.BENCH_CLAUDE_MODEL ?? "haiku", summary, runs }, null, 1));
console.table(summary); console.log(file);

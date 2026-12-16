#!/usr/bin/env node
// Writes docs/bench/RESULTS.md from one or more HandoffBench result files.
//   node bench/report.mjs bench/results/2026-12-14.json [more.json ...]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { summarize, loadTasks } from "./run.mjs";

const files = process.argv.slice(2);
if (!files.length) { console.error("usage: node bench/report.mjs <results.json> [...]"); process.exit(2); }
const all = files.map((f) => ({ file: basename(f), ...JSON.parse(readFileSync(f, "utf8")) }));
// Only runs of each task's current version count; older versions are listed as excluded.
const current = Object.fromEntries(loadTasks().map((t) => [t.id, t.version ?? 1]));
const everyRun = all.flatMap((d) => d.runs);
const runs = everyRun.filter((r) => (r.taskVersion ?? 1) === current[r.task]);
const excluded = everyRun.filter((r) => (r.taskVersion ?? 1) !== current[r.task]);
const summary = summarize(runs);
const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const tasks = [...new Set(runs.map((r) => r.task))];
const turnsOf = (r) => r.turns.length;
const by = (pair, cond) => runs.filter((r) => r.pair === pair && r.condition === cond);

const EXCLUDED_WHY = {
  "incident-research": "the prompt's \"(q1) longest:\" was ambiguous. On some runs agent A (Claude haiku) wrote keys like \"q1_longest\" in its first turn, before any switch, and agent B then kept that format. The saved session shows this. The switch-vs-baseline difference therefore came from agent A's first turn, not from the handoff. v2 names the exact top-level keys. In every v1 switch run, the conversation-only correction (q5) did reach agent B."
};

function gradingChanges() {
  const changes = all.flatMap((d) => d.gradingChanges ?? []);
  if (!changes.length) return [];
  return ["## Grading changes made after seeing results", "", "Listed so nobody has to trust that re-scoring was fair. Recorded diffs are unchanged; `--rescore` reapplies the current hidden tests.", "",
    ...changes.map((c) => `- **${c.task}** (${c.decision}, ${c.date}): ${c.what} ${c.why} Original scores: ${Object.entries(c.originalScores).map(([k, v]) => `${k} ${Math.round(v * 100)}%`).join(", ")}.`), ""];
}

// How many runs back each (task, pair, condition) cell: "1" or "1–2".
function cellRange() {
  const counts = {};
  for (const x of runs) { const k = `${x.task}|${x.pair}|${x.condition}`; counts[k] = (counts[k] ?? 0) + 1; }
  const v = Object.values(counts);
  const lo = Math.min(...v), hi = Math.max(...v);
  return lo === hi ? String(lo) : `${lo}–${hi}`;
}

// Fact retention: the offline handoff eval (30 scripted sessions, 240 probe facts, superseded values).
function factRetention() {
  let r;
  try { r = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "eval", "results", "offline-latest.json"), "utf8")); } catch { return []; }
  const rows = Object.entries(r.ratios).map(([ratio, v]) => `| ${Math.round(Number(ratio) * 100)}% of the transcript | ${v.baseline}/${v.probes} | ${v.switched}/${v.probes} | **${(v.retention * 100).toFixed(1)}%** |`);
  return [
    "## Fact retention",
    "",
    "Does a backend that never saw the conversation still get the *current* facts right, including ones corrected later (a superseded value counts as wrong)? The test uses 30 scripted sessions across 10 domains with 240 probe facts. The handoff is compiled under a tight token budget, and the score checks whether each current fact reaches the new backend's prompt, compared with the full transcript. This is deterministic and runs in CI (`npm run eval`, gated at 95%). `node eval/run.js --live @codex` asks a real backend instead.",
    "",
    "| handoff budget | full transcript | after the switch | retention |",
    "| --- | --- | --- | --- |",
    ...rows,
    ""
  ];
}

const lines = [
  "# HandoffBench results",
  "",
  `Generated from ${all.map((d) => `\`${d.file}\``).join(", ")} on ${new Date().toISOString().slice(0, 10)}. Raw results, including every run's final diff, are in \`packages/core/bench/results/\`; \`node bench/run.mjs --replay <file>\` re-scores them with no model calls (CI does this on every push).`,
  "",
  "## The question",
  "",
  "When a coding agent hits a usage wall halfway through a task, does a **different** agent finish it from cli-baton's handoff, as well as the first agent would have finished it alone?",
  "",
  "## Method",
  "",
  "- **Tasks:** real multi-step coding tasks in small public fixture repos (`packages/core/bench/tasks/`). Each has a `TASK.md`, visible tests, and **hidden tests** the agents never see. Hidden tests were proven satisfiable with a reference solution.",
  "- **Agents:** the maintainer's real CLIs in agent mode, editing a throwaway git copy. Edits are allowed only inside it (Claude `--permission-mode acceptEdits`, Codex `workspace-write`); neither may run shell commands without its own config allowing it.",
  "- **Conditions:**",
  "  - **baseline:** agent A does every turn.",
  "  - **switch:** A does the first turns, then a **simulated** wall (the same cooldown a real wall triggers), and agent B continues from cli-baton's handoff (plan, decisions, diff, failing tests, recent turns). B's prompt is only \"Continue the task.\": nothing is re-explained.",
  "  - **control:** like switch, but B starts a fresh session with no handoff, so it has only the repo and \"Continue the task.\". This shows how much of B's success comes from the handoff rather than from reading the code.",
  "- **Score:** the share of hidden tests passing. Completion retention = switch ÷ baseline. Up to two extra \"Continue.\" turns are allowed in every condition.",
  "",
  "## Results",
  "",
  "| pair (A→B) | tasks | runs | baseline | switch | control | retention (switch ÷ baseline) |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...Object.entries(summary).map(([pair, s]) => `| ${pair.replace(":", " → ")} | ${new Set(runs.filter((x) => x.pair === pair).map((x) => x.task)).size} | ${runs.filter((x) => x.pair === pair).length} | ${pct(s.baseline)} | ${pct(s.switch)} | ${pct(s.control)} | **${pct(s.retention)}** |`),
  "",
  "### Per task",
  "",
  "| task | pair | condition | hidden tests | turns | seconds |",
  "| --- | --- | --- | --- | --- | --- |",
  ...runs.map((r) => `| ${r.task} | ${r.pair.replace(":", "→")} | ${r.condition} | ${r.pass}/${r.pass + r.fail}${r.failed.length ? ` (failing: ${r.failed.slice(0, 3).join(", ")})` : ""} | ${turnsOf(r)} | ${r.seconds} |`),
  "",
  ...gradingChanges(),
  ...(excluded.length ? ["## Excluded runs", "", "These runs used an earlier version of their task and don't count in the tables above. They stay in the results files.", "", ...[...new Set(excluded.map((x) => x.task))].map((t) => `- **${t}** v1 (${excluded.filter((x) => x.task === t).length} runs): ${EXCLUDED_WHY[t] ?? "superseded by a newer task version."}`), ""] : []),
  ...factRetention(),
  "## Limits (read before citing)",
  "",
  `- **Small n:** ${tasks.length} task(s), ${cellRange()} run(s) per cell. Real subscription quota bounds the sample size, so treat these numbers as a first signal, not a ranking.`,
  "- **The wall is simulated** (a cooldown), so the switch happens at a fixed point. Real walls happen mid-turn, which this run doesn't measure.",
  "- **Model versions:** Claude ran as the CLI's `haiku` alias, and Codex as the account's default model at the time. agy (Antigravity, over ACP) ran its account default (Gemini 4 Hydrogen, high thinking). All of these change over time.",
  "- **Claude → agy is the thinnest pair:** 2 tasks. The agy Starter plan's quota ran out during the third task (agy reported a reset about 6 days out) (that task was discarded, not scored), so more runs wait for its reset. On the research task the handoff didn't help agy (switch = control = 3/5), and that's the main gap to close for this pair.",
  "- **The control can't isolate everything:** B in the control still sees the repo, which already contains A's work. The gap between switch and control is the value of the handoff on top of the code.",
  "- **Platform:** all runs used one machine (Windows). The agents' behavior isn't platform-dependent here, but runtime numbers are.",
  ""
];
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "docs", "bench");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "RESULTS.md"), lines.join("\n"));
console.log(`wrote docs/bench/RESULTS.md (${runs.length} runs)`);

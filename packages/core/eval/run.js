#!/usr/bin/env node
// Handoff eval. Each task's transcript is loaded into a session that last ran on another backend,
// then the probe questions are asked on a backend that never saw it, through the gateway's
// rehydration (handoff + recent turns) under a tight input budget. Baseline: the same questions
// with the full transcript and no budget cap.
//
//   node eval/run.js                      offline: scores whether the rehydrated prompt still holds
//                                         each current fact (deterministic; runs in CI)
//   node eval/run.js --live @codex [--tasks 10] [--ratio 0.35]
//                                         real backend answers the probes (uses quota)
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway, defineAdapter, estimateTokens } from "../src/index.js";
import { buildTasks, probePrompt, scoreAnswer, scorePrompt } from "./tasks.js";
import { scorePrecision, precisionLine } from "./precision/score.js";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const live = args.includes("--live") ? opt("--live") : null;
const ratios = (opt("--ratio") ?? (live ? "0.35" : "0.25,0.35,0.5")).split(",").map(Number);
const limit = Number(opt("--tasks", 30));
const target = 0.95;
// Handoff precision (D-162): at least 90% of Decisions and Facts real, nothing cut mid-word.
const PRECISION_TARGET = 0.9;

// Offline backend: records the exact prompt it was given (what a real backend would see).
const prompts = [];
const recorder = defineAdapter({
  id: "recorder", kind: "http",
  capabilities: () => ({ contextWindow: 200000, maxOutput: 2048, tokenFamily: "generic", cost: { billing: "free" } }),
  async invoke(req) { prompts.push(req.prompt); return { text: "recorded", usage: { input: 1, output: 1 } }; }
});

async function main() {
  const tasks = buildTasks().slice(0, limit);
  const stateDir = mkdtempSync(join(tmpdir(), "cligw-eval-"));
  const gw = await createGateway(live
    ? { stateDir, sharedStateDir: false }
    : { stateDir, sharedStateDir: false, detect: false, adapters: [recorder], config: { targets: { rec: { adapter: "recorder" } } }, env: {} });
  const model = live ?? "@rec";
  const report = { mode: live ? `live ${live}` : "offline", date: new Date().toISOString(), ratios: {}, tasks: [] };
  for (const ratio of ratios) {
    let base = 0, sw = 0, probes = 0;
    for (const task of tasks) {
      const full = task.turns.map((t) => `${t.role === "assistant" ? "Assistant" : "User"}: ${t.text}`).join("\n\n");
      const fullTokens = estimateTokens(full);
      const sid = `${task.id}-r${String(ratio).replace(".", "")}`;
      // Load the transcript as a session that last ran on a backend we are not going to use.
      gw.sessions.delete(sid);
      gw.sessionStore.append(sid, { type: "meta", id: sid, createdAt: Date.now(), mode: "completion" },
        ...task.turns.map((t) => ({ type: "turn", role: t.role, text: t.text, ...(t.role === "assistant" ? { target: "origin-backend" } : {}) })));
      const question = probePrompt(task);
      const budget = Math.max(200, Math.round(fullTokens * ratio));
      let bScore, sScore, used;
      if (live) {
        const b = await gw.run(model, [...task.turns.map((t) => ({ role: t.role, content: t.text })), { role: "user", content: question }], { timeoutMs: 300000 });
        const s = await gw.run(model, question, { sessionId: sid, budget: { inputTokens: budget }, timeoutMs: 300000, checkpoint: false });
        bScore = scoreAnswer(task, b.text); sScore = scoreAnswer(task, s.text); used = s.trace?.used;
      } else {
        prompts.length = 0;
        await gw.run(model, [...task.turns.map((t) => ({ role: t.role, content: t.text })), { role: "user", content: question }]);
        bScore = scorePrompt(task, prompts[0]);
        const s = await gw.run(model, question, { sessionId: sid, budget: { inputTokens: budget }, checkpoint: false });
        sScore = scorePrompt(task, prompts[1]); used = s.trace?.used;
      }
      const b = bScore.filter((x) => x.ok).length, s = sScore.filter((x) => x.ok).length;
      base += b; sw += s; probes += task.probes.length;
      report.tasks.push({ ratio, task: task.id, fullTokens, budget, used, baseline: b, switched: s, probes: task.probes.length, missed: sScore.filter((x) => !x.ok).map((x) => x.key) });
      if (live) console.log(`  ${task.id.padEnd(18)} baseline ${b}/${task.probes.length}  switched ${s}/${task.probes.length}  (${used}/${fullTokens} tokens)${s < b ? `  missed: ${sScore.filter((x) => !x.ok).map((x) => x.key).join(",")}` : ""}`);
    }
    const retention = base ? sw / base : 0;
    report.ratios[ratio] = { baseline: base, switched: sw, probes, retention };
    console.log(`budget ${Math.round(ratio * 100)}% of transcript: baseline ${base}/${probes}, switched ${sw}/${probes}, retention ${(retention * 100).toFixed(1)}% ${retention >= target ? "✓" : "✗"} (target ${target * 100}%)`);
  }
  await gw.close();
  // Handoff precision (D-162): how much of Decisions and Facts is real, on labelled long sessions.
  // Offline and deterministic in every mode: the skeleton needs no backend.
  const precision = scorePrecision();
  report.precision = { precision: precision.precision, recall: precision.recall, extracted: precision.extracted, real: precision.real, cut: precision.cut, unlabelled: precision.unlabelled, sessions: precision.sessions.map(({ noiseItems, unlabelled, ...r }) => ({ ...r, unlabelled: unlabelled.length })) };
  console.log(precisionLine(precision));
  const dir = join(dirname(fileURLToPath(import.meta.url)), "results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${live ? "live" : "offline"}-latest.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`report: ${file}`);
  const failed = Object.values(report.ratios).some((r) => r.retention < target) || precision.precision < PRECISION_TARGET || precision.cut > 0;
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exitCode = 2; });

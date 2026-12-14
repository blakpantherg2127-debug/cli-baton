// Coding-handoff demo, on real CLIs: a 5-step refactor starts on Claude, Claude hits a wall, and
// Codex finishes it from cli-baton's handoff (plan, diff, failing tests) without re-explaining.
// Hidden tests decide whether the task was really finished.
//
//   node examples/coding-handoff/run.mjs            the wall is simulated after Claude's 2nd turn
//                                                   (labelled; a real wall works the same way)
//   node examples/coding-handoff/run.mjs --no-wall  let a real wall happen, if it does
//
// Edit permissions: the targets below opt in to file edits *in a throwaway copy of the fixture*
// (Claude: --permission-mode acceptEdits; Codex: workspace-write sandbox). cli-baton itself never
// adds permission flags; your own config decides.
import { cpSync, mkdtempSync, writeFileSync, readFileSync, copyFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createGateway } from "cli-baton";
import { listCodexModels } from "../../packages/core/src/adapters/codex-app-server.js";
import { codexBin } from "../../packages/core/src/adapters/codex.js";

const here = dirname(fileURLToPath(import.meta.url));
const simulateWall = !process.argv.includes("--no-wall");
const repo = mkdtempSync(join(tmpdir(), "baton-refactor-"));
cpSync(join(here, "fixture"), repo, { recursive: true });
const sh = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: "utf8", windowsHide: true });
sh("git", ["init", "-q"]); sh("git", ["add", "-A"]);
sh("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.invalid", "commit", "-qm", "fixture"]);

// Use a model this Codex account can actually run (a config.toml default may not be one).
const codexModel = process.env.DEMO_CODEX_MODEL ?? (await listCodexModels({ bin: codexBin(process.env), env: process.env }).catch(() => []))[0]?.id;
const gw = await createGateway({
  config: {
    targets: {
      claude: { adapter: "claude", model: process.env.DEMO_CLAUDE_MODEL ?? "haiku", provider: "anthropic", extraArgs: ["--permission-mode", "acceptEdits"] },
      codex: { adapter: "codex", model: codexModel, provider: "openai", extraArgs: ["-c", 'sandbox_mode="workspace-write"'] }
    },
    aliases: { work: ["claude", "codex"] }
  },
  stateDir: join(repo, ".clibaton"),
  sharedStateDir: false // keep the demo's cooldowns out of your machine-wide state
});
gw.on("handoff", (e) => console.log(`   ↪  handoff ${e.from} → ${e.to} (${e.tokens} tokens of context)`));
gw.on("verify", (e) => console.log(`   ✓  verify: ${e.failed} failed, ${e.passed} passed`));
gw.on("cooldown", (e) => console.log(`   ⏸  ${e.target} cooling until ${new Date(e.until).toLocaleTimeString()} [${e.code}${e.simulated ? ", SIMULATED" : ""}]`));

const sid = "refactor";
const opts = { sessionId: sid, mode: "agent", cwd: repo, verify: "node --test", timeoutMs: 600000 };
const turns = [];
async function turn(prompt) {
  console.log(`\nyou: ${prompt}`);
  const t0 = Date.now();
  const r = await gw.run("work", prompt, opts);
  for (const a of r.attempts.filter((x) => x.outcome !== "ok")) console.log(`   ✗  ${a.target}: ${a.code ?? a.state}${a.reason ? ` (${a.reason.slice(0, 90)})` : ""}`);
  console.log(`${r.target} (${Math.round((Date.now() - t0) / 1000)}s): ${r.text.trim().split("\n").slice(0, 6).join(" | ").slice(0, 400)}`);
  turns.push({ target: r.target, handoff: r.handoff ?? null, seconds: Math.round((Date.now() - t0) / 1000) });
  return r;
}

await turn("Read TASK.md. Do steps 1 and 2 now, keeping the tests passing. Then stop and summarize what you changed.");
await turn("Now do step 3.");
if (simulateWall) {
  const until = Date.now() + 5 * 3600000;
  gw.state.setCooldown(["claude"], { until, cls: "quota", code: "QUOTA_LIMIT", reason: "SIMULATED: Claude usage limit reached · resets later today", provider: "anthropic" });
  gw.emit("cooldown", { target: "claude", until, code: "QUOTA_LIMIT", simulated: true });
}
await turn("Continue the task.");
// Hidden tests decide; give the continuing backend up to two more "Continue." turns.
const hidden = () => {
  mkdirSync(join(repo, "test"), { recursive: true });
  copyFileSync(join(here, "hidden", "refactor.test.js"), join(repo, "test", "zz-hidden.test.js"));
  const r = sh(process.execPath, ["--test"]);
  const out = `${r.stdout}\n${r.stderr}`;
  sh("git", ["rm", "-q", "--cached", "--ignore-unmatch", "test/zz-hidden.test.js"]);
  spawnSync(process.execPath, ["-e", `require("fs").rmSync(${JSON.stringify(join(repo, "test", "zz-hidden.test.js"))})`]);
  return { pass: Number(out.match(/^# pass (\d+)/m)?.[1] ?? 0), fail: Number(out.match(/^# fail (\d+)/m)?.[1] ?? 0) };
};
let h = hidden();
for (let i = 0; i < 2 && h.fail > 0; i++) { await turn("Continue."); h = hidden(); }

const switched = turns.some((t) => t.handoff);
const finishedOn = turns.at(-1).target;
console.log(`\nHidden tests: ${h.pass} passed, ${h.fail} failed. ${h.fail === 0 ? "✓ task finished" : "✗ not finished"}${switched ? `, after a handoff to ${finishedOn}` : ""}; ${turns.length} turns.`);

const result = { date: new Date().toISOString(), simulatedWall: simulateWall, turns, hidden: h, finished: h.fail === 0, switched, finishedOn };
writeFileSync(join(repo, "demo-result.json"), JSON.stringify(result, null, 2));
const exportText = gw.sessions.export(sid, { stripPaths: true });
writeFileSync(join(repo, "session.jsonl"), exportText);
console.log(`session + result written to ${repo}`);
await gw.close();
process.exitCode = h.fail === 0 && switched ? 0 : 1;

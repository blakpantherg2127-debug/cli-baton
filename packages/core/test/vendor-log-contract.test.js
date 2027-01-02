// A guard against vendor log changes (D-163). Claude Code and Codex change their log formats without
// notice. These fixtures pin the shapes cli-baton reads today, including real surprises (a compaction
// summary that opens with an injected <artifact-content-authored-by-others/> notice and has titles
// without colons; a Codex log with a stretch of NUL bytes from a crash). The contract: an import keeps
// every turn, the ids, the timestamps, the compaction summary and the latest request; and records of
// a kind it doesn't know are counted and named once, while the rest still imports.
// Fixtures are synthetic; tests use temporary folders, never the real home folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { fromClaudeCode, fromCodexRollout, unknownNote } from "../src/spec.js";
import { fromAcpHistory } from "../src/acp-sessions.js";
import { Session } from "../src/sessions.js";
import { buildSkeleton } from "../src/handoff.js";
import { createGateway } from "../src/index.js";
import { logHealth, logHealthLines } from "../src/log-health.js";

const FIX = fileURLToPath(new URL("./fixtures/vendor-logs/", import.meta.url));
const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const read = (f) => readFileSync(join(FIX, f), "utf8");
const turns = (records) => records.filter((r) => r.type === "turn");
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
const skeleton = (records) => { const s = new Session("t"); for (const r of records) if (r.type === "turn") s.apply(r); return buildSkeleton(s); };

test("contract: a Claude Code 2.1 log keeps its turns, ids, times, compaction summary and latest request", () => {
  const r = fromClaudeCode(read("claude-code-2.1.jsonl"));
  const t = turns(r);
  assert.deepEqual(t.map((x) => x.role), ["system", "user", "assistant", "assistant", "user", "assistant"], "tool results, meta records, snapshots and the queue are not turns");
  assert.ok(t.every((x) => ISO.test(x.ts)), "every turn has its timestamp");
  assert.equal(r[0].id, "6f1c2d3e-0000-4000-8000-00000000c1a0");
  assert.equal(r[0].cwd, "/work/widget");
  assert.deepEqual(r.find((x) => x.type === "native"), { type: "native", ts: t.at(-1).ts, actor: { tool: "claude" }, id: "6f1c2d3e-0000-4000-8000-00000000c1a0", kind: "session" });
  assert.equal(r.find((x) => x.type === "workspace" && x.branch).branch, "main");
  // The compaction summary: its injected notice gone, its colon-less titles still read.
  assert.match(t[0].text, /^This session is being continued from a previous conversation/);
  assert.doesNotMatch(t[0].text, /artifact-content-authored-by-others|written by the app/);
  assert.equal(t[1].text, "Add a progress bar to the export button.", "a /goal command becomes its goal");
  assert.equal(t[4].text, "Update the README too, and keep the bar under 250 ms per redraw.", "a system reminder is dropped from the request");
  const sk = skeleton(r);
  assert.equal(sk.goal, "Make the CSV exporter stream rows so 2M-row reports finish under 30 seconds.", "the goal is the summary's quoted /goal");
  assert.equal(sk.latest, "Update the README too, and keep the bar under 250 ms per redraw.");
  assert.ok(sk.open.includes("Add a progress bar to the export button"), "the summary's pending task carries over");
  assert.deepEqual(r.unknownRecords, { count: 0, types: [] }, "every kind in today's log is known");
});

test("contract: a Codex 0.77 rollout keeps its turns, thread id, times, branch and latest request; injected context is dropped", () => {
  const r = fromCodexRollout(read("codex-rollout-0.77.jsonl"));
  const t = turns(r);
  assert.deepEqual(t.map((x) => [x.role, x.text]), [
    ["user", "Make the CSV exporter stream rows."],
    ["assistant", "The exporter now streams rows with pipeline(); a 2M-row report finished in 21 seconds."],
    ["user", "Add a progress bar to the export button."],
    ["assistant", "Added the progress bar; it reads the X-Total-Rows header."]
  ], "AGENTS.md, the environment block, reasoning, tool output and the compacted history are not turns");
  assert.ok(t.every((x) => ISO.test(x.ts)));
  assert.equal(r[0].id, "0193c2d4-0000-7000-8000-00000000cdx1");
  assert.equal(r.find((x) => x.type === "native").kind, "thread");
  assert.deepEqual(r.find((x) => x.type === "workspace"), { type: "workspace", ts: t.at(-1).ts, branch: "feat/stream", head: "abc1234" });
  assert.equal(r.cliVersion, "0.77.0");
  assert.equal(r.find((x) => x.type === "quota").windows[0].usedPercent, 41);
  assert.equal(skeleton(r).latest, "Add a progress bar to the export button.");
  assert.deepEqual(r.unknownRecords, { count: 0, types: [] });
});

test("contract: a Codex rollout with a stretch of NUL bytes from a crash still imports every turn", () => {
  const lines = read("codex-rollout-0.77.jsonl").split("\n");
  // A crash mid-write on Windows: a line that starts with NUL bytes, then a torn record, and Codex writing on after it.
  lines.splice(10, 0, `${"\u0000".repeat(4000)}{"timestamp":"2026-12-18T11:09:30.000Z","type":"response_item","payload":{"type":"mess`);
  lines.splice(5, 0, `${"\u0000".repeat(300)}${lines[4]}`);
  const r = fromCodexRollout(lines.join("\n"));
  assert.deepEqual(turns(r).map((x) => x.text), ["Make the CSV exporter stream rows.", "Make the CSV exporter stream rows.", "The exporter now streams rows with pipeline(); a 2M-row report finished in 21 seconds.", "Add a progress bar to the export button.", "Added the progress bar; it reads the X-Total-Rows header."]);
  assert.deepEqual(r.damagedLines, [12], "the torn line is read past and counted");
});

test("contract: an Antigravity session replayed over ACP keeps its turns, id and latest request", () => {
  const a = JSON.parse(read("agy-acp-history.json"));
  const r = fromAcpHistory(a.updates, { sessionId: a.sessionId, cwd: a.cwd, updatedAt: a.updatedAt, tool: "agy" });
  assert.deepEqual(turns(r).map((x) => [x.role, x.text]), [["user", "Make the CSV exporter stream rows."], ["assistant", "The exporter now streams rows."], ["user", "Add a progress bar to the export button."], ["assistant", "Added the progress bar."]]);
  assert.ok(turns(r).every((x) => ISO.test(x.ts)));
  assert.equal(r.find((x) => x.type === "native").id, "agy-0000-1111");
  assert.equal(skeleton(r).latest, "Add a progress bar to the export button.");
  assert.deepEqual(r.unknownRecords, { count: 0, types: [] });
});

/** Today's log with records of kinds no import knows yet, as a vendor update might add them. */
function changedClaude() {
  const extra = [
    { type: "session-insight", timestamp: "2026-12-18T10:30:00.000Z", insight: "x" },
    { type: "session-insight", timestamp: "2026-12-18T10:31:00.000Z", insight: "y" },
    { type: "assistant", timestamp: "2026-12-18T10:32:00.000Z", sessionId: "6f1c2d3e-0000-4000-8000-00000000c1a0", message: { role: "assistant", content: [{ type: "text", text: "Also added a cancel link." }, { type: "video_clip", url: "u" }] } }
  ];
  return read("claude-code-2.1.jsonl") + extra.map((x) => JSON.stringify(x)).join("\n") + "\n";
}
function changedCodex() {
  const extra = [
    { timestamp: "2026-12-18T11:40:00.000Z", type: "response_item", payload: { type: "image_generation_call", id: "ig1" } },
    { timestamp: "2026-12-18T11:41:00.000Z", type: "event_msg", payload: { type: "voice_transcript", text: "hi" } },
    { timestamp: "2026-12-18T11:42:00.000Z", type: "thread_renamed", payload: { name: "x" } },
    { payload: { role: "assistant", type: "message", content: [{ type: "output_text", text: "Renamed the export button." }] }, type: "response_item", timestamp: "2026-12-18T11:43:00.000Z" }
  ];
  return read("codex-rollout-0.77.jsonl") + extra.map((x) => JSON.stringify(x)).join("\n") + "\n";
}

test("records of a kind cli-baton doesn't know are counted and named once, and the rest still imports", () => {
  const c = fromClaudeCode(changedClaude());
  assert.equal(turns(c).length, 7, "every turn, including the new one after the unknown records");
  assert.deepEqual(c.unknownRecords, { count: 3, types: ["session-insight", "assistant content video_clip"] });
  assert.equal(unknownNote(c.unknownRecords), "3 records of a kind cli-baton doesn't know yet were skipped: session-insight, assistant content video_clip");
  const x = fromCodexRollout(changedCodex());
  assert.equal(turns(x).at(-1).text, "Renamed the export button.");
  assert.deepEqual(x.unknownRecords, { count: 3, types: ["event_msg voice_transcript", "response_item image_generation_call", "thread_renamed"] });
  const a = fromAcpHistory([{ sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } }, { sessionUpdate: "usage_update", used: 3 }, { sessionUpdate: "hologram_update", x: 1 }], { tool: "agy" });
  assert.deepEqual(a.unknownRecords, { count: 1, types: ["hologram_update"] });
  assert.equal(unknownNote({ count: 0, types: [] }), null);
  assert.equal(unknownNote({ count: 1, types: ["x"] }), "1 record of a kind cli-baton doesn't know yet was skipped: x");
});

test("the import says it once, in its warnings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "contract-gw-"));
  const gw = await createGateway({ detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: {} } });
  try {
    const r = gw.sessions.import(changedClaude(), { from: "claude", id: "imp-1" });
    assert.equal(r.unknownRecords.count, 3);
    assert.equal(r.warnings.filter((w) => /doesn't know yet/.test(w)).length, 1);
    assert.match(r.warnings.find((w) => /doesn't know yet/.test(w)), /^3 records of a kind cli-baton doesn't know yet were skipped: session-insight, assistant content video_clip$/);
    const clean = gw.sessions.import(read("codex-rollout-0.77.jsonl"), { from: "codex", id: "imp-2" });
    assert.deepEqual(clean.warnings.filter((w) => /doesn't know yet/.test(w)), []);
  } finally { await gw.close(); }
});

/** A home folder with one Claude Code log and one Codex rollout, laid out where each CLI writes them. */
function fakeHome({ claude, codex }) {
  const home = mkdtempSync(join(tmpdir(), "contract-home-"));
  const cdir = join(home, ".claude", "projects", "-work-widget");
  mkdirSync(cdir, { recursive: true });
  const cfile = join(cdir, "6f1c2d3e-0000-4000-8000-00000000c1a0.jsonl");
  writeFileSync(cfile, claude);
  // An older log next to it must not be the one read.
  writeFileSync(join(cdir, "older.jsonl"), read("claude-code-2.1.jsonl"));
  utimesSync(join(cdir, "older.jsonl"), new Date("2026-01-01"), new Date("2026-01-01"));
  const xdir = join(home, ".codex", "sessions", "2026", "12", "18");
  mkdirSync(xdir, { recursive: true });
  const xfile = join(xdir, "rollout-2026-12-18T11-00-00-0193c2d4.jsonl");
  writeFileSync(xfile, codex);
  return { home, cfile, xfile, env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex") } };
}
const hash = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");

test("doctor's log check: the newest Claude Code and Codex logs, read only, with unknown kinds and the CLI version named", () => {
  const h = fakeHome({ claude: changedClaude(), codex: changedCodex() });
  const before = [hash(h.cfile), statSync(h.cfile).mtimeMs, hash(h.xfile), statSync(h.xfile).mtimeMs];
  const res = logHealth(h.env);
  assert.deepEqual(res.filter((x) => x.found).map((x) => [x.tool, x.version, x.turns, x.unknown.count]), [["claude", "2.1.40", 7, 3], ["codex", "0.77.0", 5, 3]]);
  assert.equal(res[0].file, h.cfile);
  const lines = logHealthLines(res);
  assert.match(lines[0], /^! Claude Code log \(version 2\.1\.40\), .*: 3 records of a kind cli-baton doesn't know yet were skipped: session-insight, assistant content video_clip\. Its format may have changed; handoffs still use the 7 turns it could read\.$/);
  assert.match(lines[1], /^! Codex log \(version 0\.77\.0\), .*: 3 records of a kind cli-baton doesn't know yet were skipped:/);
  assert.deepEqual([hash(h.cfile), statSync(h.cfile).mtimeMs, hash(h.xfile), statSync(h.xfile).mtimeMs], before, "the logs are never changed");
  const ok = fakeHome({ claude: read("claude-code-2.1.jsonl"), codex: read("codex-rollout-0.77.jsonl") });
  assert.match(logHealthLines(logHealth(ok.env))[0], /^✓ Claude Code log \(version 2\.1\.40\), .*: cli-baton knows every kind of record in it \(6 turns read\)$/);
  const none = mkdtempSync(join(tmpdir(), "contract-empty-"));
  assert.deepEqual(logHealthLines(logHealth({ HOME: none, USERPROFILE: none })), ["· Claude Code log: none found on this machine", "· Codex log: none found on this machine", "· Antigravity log: none found on this machine", "· OpenCode log: none found on this machine", "· Gemini CLI log: none found on this machine", "· Pi log: none found on this machine"]);
});

test("cli: doctor prints the log check from a home folder it is pointed at", () => {
  const h = fakeHome({ claude: changedClaude(), codex: read("codex-rollout-0.77.jsonl") });
  const r = spawnSync(process.execPath, [CLI, "doctor"], { encoding: "utf8", cwd: h.home, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_TEST_CONTEXT: "", ...h.env } });
  assert.match(r.stdout, /The agents' newest logs \(read only, never changed\):/);
  assert.match(r.stdout, /! Claude Code log \(version 2\.1\.40\).*session-insight, assistant content video_clip/);
  assert.match(r.stdout, /✓ Codex log \(version 0\.77\.0\).*knows every kind of record/);
});

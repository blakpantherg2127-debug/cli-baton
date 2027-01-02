// Codex sessions compacted by OpenAI's servers (D-176): the rollout's `compacted` row has an empty
// message and an encrypted summary only OpenAI can read. The import rebuilds a readable stand-in,
// marked as one. The fixture is in the real rollout shape, with no real user content.
// Temporary folders only; never the real home folder or the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fromCodexRollout, unknownNote, codexCompaction, firstMeaningfulLine, CODEX_STAND_IN } from "../src/spec.js";
import { createGateway, estimateTokens } from "../src/index.js";
import { fakeAdapter, testGatewayOptions } from "../src/testing/index.js";
import { buildSkeleton, isCompactSummary } from "../src/handoff.js";
import { logTurns, resolveHistory, selectTurns } from "../src/history.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/vendor-logs/codex-rollout-remote-compaction.jsonl", import.meta.url));
const text = () => readFileSync(FIXTURE, "utf8");
const GOAL = "Add rate limiting to the /export endpoint: 10 requests a minute per API key.";
const LATEST = "Now add a test for the 429 response and its Retry-After header.";

test("a rollout OpenAI's servers compacted: goal, latest request and a marked stand-in, with no unknown-record warning", () => {
  const r = fromCodexRollout(text());
  assert.equal(unknownNote(r.unknownRecords), null, "the encrypted compaction item is a kind cli-baton knows");
  const turns = r.filter((x) => x.type === "turn");
  assert.equal(r.find((x) => x.type === "note" && x.kind === "goal")?.text, GOAL);
  assert.equal(turns.filter((t) => t.role === "user").at(-1).text, LATEST);
  const stand = turns.find((t) => t.compaction === "codex-encrypted");
  assert.ok(stand, "a stand-in turn where the compaction was");
  assert.equal(stand.role, "system");
  assert.equal(stand.ts, "2026-12-20T14:05:01.000Z");
  assert.ok(stand.text.startsWith(CODEX_STAND_IN), "marked as rebuilt");
  assert.ok(isCompactSummary(stand), "the handoff treats it as a compaction summary, not as facts");
  // What the user asked, as Codex kept it; injected instructions are left out.
  assert.match(stand.text, /- Use the existing Redis client instead of memory, so it works across instances\./);
  assert.doesNotMatch(stand.text, /AGENTS\.md|environment_context|permissions instructions|gAAAAB/);
  // The conversation before it: words in full, a line per tool call, the first meaningful line of its output.
  assert.match(stand.text, /Assistant: The \/export route is in src\/routes\/export\.js\. I'll add a token-bucket limiter keyed by the API key, kept in memory\./);
  assert.match(stand.text, /→ shell: bash -lc npm test\n {4}# pass 57/);
  assert.match(stand.text, /Switched the limiter to the shared Redis client/, "the last reply before the compaction");
  // Turns before the compaction are still in the rollout, in order.
  assert.deepEqual(turns.map((t) => t.role), ["user", "assistant", "user", "assistant", "system", "user", "assistant"]);
});

test("the handoff keeps the goal and the latest request, and the stand-in adds no facts of its own", async () => {
  const gw = await createGateway(testGatewayOptions({ targets: {} }));
  try {
    gw.sessions.import(text(), { from: "codex", id: "codex-0194a1b2" });
    const h = await gw.sessions.handoff("codex-0194a1b2");
    assert.equal(h.sections.goal, GOAL);
    assert.match(h.sections.latest, /Now add a test for the 429 response/);
    for (const sec of ["decisions", "facts", "done"]) for (const it of h.sections[sec] ?? []) assert.doesNotMatch(it, /^(?:User|Assistant):|rebuilt from what's readable/);
  } finally { await gw.close(); }
});

test("in a prompt, the stand-in is left out when the turns it repeats are there", async () => {
  const a = fakeAdapter({ id: "a" });
  const gw = await createGateway(testGatewayOptions({ targets: { a: { adapter: "a" } }, adapters: [a] }));
  try {
    gw.sessions.import(text(), { from: "codex", id: "codex-0194a1b2" });
    await gw.run("@a", "Carry on.", { sessionId: "codex-0194a1b2" });
    const req = a.requests[0];
    const prompt = [req.system ?? "", ...req.messages.map((m) => String(m.content))].join("\n");
    assert.doesNotMatch(prompt, /rebuilt from what's readable/);
    assert.match(prompt, /Use the existing Redis client/);
  } finally { await gw.close(); }
});

test("a rollout that starts at the compaction: the stand-in is all there is, so the goal comes from it", async () => {
  const lines = text().split("\n").filter(Boolean);
  const at = lines.findIndex((l) => l.includes('"type":"compacted"'));
  const trimmed = [lines[0], ...lines.slice(at)].join("\n") + "\n";
  const r = fromCodexRollout(trimmed);
  assert.ok(r.find((t) => t.compaction === "codex-encrypted"));
  const a = fakeAdapter({ id: "a" });
  const gw = await createGateway(testGatewayOptions({ targets: { a: { adapter: "a" } }, adapters: [a] }));
  try {
    gw.sessions.import(trimmed, { from: "codex", id: "codex-trimmed" });
    const h = await gw.sessions.handoff("codex-trimmed");
    assert.equal(h.sections.goal, GOAL, "the first message Codex kept");
    await gw.run("@a", "Carry on.", { sessionId: "codex-trimmed" });
    const req = a.requests[0];
    assert.match([req.system ?? "", ...req.messages.map((m) => String(m.content))].join("\n"), /rebuilt from what's readable/);
  } finally { await gw.close(); }
});

test("the stand-in stays within about 12k tokens, newest first, and always keeps the last reply whole", () => {
  const convo = [];
  for (let i = 0; i < 400; i++) convo.push({ role: i % 2 ? "assistant" : "user", text: `Step ${i}: ${"word ".repeat(120)}` });
  const last = `Final answer: ${"detail ".repeat(20000)}`;
  convo.push({ role: "assistant", text: last });
  const p = { message: "", replacement_history: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Do it." }] }, { type: "compaction", encrypted_content: "x" }] };
  const t = codexCompaction(p, convo, "2026-12-20T00:00:00Z");
  assert.ok(t.text.includes(last), "the last reply, whole, even past the budget");
  assert.doesNotMatch(t.text, /Step 0:/, "the oldest part is what's left out");
  const small = codexCompaction(p, convo.slice(0, -1), "2026-12-20T00:00:00Z");
  assert.ok(estimateTokens(small.text) <= 12600, `${estimateTokens(small.text)} tokens`);
  assert.match(small.text, /Step 399:/);
  // A row with no encrypted summary (older versions) and an empty message rebuilds nothing.
  assert.equal(codexCompaction({ message: "", replacement_history: [] }, convo, "t"), null);
});

test("a compaction Codex did itself keeps its readable summary", () => {
  const t = codexCompaction({ message: "The user wants rate limiting; Redis is used.", replacement_history: [] }, [], "2026-12-20T00:00:00Z");
  assert.equal(t.text, "Summary of the earlier conversation (Codex's own):\nThe user wants rate limiting; Redis is used.");
  assert.ok(isCompactSummary(t));
});

test("a tool output's first meaningful line skips blank lines, punctuation and npm's script echo", () => {
  assert.equal(firstMeaningfulLine("\n\n> app@1.0.0 test\n> node --test\n\n# pass 3\n"), "# pass 3");
  assert.equal(firstMeaningfulLine("---\n}\nError: boom"), "Error: boom");
  assert.equal(firstMeaningfulLine(""), "");
});

test("hist: the stand-in has its own turn number, and every turn before the compaction is there word for word", () => {
  const turns = logTurns("codex", text());
  assert.equal(turns[4].role, "system");
  assert.ok(turns[4].text.startsWith(CODEX_STAND_IN));
  const before = selectTurns(turns, { grep: "token-bucket" }).turns;
  assert.equal(before[0].n, 2);
  assert.equal(before[0].text, "The /export route is in src/routes/export.js. I'll add a token-bucket limiter keyed by the API key, kept in memory.");
  assert.equal(turns[0].tools[0].output.trim(), 'src/routes/export.js:12:router.get("/export", exportHandler)');
});

test("hist reads the compacted rollout from Codex's folder by its thread id", async () => {
  const h = mkdtempSync(join(tmpdir(), "cmp-home-"));
  const day = join(h, ".codex", "sessions", "2026", "12", "20");
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, "rollout-2026-12-20T14-00-00-0194a1b2-0000-7000-8000-0000000rc001.jsonl"), text());
  const gw = await createGateway(testGatewayOptions({ targets: {}, env: { HOME: h } }));
  try {
    const hist = await resolveHistory(gw, "0194a1b2", { cwd: h, env: { HOME: h } });
    assert.equal(hist.from, "log");
    assert.equal(hist.turns.length, 7);
    assert.ok(buildSkeleton({ turns: hist.turns, notes: [], workspace: null }).goal);
  } finally { await gw.close(); }
});

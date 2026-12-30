// A long session handed over (D-359): measured for real, the raw turns were nearly all of it (360,265 of
// 372,269 tokens after 908 turns). The newest turns go whole, up to about 12,000 tokens, always with the
// person's last request and any correction after it; the older ones go to a file beside the hand-over.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway } from "../src/index.js";
import { estimateTokens } from "../src/tokens.js";

const caps = { contextWindow: 400000, maxOutput: 32000, tokenFamily: "generic" };
const filler = (i) => `Turn ${i}: I opened src/report/part${i % 40}.js and read how the rows are built. ` + "The loop walks each row, formats its cells and appends them to the buffer, and nothing in it touches the totals. ".repeat(18);

async function compile(turns) {
  const dir = mkdtempSync(join(tmpdir(), "budget-")), state = join(dir, ".clibaton");
  const gw = await createGateway({ detect: false, stateDir: state, sharedStateDir: false, env: { PATH: process.env.PATH ?? "" }, config: { targets: { next: { adapter: "codex", provider: "p" } } } });
  try {
    gw.sessionStore.append("long", { type: "meta", id: "long", createdAt: 1, mode: "agent", cwd: dir }, ...turns.map(([role, text]) => ({ type: "turn", role, text, ...(role === "assistant" ? { target: "claude" } : {}) })));
    const session = gw.sessionStore.load("long");
    const c = await gw.compileFor({ target: { id: "next", adapter: "codex" }, caps, req: { user: "Finish the task.", history: [] }, system: null, memory: null, session, native: {}, opts: { mode: "agent", cwd: dir } });
    const raw = c.trace.sources.filter((s) => /^turn-\d+$/.test(s.id) && s.tokens > 0);
    const sent = [c.system, ...c.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))].join("\n");
    return { c, raw, sent, dir, state };
  } finally { await gw.close(); }
}

test("a long hand-over sends the newest turns whole, up to about 12,000 tokens, and puts the rest in a file", async () => {
  const turns = [["user", "Build the CSV export for the reports page, with one row per order."]];
  for (let i = 1; i < 400; i++) {
    if (i === 50) turns.push(["user", "We decided to write the file as a stream, because the reports can have a million rows."]);
    else if (i === 120) turns.push(["user", "Actually, the dates must be ISO 8601, not the US format."]);
    else if (i === 300) turns.push(["assistant", "`npm test` still fails: export.test.js > handles empty rows. Next step: fix the empty-row case in src/report/export.js."]);
    else if (i === 380) turns.push(["user", "Now add a totals row at the bottom of the export."]);
    else if (i === 392) turns.push(["user", "No, the totals go on a separate sheet, not at the bottom."]);
    else turns.push(["assistant", filler(i)]);
  }
  const before = turns.reduce((a, [, t]) => a + estimateTokens(t), 0);
  const { c, raw, sent, dir, state } = await compile(turns);
  const rawTokens = raw.reduce((a, s) => a + s.tokens, 0);
  const forced = raw.filter((s) => Number(s.id.slice(5)) < 380).reduce((a, s) => a + s.tokens, 0);
  assert.ok(rawTokens - forced <= 12000, `raw turns ${rawTokens} tokens`);
  assert.ok(c.tokens < before / 10, `sent ${c.tokens} of ${before} tokens`);
  if (process.env.SHOW_TOKENS) console.log(`before ${before}, after ${c.tokens}`);
  // Nothing needed is lost: the request, the decision, the correction, the open failure, the last request
  // and the correction after it are each still in what is sent.
  for (const s of [/CSV export for the reports page/, /write the file as a stream/, /ISO 8601/, /handles empty rows/, /totals row at the bottom/, /separate sheet/]) assert.match(sent, s);
  assert.ok(raw.some((s) => s.id === "turn-380") && raw.some((s) => s.id === "turn-392"), "the last request and the correction after it go whole");
  // The older turns: one line says where they are and what they hold, and the file has every one of them.
  const line = /Turns 1 to (\d+) of this session[^\n]*\.clibaton\/earlier\/long\.md/.exec(sent);
  assert.ok(line, "a line says where the older turns are");
  const file = join(state, "earlier", "long.md");
  assert.ok(existsSync(file));
  const text = readFileSync(file, "utf8");
  assert.match(text, /^## Turn 1 \(user\)\nBuild the CSV export/m);
  assert.match(text, /Turn 299: I opened/);
  assert.ok(dir);
});

test("the recorded hand-overs that fit are sent as before: every turn whole, and no file", async () => {
  // A short hand-over of the kind recorded today (Codex to Claude Code, 3 turns).
  const turns = [["user", "Show zero without a sign, everywhere."], ["assistant", "I changed fmt() in src/money.js so zero shows as $0.00."], ["user", "Keep going."]];
  const { raw, state } = await compile(turns);
  assert.equal(raw.length, 3);
  assert.ok(!existsSync(join(state, "earlier")));
});

test("every request of the person reaches the next agent: one line each for those neither the structured part nor the kept turns hold", async () => {
  // Measured on 11 real sessions: 139 of the person's 142 requests were still in what is sent; the other 3 weren't.
  const lost = "Please also put a column with each customer's region code right after the order number in the export file, in the same order as the table on page 2 of the 2026 reports, with 3 letters each and nothing else in it.";
  const turns = [["user", "Build the CSV export for the reports page, with one row per order."]];
  for (let i = 1; i < 400; i++) {
    if (i === 200) turns.push(["user", lost]);
    else if (i === 380) turns.push(["user", "Now add a totals row at the bottom of the export."]);
    else turns.push(["assistant", filler(i)]);
  }
  const { sent, raw } = await compile(turns);
  assert.ok(!raw.some((s) => s.id === "turn-200"), "the request's own turn is left out");
  const list = /Earlier requests from the person[^\n]*\n((?:- [^\n]*\n?)+)/.exec(sent);
  assert.ok(list, "a list of the requests that aren't above");
  const lines = list[1].trim().split("\n");
  assert.equal(lines.length, 1, list[1]);
  assert.ok(lines[0].startsWith("- Please also put a column with each customer's region code") && lines[0].length <= 202, lines[0]);
  assert.ok(!/Build the CSV export/.test(list[1]), "a request the structured part holds isn't listed again");
});

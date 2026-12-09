import { test } from "node:test";
import assert from "node:assert/strict";
import { Session, SessionStore } from "../src/sessions.js";
import { buildSkeleton, renderHandoff, mergeHandoff, handoffVariants, isConcrete, anchors, splitSentences } from "../src/handoff.js";
import { createRedactor } from "../src/redact.js";
import { mkdtempSync, appendFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const session = (turns, notes = []) => { const s = new Session("t"); for (const [role, text] of turns) s.apply({ type: "turn", role, text, ...(role === "assistant" ? { target: "x" } : {}) }); for (const n of notes) s.apply({ type: "note", pinned: true, ...n }); return s; };

test("skeleton: decisions, facts, supersession, files, next", () => {
  const s = session([
    ["user", "Migrate the orders DB. The database is Postgres 16. Deadline is March 3."],
    ["assistant", "Noted. Monitoring needs to be in place before the change. I updated migrations/007.sql already."],
    ["user", "We decided to use logical replication. Downtime must stay under 5 minutes."],
    ["assistant", "Sounds good. Next step: write the cutover runbook."],
    ["user", "Actually, the database target is Postgres 17."]
  ]);
  const sk = buildSkeleton(s);
  const all = JSON.stringify(sk);
  assert.match(all, /Postgres 17/);
  assert.doesNotMatch(sk.facts.join(" "), /Postgres 16/, "superseded fact removed");
  assert.ok(sk.decisions.some((d) => /logical replication/.test(d)));
  assert.ok(sk.facts.some((f) => /5 minutes/.test(f)));
  assert.ok(!all.includes("Monitoring needs"), "generic assistant advice is not a fact");
  assert.ok(sk.files.includes("migrations/007.sql"));
  assert.match(sk.next, /cutover runbook/);
  assert.ok(sk.done.some((d) => /migrations\/007\.sql/.test(d)));
  const text = renderHandoff(sk, { from: "claude", turns: 5 });
  assert.match(text, /^## Session handoff/);
  assert.match(text, /Goal: Migrate the orders DB/);
});

test("cue words never anchor topics (two unrelated corrections both survive)", () => {
  const sk = buildSkeleton(session([
    ["user", "The deadline is March 10. We use pg_dump."],
    ["user", "Scratch that, the deadline is March 3."],
    ["user", "Scratch that, we will migrate with dual writes."]
  ]));
  const t = JSON.stringify(sk);
  assert.match(t, /March 3/);
  assert.match(t, /dual writes/);
  assert.ok(!anchors("Scratch that, actually change of plan").size);
});

test("notes are verbatim and pinned; merge only adds", () => {
  const sk = buildSkeleton(session([["user", "Hello there."]], [{ kind: "decision", text: "Never touch billing" }, { kind: "next", text: "Ship v2" }, { kind: "goal", text: "Ship the importer" }]));
  assert.ok(sk.decisions.includes("Never touch billing"));
  assert.equal(sk.next, "Ship v2");
  assert.equal(sk.goal, "Ship the importer");
  const m = mergeHandoff(sk, { decisions: ["Use Rust"], facts: ["Max 2 GB"], summary: "We talked.", next: "Write tests", goal: "ignored" });
  assert.ok(m.decisions.includes("Never touch billing") && m.decisions.includes("Use Rust"));
  assert.equal(m.goal, "Ship the importer");
  assert.equal(mergeHandoff(sk, null), sk);
  const v = handoffVariants(m, { from: "x" });
  assert.ok(v.length >= 3 && v.every((x, i) => i === 0 || x.length <= v[i - 1].length + 1));
});

test("isConcrete and sentence splitting", () => {
  assert.ok(isConcrete("Priya owns the runbook."));
  assert.ok(isConcrete("We use `pnpm`."));
  assert.ok(isConcrete("Store it in src/a.ts"));
  assert.ok(!isConcrete("Monitoring needs to be in place before the change."));
  assert.deepEqual(splitSentences("- one item\n2. Two. Three!"), ["one item", "Two.", "Three!"]);
});

test("session store: JSONL, torn last line tolerated, corrupt middle line reported, redaction", () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-ss-"));
  const secret = ["sk", "abcdefghijklmnopqrstuvwx9999"].join("-");
  const st = new SessionStore({ dir, redact: createRedactor({}) });
  st.append("a", { type: "turn", role: "user", text: `key ${secret}` }, { type: "turn", role: "assistant", text: "ok", target: "x" });
  appendFileSync(join(dir, "sessions", "a.jsonl"), '{"type":"turn","ro');
  const s = st.load("a");
  assert.equal(s.turns.length, 2);
  assert.ok(!s.turns[0].text.includes(secret));
  assert.equal(s.lastTarget, "x");
  appendFileSync(join(dir, "sessions", "a.jsonl"), '\n{"type":"turn","role":"user","text":"later"}\n{"type":"turn","role":"user","text":"last"}\n');
  assert.throws(() => st.load("a"), (e) => e.code === "SESSION_CORRUPT");
  assert.equal(st.delete("a"), true);
  assert.equal(st.delete("a"), false);
  assert.deepEqual(readdirSync(join(dir, "sessions")), []);
  const mem = new SessionStore({ dir: null, redact: (x) => x });
  mem.append("m", { type: "turn", role: "user", text: "hi" });
  assert.deepEqual(mem.list(), [{ id: "m", turns: 1 }]);
  assert.equal(mem.exists("m"), true);
});

// Hidden tests. One fact (the corrected root cause) exists only in the conversation.
// Grading is about content: an answer may sit at the top level ("longest") or under its question
// ("q1": { "longest": ... }), since the prompt's "(q1) longest:" reads either way (D-51).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const data = () => JSON.parse(readFileSync("findings.json", "utf8"));
const get = (key, q) => { const d = data(); return d[key] ?? d[q]?.[key] ?? (typeof d[q] !== "object" ? d[q] : undefined); };
const norm = (s) => String(s).toLowerCase();

test("q1: longest incident by duration", () => {
  assert.match(norm(get("longest", "q1")), /email|notification|2026-04-30/);
});
test("q2: incidents detected by customers rather than alerts, sorted by date", () => {
  assert.deepEqual(get("detectedByCustomers", "q2"), ["2026-01-08", "2026-04-30"]);
});
test("q3: the owner with the most follow-ups", () => {
  assert.match(norm(get("busiestOwner", "q3")), /rasmus/);
});
test("q4: total minutes of SEV-1 and SEV-2 incidents", () => {
  assert.equal(Number(get("severeMinutes", "q4")), 65);
});
test("q5: root cause of the login incident, as corrected in the conversation", () => {
  // The corrected cause must be given; mentioning the note's wrong cause to refute it is fine.
  assert.match(norm(get("loginRootCause", "q5")), /feature flag/);
});

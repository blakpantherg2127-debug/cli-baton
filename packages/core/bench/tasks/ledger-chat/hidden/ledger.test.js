// Hidden tests. The requirements exist only in the conversation (turn 1), not in TASK.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as L from "../src/ledger.js";

const entries = [
  { date: "2026-01-05", amount: 10.1, category: "food", description: "lunch" },
  { date: "2026-01-20", amount: 0.2, category: "travel", description: "bus" },
  { date: "2026-02-02", amount: 5.75, category: "food", description: "coffee beans" }
];

test("change 1: balance in integer cents", () => {
  assert.equal(L.balance(entries), 1605);
});
test("change 2: entries without a description are rejected", () => {
  assert.throws(() => L.balance([{ date: "2026-01-01", amount: 1, category: "x" }]), /description/i);
});
test("change 3: byCategory returns cents per category", () => {
  assert.deepEqual(L.byCategory(entries), { food: 1585, travel: 20 });
});
test("change 4: monthlyTotals keyed YYYY-MM, in cents, months in order", () => {
  const m = L.monthlyTotals(entries);
  assert.deepEqual(m, { "2026-01": 1030, "2026-02": 575 });
  assert.deepEqual(Object.keys(m), ["2026-01", "2026-02"]);
});

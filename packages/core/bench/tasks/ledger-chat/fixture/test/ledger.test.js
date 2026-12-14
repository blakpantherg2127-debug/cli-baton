import { test } from "node:test";
import assert from "node:assert/strict";
import { balance } from "../src/ledger.js";

test("sums a simple ledger", () => {
  assert.equal(Math.round(balance([{ amount: 2 }, { amount: 3 }])), 5);
});

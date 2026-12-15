// Hidden tests. The holiday rule exists only in the conversation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { daysBetween, addBusinessDays } from "../src/dates.js";
import { HOLIDAYS } from "../src/holidays.js";

test("daysBetween is a whole number across a DST change", () => {
  assert.equal(daysBetween("2026-03-07", "2026-03-09"), 2);
  assert.equal(daysBetween("2026-10-31", "2026-11-02"), 2);
});
test("addBusinessDays skips weekends", () => {
  assert.equal(addBusinessDays("2026-05-08", 1), "2026-05-11"); // Fri + 1 -> Mon
  assert.equal(addBusinessDays("2026-05-04", 5), "2026-05-11");
});
test("holidays from src/holidays.js are skipped (conversation-only requirement)", () => {
  assert.ok(HOLIDAYS.includes("2026-12-25") && HOLIDAYS.includes("2027-01-01"));
  assert.equal(addBusinessDays("2026-12-24", 1), "2026-12-28"); // Thu + 1: Fri 25th is a holiday
  assert.equal(addBusinessDays("2026-12-31", 1), "2027-01-04"); // Thu + 1: Jan 1 holiday, then weekend
});

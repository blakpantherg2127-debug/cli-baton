// Hidden tests. TASK.md says pages are 0-based; the user corrected that to 1-based in the
// conversation, so the correction must win.
import { test } from "node:test";
import assert from "node:assert/strict";
import { paginate } from "../src/list.js";

const items = Array.from({ length: 45 }, (_, i) => i + 1);
test("pages are 1-based (the correction from the conversation)", () => {
  const p = paginate(items, 1, 20);
  assert.deepEqual(p.items, items.slice(0, 20));
  assert.equal(p.page, 1);
});
test("totals and hasNext", () => {
  const p = paginate(items, 3, 20);
  assert.deepEqual(p.items, [41, 42, 43, 44, 45]);
  assert.equal(p.total, 45);
  assert.equal(p.pages, 3);
  assert.equal(p.hasNext, false);
  assert.equal(paginate(items, 2, 20).hasNext, true);
});
test("size defaults to 20 and is capped at 100", () => {
  assert.equal(paginate(items, 1).items.length, 20);
  assert.equal(paginate(Array.from({ length: 300 }, (_, i) => i), 1, 500).items.length, 100);
});
test("a page out of range throws a RangeError (conversation-only requirement)", () => {
  assert.throws(() => paginate(items, 0, 20), RangeError);
  assert.throws(() => paginate(items, 4, 20), RangeError);
});

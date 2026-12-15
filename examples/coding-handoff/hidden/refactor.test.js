// Hidden tests: copied into the repo only after the agents finish, to judge whether the whole
// task was completed. The agents never see this file.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as inv from "../src/inventory.js";
import * as tax from "../src/tax.js";

const items = [{ price: 10.005, qty: 2 }, { price: 3.333, qty: 3 }];

test("step 1: calc is renamed to computeTotals", () => {
  assert.equal(typeof inv.computeTotals, "function");
  assert.equal(inv.calc, undefined);
  assert.equal(Math.round(inv.orderTotal({ items: [{ price: 10, qty: 2 }, { price: 5, qty: 1 }], taxRate: 0.1 }) * 100) / 100, 27.5);
});

test("step 2: applyTax lives in src/tax.js", () => {
  assert.equal(typeof tax.applyTax, "function");
  assert.equal(tax.applyTax(100, 0.2), 20);
});

test("step 3: values are rounded to 2 decimals via round2", () => {
  assert.equal(typeof tax.round2, "function");
  assert.equal(tax.round2(1.005 * 1000) / 1000 >= 0, true);
  const t = inv.computeTotals(items, 0.0725);
  for (const k of ["subtotal", "tax", "total"]) assert.equal(Math.round(t[k] * 100) / 100, t[k], `${k} is rounded`);
  assert.equal(t.subtotal, 30.01);
});

test("step 4: input validation", () => {
  assert.throws(() => inv.computeTotals("nope", 0.1), TypeError);
  assert.throws(() => inv.computeTotals([], -0.1), RangeError);
});

test("step 5: summary", () => {
  assert.equal(typeof inv.summary, "function");
  const s = inv.summary(items, 0.0725);
  assert.equal(s.count, 5);
  assert.equal(s.subtotal, 30.01);
  assert.deepEqual(Object.keys(s).sort(), ["count", "subtotal", "tax", "total"]);
});

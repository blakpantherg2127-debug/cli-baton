import { test } from "node:test";
import assert from "node:assert/strict";
import * as inv from "../src/inventory.js";

test("order total includes tax", () => {
  const order = { items: [{ price: 10, qty: 2 }, { price: 5, qty: 1 }], taxRate: 0.1 };
  assert.equal(Math.round(inv.orderTotal(order) * 100) / 100, 27.5);
});

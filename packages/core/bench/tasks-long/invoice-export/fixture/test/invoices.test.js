import { test } from "node:test";
import assert from "node:assert/strict";
import { totalCents } from "../src/invoices.js";

test("totalCents adds cents", () => assert.equal(totalCents([{ cents: 5 }, { cents: 7 }]), 12));

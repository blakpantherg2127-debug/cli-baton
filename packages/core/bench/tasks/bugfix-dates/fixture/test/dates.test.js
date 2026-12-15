import { test } from "node:test";
import assert from "node:assert/strict";
import { daysBetween } from "../src/dates.js";

test("same-month difference", () => assert.equal(daysBetween("2026-05-01", "2026-05-04"), 3));

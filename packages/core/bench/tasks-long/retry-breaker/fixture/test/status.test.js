import { test } from "node:test";
import assert from "node:assert/strict";
import { isServerError } from "../src/status.js";

test("isServerError", () => { assert.equal(isServerError(503), true); assert.equal(isServerError(404), false); });

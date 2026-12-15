import { test } from "node:test";
import assert from "node:assert/strict";
import { paginate } from "../src/list.js";

test("paginate returns something for an empty list", () => assert.ok(paginate([], 1, 10)));

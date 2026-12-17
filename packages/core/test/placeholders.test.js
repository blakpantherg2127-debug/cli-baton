import { test } from "node:test";
import assert from "node:assert/strict";
import { PLACEHOLDER, describePlaceholders } from "../src/placeholders.js";

test("placeholder code is recognised in each language", () => {
  for (const line of [
    '  throw new Error("Not implemented");',
    "  throw new TypeError('not yet implemented: rotate')",
    "        raise NotImplementedError",
    '\tpanic("not implemented")',
    "    todo!()",
    "    unimplemented!(\"rotate\")",
    "  // TODO: implement wrap-around",
    "    # FIXME implement for negative indexes",
    "    throw new UnsupportedOperationException();"
  ]) assert.ok(PLACEHOLDER.test(line), line);
  for (const line of [
    '  throw new Error("index out of range");',
    "  // TODO: rename this later",
    "  const todo = [];",
    "  return implemented;"
  ]) assert.ok(!PLACEHOLDER.test(line), line);
});

test("placeholders are described with file and line, and the rest counted", () => {
  const list = [{ file: "a.js", line: 3, text: 'throw new Error("not implemented")' }, { file: "b.py", line: 9, text: "raise NotImplementedError" }];
  assert.equal(describePlaceholders(list, 1), "a.js:3 `throw new Error(\"not implemented\")`, and 1 more");
});

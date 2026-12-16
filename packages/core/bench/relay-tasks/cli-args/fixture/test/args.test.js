import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/args.js";

const spec = { options: { name: { type: "string", alias: "n" }, verbose: { type: "boolean", alias: "v" } } };

test("long and short options", () => {
  assert.deepEqual(parseArgs(["--name", "Ann", "-v"], spec).options, { name: "Ann", verbose: true });
});

test("positionals", () => {
  assert.deepEqual(parseArgs(["a", "--name=Bo", "b"], spec)._, ["a", "b"]);
});

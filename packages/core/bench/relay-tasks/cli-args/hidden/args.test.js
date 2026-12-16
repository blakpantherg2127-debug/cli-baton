import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, help } from "../src/args.js";
import { ArgError } from "../src/errors.js";

const spec = {
  options: {
    name: { type: "string", alias: "n", required: true, description: "Who to greet" },
    count: { type: "number", default: 1, description: "How many times" },
    verbose: { type: "boolean", alias: "v", description: "Say more" },
    color: { type: "boolean", description: "Use color" }
  },
  commands: { build: { options: { watch: { type: "boolean", alias: "w" }, out: { type: "string", required: true } } } }
};
const errOf = (fn) => { try { fn(); } catch (e) { return e; } assert.fail("expected an ArgError"); };

test("1 long options: space, =, booleans, --no-x, --x=false", () => {
  assert.deepEqual(parseArgs(["--name", "Ann"], spec).options, { name: "Ann", count: 1 });
  assert.equal(parseArgs(["--name=Ann=Bo"], spec).options.name, "Ann=Bo");
  assert.equal(parseArgs(["-n", "A", "--verbose"], spec).options.verbose, true);
  assert.equal(parseArgs(["-n", "A", "--no-color"], spec).options.color, false);
  assert.equal(parseArgs(["-n", "A", "--verbose=false"], spec).options.verbose, false);
});

test("2 short options: alias, groups, last letter takes the value", () => {
  assert.equal(parseArgs(["-n", "Ann"], spec).options.name, "Ann");
  assert.deepEqual(parseArgs(["-vn", "Ann"], spec).options, { name: "Ann", verbose: true, count: 1 });
  const r = parseArgs(["-n", "A", "build", "-wv", "--out", "d"], spec);
  assert.equal(r.options.watch, true);
  assert.equal(r.options.verbose, true);
});

test("3 positionals and --", () => {
  assert.deepEqual(parseArgs(["x", "-n", "A", "y"], spec)._, ["x", "y"]);
  assert.deepEqual(parseArgs(["-n", "A", "--", "-v", "--count", "z"], spec)._, ["-v", "--count", "z"]);
  assert.equal(parseArgs(["-n", "A", "--", "-v"], spec).options.verbose, undefined);
});

test("4 types and defaults; result uses spec names, not aliases", () => {
  const r = parseArgs(["-n", "A", "--count", "3"], spec);
  assert.equal(r.options.count, 3);
  assert.equal(typeof r.options.count, "number");
  assert.equal("n" in r.options, false);
  const e = errOf(() => parseArgs(["-n", "A", "--count", "lots"], spec));
  assert.ok(e instanceof ArgError);
  assert.equal(e.code, "TYPE");
  assert.equal(e.option, "count");
});

test("5 required options are checked after all of argv", () => {
  const e = errOf(() => parseArgs(["--count", "2"], spec));
  assert.equal(e.code, "MISSING");
  assert.equal(e.option, "name");
  assert.equal(parseArgs(["--count", "2", "--name", "late"], spec).options.name, "late");
});

test("6 unknown options, with a suggestion when one is close", () => {
  const e = errOf(() => parseArgs(["-n", "A", "--cout", "2"], spec));
  assert.equal(e.code, "UNKNOWN");
  assert.match(e.message, /Did you mean --count\?$/);
  const far = errOf(() => parseArgs(["-n", "A", "--zzzzzz"], spec));
  assert.equal(far.code, "UNKNOWN");
  assert.doesNotMatch(far.message, /Did you mean/);
  assert.equal(errOf(() => parseArgs(["-n", "A", "-q"], spec)).code, "UNKNOWN");
});

test("7 subcommands: selected by the first matching positional, their options merged", () => {
  const r = parseArgs(["-n", "A", "build", "--out", "dist", "extra"], spec);
  assert.equal(r.command, "build");
  assert.deepEqual(r._, ["extra"]);
  assert.equal(r.options.out, "dist");
  assert.equal(parseArgs(["-n", "A", "other"], spec).command, null);
  assert.equal(errOf(() => parseArgs(["-n", "A", "build"], spec)).code, "MISSING", "the command's required options apply");
  assert.equal(errOf(() => parseArgs(["-n", "A", "--watch"], spec)).code, "UNKNOWN", "command options only after the command");
});

test("8 help: sorted, aligned, aliases, types, required and defaults", () => {
  assert.equal(help({ options: spec.options }), [
    "      --color           Use color",
    "      --count <number>  How many times (default: 1)",
    "  -n, --name <string>   Who to greet (required)",
    "  -v, --verbose         Say more"
  ].join("\n"));
});

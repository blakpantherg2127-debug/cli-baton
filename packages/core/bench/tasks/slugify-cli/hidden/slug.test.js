// Hidden tests for HandoffBench: copied in only after the agents finish.
import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify, uniqueSlug } from "../src/slug.js";

test("step 1: collapses and trims separators", () => {
  assert.equal(slugify("  Hello,   World! "), "hello-world");
  assert.equal(slugify("--a--b--"), "a-b");
});
test("step 2: strips accents", () => {
  assert.equal(slugify("Crème brûlée"), "creme-brulee");
  assert.equal(slugify("Ångström Über"), "angstrom-uber");
});
test("step 3: maxLength at a word boundary", () => {
  assert.equal(slugify("The quick brown fox jumps", { maxLength: 15 }), "the-quick-brown");
  assert.equal(slugify("The quick brown fox", { maxLength: 12 }), "the-quick");
  assert.ok(!slugify("alpha beta gamma", { maxLength: 11 }).endsWith("-"));
  assert.equal(slugify("short", { maxLength: 50 }), "short");
});
test("step 4: uniqueSlug", () => {
  assert.equal(typeof uniqueSlug, "function");
  assert.equal(uniqueSlug("Hello World", []), "hello-world");
  assert.equal(uniqueSlug("Hello World", ["hello-world"]), "hello-world-2");
  assert.equal(uniqueSlug("Hello World", ["hello-world", "hello-world-2"]), "hello-world-3");
});

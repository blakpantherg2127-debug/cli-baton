// Public names a relay's work removes, read from source files at two commits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { jsNames, goNames, pyNames, rustNames, namesReader, removedNames, describeRemoved } from "../src/names.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const sorted = (set) => [...set].sort();

test("names: JavaScript and TypeScript public names", () => {
  const js = [
    "function Denque(a) {}",
    "Denque.prototype.peek = function peek() {",
    "  return this._list[this._head];",
    "};",
    "lunr.Pipeline.prototype.runString = function (str) {};",
    "lunr.Set.complete = function () {};",
    "helper.x = function () {};",
    "exports.parse = parse;",
    "module.exports.format = format;",
    "export async function load() {}",
    "export default class Store {",
    "  get(key) {",
    "    if (key) {",
    "    }",
    "  }",
    "  static from(list) {}",
    "  private hidden() {}",
    "}",
    "export const VERSION = 1;",
    "export { a, b as c };",
    "export interface Options {}",
    "class Internal {",
    "  method() {}",
    "}"
  ].join("\n");
  assert.deepEqual(sorted(jsNames(js)), ["Denque.prototype.peek", "Internal.method", "Options", "Store", "Store.from", "Store.get", "VERSION", "a", "c", "format", "load", "lunr.Pipeline.prototype.runString", "lunr.Set.complete", "parse"]);
});

test("names: Go, Python and Rust public names; private ones aren't read", () => {
  const go = "package list\n\ntype List struct {}\ntype element struct {}\n\nfunc New() *List {}\nfunc (l *List) PushBack(v any) *Element {}\nfunc (l *List) lazyInit() {}\nfunc (e element) Next() {}\nfunc (s Set[T]) Has(v T) bool {}\nfunc helper() {}\n";
  assert.deepEqual(sorted(goNames(go)), ["List", "List.PushBack", "New", "Set.Has"]);
  const py = "import os\n\n\ndef IsCygwin():\n    pass\n\n\ndef _private():\n    pass\n\n\n@decorator\nclass OrderedSet(set):\n    def __init__(self):\n        pass\n\n    def add(self, key):\n        def inner():\n            pass\n\n    def _helper(self):\n        pass\n\n    def __len__(self):\n        pass\n\nX = 1\n\nclass _Hidden:\n    def visible(self):\n        pass\n";
  assert.deepEqual(sorted(pyNames(py)), ["IsCygwin", "OrderedSet", "OrderedSet.__len__", "OrderedSet.add"]);
  const rs = "pub fn run() {}\nfn private() {}\npub struct Queue;\npub(crate) fn crate_only() {}\n    pub async fn method(&self) {}\npub enum Kind {}\npub trait Speak {}\n";
  assert.deepEqual(sorted(rustNames(rs)), ["Kind", "Queue", "Speak", "method", "run"]);
});

test("names: tests, vendored and built files aren't read", () => {
  assert.equal(namesReader("lib/index.js"), jsNames);
  assert.equal(namesReader("pylib/gyp/common.py"), pyNames);
  assert.equal(namesReader("list.go"), goNames);
  assert.equal(namesReader("src/lib.rs"), rustNames);
  for (const f of ["test/a.js", "list_test.go", "pylib/gyp/common_test.py", "node_modules/x/index.js", "dist/x.js", "types/x.d.ts", "x.min.js", "README.md"]) assert.equal(namesReader(f), null, f);
});

test("names: a name gone from every changed file is listed once; one moved to another file isn't", async () => {
  const dir = mkdtempSync(join(tmpdir(), "names-"));
  try {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
    writeFileSync(join(dir, "index.js"), "function Q() {}\nQ.prototype.peek = function () {};\nQ.prototype.peekFront = function () {};\nQ.prototype.moved = function () {};\n");
    mkdirSync(join(dir, "pylib"));
    writeFileSync(join(dir, "pylib", "common.py"), "def IsCygwin():\n    pass\n\n\ndef Other():\n    pass\n");
    writeFileSync(join(dir, "gone.js"), "exports.gone = 1;\n");
    writeFileSync(join(dir, "index.test.js"), "exports.fixture = 1;\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "one");
    const from = git(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "index.js"), "function Q() {}\nQ.prototype.peekFront = function () {};\n");
    writeFileSync(join(dir, "more.js"), "Q.prototype.moved = function () {};\n");
    writeFileSync(join(dir, "pylib", "common.py"), "def is_cygwin():\n    pass\n\n\ndef Other():\n    pass\n");
    rmSync(join(dir, "gone.js"));
    writeFileSync(join(dir, "index.test.js"), "\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "two");
    const gone = await removedNames(dir, from, "HEAD");
    assert.deepEqual(gone, [
      { name: "gone", file: "gone.js" },
      { name: "Q.prototype.peek", file: "index.js" },
      { name: "IsCygwin", file: "pylib/common.py" }
    ]);
    assert.equal(describeRemoved(gone), "gone (gone.js), Q.prototype.peek (index.js), IsCygwin (pylib/common.py)");
    assert.equal(describeRemoved(gone, 1), "gone (gone.js) and 2 more");
    assert.deepEqual(await removedNames(dir, from, from), []);
    assert.deepEqual(await removedNames(dir, null, "HEAD"), []);
    assert.deepEqual(await removedNames(dir, "no-such-rev", "HEAD"), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

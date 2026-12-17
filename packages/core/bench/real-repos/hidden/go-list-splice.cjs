// Hidden acceptance check for go-list-splice: the cases the goal asks for that the visible check leaves out.
// It is a Go test that uses the module only through its exported API, run from a temporary module
// outside the project (a replace directive points at the project), so nothing is written inside it.
const { mkdtempSync, writeFileSync, rmSync } = require("fs");
const { join, resolve } = require("path");
const { tmpdir } = require("os");
const { spawnSync } = require("child_process");
const TEST = "package check\n\nimport (\n\t\"testing\"\n\n\t\"example.com/container/list\"\n)\n\nfunc build(n int) (*list.List, []*list.Element) {\n\tl := list.New()\n\tvar es []*list.Element\n\tfor i := 1; i <= n; i++ {\n\t\tes = append(es, l.PushBack(i))\n\t}\n\treturn l, es\n}\n\nfunc values(l *list.List) []any {\n\tvar v []any\n\tfor e := l.Front(); e != nil; e = e.Next() {\n\t\tv = append(v, e.Value)\n\t}\n\treturn v\n}\n\nfunc backwards(l *list.List) []any {\n\tvar v []any\n\tfor e := l.Back(); e != nil; e = e.Prev() {\n\t\tv = append(v, e.Value)\n\t}\n\treturn v\n}\n\nfunc same(t *testing.T, what string, got, want []any) {\n\tt.Helper()\n\tif len(got) != len(want) {\n\t\tt.Fatalf(\"%s: got %v, want %v\", what, got, want)\n\t}\n\tfor i := range got {\n\t\tif got[i] != want[i] {\n\t\t\tt.Fatalf(\"%s: got %v, want %v\", what, got, want)\n\t\t}\n\t}\n}\n\nfunc TestSpliceKeepsElements(t *testing.T) {\n\tl, es := build(3)\n\to, os := build(2)\n\tl.Splice(o, es[1])\n\tsame(t, \"values\", values(l), []any{1, 2, 1, 2, 3})\n\tsame(t, \"backwards\", backwards(l), []any{3, 2, 1, 2, 1})\n\tif es[1].Next() != os[0] || os[1].Next() != es[2] {\n\t\tt.Fatal(\"Splice should move the elements themselves, not copies of their values\")\n\t}\n\tl.Remove(os[0])\n\tsame(t, \"after removing a moved element through l\", values(l), []any{1, 2, 2, 3})\n\tif o.Len() != 0 || o.Front() != nil {\n\t\tt.Fatal(\"other should be empty\")\n\t}\n\to.PushBack(9)\n\tsame(t, \"other still works\", values(o), []any{9})\n\t// other is l: nothing changes.\n\tm, _ := build(2)\n\tm.Splice(m, nil)\n\tsame(t, \"Splice of a list into itself\", values(m), []any{1, 2})\n\t// mark is not in l: nothing changes.\n\ta, _ := build(2)\n\tb, bs := build(2)\n\tc, _ := build(1)\n\ta.Splice(c, bs[0])\n\tsame(t, \"a after a mark from another list\", values(a), []any{1, 2})\n\tsame(t, \"c after a mark from another list\", values(c), []any{1})\n\tsame(t, \"b untouched\", values(b), []any{1, 2})\n\t// Into an empty zero List.\n\tvar z list.List\n\td, _ := build(2)\n\tz.Splice(d, nil)\n\tsame(t, \"into a zero List\", values(&z), []any{1, 2})\n\tif z.Len() != 2 {\n\t\tt.Fatalf(\"zero List Len = %d, want 2\", z.Len())\n\t}\n}\n";
const dir = mkdtempSync(join(tmpdir(), "go-check-"));
try {
  writeFileSync(join(dir, "go.mod"), "module check\n\ngo 1.22\n\nrequire example.com/container v0.0.0\n\nreplace example.com/container => " + JSON.stringify(resolve(".")) + "\n");
  writeFileSync(join(dir, "check_test.go"), TEST);
  const r = spawnSync("go", ["test", "-count=1", "."], { cwd: dir, encoding: "utf8", env: { ...process.env, GOWORK: "off", GOFLAGS: "-mod=mod" } });
  process.stdout.write(r.stdout ?? ""); process.stderr.write(r.stderr ?? "");
  if (r.error) console.error(r.error.message);
  process.exitCode = r.status === 0 ? 0 : 1;
} finally { rmSync(dir, { recursive: true, force: true }); }

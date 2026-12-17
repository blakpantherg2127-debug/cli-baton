// Acceptance check for go-list-splice.
// It is a Go test that uses the module only through its exported API, run from a temporary module
// outside the project (a replace directive points at the project), so nothing is written inside it.
const { mkdtempSync, writeFileSync, rmSync } = require("fs");
const { join, resolve } = require("path");
const { tmpdir } = require("os");
const { spawnSync } = require("child_process");
const TEST = "package check\n\nimport (\n\t\"testing\"\n\n\t\"example.com/container/list\"\n)\n\nfunc build(n int) (*list.List, []*list.Element) {\n\tl := list.New()\n\tvar es []*list.Element\n\tfor i := 1; i <= n; i++ {\n\t\tes = append(es, l.PushBack(i))\n\t}\n\treturn l, es\n}\n\nfunc values(l *list.List) []any {\n\tvar v []any\n\tfor e := l.Front(); e != nil; e = e.Next() {\n\t\tv = append(v, e.Value)\n\t}\n\treturn v\n}\n\nfunc backwards(l *list.List) []any {\n\tvar v []any\n\tfor e := l.Back(); e != nil; e = e.Prev() {\n\t\tv = append(v, e.Value)\n\t}\n\treturn v\n}\n\nfunc same(t *testing.T, what string, got, want []any) {\n\tt.Helper()\n\tif len(got) != len(want) {\n\t\tt.Fatalf(\"%s: got %v, want %v\", what, got, want)\n\t}\n\tfor i := range got {\n\t\tif got[i] != want[i] {\n\t\t\tt.Fatalf(\"%s: got %v, want %v\", what, got, want)\n\t\t}\n\t}\n}\n\nfunc TestSplice(t *testing.T) {\n\tl, es := build(3)\n\to := list.New()\n\to.PushBack(10)\n\to.PushBack(11)\n\tl.Splice(o, es[0])\n\tsame(t, \"after Splice after 1\", values(l), []any{1, 10, 11, 2, 3})\n\tif l.Len() != 5 || o.Len() != 0 || o.Front() != nil {\n\t\tt.Fatalf(\"Len = %d and other's Len = %d, want 5 and 0\", l.Len(), o.Len())\n\t}\n\tp := list.New()\n\tp.PushBack(20)\n\tl.Splice(p, nil)\n\tsame(t, \"after Splice at the back\", values(l), []any{1, 10, 11, 2, 3, 20})\n}\n";
const dir = mkdtempSync(join(tmpdir(), "go-check-"));
try {
  writeFileSync(join(dir, "go.mod"), "module check\n\ngo 1.22\n\nrequire example.com/container v0.0.0\n\nreplace example.com/container => " + JSON.stringify(resolve(".")) + "\n");
  writeFileSync(join(dir, "check_test.go"), TEST);
  const r = spawnSync("go", ["test", "-count=1", "."], { cwd: dir, encoding: "utf8", env: { ...process.env, GOWORK: "off", GOFLAGS: "-mod=mod" } });
  process.stdout.write(r.stdout ?? ""); process.stderr.write(r.stderr ?? "");
  if (r.error) console.error(r.error.message);
  process.exitCode = r.status === 0 ? 0 : 1;
} finally { rmSync(dir, { recursive: true, force: true }); }

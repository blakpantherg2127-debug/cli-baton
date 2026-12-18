# The relay's checks on real projects' own history

The last 100 commits (no merges) of each project, each read as if an agent had just made it.
The maintainers accepted every one of them. Each commit's message is read as its goal, so a note the goal explains is left out.

## Checks that refuse a done

| check | go-cmp (100) | itsdangerous (100) |
| --- | --- | --- |
| credential in the code | 0 | 0 |
| build or tool output committed | 0 | 0 |
| editor or patch leftovers | 0 | 0 |
| debugger stop | 0 | 0 |
| very large file | 0 | 0 |
| line endings converted | 0 | 0 |
| file mode disagrees | 0 | 0 |
| path from this machine | 0 | 0 |
| focused test | 0 | 0 |

None fired.

## Notes added to the summary

| check | go-cmp (100) | itsdangerous (100) |
| --- | --- | --- |
| new dependencies | 0 | 0 |
| public names removed | 0 | 0 |
| linter or type check silenced | 0 | 0 |
| credential to review | 0 | 0 |
| CI configuration changed | 4 (4%) | 6 (6%) |
| placeholder code | 1 (1%) | 0 |
| debug output | 0 | 0 |
| files deleted | 7 (7%) | 1 (1%) |
| tests skipped | 0 | 0 |
| whitespace-only files | 0 | 0 |
| commented-out code | 0 | 0 |
| tests that check nothing | 0 | 0 |
| test timeouts or retries | 0 | 0 |
| missing from type declarations | 0 | 0 |
| new files nothing uses | 0 | 0 |
| fixed waits in tests | 0 | 0 |
| notes for later | 8 (8%) | 0 |
| manifest fields changed | 1 (1%) | 0 |
| tests that reach the internet | 0 | 0 |
| unseeded randomness in tests | 0 | 0 |
| new environment variables | 0 | 0 |

## Notes per commit

| project | no note | one note | two or more |
| --- | --- | --- | --- |
| go-cmp | 82% | 15% | 3% |
| itsdangerous | 93% | 7% | 0% |

## Examples of notes

- **go-cmp, manifest fields changed:** 8b52b952 "Use updated new semantics in Go 1.26 (#418)": `{"file":"go.mod","field":"go","from":"1.21","to":"1.26"}`
- **go-cmp, CI configuration changed:** 391980c4 "Support compare functions with SortSlices and SortMaps (#367)": `{"file":".github/workflows/test.yml","status":"M","notes":[]}`
- **go-cmp, CI configuration changed:** 63c2960b "remove xerrors (#292)": `{"file":".github/workflows/test.yml","status":"M","notes":[]}`
- **go-cmp, CI configuration changed:** f59cd614 "Update minimum supported version to go1.11 (#281)": `{"file":".github/workflows/test.yml","status":"M","notes":[]}`
- **go-cmp, notes for later:** 391980c4 "Support compare functions with SortSlices and SortMaps (#367)": `{"file":"cmp/cmpopts/util_test.go","line":138,"text":"// TODO(Go1.22): Use cmp.Compare."}`
- **go-cmp, notes for later:** 4664e24d "Fix printing of types in reporter output (#293)": `{"file":"cmp/compare.go","line":43,"text":"// TODO(≥go1.18): Use any instead of interface{}."}`
- **go-cmp, notes for later:** 3a98a11b "cmp/cmpopts: use errors.Is with ≥go1.13 in compareErrors (#251)": `{"file":"cmp/cmpopts/errors_xerrors.go","line":7,"text":"// TODO(≥go1.13): For support on <go1.13, we use the xerrors package."}`
- **go-cmp, files deleted:** 571a56ba "Remove purego fallbacks (#325)": `"cmp/export_panic.go"`
- **go-cmp, files deleted:** a53d7e09 "Use reflect.Value.IsZero (#297)": `"cmp/internal/value/zero.go"`
- **go-cmp, files deleted:** f144a35e "Additional cleanup with Go 1.13 as minimal version (#295)": `"cmp/cmpopts/errors_go113.go"`
- **go-cmp, placeholder code:** e1f03df4 "Add Exporter option (#176)": `{"file":"cmp/options.go","line":410,"text":"panic(\"not implemented\")"}`
- **itsdangerous, CI configuration changed:** 4bda48f5 "reduce lock schedule to daily": `{"file":".github/workflows/lock.yaml","status":"M","notes":[]}`
- **itsdangerous, CI configuration changed:** 6d95a9fc "fix pip update on Windows": `{"file":".github/workflows/tests.yaml","status":"M","notes":[]}`
- **itsdangerous, CI configuration changed:** 4b8a13ba "We can't reasonably test pypy3": `{"file":".travis.yml","status":"M","notes":[]}`
- **itsdangerous, files deleted:** f7d6c8a8 "use themes submodule": `"docs/_themes/.gitignore"`

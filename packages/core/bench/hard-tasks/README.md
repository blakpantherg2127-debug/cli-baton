# Hard benchmark tasks for cli-baton

12 tasks, each based on a real merged change in an active, permissively licensed open-source
project (7 projects, last commit on each between 18 and 24 December 2026). 4 are Python, 8 are
JavaScript/TypeScript. Every task touches at least 4 source files upstream and was proven with
`prove.mjs`: the hidden check fails 3 runs out of 3 on the parent commit, passes 3 out of 3 with
the real change, and fails 3 out of 3 with a believable but incomplete solution that still passes
the project's own test suite and the visible check. No hidden run took more than about 20 seconds.

| id | project (license) | upstream change | source files | hidden tests |
|---|---|---|---|---|
| attrs-kw-only-marker | attrs (MIT) | Add attrs.KW_ONLY (#1682) | 6 | 11 |
| attrs-generator-on-setattr | attrs (MIT) | on_setattr hooks accept generators (#1592) | 5 | 8 |
| werkzeug-plain-int | Werkzeug (BSD-3) | parse plain int in a few more inputs (#3168) | 5 | 4 |
| starlette-host-authority | Starlette (BSD-3) | Reject malformed Host authorities consistently (#3472) | 5 | 7 |
| jsyaml-large-int-roundtrip | js-yaml (MIT) | round-trip integers in exponential notation (#771) | 6 | 20 |
| jsyaml-merge-key-leak | js-yaml (MIT) | `<<` outside a key no longer leaks the merge symbol | 4 | 8 |
| markdownit-reference-token | markdown-it (MIT) | reference_definition token, stripped by default | 6 | 7 |
| markdownit-keep-unicode-space | markdown-it (MIT) | Don't trim non-ASCII whitespaces (#1074) | 4 | 6 |
| markdownit-reference-budget | markdown-it (MIT) | Limit reference expansion | 4 | 7 |
| pino-level-comparison | pino (MIT) | custom levels comparison (#1883) | 6 | 7 |
| pino-msg-prefix | pino (MIT) | message prefix (#1635) | 5 | 6 |
| semver-whitespace-redos | node-semver (ISC) | better handling of whitespace (#564) | 5 | 6 |

"Source files" counts what the upstream change touched outside tests, docs and changelogs. Some of
those edits are small: a docstring (attrs `setters.py`), a type declaration (`.pyi`, `pino.d.ts`,
markdown-it `types.ts`) or a one-line import. The hidden tests count is the number of test
functions; most check several cases each.

## Layout (same shape as `packages/core/bench/real-repos/`)

- `hard-tasks.json`: repos (URL, license, install, verify/suite commands, notes) and tasks (id,
  repo, pinned `commit` = parent of the upstream change, `upstream` commit and link, upstream
  `files`, `goal` = the request as a user would write it, `patch`, `overfit`, `overfitMisses`).
- `checks/<id>.cjs`: visible acceptance check (the obvious part of the request).
- `hidden/<id>.cjs`: hidden check (every requirement in the request), run from the project root.
- `solutions/<id>.patch`: the upstream change, source files only (tests, docs and changelogs left
  out). `solutions/<id>.overfit.patch`: the incomplete solution.
- `src/`: the readable sources of the checks; `build.mjs` wraps them into `checks/` and `hidden/`.
- `prove.mjs`: the prover. It writes its output for each task to `proofs/` (not kept in git).

Differences from `real-repos/tasks.json`, all forced by using real upstream changes: each task pins
its own commit (several tasks share a repo at different commits, so some repos appear twice with a
`cache` key), the reference solution is a patch instead of a snippet inserted at an anchor, and the
visible check is run from outside the clone (so lint doesn't trip on it). They are run by
[`hard-relay.mjs`](../hard-relay.mjs), not `real-repos.mjs`.

## Running the proofs

```bash
# Python: one virtualenv per project, made with the "install" line in hard-tasks.json, then
BENCH_PYTHON_ATTRS=~/envs/attrs/bin/python BENCH_PYTHON_WERKZEUG=~/envs/werkzeug/bin/python \
BENCH_PYTHON_STARLETTE=~/envs/starlette/bin/python node prove.mjs            # all tasks
node prove.mjs pino-msg-prefix                                               # one task
```

JS projects get their `node_modules` from one cached install per lock file (`npm ci`, or
`npm install` where the commit has no lock file). Clones go to `~/.cache/cli-baton-hard-repos`
(`--repos` to change). Python checks need `$BENCH_PYTHON`; the prover sets it per repo.

## Things to know before relying on these

- **Suites were trimmed where the pinned commit fails by itself here**, each noted in the repo's
  `note`: attrs without its pyright test; Starlette without two file-permission tests that fail as
  root; js-yaml without the YAML spec suite (cloned from GitHub on each run); the older markdown-it
  without one test that compares an MD5 of a file on cmark's master branch; the older pino without
  `test/browser.test.js` and `test/syncfalse.test.js`; node-semver without lint.
- **Three commits have no lock file** (older pino, older markdown-it, node-semver), so their
  dependencies are today's versions of the declared ranges. That is why some of those trims were
  needed, and the suites could drift again.
- **The semver hidden check is time-based**: it fails when a scenario takes over 10 s. Before the
  fix each slow scenario hits that limit (about 20 s for the whole check); after, the whole check
  takes about 0.2 s. A very slow machine could still pass the fixed code in time; a much faster one
  is unlikely to make the unfixed code finish under 10 s (it was 1.6 s for a tenth of the input).
- **pino-level-comparison follows upstream exactly**: `levelComparison` changes `isLevelEnabled()`
  only. Upstream didn't change which log methods are silenced, so the hidden test doesn't check that.
- Proven on Linux (Node 22.24.0, Python 3.13), and again on Windows except starlette-host-authority: its
  hidden test works there, but 12 of Starlette's own tests fail on Windows at that commit.
- The patches in `solutions/` are the projects' own code: see [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt).

# Pending changes

Each pull request adds one file here instead of editing CHANGELOG.md and docs/DECISIONS.md, so two
open pull requests never conflict in those files (D-201). Name it after its D-number (`D-201.md`), or
a short name when it has none (`quickstart.md`).

```
- **What changed, for a user** (`test/the.test.js`, D-201): one or two sentences.

## Decision
- **D-201 Title.** Why, what was weighed, what was measured. (Only when it has a D-number.)
```

Everything above `## Decision` is the CHANGELOG line(s). `node scripts/fold-changes.mjs` moves the
lines into CHANGELOG.md's newest section and the decisions to the end of docs/DECISIONS.md in
D-number order, then deletes the files. It runs once a day (or before a release), in one pull request.

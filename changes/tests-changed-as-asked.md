- **"Update the existing test for it" is taken at its word** (`src/question.js`, `relay.js`, `certify.js`, D-410).
  Before: a relay that changed what an existing test expects stopped with a question, also when that was asked for in
  plain words, and nobody was there to answer it. After: the other agent that checks the work is shown each changed
  expectation, old and new, and the summary names the files. Found in a real run.

## Decision

- **D-410 The person's own words decide whether a test may change, and another agent looks at each change.** D-92 and
  D-213 don't guess that from the goal, since a guess would let code be made to fit its tests. That holds: only a
  sentence with the tests as its object counts ("update the tests", "adapt the snapshots"), not "fix the tests" or
  "change the code so the tests pass"; one sentence that wants tests left alone takes it back; when test files are
  named, only those may change; and a check that is taken out, skipped or deleted is always a question. Without a
  separate check of the requirements it is a question too, since nobody would look at the changes.

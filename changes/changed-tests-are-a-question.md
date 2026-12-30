- **Changed test expectations are a question, not a failure** (`question.js`, `relay.js`, `dashboard.js`,
  `app-view.js`, `notify.js`, `restart-check.js`, `status`; D-355). When the work passes its tests and the only
  thing in the way is that it changed what existing tests expect, the relay no longer ends with "isn't
  verified". It ends ready, with a question: "it changed what 4 existing tests expect", with each changed
  expectation kept, old and new (from `git diff -U0` of those test files). The app lists it under Needs you
  with each change and two buttons: "Accept the changes" resumes with `--allow-test-changes`, "Not this way"
  resumes with a correction to keep the old expectations (a new `/answer` endpoint, same token and origin rules
  as `/resume`, only for a relay the dashboard lists with a question). `status`, `back` and the phone message
  say the same; the phone sends it under the same setting as stuck. A resume, whatever its answer, takes the
  question away. Found for real: correct work was shown as a failure.

## Decision
- **D-355 When only the original tests' expectations stand in the way, the user is asked, not told it failed.**
  Whether the goal changes what those tests check is the user's call; the relay shows what changed and offers
  both answers.

- **A failing vitest or jest test keeps one name from run to run, and is listed once** (`workspace.js`, D-353):
  the name kept the time vitest prints after it (`adds two numbers 14ms`, then `31ms`), so a test that failed
  every time read as flaky and the same failure was never recognised in the next turn; each failure was also
  listed twice, from `×` and from `FAIL file > name`, and jest's `FAIL file` line counted as a test of its own.
  Now a failure is named once, with its file, without the time. And vitest's "Failed Tests 2" heading was read
  as the summary line, so a failing vitest run counted as 0 failed, 0 passed; the summary line is read now.
  Checked on real output of vitest 3.2 and jest 30, with and without --verbose, twice each.
  A test whose own name ends in a time (`waits 50ms`) keeps it: the FAIL and ● lines are used whole, and only the
  × and ✕ lines lose their last time, and only when the run shows a time on every such line.

## Decision
- **D-353 A failing test's name is what identifies it across runs: its file and title, never its duration.**

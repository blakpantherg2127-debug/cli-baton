- **Tests that print in colour are counted** (`workspace.js`). vitest prints in colour whenever `CI` is set, which a
  relay sets, and a run with failing tests was then read as "exit code 1": no count, no names. In a real hand-over the
  1,263 tests passing before the work were recorded as 0, so tests that vanish couldn't be noticed, and the next agent
  wasn't told which ones failed. Colours are now taken out before the output is read or kept.
- **"Checked" when every request was shown to hold** (`dashboard.js`). Finished work read "not fully checked" when the
  test count from before was missing, even with another agent's evidence for all seven requests.

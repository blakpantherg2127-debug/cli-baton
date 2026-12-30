- **Antigravity can check a middle-sized change** (`certify.js`, `requirements.js`, `gateway.js`, `adapters/agy.js`,
  D-357). Its command-line drivers take the whole prompt as an argument (at most 30,000 characters on Windows),
  so a check of 7 files and 119 lines failed with `PROMPT_TOO_LARGE`. When the check wouldn't fit, the checker
  now gets what was asked without the diff and the code, and is told to run `git diff <range>` and open the
  changed files. Antigravity then runs in the project folder, still with `--sandbox`, with "change nothing" in
  place of "use no tools"; anything it changes anyway is put back, as for every checker. A checker that takes
  the whole prompt still gets it.

## Decision
- **D-357 A check that doesn't fit a checker's command line is read by the checker, not cut.** Leaving out the
  diff keeps the requirements and the tests whole; the checker reads the change itself, read-only.

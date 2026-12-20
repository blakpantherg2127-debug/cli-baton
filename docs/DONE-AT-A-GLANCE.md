# What "done" means, at a glance

A two-minute version of [How cli-baton decides a task is done](DONE.md). An agent saying "done"
counts for nothing: `cli-baton relay` calls a task done only when every check in the first list
holds for one committed revision on its branch. Each line links to the full explanation. This
page is generated from that one, so the two can't drift (`npm run docs -w cli-baton`).

<!-- DONE_GLANCE:BEGIN generated from docs/DONE.md -->
**Done only when all of these hold** ([details](DONE.md#the-short-version)):

1. Your test command passes
2. At least as many tests pass as before any change
3. Every acceptance check passes
4. Nothing protected changed
5. No credential is written into the code
6. No build or tool output is committed
7. No file an editor or a patch left behind is committed
8. No merge conflict markers
9. No statement that stops the program in a debugger
10. No very large file is committed
11. No file's line endings are converted
12. No file's mode is changed against what the file is
13. No path from this machine is written into the work
14. All the work is committed
15. With `--clean-verify`, all of it again in a fresh checkout
16. In a worktree, the branch merges cleanly into the branch it goes into
17. What was asked holds, shown with evidence
18. With `--review`, an approval of that exact commit

**After every turn, it puts right on its own** ([details](DONE.md#what-it-puts-right-on-its-own)):

- Brings the work back to its branch
- Removes a stale `index.lock`
- Puts git's hooks path back
- Runs the tests again when a failure looks like a flake
- Stops processes the turn left running
- Tells an agent that stops to ask that nobody can answer
- Moves on from an agent that hangs, crashes or hits a limit
- Switches before the limit, not in the middle of a turn
- Rolls back work that goes round in circles

**It names in the summary, for you to review** ([details](DONE.md#what-it-reports-but-doesnt-touch)):

- Flaky tests
- Dependencies the work adds or changes
- Public names the work removes or renames
- Comments that silence a linter or type checker
- Files the work deletes
- New tests the work adds but skips
- Files the work changes only in whitespace
- Commented-out code the work adds
- New tests that check nothing
- Test timeouts and retries the work sets
- Public names missing from the type declarations
- New source files nothing uses
- Fixed waits added in tests
- Notes left for later
- Changes to what the package ships
- Tests that reach the internet
- Random values in tests with no seed
- A note the goal already explains is left out
- Environment variables the work starts reading
- Output that looks left over from debugging
- Placeholder code the tests don't reach
- Changes to the project's CI configuration
- A credential in an earlier commit of the branch
- Files that changed in your own checkout

**What it can't know** ([details](DONE.md#what-it-cant-know)):

- Whether your checks are enough
- Whether a hidden check stayed hidden
- Whether the code is good
- Whether a slow run is a hang
- Processes an agent started in a way that drops the marker
- A test the agent changed in a file the relay doesn't take for a test file
- Checks your project has under other names
<!-- DONE_GLANCE:END -->

- **Windows finds the processes an agent leaves running** (`src/strays.js`, `test/strays.test.js`, D-369). A process
  counts as cli-baton's own when its parents lead back to cli-baton. Windows gives the number of a process that
  ended to a new one quickly, so the dev server left by an agent's shell could look like cli-baton's own and keep
  running. A parent that started after its child is now taken as a new process with an old number (Linux and
  Windows read each process's start time). Where cli-baton can't look for these processes at all, the relay now
  says so once instead of saying nothing.

## Decision
- **D-369 A parent is older than its child.** `relay: a process a turn leaves running is stopped` failed on
  Windows on main (39a6ce4) and twice on #314, after 4.6 s, so not at PowerShell's 60 s limit. `findStrays` walks
  each marked process's parents and leaves it alone if the walk reaches cli-baton. The walk now stops at a parent
  that started later than the process it is walking from: Windows' GetProcessTimes, and the start time in Linux's
  /proc/<pid>/stat. macOS gives out numbers in order, so it keeps the walk as it was. That this was the cause on
  CI is a lead, not shown: the test's failure message now carries what the relay said, so a next failure says
  whether the process was found.

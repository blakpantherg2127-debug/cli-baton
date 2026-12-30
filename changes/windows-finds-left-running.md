- **Leftover processes are known by more than their number** (`src/strays.js`, `test/strays.test.js`, D-369). A
  system gives the number of a process that ended to a new one, Windows within moments. Three things follow:
  - On Windows a process an agent left running is signalled once. The second signal, for what hadn't stopped after
    2 seconds, went to the same number and could have ended a program of the person's. On Linux the start time is
    compared before the second one.
  - A "parent" that started after its child isn't its parent, so it no longer makes a leftover process look like
    one of cli-baton's own. A process that ran before the turn is known by its start time too.
  - Where cli-baton can't look for these processes at all, the relay says so once instead of saying nothing.

## Decision
- **D-369 A process is its number and when it started.** `relay: a process a turn leaves running is stopped` failed
  now and then on Windows. Under load on CI it failed in about 2 of 100 runs, and each time the relay had stopped the
  process: its number was in use again when the test looked. The test now looks at the process's log on Windows. No
  case of a wrong program being stopped was seen; the code allowed it.

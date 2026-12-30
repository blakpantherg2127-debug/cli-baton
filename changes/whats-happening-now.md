- **What is happening now, while an agent works** (`activity.js`, `test-commands.js`, the Claude Code and Codex
  adapters, `gateway.js`, `relay.js`, `dashboard.js`, `app-view.js`, `app.js`, D-364). Under the headline the app
  says, in short lines with the most useful first: the file the agent is changing, writing or reading, or the
  command it runs ("Changing delivery-date.js", "Running the tests"); the latest test count ("31 of 33 tests
  pass"); and how long the turn has gone ("Turn 2, 25 minutes so far"). A long command is cut to what it does, and
  the whole one is the line's title. After five minutes with nothing new, "Nothing new for 9 minutes" takes the
  first line's place.
  - It comes from the lines Claude Code and Codex already print while they work (stream-json and `--json`): no
    model calls.
  - A test count is tied to the command that printed it (Claude Code's `tool_use_id`, Codex's command item), and
    counts only when that command runs tests: the relay's own check, or a test command as `infer-verify.js` knows
    them (now in `test-commands.js`, which the page can load too). A count in a document printed with `cat` or
    found with `grep` is not a test run.
  - The relay keeps it in its record at most every 4 seconds during a turn (a key in a command is hidden first),
    drops it when the turn ends, and clears it when a turn starts. A record left by a process that stopped is not
    shown for the new turn.
  - Refreshing the open app costs what it did: `scripts/refresh-cost.mjs` on a busy computer reads no file and
    starts no process when nothing changed, before and after.
  - `test/whats-happening.test.js` keeps this. `shoot.mjs` checks that each line stays on one line, at the normal
    size and in the panel.

## Decision
- **D-364 What an agent is on comes from its own output, and is written at most every 4 seconds.** Asking an agent
  costs a turn's worth of usage, and its log is already being read line by line. Writing on every line would make
  the page read the relay's record again at every refresh of a busy turn, for no gain.

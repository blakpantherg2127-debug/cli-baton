- **What is happening now, while an agent works** (`activity.js`, the Claude Code and Codex adapters, `gateway.js`,
  `relay.js`, `dashboard.js`, `app-view.js`, D-364). Under the headline the app says how long this turn has gone,
  the file the agent is changing, writing or reading or the command it runs, and the latest test count a command
  of its printed, and after five minutes with nothing new, says so plainly: it may be thinking, or a long command
  may be running. It comes from the lines Claude Code and Codex already print while they work (stream-json and
  `--json`): no model calls. The relay keeps it in its record at most every 4 seconds during a turn (a key in a
  command is hidden first) and drops it when the turn ends. Refreshing the open app costs what it did:
  `scripts/refresh-cost.mjs` on a busy computer reads no file and starts no process when nothing changed, before
  and after. `test/whats-happening.test.js` keeps this.

## Decision
- **D-364 What an agent is on comes from its own output, and is written at most every 4 seconds.** Asking an agent
  costs a turn's worth of usage, and its log is already being read line by line; writing on every line would make
  the page read the relay's record again at every refresh of a busy turn for no gain.

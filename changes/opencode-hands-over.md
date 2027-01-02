- **When OpenCode is told to come back in some hours, another agent goes on after a minute**
  (`src/adapters/opencode.js`, `src/opencode-log.js`, `test/opencode-waits.test.js`, D-412). Before: OpenCode waits for
  that by itself, and a relay that gave it work waited with it, up to the 30 minutes a turn may take.
- **Limits are known in more companies' words** (`src/errors.js`, `test/errors.test.js`, D-412): "You exceeded your
  current quota", "Free usage exceeded", "Insufficient credits", a key's own limit, requests per day.

## Decision

- **D-412 OpenCode's log says when it only waits.** Tried with the real OpenCode 1.18.18 and a stand-in for the
  company. Refused for good, or at a limit without a time, it gives up by itself (at once, or after six tries in 70
  seconds) and the relay already went on. With a `retry-after` of hours it waits that long, and its events and its
  session say nothing; only its log has a line about it. So cli-baton asks for that log (`--print-logs --log-level
  ERROR`), and after a refusal and 60 seconds of silence it ends the turn: OpenCode's own tries come at most 40 seconds
  apart. Five minutes when it wasn't for a limit. The time of the reset isn't in the log, so the agent rests for the
  usual half hour and is then asked again.

- **When Pi stops at a limit, cli-baton notices, and another agent can finish the task** (`src/pi-sessions.js`,
  `src/watch.js`, `src/stopped-sessions.js`, `test/pi-limit.test.js`, D-414): a notification, "Finish it" in the app and
  on the page, and automatic takeover, like the other agents. `continue` and `relay --pickup` find a Pi session you
  typed in without `--from pi`, and `doctor` checks that it can read Pi's sessions.
- **More reset times are understood** (`src/errors.js`): "Try again in ~143 min.", "Server requested 10800s retry delay"
  and the companies' own `resets_in_seconds` and `resets_at`, so an agent rests until then instead of half an hour.

## Decision

- **D-414 Pi's limit is the last answer in a session's file, once Pi gave up.** Tried with the real Pi 1.11.0 and a
  stand-in for the company. Pi writes a refused request as an answer with the company's words; when it tries again (three
  times, 2, 4 and 8 seconds apart) it takes that answer out within milliseconds. So a refusal counts when nothing
  followed it, and after five silent minutes when Pi was about to try again: then you pressed Esc. A wait of seconds is
  no limit: it is over before anyone could take over.
  - **Pi doesn't say who began a session.** One typed in its window, one with the request on the command line and a
    script's are the same, record by record. Typed is: more than one request, the first one later than a second and a
    half after the start (a program's came within one), or a session `cli-baton continue` opened for you. Only in those a
    relay starts by itself. The others are told and offered, one per folder, and never hide one of yours.
  - cli-baton's own Pi turns carry its name (`--name`), so they are never taken for yours, and you see them in Pi's list.

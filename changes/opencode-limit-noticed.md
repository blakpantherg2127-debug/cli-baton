- **When OpenCode stops at its limit, cli-baton notices, and another agent can finish the task** (`src/opencode-db.js`,
  `src/opencode-log.js`, `src/watch.js`, `src/stopped-sessions.js`, `test/opencode-limit.test.js`, D-413), as with
  Claude Code, Codex and Antigravity: a notification, "Finish it" in the app and on the page, and automatic takeover.
  While OpenCode waits for the reset by itself, cli-baton says so and starts nothing beside it. `doctor` checks that it
  can read OpenCode's sessions too.
- **`continue` takes the OpenCode session that last did something** (`src/opencode-db.js`, `test/opencode-db.test.js`),
  not the one you last asked something: one that worked on a long task came after one with a short question. On Windows
  its sessions are looked for where OpenCode keeps them, also when `HOME` is set to another folder.
- **A reset in written-out units counts all of them** (`src/errors.js`, `test/errors.test.js`): "resets in 1 day 3
  hours" was taken for one day.

## Decision

- **D-413 OpenCode's limit is read from its database and its log, and a waiting OpenCode is left alone.** Tried with the
  real OpenCode 1.18.18 and a stand-in for the company. When it gives up, the last answer in its database carries the
  error, and often the reset. When it was told to come back in some hours, the database shows only an answer that
  hasn't come; its log names the session and the reason, without the time. So a refusal there counts when nothing came
  after it for a minute (OpenCode's own tries come at most 40 seconds apart), or five for "too many requests".
  - **While it waits, no relay starts by itself.** OpenCode goes on at the reset, in the same folder, and two agents on
    one task would undo each other's work. The person decides: Esc there, then Finish it. Esc leaves no error behind, so
    an answer that ended without one, and without a word after the refusal, was stopped at the limit.
  - **No reset is named when none is known**, instead of a guessed one.
  - Each company's limit is its own: only OpenCode models of the same one rest.
  - Not a person's: sessions of `opencode run` (they carry a rule that nobody can be asked), cli-baton's own, and helper
    agents, whose limit is their session's.
  - The copy of a session it hands on lies in cli-baton's own folder, readable by you alone, for 30 days at most.

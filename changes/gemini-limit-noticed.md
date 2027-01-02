- **When Gemini CLI stops at a limit, cli-baton notices, and another agent can finish the task** (`src/gemini-sessions.js`,
  `src/agent-logs.js`, `src/watch.js`, `test/gemini-limit.test.js`, D-415): a notification, "Finish it" in the app and on
  the page, and automatic takeover. `continue` and `relay --pickup` read Gemini CLI's sessions, and `doctor` checks that
  it can. With this, all six agents work the same way.
- **Google's most common limit message is understood** (`src/errors.js`): "You have exhausted your capacity on this model.
  Your quota will reset after 3h12m5s." rests Gemini CLI until then. It was taken for a passing fault, and tried again.
- **Keep it and Undo it wait for any agent at work in the folder** (`src/stopped-sessions.js`), not only for Claude Code
  and Codex.

## Decision

- **D-415 Gemini CLI's limit is the error its window showed, and logs.json says who typed.** Tried with the real Gemini
  CLI 0.74.0 and a stand-in for Google. A session typed in its window holds what the window showed, the error at a limit
  too; a program's `gemini -p` holds nothing about it, and isn't named in the project's `logs.json`. So without
  `--from gemini`, only a session you typed in is picked up.
  - A message is written again under the same id as it grows: the last version counts. A request refused at once is taken
    out of Gemini CLI's own history right before the error; cli-baton keeps it, because that is what is left to do.
  - Its window shows other errors the same way (a command's, an MCP server's): only Google's, "[API Error: …]", count.
  - Nothing is written while Gemini CLI asks "another model, or stop?", or while it tries again by itself, so nothing is
    told then.

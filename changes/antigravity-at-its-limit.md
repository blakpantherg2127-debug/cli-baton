- **A limit in Antigravity is noticed, and its task finished, like Claude Code's and Codex's** (`src/agy-store.js`,
  `watch.js`, `stopped-sessions.js`, `continue.js`, `dashboard.js`, D-398). Before: cli-baton could hand work to
  Antigravity, but when a session in Antigravity itself stopped at its limit, in its app or in a terminal, nothing
  happened. After: the watcher sees it within seconds, with the time it resets; the app offers "Finish it"; and with
  takeover on, another agent goes on with what was asked, knowing which files were changed and which commands ran.
- **`cli-baton continue` finds your session in Antigravity's app too** (`src/continue.js`), also from a folder inside the
  project. Before: it asked `agy acp`, which lists the terminal's sessions only, and took a few seconds.
- **What you add in an Antigravity session later comes along** the next time it is picked up, as with the others.
- **A program's calls of Antigravity aren't taken for your session.** Before, they were told apart by titles that newer
  versions of Antigravity no longer write. After: by Antigravity's own history of what was typed.
- **A limit that lasts for days says the day**: "resets Thu 4:29 PM" instead of only the time.
- **`cli-baton doctor` checks that it can still read Antigravity's sessions**, and names what it doesn't know in them.

## Decision

- **D-398 Antigravity's sessions are read from its own files.** `agy acp` can't do it: it doesn't know the app's
  conversations, starting it takes seconds, and it needs a sign-in. The files are SQLite databases with protobuf
  messages in them, which nobody documents, so only the few fields needed are read, `doctor` says when they stop
  fitting, and then `agy acp` is asked as before. Checked against 570 real conversations, up to Antigravity 1.6.7: each
  was read, and all 98 that had stopped at a limit were recognised, with the time of the reset. Tried with the real
  programs: Codex finished what was asked last in a real Antigravity session, in one turn. The limit itself was added to
  a copy of that session, since a real one can't be had on demand.
- A session counts as a person's when it is in Antigravity's app, or its words are in the terminal's history. A call
  by a program hits the limit as well, often many times a day, and finishing those by itself would be wrong.
- The limit is the last thing in the conversation: a session that went on after it isn't stopped any more.
- Not yet: the warning and the hand-over before the limit, and noticing OpenCode's and Pi's limits. Gemini CLI writes
  nothing about a limit in its files.

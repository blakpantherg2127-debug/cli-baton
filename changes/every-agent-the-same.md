- **Leftover usage isn't spent while you work, whichever agent you use** (`src/watch.js`, `src/later.js`,
  `test/at-work.test.js`, D-416). Before, only Claude Code and Codex counted as you being at work.
- **`cli-baton hist latest` and the MCP tools `baton_history` and `baton_pickup` know every agent's sessions**
  (`src/history.js`, `src/mcp.js`, `test/history.test.js`), not only Claude Code's and Codex's.
- **A project is one folder, whatever it is called** (`src/locate.js`): reached through a link, or by a Windows short
  name, "Keep it" and a takeover still wait for an agent at work there, and its sessions and leftover tasks are found.
- **Each agent has its own room in the watcher** (`src/watch.js`): very many project folders of one agent no longer keep
  the other agents' new sessions from being noticed where the system reports no changes, on a network drive, say.

## Decision

- **D-416 You are at work when a session of yours goes on, in any agent.** The watcher learns it from what it reads
  anyway for the limits: Antigravity's and OpenCode's sessions you typed in, and Gemini CLI's and Pi's files. A program's
  calls and cli-baton's own turns don't count, or leftover usage would never be used in a project that runs them.

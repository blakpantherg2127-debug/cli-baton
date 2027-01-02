- **A pickup says when the agent it comes from goes on by itself** (`src/continue.js`): Claude Code and OpenCode, left open
  at their limit, go on with the same task at the reset, beside the agent that took it over. `cli-baton continue`,
  `relay --pickup` and the `baton_pickup` tool now say so, and what to do first.
- **An agent's own files go along too when your user name has a space** (`src/pass-on.js`): a script it made with a command
  in its temp folder was left behind when the folder's path had a space in it.

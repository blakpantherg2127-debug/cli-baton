- **Antigravity finishes your tasks, with nothing to set up** (`src/adapters/agy.js`, `adapters/acp.js`,
  `permissions.js`, `continue.js`, D-397). Before: unless a config file said `driver: "acp"`, Antigravity only checked
  finished work, so with Claude Code and Antigravity nobody took over at a limit, and the relay said every agent was at
  its limit. After: an Antigravity that has `agy acp` takes over like Codex and Claude Code do, in the project, on the
  model chosen, in its own auto mode. Tried with the real Antigravity 1.6.7: a task Claude Code left was done in one turn.
- **Your newest Antigravity session is found also when you used it in the terminal** (`src/acp-sessions.js`). Before:
  `cli-baton continue` looked only at when Antigravity's app last saved something, so after work in its terminal
  version an older Claude Code or Codex session in that folder could be taken instead. After: it looks at both.
- **Your subscriptions go before an API key.** Antigravity comes before Gemini CLI in the default order.
  `cli-baton models` changes the order, as before.

## Decision

- **D-397 Antigravity works over ACP by default, and only where edits are allowed.** D-63 kept it behind a setting
  because agy follows the person's own permission settings and can't be held read-only. A relay always allows edits, and
  works on a branch of its own, so that reason doesn't apply to it; `continue` without `--allow-edits` still skips it
  and says why. The session gets agy's auto mode when it offers one (edits and safe commands), else accept-edits, and
  `safe` always gets accept-edits; whatever agy asks beyond that is refused. The model is set for that session only.
  Checks and plain prompts keep the command line, where the answer's JSON shape is enforced by agy itself.

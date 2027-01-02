# Agent CLI versions cli-baton was tested with

Last checked 2027-01-02, on Windows 11, with the owner's own subscriptions, in real relays and
handoffs on five real projects. Three of Claude Code's real limits were taken over by Codex, started by the
watcher alone. On Linux, the limits of Gemini CLI 0.74.0, OpenCode 1.19.6 and Pi 1.11.0 were read from the real
programs, with a stand-in for their company. Agent CLIs change their output and flags often; when one changes,
cli-baton's `doctor` shows what the installed version supports, and the quirks below are where to
look first. Please include `cli-baton doctor` output in a bug report.

| Agent | Version tested | How cli-baton drives it | Status |
| --- | --- | --- | --- |
| Claude Code | 2.1.319 | `claude -p --output-format stream-json` (older versions: `json`); session logs read from `~/.claude/projects` | Real relays, pickups and handoffs |
| Codex CLI | 0.162.1 | `codex exec --json`, prompt on stdin; rollouts read from `~/.codex/sessions` | Real relays, pickups and handoffs |
| Antigravity (`agy`) | 1.6.7 | `agy acp` for work in your project; `agy -p --output-format json` for prompts and checks; sessions (app and terminal) read from `~/.gemini/antigravity` and `~/.gemini/antigravity-cli` | Real takeover from a Claude Code session, requirement checks and pickups; limit message read for real |
| Gemini CLI | 0.74.0 (first verified on 0.73.0) | `gemini --output-format json -p ""`, prompt on stdin; sessions and their limits read from `~/.gemini/tmp` | Real headless runs; relay turns need the folder trusted (below); what it does and records at a limit, with a stand-in for Google: a work account's limit, an API key's daily limit, no credit, "retry in 8 seconds", typed in its window and as a script |
| OpenCode | 1.18.18 | `opencode run --format json`, prompt on stdin; sessions (desktop app and CLI) read from its database, a limit it waits for from its log | Real edits and a takeover, on small tasks (DeepSeek V4 Pro); what it does and records at a limit, with a stand-in for the company: refused for good, without a time, "come back in 3 hours", Esc while it waits, and a helper agent that waits |
| Pi | 1.11.0 | `pi --mode json`, prompt on stdin; sessions and their limits read from `~/.pi/agent/sessions` | Real edits and a takeover, on small tasks (Gemini 3.5 Flash-Lite); what it does and records at a limit, with a stand-in for the company: no credit, no quota, "come back in 3 hours", Esc between its tries, typed in its window, with the request on the command line, and as a script |

Not tested yet: any agent on a Mac (GitHub's Macs run every test, with scripted agents), a whole takeover on Linux
by the real agents, a company's own limit in OpenCode and Pi (only with the stand-in), a real reset observed end to
end, and `--pr` against a real GitHub repository.

## Quirks found for real, and what cli-baton does about them

### Claude Code
- With `ANTHROPIC_API_KEY` set, the CLI bills the API instead of your subscription: cli-baton
  refuses that agent with an explanation rather than spending API money silently.
- With no model configured, passing a model name broke the call ("--model undefined" was a 404):
  cli-baton passes `--model` only when one is set.
- Auto-approval rules must match the path spelling the agent uses (`C:/x/python.exe` vs
  `C:\x\python.exe`), or the agent can't run the tests it wrote.
- Each text block is a separate message; streamed, they must be separated by a line break.
- Exit codes 130/143 (and their Windows equivalents) mean you stopped it: no other agent is tried.

### Codex CLI
- A model in `config.toml` the account doesn't have fails every turn, and ignoring a valid choice
  ran a costlier model: cli-baton uses the configured model when the account lists it, else the
  account's default.
- Newer versions wrap `apply_patch` inside an `exec` tool call with escaped newlines: edited files
  are read from patch markers anywhere in the call.
- `exec resume` has no `--sandbox` flag, so the sandbox is set with `-c` everywhere.
- A rollout can carry on after a damaged line (a crash mid-write): such lines are read past and counted.
- Codex starts sessions for itself (its automatic review of a command in auto mode, sub-agents); they
  are marked in the session header and never taken for yours.

### Antigravity (`agy`)
- Its own permission settings apply ("default" mode edited without asking): work on a task runs only in
  its auto mode (1.6.7 has it; older ones in accept-edits), and only when edits are allowed. The mode and the
  model are set for that session, so what you chose in Antigravity stays.
- Exit code 3 is the quota wall; its wording ("Individual quota reached … Resets in 163h20m53s",
  "upgrade your subscription to increase your limit") is read as a usage limit with its reset time.
- For prompts and checks the prompt is a command-line argument, so it is capped (Windows allows about 32k characters).
- agy marks no session as a program's (another tool calling `agy -p` on a schedule, say). Yours are the ones in its
  app, and in the terminal the ones in its own history of what was typed (`history.jsonl`): only those are noticed at a
  limit and picked up.
- Its Gemini models share one limit, and its Claude and GPT models another: at one, the models of the other still work.
- Its files are SQLite databases, written while it runs. cli-baton reads them in place while Antigravity has them
  open, and a copy otherwise, so nothing is left next to them.

### Gemini CLI
- Google ended Gemini CLI sign-in for individual Google accounts (seen 2026-12-14): use your own
  `GEMINI_API_KEY` and choose `/auth` → "Use Gemini API Key". A sign-in saved earlier wins over the
  key until you do.
- Headless runs refuse a folder you haven't trusted (exit 55). A relay works in a new worktree, so it
  inherits the trust you gave the repository; cli-baton never trusts a folder for you. If a relay
  stops with "untrusted folder", run `gemini` in the project once and choose "Trust folder".
- Exit codes: 41 sign-in needed, 52/55 configuration, 53 quota, 130 cancelled.

### Any agent
- Programs installed as `#!` scripts with no `.exe` (a `make` wrapper, say) are run through Git's `sh`
  on Windows, for test and setup commands.
- Session logs are filed under the folder the agent started in; `continue` from a subfolder looks in
  the folders above, up to the repository root.

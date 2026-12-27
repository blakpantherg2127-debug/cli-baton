# Testing cli-baton (private beta)

Thanks for helping. cli-baton keeps a long coding task going when your agent hits its usage limit:
`cli-baton continue` picks up your Claude Code (or Codex) session for the current folder and opens
the next agent (Codex, Claude Code or Gemini CLI) with a handoff it can read. It runs **only on
your machine, with your own logins and keys**. Nothing is hosted, and nothing is sent to the
maintainers unless you post it.

## Install (about 2 minutes)

You need Node 22.13 or newer and git (on Windows the script offers to install them), and at least two of these signed in: `claude`, `codex`, or
`gemini` with your own `GEMINI_API_KEY`. (With only one, `continue` still writes the handoff, but
there's nowhere to switch to.)

**macOS or Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.ps1 | iex
```

The script installs the `cli-baton` command and runs `cli-baton setup`, which lists the agents it
found and asks whether to start the watcher at login; say yes, so a usage limit is noticed without
you. The script is short and changes no npm, shell or PATH settings; if your global npm folder
isn't writable, it prints the one line to add to your shell profile.

**Update:** `cli-baton upgrade` (or run the install command again). It says what's new, and the watcher
restarts itself on the new version once no relay of its own is running. **Remove:**
`cli-baton uninstall` lists what it will remove and asks first: the watcher, the Claude Code hook,
the command and the app folder. `--purge` also deletes cli-baton's shared state (cooldowns, quota
history, track record). It never touches your projects' `.clibaton/` folders.

**Where it keeps things:**

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| The app (install scripts) | `%USERPROFILE%\.cli-baton\app` | `~/.cli-baton/app` | `~/.cli-baton/app` |
| Shared state (usage limits, the relay list, events, the watcher) | `%USERPROFILE%\.cli-baton\state` | `~/Library/Caches/cli-baton` | `$XDG_STATE_HOME/cli-baton` (else `~/.local/state/cli-baton`) |
| Your own settings (`cli-baton settings`) | `%USERPROFILE%\.cli-baton\config` | `~/Library/Application Support/cli-baton` | `$XDG_CONFIG_HOME/cli-baton` (else `~/.config/cli-baton`) |
| Each project's sessions, relays and lessons | `.clibaton\` in the project | `.clibaton/` in the project | `.clibaton/` in the project |

`CLI_BATON_HOME` sets the app folder and `CLI_BATON_STATE_DIR` the shared state folder (`CLI_BATON_CONFIG_DIR` your settings), on any
system. On Windows, cli-baton before 0.2.0 kept its state in `%LOCALAPPDATA%\cli-baton`; the first
run of 0.2.0 copies it to the new folder once and changes nothing in the old one. `cli-baton doctor`
says which folder is in use.

<details><summary>Install by hand instead</summary>

```bash
git clone https://github.com/blakpantherg2127-debug/cli-baton.git
cd cli-baton
npm ci
npm install -g ./packages/core
cli-baton setup
```

Update with `git pull` and `npm ci` in the clone; remove with `npm uninstall -g cli-baton` and
delete the clone.
</details>

`cli-baton doctor` shows which CLIs it found, their versions, what each version supports, and how
to fix anything missing. Where the guide says `npx cli-baton …`, type `cli-baton …`.

## Your first 15 minutes

1. `cli-baton setup` (the installer already ran it): are all the agents you use listed with ✓?
2. `cli-baton beta-check`: about ten seconds, no model call. One line per step (git, doctor, a
   handoff, a one-turn relay with a fake agent, the dashboard, `report`), and the fix for any that
   fails. It works in a temp folder and changes nothing on your machine.
3. `cli-baton watch --install`, once. From then on cli-baton notices when Claude Code or Codex
   hits its usage limit, even when you use them directly, and tells you. Add `--relay auto` and it
   also has your other agents finish the task, on a branch of its own, and adds a hook to Claude
   Code's user settings so Claude doesn't start the same task again when its limit resets.
   `watch --uninstall` removes both.
4. Then the main thing below.

## The main thing to try: survive a usage limit

Use a real task of your own in a git repo, one that takes more than a few turns.

1. Work on it in Claude Code (or Codex) as usual.
2. Stop partway through, either because you hit the limit or because you choose to. In the same
   folder, run:

   ```bash
   cli-baton continue --show
   ```

   This prints the handoff and spends nothing. Is it right? Does it have what you asked for, your
   corrections, and where things stand?
3. Run `cli-baton continue`. The next agent opens in your terminal, reads the handoff and carries
   on. Use it as normal; its own approval prompts still apply.
4. Later, run `cli-baton continue` again (say, back on Claude after the reset). The history from
   both agents follows you.

5. Or don't come back at all: `cli-baton relay --pickup` finishes the session
   that stopped, unattended, on a branch of its own, and calls it done only when
   [every check](DONE.md) passes. Review the branch afterwards and tell us whether "done" was
   really done.

**What we want to know:** did the second agent pick up where the first left off without you
re-explaining? What did it miss, get wrong, or redo?

## More on the main path

- **Pick the next agent, or add an instruction:**
  `cli-baton continue --on gemini --prompt "finish the tests first"`.
- **Headless, for scripts:** `cli-baton continue --print --allow-edits --verify "npm test"` runs
  one agent turn without a terminal UI. It then runs your tests and records the result.
  `--allow-edits` turns on each vendor's own edit mode for that folder, and never a
  skip-all-permissions mode.
- **Start a task fresh, unattended:** `cli-baton relay "<what to do>" --verify "npm test"` works on
  a branch in a worktree of its own, switches agents when one hits a limit or stalls, and calls
  the task done only when [every check](DONE.md) passes.
  [Troubleshooting](TROUBLESHOOTING.md#relay-why-it-stopped-and-what-its-notes-mean) explains why
  a relay stopped and what each `note:` line means. `cli-baton help relay` lists every option.
- **Wake up to a pull request:** add `--pr` and a finished relay opens a draft pull request with
  `gh`: one squashed commit of the work. To hear about it on your phone, set `CLI_BATON_NTFY`,
  the two `CLI_BATON_TELEGRAM_*` variables or `CLI_BATON_DISCORD_WEBHOOK`, then run
  `cli-baton notify --test` ([setup](TROUBLESHOOTING.md#phone-notifications)).

## Experimental: also worth trying

These work, but they aren't the main path and may change before 1.0.

- **Dashboard:** `cli-baton dashboard` prints a link to a page on your machine with your relays,
  agents and limits; stop it with Ctrl+C (`dashboard --once` prints the same in the terminal).
- **Lessons:** in a project, `cli-baton lessons` shows what cli-baton has learned there (empty at
  first).
- **Quota:** `cli-baton quota` shows usage, the next reset and the predicted wall per subscription.
  It makes no model calls.
- **Claude Code hook:** `cli-baton hooks install` in a project adds an opt-in hook. When Claude hits
  its usage limit you get a desktop notification. `watch` covers this too. Remove it with
  `hooks uninstall`.
- **From inside your agent (MCP):** follow [MCP.md](MCP.md), then tell Codex "continue where Claude
  left off" (`baton_pickup`). You can also ask any agent to "get a second opinion from Codex with
  baton_run".

**Cost:** everything uses your own subscription quota or API credit. `continue --show`, `doctor`,
`quota`, `dashboard` and `lessons` are free.

## Reporting

- **Any report, the quick way:** in the project's folder, `cli-baton feedback "what happened"` prints
  a ready-to-paste issue body: your words, versions, the agents it found and their modes, the last
  relay in that folder (no code or diffs) and the last crash. It's redacted and never sent; paste it
  into either template below.
- **Something broke:** open an issue with the **Bug report** template. Paste the error code and
  hint (every error has them). Optionally attach the output of `cli-baton bug-report --save`: a
  redacted bundle with versions, CLI support and target states. It's printed in full before it's
  saved and never sent anywhere. Read it before you attach it.
- **A handoff missed something:** say what it missed. If you're willing, attach
  `cli-baton sessions export <id> --strip-paths`. Read it first: it contains your conversation.
- **How it went:** the **Beta feedback** template takes 2 minutes. "It didn't help, because…" is
  just as useful as "it worked".
- **Security issues:** report them privately through GitHub security advisories.

## What to know

- **Pre-1.0:** commands and APIs may still change.
- **Terms:** you're responsible for using each provider within its terms. cli-baton respects every
  limit it sees. It never rotates accounts or spends reset credits.
- **Permissions:** editing agents run in auto mode by default: Claude Code's auto mode and Codex's
  automatic review approve routine commands and refuse risky ones (D-184). It is a check, not a
  sandbox. `--permissions full` (or `--full-access`) gives each CLI's bypass mode, no prompts and
  no sandbox (D-149); `--safe-permissions` limits agents to edits, your tests and read-only git. Turns that
  may not edit (the checker, reviewers, `run` without `--allow-edits`) stay read-only. In the
  interactive agent, approvals work as usual.
- **Gemini CLI:** Google ended personal Google-account sign-in for Gemini CLI, so use your own
  `GEMINI_API_KEY` from AI Studio. agy may refuse prompts on some accounts with a license error;
  cli-baton reports it and moves on.

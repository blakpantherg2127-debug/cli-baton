# Testing cli-baton (private beta)

Thanks for helping. cli-baton keeps a long coding task going when your agent hits its usage limit:
`cli-baton continue` picks up your Claude Code (or Codex) session for the current folder and opens
the next agent (Codex, Claude Code or Gemini CLI) with a handoff it can read. It runs **only on
your machine, with your own logins and keys**. Nothing is hosted, and nothing is sent to the
maintainers unless you post it.

## Install (about 3 minutes)

You need Node 22.13 or newer, git, and at least two of these signed in: `claude`, `codex`, or
`gemini` with your own `GEMINI_API_KEY`. (With only one, `continue` still writes the handoff, but
there's nowhere to switch to.)

cli-baton isn't on npm yet, so install it from a clone. The link means a later `git pull` gives
you the fixes, with no reinstall.

```bash
git clone https://github.com/blakpantherg2127-debug/cli-baton.git
```

```bash
cd cli-baton
```

```bash
npm ci
```

```bash
npm install -g ./packages/core
```

```bash
cli-baton doctor
```

`doctor` shows which CLIs it found, their versions, what each version supports, and how to fix
anything missing. Where the README says `npx cli-baton …`, type `cli-baton …`.

**Update:** `git pull` and then `npm ci` in the clone. **Remove:** `npm uninstall -g cli-baton`, then delete the clone.
cli-baton's only other files are `.clibaton/` in projects where you used it, and its cooldown
state in your user cache folder (`cli-baton doctor` prints where).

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

**What we want to know:** did the second agent pick up where the first left off without you
re-explaining? What did it miss, get wrong, or redo?

## Also worth trying

- **Wall notice:** `cli-baton hooks install` in a project adds an opt-in Claude Code hook. When
  Claude hits its usage limit you get a desktop notification, and cli-baton routes around Claude
  until the reset. Remove it with `hooks uninstall`.
- **Pick the next agent, or add an instruction:**
  `cli-baton continue --on gemini --prompt "finish the tests first"`.
- **Headless, for scripts:** `cli-baton continue --print --allow-edits --verify "npm test"` runs
  one agent turn without a terminal UI. It then runs your tests and records the result.
  `--allow-edits` turns on each vendor's own edit mode for that folder, and never a
  skip-all-permissions mode.
- **From inside your agent (MCP):** follow [MCP.md](MCP.md), then tell Codex "continue where Claude
  left off" (`baton_pickup`). You can also ask any agent to "get a second opinion from Codex with
  baton_run".
- **Quota:** `cli-baton quota` shows usage, the next reset and the predicted wall per subscription.
  It makes no model calls.

**Cost:** everything uses your own subscription quota or API credit. `continue --show`, `doctor`
and `quota` are free.

## Reporting

- **Something broke:** open an issue with the **Bug report** template. Paste the error code and
  hint (every error has them). Optionally attach the output of `cli-baton report --save`: a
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
- **Permissions:** cli-baton never adds permission-bypass or sandbox-bypass flags. In the
  interactive agent, approvals work as usual. Headless, the agent can only read unless you pass
  `--allow-edits`.
- **Gemini CLI:** Google ended personal Google-account sign-in for Gemini CLI, so use your own
  `GEMINI_API_KEY` from AI Studio. agy may refuse prompts on some accounts with a license error;
  cli-baton reports it and moves on.

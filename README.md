# cli-baton

**Keep using Claude Code or Codex as you do now. When one hits its usage limit, cli-baton takes over.**

Turn it on once, then work in your usual app or terminal:

```bash
cli-baton watch --install --relay auto                 # take over by itself at a limit
cli-baton relay --pickup                               # or finish the session that just hit its limit
cli-baton relay "add CSV export to the reports page"   # or start a task and leave
```

- **It keeps going without you.** Your other agents (Claude Code, Codex, Antigravity) finish the task.
  When all are at their limits, it waits for the first reset. If it can't take over, it tells you why.
- **"Done" is checked.** Your tests have to pass, and a separate check has to find everything you
  asked for. Otherwise it says what is missing.
- **Your code stays yours.** In a git repository it works on a branch of its own, commits after every
  turn, and never merges or pushes to your branches. Just a normal folder? Nothing to set up: it works
  right there, and `cli-baton undo` takes its work back. Don't carry on in the old session meanwhile.

In our tests, eight tasks were cut off by simulated limits. With `relay` **8 of 8** finished; with nobody
there to carry on, **1 of 8** did. Claude Code can now go on by itself once its limit resets; `relay` does
the work during the wait.

**Still at your desk?** `cli-baton continue` opens your next agent with a handoff. In
[our comparison](docs/bench/FREE-PROMPT.md) it finished 6 of 6 jobs; typing "read the last agent's
log" finished 5 of 6, and "read the git diff and carry on" 2 of 6.

**When you don't need it:** a task that fits inside your usage limit. On [eight of those, run
twice](docs/bench/PLAIN-RELAY.md), one agent with a careful prompt got every one right. So did `relay`,
but it took about twice as long and about 50% more tokens. On [nine harder tasks](docs/bench/HARD-TASKS.md)
the plain prompt was right every time too.

**Start:** [docs/QUICKSTART.md](docs/QUICKSTART.md), from install to a first finished relay in six steps.

**Status:** beta, and not on npm yet. cli-baton is free and runs on your computer; nothing is hosted.
It works with Claude Code, Codex and Antigravity (and Gemini CLI with an API key), on your own
accounts. As always, those agents send what they work on to their own companies. CI runs every test on
Windows, macOS and Linux with stand-in agents; the runs with the real CLIs are recorded in
[docs/DECISIONS.md](docs/DECISIONS.md).

## Start here

macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.ps1 | iex
```

You don't need to know git: cli-baton uses it behind the scenes for undo. It and Node 22.13+ have to be
on the computer, and on Windows the installer offers to add what's missing. It then installs the
`cli-baton` command and runs `cli-baton setup`, which
checks your agents and offers to start the watcher at login (so cli-baton notices when Claude Code
or Codex hits its limit). `cli-baton upgrade` updates it, says what's new
and restarts the watcher; `cli-baton uninstall` removes it. Prefer
to see each step? [docs/BETA.md](docs/BETA.md) does the same by hand. [Where it keeps things](#where-cli-baton-keeps-things) lists its folders.

`cli-baton doctor` then shows each agent it found, and says which are installed but not signed in
(sign in to them as you normally would). A relay works in a git repository with at least one commit,
or in a normal folder. The project's test command (`npm test`, `pytest`, `go test ./...` …) is found by
itself, or name one with `--verify "<command>"`: "done" means it passes. When a relay picks up a stopped
session and there are no tests, it checks the work against what you asked.

Then work as usual. When an agent hits its limit, you get a notification, and with `--relay auto` the
relay is already running. Want it on your phone too? `cli-baton notify setup`.

## The commands you'll use

```bash
cli-baton watch --install --relay auto    # take over by itself at a limit
cli-baton relay --pickup                  # finish the session that just hit its limit
cli-baton continue                        # carry on yourself in the next agent
cli-baton status                          # which agents are ready, and which wait for a reset
cli-baton report                          # what happened while you were away
cli-baton changes                         # in a folder without git: what the relay did there
cli-baton undo                            # in a folder without git: take all of it back (--to <n>: to a checkpoint)
cli-baton back                            # back from your limit: what the other agent did and what is left
cli-baton models                          # choose who does the work, from a numbered list
cli-baton dashboard                       # all of it on one local page
cli-baton settings                        # what it does on its own, and where each choice comes from
```

- **It finishes what was interrupted, then stops** and says what is still open. `--keep-going` also does
  the rest of what you asked for in that session.
- **Claude Code's own restart:** Claude Code goes on by itself when its limit resets, also with work a relay
  took over. `watch --install --relay auto` adds a small hook to Claude Code's user settings that stops that
  one restart and tells you which branch the work is on. `watch --uninstall` takes it out again. If Claude
  Code's helper agents go back to work anyway, the relay saves its work and steps aside.
- **Set it once:** `cli-baton settings guide` asks four questions (take over by itself, permissions, quiet
  hours, folders to leave alone); `cli-baton settings` lists every choice and where it comes from, and the
  dashboard has the same page. Change nothing and it works as it always did.
- **Need your computer for something else?** `cli-baton pause` stops everything with its work saved, also after
  a restart; `cli-baton resume` carries on.
- **OpenCode and Pi** work too (experimental), so a relay can use a cheap or local model. They are used only
  when you add them with `cli-baton models` or name one with `--on opencode`.
- **App or terminal:** it works with Claude Code and Codex in their desktop apps and in a terminal, on your own
  computer. It can't take over sessions that run in the cloud.

## Before you leave it alone

It edits code without you watching. `cli-baton relay "<goal>" --plan` shows everything it would do in your
repo, with no model call and no change.

- **Permissions:** by default Claude Code and Codex review their own risky commands (their auto modes). That
  is a check, not a sandbox: an action the task clearly asks for can still reach outside the project.
  `--permissions safe` allows only edits, your test command and read-only git; `full` turns every check off.
- **Your work:** it refuses to start on uncommitted changes, except with `--pickup`, where they are the
  stopped agent's work and become the first commit. Every turn is a commit you can review or drop.
- **"Done"** needs your tests to pass, with none removed, skipped or rewritten to fit, and no credential in the
  code ([every check, in two minutes](docs/DONE-AT-A-GLANCE.md)).
- **It stops by itself** when done, when it makes no progress, or at 30 turns or 24 hours. `--max-cost` and
  `--max-tokens` cap what it spends.
- **Limits are waited out, never evaded.** No account rotation, and nothing runs on an agent at its limit. It
  uses your own logins and keys on your own machine, and you are responsible for each provider's terms.

[The full guide](docs/GUIDE.md) has the details, the other commands, the MCP server and the library.

## Does it actually work?

- **A real limit, once so far** (24 December 2026): Claude Code stopped in the middle of a feature. The watcher
  noticed and Codex finished it in 8 minutes, with all 443 tests passing and nobody stepping in.
- **Simulated limits:** 8 of 8 tasks finished with `relay`, 1 of 8 with nobody carrying on
  ([RelayBench](docs/bench/RELAY.md)).
- **Switching agents mid-task** finished as often as not switching, over 44 real runs between Claude Code and
  Codex. Without the handoff, the next agent finished only 76% ([results](docs/bench/RESULTS.md)).
- **False "done":** none in 929 runs with scripted agents that cheat, crash or stop early. With the test command
  alone deciding, 224 ([method](docs/bench/REAL-REPOS.md#everything-at-once)).

The samples with real agents are small; [the guide](docs/GUIDE.md#does-it-actually-work) lists them all,
with what went wrong.

## Where cli-baton keeps things

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| The app (install scripts) | `%USERPROFILE%\.cli-baton\app` | `~/.cli-baton/app` | `~/.cli-baton/app` |
| Shared state (usage limits, the relay list, events, the watcher) | `%USERPROFILE%\.cli-baton\state` | `~/Library/Caches/cli-baton` | `$XDG_STATE_HOME/cli-baton` (else `~/.local/state/cli-baton`) |
| Your own settings (`cli-baton settings`) | `%USERPROFILE%\.cli-baton\config` | `~/Library/Application Support/cli-baton` | `$XDG_CONFIG_HOME/cli-baton` (else `~/.config/cli-baton`) |
| Each project's sessions, relays and lessons | `.clibaton\` in the project | `.clibaton/` in the project | `.clibaton/` in the project |
| The same for a folder without git, with its saved copy for `undo` (kept 30 days) | `folders\` in the shared state | `~/Library/Application Support/cli-baton/folders` | `folders/` in the shared state |

`CLI_BATON_HOME` sets the app folder and `CLI_BATON_STATE_DIR` the shared state folder (`CLI_BATON_CONFIG_DIR` your settings), on any
system. On Windows, cli-baton before 0.2.0 kept its state in `%LOCALAPPDATA%\cli-baton`; the first
run of 0.2.0 copies it to the new folder once and changes nothing in the old one. `cli-baton doctor`
says which folder is in use.

## Docs

- [The full guide](docs/GUIDE.md)
- [API reference](docs/API.md)
- [Use it from Claude Code, Codex and Gemini CLI (MCP)](docs/MCP.md)
- [Writing an adapter](docs/ADAPTERS.md) (and the conformance kit)
- [Context design: sessions, handoffs, the compiler, memory](docs/CONTEXT.md)
- [Session format spec (cli-baton/session/1)](docs/spec/session-v1.md): an open, versioned NDJSON format with a JSON Schema and conformance examples, so other tools can read and continue sessions
- [HandoffBench results](docs/bench/RESULTS.md): does a coding task still get finished when the agent changes mid-task? Method, results and limits
- [Coding handoff demo](examples/coding-handoff): a real refactor started on Claude and finished on Codex
- [How cli-baton decides a task is done](docs/DONE.md): the checks, what the relay puts right on its own, and what it can't know
- [What "done" means, at a glance](docs/DONE-AT-A-GLANCE.md): the same, one line each
- [Beta testers](docs/BETA.md) · [Beta checkpoint](docs/BETA-CHECKPOINT.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Agent versions tested](docs/AGENT-VERSIONS.md)
- [Design](docs/DESIGN.md) · [Decisions](docs/DECISIONS.md)
- [Examples](packages/core/examples)

## License

[MIT](LICENSE)

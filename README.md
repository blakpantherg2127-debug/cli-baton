# cli-baton

[![ci](https://github.com/blakpantherg2127-debug/cli-baton/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/blakpantherg2127-debug/cli-baton/actions/workflows/ci.yml) [![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Keep using Claude Code or Codex as you do now. When one hits its usage limit, cli-baton takes over.**

<img src="docs/assets/takeover.svg" alt="Claude Code hits its usage limit partway through a task; Codex carries on and finishes it, with the tests passing" width="100%">

<sub>A real two-minute run, sped up and shortened ([all of its output](docs/assets/takeover.txt)). The usage limit is simulated.</sub>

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
- **Your code stays yours.** It works on a git branch of its own, commits after every turn, and never
  merges or pushes to your branches. Your project has to be in git ([how, once](docs/QUICKSTART.md#your-project-has-to-be-in-git)).
  Don't carry on in the old session meanwhile.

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

Windows (PowerShell), or without a terminal: [the Windows app](#on-windows-without-a-terminal) and
[the Mac app](#on-a-mac-without-a-terminal).

```powershell
irm https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.ps1 | iex
```

Git and Node 22.13+ have to be on the computer, and on Windows the installer offers to add what's
missing. It then installs the `cli-baton` command and runs `cli-baton setup`, which
checks your agents and offers to start the watcher at login (so cli-baton notices when Claude Code
or Codex hits its limit). `cli-baton upgrade` updates it, says what's new
and restarts the watcher; `cli-baton uninstall` removes it. Prefer
to see each step? [docs/BETA.md](docs/BETA.md) does the same by hand. [Where it keeps things](#where-cli-baton-keeps-things) lists its folders.

`cli-baton doctor` then shows each agent it found, and says which are installed but not signed in
(sign in to them as you normally would). A relay works in a git project with at least one commit.
The project's test command (`npm test`, `pytest`, `go test ./...` …) is found by itself, or name one with
`--verify "<command>"`: "done" means it passes. With no tests, the work is checked against what you asked.

Then work as usual. When an agent hits its limit, you get a notification, and with `--relay auto` the
relay is already running. Want it on your phone too? `cli-baton notify setup`.

## On Windows, without a terminal

<img src="docs/assets/app/home-working.png" alt="The cli-baton window at night: the time, one sentence saying Codex is working on a task, three short lines under it (the file it is changing, how many tests pass, how long it has gone), and a timeline of which agent worked when" width="100%">

The Windows app does all of this from one window, with no commands to type.

1. **Install.** Download [cli-baton-setup.exe](https://github.com/blakpantherg2127-debug/cli-baton/releases/latest/download/cli-baton-setup.exe)
   and open it. It installs for you only, with no admin rights, and brings its own Node. The installer isn't
   signed yet, so Windows says "Windows protected your PC": choose "More info", then "Run anyway". Windows 11's
   Smart App Control and some company computers don't allow that.
2. **The first start** shows which agents it found and which need signing in, whether Git is there (with where
   to get it), and one switch, "Finish it by itself at a limit", off until you turn it on. Git has to be on the
   computer: cli-baton keeps every step of the work with it, on a branch of its own.
3. **The first hand-over.** Work in Claude Code or Codex as you always do. The app waits by the clock; closing
   the window keeps it there. When an agent stops at its limit, the window says so, and "Finish it" hands the
   task to another agent. That agent carries on in the same folder, so leave the files there to it until it is
   done. If the folder isn't a git project yet, "Set it up" makes it one first, and shows
   beforehand what it takes and what it leaves out (secrets, and built or downloaded folders). While the other
   agent works, the window says which file it is on, how many tests pass, and how long it has gone.
4. **Look at the work.** Review lists what you asked for and how each part was checked, and each changed
   file opens to show its lines, marked with + and − and read out by a screen reader. Keys and passwords are
   hidden.
5. **Keep it, or say what's wrong.** "Keep it" puts the work into your branch. It never touches a file of yours
   that isn't saved in git: when the work would, it says which file and changes nothing. "Undo it" takes the work
   back out and keeps what came after. "Not this way" takes your own words, and the work carries on from its
   branch with them.

<img src="docs/assets/app/review-file.png" alt="Review: a finished task with Keep it as the first button, the list of changed files, and one file opened to show its added and removed lines" width="100%">

Settings has **Phone messages**: Telegram, Discord, ntfy or Slack, step by step, with a test message. It also
has Update and Uninstall. An update keeps your settings and waits while a task is still running; uninstalling
leaves your projects as they are. A cli-baton you already installed (with the PowerShell line above, or with
npm) is used with its settings if it is new enough, and uninstalling the app leaves it.

## On a Mac, without a terminal

The Mac app is the same page in a Mac window, with an icon in the menu bar that shows whether an agent is
working, paused or needs you. Closing the window keeps it there. It brings its own Node, needs macOS 13 or newer,
and comes for Apple silicon and for Intel. It comes with the first release after 0.2.1; until then, use the
terminal line above.

1. **Install,** with one line in Terminal. It downloads the app for your kind of Mac from this project's latest
   release, checks it against its checksum, puts it in your Applications folder and opens it, with no warning:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install-app.sh | sh
   ```

   Or download the .dmg from the [latest release](https://github.com/blakpantherg2127-debug/cli-baton/releases/latest)
   (`cli-baton-mac-arm64.dmg` for Apple silicon, `-x64` for Intel) and drag cli-baton onto Applications. The app
   isn't signed by an Apple developer yet, so the first time, macOS says it can't check it for malicious software:
   choose Done, then **System Settings → Privacy & Security → Open Anyway**.
2. **The first start and the hand-over** are the Windows app's, above: which agents it found, whether Git is there,
   "Finish it by itself at a limit", then Finish it, Review, and Keep it or Undo it.
3. **Settings** has Open at login, phone messages, Update (only from this project's own newer release, checked
   against its checksum) and Uninstall, which removes the app, its login item, its log and its settings and leaves
   your projects as they are. A cli-baton you installed with the terminal line is used with its settings, and
   uninstalling the app leaves it.

GitHub's Mac machines build it, start it and take pictures of it on every change; no person has tried it on a
Mac of their own yet. What a Mac does while you're away (sleep, a closed lid, notifications) is in
[Troubleshooting](docs/TROUBLESHOOTING.md#on-a-mac).

## The commands you'll use

```bash
cli-baton watch --install --relay auto    # take over by itself at a limit
cli-baton relay --pickup                  # finish the session that just hit its limit
cli-baton continue                        # carry on yourself in the next agent
cli-baton status                          # which agents are ready, and which wait for a reset
cli-baton report                          # what happened while you were away
cli-baton back                            # back from your limit: what the other agent did and what is left
cli-baton models                          # choose who does the work, from a numbered list
cli-baton dashboard                       # all of it on one local page
cli-baton settings                        # what it does on its own, and where each choice comes from
```

<img src="docs/assets/dashboard.png" alt="The dashboard: one relay running, and two finished ones with buttons to review, merge or open a pull request" width="100%">

<sub>`cli-baton dashboard`, with example projects. It works on your phone too.</sub>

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

- **Real limits, three so far** (24 and 25 December 2026). In the first, Claude Code stopped in the middle of a feature; the
  watcher noticed and Codex finished it in 8 minutes, with all 443 tests passing and nobody stepping in. The other two came
  during one long job: the first of them handed over an older request, which is fixed, and the second carried on the right one.
- **Simulated limits:** 8 of 8 tasks finished with `relay`, 1 of 8 with nobody carrying on
  ([RelayBench](docs/bench/RELAY.md)). Claude Code can now go on by itself once its limit resets; `relay` does the
  work during the wait.
- **Handing over yourself:** with `cli-baton continue`, 6 of 6 jobs finished; typing "read the last agent's log"
  finished 5 of 6, and "read the git diff and carry on" 2 of 6 ([comparison](docs/bench/FREE-PROMPT.md)).
- **Switching agents mid-task** finished as often as not switching, over 44 real runs between Claude Code and
  Codex. Without the handoff, the next agent finished only 76% ([results](docs/bench/RESULTS.md)).
- **False "done":** none in 929 runs with scripted agents that cheat, crash or stop early. With the test command
  alone deciding, 224 ([method](docs/bench/REAL-REPOS.md#everything-at-once)).

**When you don't need it:** a task that fits inside your usage limit. On [eight of those, in five
rounds](docs/bench/PLAIN-RELAY.md), one agent with a careful prompt got every one right. So did `relay`,
which took about 30 seconds longer each and about 20% more tokens. On [nine harder tasks](docs/bench/HARD-TASKS.md)
the plain prompt was right every time too.

The samples with real agents are small; [the guide](docs/GUIDE.md#does-it-actually-work) lists them all,
with what went wrong.

## Where cli-baton keeps things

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

## What leaves your computer

cli-baton has no server of its own and sends nothing to the people who make it. It reaches these, and only these:

- **Your agents' companies**, through the agents themselves (Claude Code, Codex, Antigravity, Gemini CLI and the
  others): the work they do, as always. While the app or the dashboard is open, it also asks Claude Code and
  Antigravity how much of their limits is used, at most every 2 minutes, without a prompt.
- **GitHub**, through `git` and `gh`, for a project on GitHub: whether `gh` is signed in (when the app first looks,
  and again after something changed), whether a pull request it opened was merged (every 10 minutes while one
  waits), and the branch and draft pull request when you ask for one.
- **Phone messages you set up** (`cli-baton notify setup`, a webhook): what the task was and how it ended, and with
  Telegram or Discord the pictures of finished work. With Telegram's buttons, the watcher asks Telegram for presses.
- **Tailscale**, only with `cli-baton dashboard --tailscale`.
- **The apps' updates**: GitHub's releases, only when you press Check for updates, and the new app only when you
  press Install it.
- **Installing and upgrading**: GitHub for the code, and npm's registry for the packages its lock file names.

Links on the page (an agent's download page, Git, a pull request) open in your browser only when you click them.

## Docs

**Using it**
- [Quickstart](docs/QUICKSTART.md): from install to a first finished relay
- [The full guide](docs/GUIDE.md): every command and setting
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [What "done" means](docs/DONE-AT-A-GLANCE.md), and [how it is checked](docs/DONE.md)
- [Use it from inside Claude Code, Codex and Gemini CLI](docs/MCP.md)
- [Agent versions it was tested with](docs/AGENT-VERSIONS.md)
- [Testing the beta](docs/BETA.md)

**Building on it**
- [The library](docs/LIBRARY.md) and its [API reference](docs/API.md)
- [Writing an adapter](docs/ADAPTERS.md) for another agent
- [Session format](docs/spec/session-v1.md): an open format, so other tools can read and continue sessions
- [How handoffs are made](docs/CONTEXT.md), [design](docs/DESIGN.md) and [decisions](docs/DECISIONS.md)
- Measurements: [switching agents mid-task](docs/bench/RESULTS.md), [usage limits](docs/bench/RELAY.md),
  [relay against a plain prompt](docs/bench/PLAIN-RELAY.md), [harder tasks](docs/bench/HARD-TASKS.md)

## License

[MIT](LICENSE)

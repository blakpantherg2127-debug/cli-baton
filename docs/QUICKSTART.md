# Quickstart

From install to a first finished relay, in six steps. You need Node 22.13 or newer and git (on
Windows the installer offers to add what's missing; you never have to use git yourself), and at least one coding agent signed in: Claude Code (`claude`), Codex (`codex`), Antigravity (`agy`) or
the Gemini CLI (`gemini`). Two agents let cli-baton switch when one hits its limit.

Only use the Claude or Codex **app**? On Windows that's enough: cli-baton uses the program inside the app.
If that program still has to be signed in, `cli-baton setup` gives you the line to paste. On a Mac, it uses the
program inside the Codex app (`Codex.app/Contents/Resources/codex`, found on GitHub's Mac machines with the Codex
app for Apple silicon). The Claude app for Mac carries no command-line program of its own; cli-baton looks for the
one it downloads for Claude Code, in `~/Library/Application Support/Claude/claude-code`, which hasn't been tried,
since that needs signing in. Without it, install Claude Code's own command. Rather have a window than a terminal?
There is [an app for Windows and for Mac](../README.md#on-windows-without-a-terminal).

## 1. Install

macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.ps1 | iex
```

**You should see** the agents it found, and a question about starting the watcher at login. Say yes:
the watcher is what notices a usage limit while you work.

## 2. Check your setup

```bash
cli-baton doctor
```

**You should see** a ✓ for each agent it found, with its models, and what each installed version
supports, including the permission mode cli-baton will use with it (`auto` on a current Claude Code
or Codex). A missing agent comes with the command that installs it. At the end, where cli-baton
keeps its state.

## 3. When an agent stops at its limit

Work as usual. When Claude Code or Codex stops at its usage limit, you get a notification. In the
project's folder:

```bash
cli-baton continue --show
cli-baton continue
```

**You should see**, from the first command, the handoff: what you asked for, decisions and
corrections, files changed and the test state. It costs nothing. The second command opens the next
ready agent in your terminal, already reading that handoff.

## 4. A first relay

Go to a small project and give cli-baton a task to finish on its own:

```bash
cli-baton relay "Add our opening hours to the page"
```

It finds the project's test command by itself. To name one, add `--verify "npm test"`. With no tests, the work is
checked against what you asked.

### Your project has to be in git

cli-baton works on a git branch of its own, so your files stay as they are. If a folder isn't in git yet, it says so
and starts nothing. Make it a git project once, in that folder (nothing leaves your computer):

```bash
git init
git add -A
git commit -m start
```

If the folder holds files with keys or passwords (like `.env`), name them in a `.gitignore` file first. If git asks who
you are, run the two `git config` lines it prints, then the commit again.

**You should see** a start line with the branch it works on (`baton/relay-<id>`), then one line per
turn: which agent worked, the test result and a checkpoint commit. It ends with a done line and whether
the branch merges cleanly, or says why it stopped. Your checkout isn't touched: the work is on its own
branch.

## 5. Watch it from the dashboard

```bash
cli-baton dashboard
```

**You should see** a link to open in your browser. The page lists running relays, what needs you
(with a Create PR button on finished work), your agents and their limits. `cli-baton dashboard --once`
prints the same in the terminal.

## 6. In the morning

```bash
cli-baton report --since 12h
```

**You should see** what happened while you were away: relays started, done, verified, merged and
stuck; what needs you; tokens and the cost at API prices per agent; and the pull requests opened.

Next: [docs/BETA.md](BETA.md) has more to try and how to report a problem, and the
[full guide](GUIDE.md) has the details.

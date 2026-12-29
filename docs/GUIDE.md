# The full guide

Everything beyond the [README](../README.md): how `relay` and `continue` behave, what they may do on
your machine, the measurements in full, the other commands, and the library.

- [Relay and continue](#relay-and-continue)
- [Settings](#settings)
- [What `relay` can and can't do](#what-relay-can-and-cant-do)
- [Does it actually work?](#does-it-actually-work)
- [More about the main path](#more-about-the-main-path)
- [Experimental](#experimental): other commands, the MCP server, the library
- [What has been verified](#status)

## Relay and continue

- **`relay`** works on a branch of its own. Each turn goes to the best ready agent, with your
  tests and a checkpoint commit after every turn. When an agent hits its limit, the next one
  continues. When every agent is at its limit, it waits for the earliest official reset. It stops
  when your tests pass. Add `--review` and a *different* agent reviews the whole diff before it
  counts as done.
- **`continue`** finds your latest Claude Code, Codex or Antigravity session for this folder,
  writes a handoff (what you asked for, decisions and corrections, files changed, test state) and
  opens the next ready agent in your terminal, already reading it. `--show` previews the handoff
  for free.
- **How far it goes is up to you.** Both finish the task that was interrupted, then stop and say what is
  still open. Add `--keep-going` and the agent then does the rest of what you asked for in that
  session. It doesn't invent work, and it lists instead of doing anything that deletes, publishes,
  spends money or needs your decision.
- **Agents switch on their own.** In `relay`, an agent that makes no progress for 2 turns in a row
  hands the work to the next one. In `run` and `continue`, an agent that hits its limit mid-answer
  or mid-session is replaced by the next ready one, which is told what was already done. cli-baton
  keeps a track record of which agent finishes which kind of task (`cli-baton track-record`) and
  tries the one that finishes first. `--no-switch` and `--no-learn` turn either off.
- **You choose the models.** By default the model you set in each CLI goes first (Claude Code's
  `model` setting, Codex's `config.toml`). To change it, run `cli-baton models` and type the numbers in
  the order you want. In a script, `cli-baton models --order codex,opus,sonnet` does the same, and
  `--skip` leaves some out.
- **Each project remembers what it taught.** The commands that worked, the project's conventions,
  failures earlier agents fixed (and in which files), and shortcuts the relay refused are kept in
  `.clibaton/lessons.json` and given to every later agent in that project, whichever tool it is.
  Only what cli-baton saw happen goes in, never an agent's own claims. `cli-baton lessons` shows
  it; `--add "<note>"` adds your own.
- **One page for all of it.** `cli-baton dashboard` serves a local page with every running,
  waiting and queued relay on this machine (which agent is on it now, how many turns, when it
  resumes), each agent's state, usage window and reset time, the tokens and dollars spent, and
  every task's verification result with its checks and problems. It listens on 127.0.0.1 only and
  needs your local token; `--once` prints the same in the terminal.
  From your phone: `--tailscale` (your tailnet, HTTPS) or `--lan` (your private network), each
  with a one-time pairing code. See [TROUBLESHOOTING.md](TROUBLESHOOTING.md), "The dashboard on your phone".
  Done work that isn't merged has a **Create PR** button: it asks first, then opens the draft pull request
  `relay --pr` would have opened (`cli-baton relay --open-pr --id <id>` does the same).
- **What happened while you were away.** `cli-baton report` (default: the last 12 hours;
  `--since 2d` or a date for more) says how many relays started, finished, were verified, merged
  or got stuck, which ones need you and why, the tokens and the cost at API prices per agent, and
  the pull requests opened. `--json` gives the same as data.

## Settings

`cli-baton settings` lists what cli-baton does on its own, and where each value comes from. The dashboard's
**Settings** page shows the same list and changes it from your own computer (a paired phone can only read it).
`cli-baton settings guide` asks the five questions people answer once.

| Setting | Default | What it does |
| --- | --- | --- |
| `takeover` | off | When Claude Code or Codex stops at its limit, the watcher starts a relay to finish the task (like `watch --relay auto`). Turning it on adds the hook that stops Claude Code's own restart of that work. |
| `agents` | cli-baton chooses | Which agents do the work, in order: the same list as `cli-baton models`. |
| `permissions` | auto | `auto`, `safe` or `full` (see below). |
| `switch-at` | 85 | Start the next turn on another agent at this percent of a usage window, and warn you at this point in a session you use; 100 turns both off. |
| `hand-over` | off | Near the limit (`hand-over-at`), a Claude Code or Codex session you use can hand its task over before it is cut off. `off`: only the warning. `ask`: the warning has a Hand over now button. `auto`: the session is asked to finish its step and stop, then a relay carries on. |
| `hand-over-at` | 95 | How full a usage window is when the hand-over is offered or started. |
| `use-leftover` | off | Do the tasks you saved with `cli-baton later` on usage that would otherwise go unused (see below). |
| `leftover-hours` | none | Start those only between these times, like `01:00-07:00`; none: any time. |
| `token-limit` | none | A relay stops after this many tokens. |
| `notify-on` | done, stuck, waiting, needs-review | Which events send a phone message (also `limit-soon`). |
| `quiet-hours` | none | No phone messages between these times, like `22:00-07:00`. |
| `screenshot` | off | A done message on Telegram or Discord, and the dashboard, show up to three pictures of the page the work changed: before, after, and at phone size. Never on ntfy. `notify setup` offers it. |
| `keep-awake` | on | While a relay works, the computer doesn't go to sleep by itself (the screen may still turn off). `plugged-in`: only on mains power. Not while it waits for a usage reset. Closing a laptop's lid still puts it to sleep. |
| `pass-on` | all | What the next agent gets besides the conversation. `all`: the pictures you sent, the agent's temp files, and the notes Claude Code keeps about the project (not those about you). `files`: pictures and files, no notes. `off`: only the conversation. |
| `never-touch` | none | Folders cli-baton never takes over or works in. A path inside a project (`secrets/`) is a folder the agents may not change there. |

```bash
cli-baton settings set takeover on
cli-baton settings get permissions     # its value, where it came from, what it takes
cli-baton settings reset switch-at
```

Each value comes from the first of: a flag (`--permissions`, `--switch-at`, `--max-tokens`, `--on`), an
environment variable (`settings get` names it), the project's `clibaton.config.json`, your own settings, the
default. **A project file can only make things stricter**: it comes with a cloned repository, so somebody else
may have written it. It can choose `safe` permissions, turn takeover off for its folder, lower the token limit
and add folders to leave alone. A looser value there (full permissions, takeover on, a higher limit) is left
out, and `cli-baton settings` says so. It can't add a notification target, and the settings that are about you
(agents, notifications, quiet hours) aren't read from it at all. Its `targets` may choose agents, models and
effort, but not a program, extra arguments, a server or a key (`bin`, `extraArgs`, `baseUrl`, `apiKeyEnv`):
for those, name the file yourself with `--config clibaton.config.json`.

## What `relay` can and can't do

It edits code without you watching, so here is exactly what it does. `cli-baton relay "<goal>" --plan`
prints all of it for your repo first (the test command, setup, permissions, agent order, branch and
worktree), with no model call and no change to anything.

- **Its own branch, in its own worktree.** It creates `baton/relay-…` from your current commit and
  works there, in a git worktree outside your checkout, so you can keep working and several relays
  can run at once (`relay --queue tasks.json`). It never touches your other branches, and it never
  pushes or merges into your branches. If your branch moved on while it worked, it merges your
  latest into its own branch and has an agent resolve any conflict, so the branch it hands back
  merges cleanly.
- **Your changes stay yours.** It refuses to start on uncommitted changes. The exception is
  `--pickup`, where they are the walled agent's work and become the first checkpoint.
- **It needs a git project.** In a folder without git it starts nothing and prints the three commands that make
  it one (`git init`, `git add -A`, `git commit -m start`). At a usage limit there, the notification says the same.
  A session opened in a folder above the one git project it worked on is finished in that project.
- **No tests? It works all the same.** "Done" then rests on the check of the work against what you asked, and the
  report says so. The agents are told not to add tests nobody asked for.
- **Every turn is a commit**, including a turn cut off by a limit or Ctrl-C. Review it with
  `git log` and `git diff main...baton/relay-…`, and keep it or delete the branch.
- **Auto permissions by default: each CLI reviews risky commands itself.** An editing turn uses
  Claude Code's auto mode (`--permission-mode auto`) and Codex's automatic review (what
  `--approve-for-me` sets: the `workspace-write` sandbox, with commands that need more sent to
  Codex's reviewer). Routine work (installs, builds, tests) runs unattended, and actions that look
  risky are refused. It is a check, not a sandbox: an action the task clearly asks for can still
  reach outside the worktree (measured: both CLIs deleted a folder outside the project when the
  prompt asked them to), and text in your repo or a page it reads could steer it. Gemini, agy
  and OpenCode have no such mode, so they get edits and your tests. The checker and reviewers stay
  read-only. Auto needs a recent Claude Code and Codex; an older one gets safe instead, and the
  relay's first lines and `cli-baton doctor` say so. Choose with **`--permissions auto|full|safe`** (or `CLI_BATON_PERMISSIONS`, or
  `cli-baton settings set permissions <mode>`; a project's config file can choose a stricter mode, never a
  looser one):
  - **`full`** (`--full-access`): each CLI's bypass mode (Claude `--dangerously-skip-permissions`,
    Codex `--dangerously-bypass-approvals-and-sandbox`, Gemini `yolo`). No prompts, no sandbox,
    any command as you.
  - **`safe`** (`--safe-permissions`): edits, your `--verify` command and read-only git (Claude
    `acceptEdits`, Codex `workspace-write`).
- **Your tests decide "done", and can't be gamed.** It runs your `--verify` command after every
  turn, on your machine. Before it says done, your `--check` commands must pass too (and any
  `--hidden-check`, which agents never see), no protected file may have changed
  (`--protect "tests/**"`), no test may be removed, skipped or rewritten to fit, the type check and
  lint your project already has must still pass, and no credential may be in the code.
  `--clean-verify` repeats it all in a fresh checkout. On Denque, Mnemonist and Lunr this turned 24
  false dones out of 42 runs into none ([real-repo proof](bench/REAL-REPOS.md)).
  [What "done" means, at a glance](DONE-AT-A-GLANCE.md) lists every check in two minutes, and
  [how it decides](DONE.md) has the details.
- **The summary says what to review.** Every package the work adds, every public function or class
  it removes or renames, every question an agent asked (agents are told nobody can answer, so they
  choose and say what they chose), and everything the relay put right on its own: work an agent
  left on another branch, a stale git lock, a changed hooks path, a dev server left running, edits
  in your own checkout (reported, never reverted).
- **Slow suites are fine.** The first test run may take an hour; later runs get three times what it
  took (`--verify-timeout` to set it). Tests run with `CI=true`, so a runner that watches for
  changes runs once.
- **It stops on its own** when the tests pass; when nothing changes for 3 turns (one agent) or
  4 turns across agents (after the switch has had its chance); when agents keep
  failing for reasons other than a limit; or at `--max-turns` (30) / `--max-hours` (24).
  `relay --resume` carries on.
- **It survives its own crashes.** It records each turn before the agent starts editing, so if its
  process dies the next start commits what the agent left and carries on. `--supervise` restarts it
  by itself, and after a reboot `relay --resume-all` (run by `watch` at login) resumes it. A turn
  that kills it 3 times stops it; `--max-cost` / `--max-tokens` cap spending across restarts.
- **Limits are waited out, never evaded.** No account rotation, and nothing runs on an agent
  that is at its limit.

> **Your accounts, your terms.** cli-baton runs on your machine with your own CLI logins and API
> keys. It is not a hosted service and it does not rotate accounts. Editing agents run in the
> permission mode you choose (auto by default, see above), and it respects every limit it sees.
> You are responsible for using each provider within its terms.

## Does it actually work?

Measured on real CLIs, not mocks ([full results, method and limits](bench/RESULTS.md)):

- **Real agents on real repos, live: 6/6 ended correctly with no intervention** (95% range
  61%–100%), **0 false dones**, median 1.5 turns and 4 minutes a task. Claude Code and Codex, signed
  in on a Windows PC, worked 6 feature requests in Denque and Mnemonist, each judged in a fresh clone
  ([results](../packages/core/bench/real-repos/results/2026-12-19-real-claude-codex.md)). It ran once,
  with full access, from a build of the fixes in #119 and #125. An earlier attempt was stopped at
  2/3: a cli-baton bug ([#119](https://github.com/blakpantherg2127-debug/cli-baton/pull/119))
  emptied the shared packages, and correct work was called stuck. Six tasks is a small sample.
- **On real projects with new stacks:** on a Python app and a TypeScript/vitest app (scratch
  clones of the maintainer's own), the agents' work passed acceptance checks written before the
  run, 3/3 every time (4 runs). One relay ended as a true "done" on the first try. Three others
  ended "not done" on correct work because of cli-baton's own checks, which are now fixed. Each
  result was seen once or twice.
- **Task completion after a forced switch: 100% of the no-switch baseline** across 44 real runs
  of coding and research tasks (Claude → Codex and Codex → Claude). Without the handoff, the next agent
  finished only 76%: it missed exactly the requirements and corrections that existed only in the
  conversation.
- **Claude → Antigravity (agy): 80% of baseline on 2 tasks** (6 runs), against 63% without the
  handoff: below the 85% bar, and the open gap for this pair.
- **Unattended, through walls ([RelayBench](bench/RELAY.md)):** eight coding and research
  tasks, including an 8-part argument parser and a 7-part job queue, each with walls placed at
  random points inside the work. With `relay`, **8/8 finished** and passed their hidden tests, even
  though both agents hit their limits mid-turn in 7 of them and the relay had to wait out a reset.
  The same walls with nobody carrying on: **1/8**.
- **Unattended agents can't fake "done" ([real-repo proof](bench/REAL-REPOS.md#everything-at-once)):**
  67 ways agents and projects go wrong (claiming done, editing or overfitting the check, skipping,
  untracking or rewriting tests, breaking lint or a typecheck the tests don't run, committing a
  credential, leaving debug output or a patch's `.rej`, adding a test that checks nothing or
  reaches the internet, hanging, crashing, hitting a limit…) on 15 real feature requests in three
  languages (Denque, Mnemonist and Lunr in JavaScript, Go's own `container` packages, and gyp-next,
  the Python copy npm ships inside node-gyp): **929/929 runs ended correctly, 0 false dones**. With
  its test command alone deciding, 690/929 ended correctly, with 224 false dones. These are
  scripted agents, so this proves what the relay catches, not how often real agents finish.
- **Fact retention: 97.9–98.3%** of the current facts reach the next agent, corrections included,
  even when the handoff is squeezed into a quarter of the transcript.
- **[A real refactor](../examples/coding-handoff)** started on Claude, hit a wall, and was finished by
  Codex from "Continue the task." alone. Hidden tests: 9/9.

## More about the main path

```bash
npx cli-baton continue                     # open the next agent here, with the handoff loaded
npx cli-baton relay --pickup                       # or let cli-baton finish it unattended
npx cli-baton continue --on gemini --prompt "finish step 4"
npx cli-baton continue --print --allow-edits --verify "npm test"   # headless: one agent turn, edits allowed
```

A handoff is compact, so it leaves things out, but nothing is lost: its last line names the session
and how to get any exact earlier turn back. `cli-baton hist latest` lists your prompts by turn
number; `hist <session> 12` prints turn 12 in full, `hist <session> 10 14` a range (long tool output
shortened), and `--grep <text>` the turns that mention something. It reads the agent's own log while
it's on this machine, including what came before a compaction. Agents with cli-baton's MCP server
get the same as the `baton_history` tool.

Every agent that takes over also gets a brief, the way a careful user would hand over a task: the
test command, where the tests live, the lint and type checks, the other agent's instruction file
(Codex never reads CLAUDE.md, Claude never AGENTS.md) and a short checklist for what the task
touches. A one-line goal is also read as concrete criteria by one cheap call; they guide the agent
and are never checked. `relay --show-brief` shows it; `--no-brief` turns it off.

cli-baton also learns from its own results, on your machine only: which agent and model tier, and
which brief, finish each kind of task for the least, with merged branches counting most.
`cli-baton learn --show` says what it learned and how sure it is; until there is evidence it keeps
today's defaults.

**From inside the agent:** `cli-baton install-skill` adds a skill to Claude Code and Codex (and a
`/baton` command to Claude Code). Then say "continue my last session with cli-baton" or "finish this
unattended" right there; `--uninstall` takes it out again.

**OpenCode and Pi (experimental):** cli-baton can also run [OpenCode](https://github.com/anomalyco/opencode)
and [Pi](https://github.com/earendil-works/pi), so a relay can use a cheap or local model through
them. They run the model you set up in them, often one you pay for by use, so cli-baton uses them only
when you say so: `--on opencode` for one run, or add them with `cli-baton models` so automatic takeovers
use them too. `--on opencode` runs the model you last used in OpenCode. You can also add several OpenCode
models, each in its own place in the order: a free one after a paid one, say. Tried for real on small
tasks (OpenCode 1.18.18, Pi 1.11.0). Pi never asks before it runs a command, so nothing holds it back
when you're away; OpenCode refuses to leave the project folder.

`cli-baton help relay` lists every relay option. Among them:
- `--switch-at <percent>` (default 85; 100 turns it off) starts the next turn on another agent once
  the current one has used that much of a usage window, so a turn isn't cut off halfway by the limit.
- When two turns in a row change the same files and the same tests keep failing, the relay goes back
  to its best checkpoint and tells the next agent what not to repeat. The discarded commits are kept,
  and `--no-rollback` turns it off.
- `--pr` turns a finished relay into a draft pull request: one squashed commit, opened with `gh`.
- Phone notifications on ntfy, Telegram, Discord or Slack (or anything Apprise knows) tell you when a relay
  is done, stuck or waiting: `cli-baton notify setup` asks which, takes what you paste and sends a test
  message ([details](TROUBLESHOOTING.md#phone-notifications)). On Telegram, with the watcher running, a message
  comes with **Stop**, **Keep going** and **Undo** buttons (Undo asks again).
- Other tools can follow relays: `cli-baton events [--follow] [--json]`, the MCP tool `baton_events`,
  or a signed webhook (`cli-baton events --webhook <https url>`;
  [details](TROUBLESHOOTING.md#relay-events-and-webhooks)).

**Never miss a wall:** `npx cli-baton watch` notices when Claude Code **or Codex** hits its usage
limit, even when you use them directly, from their own log records, with the exact reset time.
cli-baton routes around that agent until the reset and notifies you. `watch --relay auto` also starts
`relay --pickup` in that folder, so the task carries on without you. It checks the work with the test
command the session or the project shows (`--relay "npm test"` names one); with none, it checks the
work against what you asked. A session that used up its limit but was not cut off is left alone, and
if another session is still working in that folder, the relay waits until it stops.

**Claude Code's own restart:** Claude Code goes on by itself when its limit resets, also with work a
relay already took over. So `watch --install --relay auto` adds a small hook to Claude Code's user
settings (`~/.claude/settings.json`) that stops that one restart and tells you which branch the work is
on. It never touches what you type, and `watch --uninstall` takes it out again.

**Coming back:** when you go back to the session a relay took over, your first prompt there goes through as it
is, and Claude Code also gets a few lines on what the other agent did and what is left: who worked on it, how
many turns, the tests, how it ended, its open items and where the work is. Once per relay. Back in Codex or
anywhere else, `cli-baton back` in that folder prints the same.

That hook can't see everything: Claude Code wakes a stopped session's helper agents without a prompt. When they,
or the session itself, go back to changing files, the relay commits what it did on its branch, which stays
checked out, and steps aside, so two agents never work in one folder. Asking a question in that chat doesn't
stop it. To have the relay finish instead, stop Claude Code and run `cli-baton relay --resume`.

**A warning before the limit:** the watcher also says when a session you are using is close to its limit:
at your `switch-at` percent (85 by default), once per window, with the time left when the pace tells ("about
25 minutes left at this pace") and how to hand over cleanly (let it finish its step, then `cli-baton continue`).
It never stops or changes your session. Codex writes its usage in its own log, so every Codex session is
covered. Claude Code doesn't, so while one of its sessions is working the watcher asks Claude Code for its usage
every 5 minutes, without a prompt: it costs nothing and uses no tokens (never while cli-baton is paused). Claude
Code calls that way of asking experimental; when it doesn't answer, Claude's usage is unknown and there is no
warning for it. It shows on the desktop and in the watcher's log; on your phone too if you add `limit-soon` to
`notify-on`.

**What goes along with a session** (`pass-on`, on by default): your words often point at something else, like "make it look
like this picture". When an agent takes over from Claude Code or Codex, it also gets:

- the pictures you sent (up to eight: the latest request's, the first one's, then the newest), and text files you attached in the Codex app;
- the agent's own small text files from its temp folder, such as a plan or a script. If one is already deleted, it is put
  together again from the session's log when Claude Code wrote it with its own tools;
- the notes Claude Code keeps about this project, with what you corrected before. Notes about you as a person stay out, and
  Claude Code isn't given its own.

The checker that decides whether the work is done sees them too: Claude and Codex look at the picture themselves, and other
checkers are told they can't. The copies are in the project's `.clibaton/passed-on/`, which git ignores, and
cli-baton says what it passes on. Known kinds of keys are taken out of the text, and files named like a store of keys
(`.env`, `credentials.json`, `*.pem`) aren't copied, but nothing can be taken out of a picture. Like the
conversation, all this goes to the next agent's provider: `cli-baton settings set pass-on files` leaves the notes out, `off`
everything. Copies older than 30 days are removed at a later pickup.

**Hand over before the limit** (`cli-baton settings set hand-over ask` or `auto`): instead of letting a session run
into its limit mid-step, cli-baton can hand the task over a little before. At `hand-over-at` (95% by default):

- `auto`: the session is told, once per window, to finish the step it is on, write what is done and what is left, and
  end its turn. Once its log says the turn is over, the watcher starts a relay as it does at a real limit, on another agent.
- `ask`: the warning comes with a **Hand over now** button on Telegram and on the dashboard's Needs you list, which does
  the same.

cli-baton never stops, kills or pauses your session for this. It only adds a note the agent reads after its next step,
through a hook that turning the setting on adds to Claude Code's settings and to Codex's hooks file (Codex asks you once
to trust it: in `/hooks`, under PostToolUse, it is called "cli-baton: hand over before the limit"; one added by an older
version says "Unnamed hook" and works the same; a Claude Code or Codex session that was already open may only see the
hook after a restart).
The agent decides whether to follow the note: in our tries the larger Claude models and Codex stopped after the file
they were on, and a small Claude model ignored it and worked on. If the session doesn't stop within 30 minutes, or you
type in it again, nothing happens and the work stays there; at its real limit, takeover works as usual. Setting
`hand-over` to `off`, or uninstalling cli-baton, removes the hook. It
needs `takeover` on and another agent known to have room (a reading under `hand-over-at` from the last 15 minutes); the
relay never starts on the agent that is nearly full. Otherwise you get the warning only, and the watcher's log says why.

**Use leftover usage** (`cli-baton settings set use-leftover on`): a 5-hour window that resets with room left is
usage you paid for and didn't use. Save tasks for it, one per command, in the project they are for:

```bash
cli-baton later "add a dark mode toggle to the settings page"
cli-baton later                 # the list for this project, and why nothing started
cli-baton later remove 2
```

The dashboard shows the same list, where you can edit or remove a task. cli-baton never makes up a task. The watcher
starts one, as a normal relay on a branch of its own, only when all of these hold for one agent: its 5-hour window
resets within the hour and is under 70% used (by a reading from the last 15 minutes); its week isn't ahead of pace
(the percent used is no more than the percent of the week gone; in the week's last day any 5-hour window will do,
keeping 40% of it free); none of your Claude Code or Codex sessions on this computer did anything for 30 minutes;
cli-baton isn't paused, no other relay is running, the folder isn't in never-touch, and no pay-per-use key (like
`ANTHROPIC_API_KEY`) is set for that agent. If a reading is unknown, nothing starts. `cli-baton status` and
`cli-baton later` say which rule said no.

While it runs it uses that one agent only. It stops at 90% of the window, once the window has reset (the new one is
yours), once the week gets ahead of pace, or within about half a minute of you using Claude Code or Codex again, also in
the middle of a turn. What it did is saved and it goes on another time; once done, the task leaves the list. A task whose
relay gets stuck or can't start isn't tried again by itself: the list says why, and you can edit it or save it again. It
is never merged: you get a message with what was done and how much of the window it used, and review the branch as any
relay's. Work in a chat on the web or a phone isn't seen as you being at work. Antigravity reports no 5-hour window on
some plans, and is then left out.

**Keep awake:** while a relay is working, the computer doesn't go to sleep by itself, so a relay left to run
overnight is still running in the morning. The screen may still turn off. On Windows a hidden PowerShell asks the
system to stay awake (SetThreadExecutionState); on a Mac it is `caffeinate`; on Linux `systemd-inhibit`, where it
exists. It ends with the relay, also when the relay is killed, and lets go while the relay waits hours for a usage
reset. If the computer went to sleep meanwhile, the relay goes on
once it is awake again. `cli-baton settings set keep-awake plugged-in` does it only on mains power, `off` never. If it can't (no
`systemd-inhibit`, say), the relay says so once and carries on. **Closing a laptop's lid still puts it to sleep**:
leave the lid open, or set what the lid does in your system's power settings.

**Unused limit resets:** Codex can give an account a banked reset of its usage limit. When Codex hits its limit and
its own account read says there is one, the limit message, `cli-baton status` and a waiting relay say so, and where
to use it (in the Codex app: its profile menu, then the usage summary). cli-baton never uses one: that is your
choice. Claude Code reports no such reset, so nothing is said for it.

`cli-baton pause` stops every relay with its work saved and starts none until `cli-baton resume`, also after a
restart of the computer: use it to play a game, or to keep your limits for something else. Ending cli-baton in
Task Manager looks like a crash, so the relay would start again at the next login.

`watch --install` starts it now and at every login (no admin rights) and `watch --uninstall` removes it. It reads only newly
written bytes, so it costs nothing while you work.

Headless (`--print`, `run --agent`) there's no one to approve, so the agent can only read unless
you add `--allow-edits`. Then it edits in this folder in the permission mode you chose (auto by
default; `--permissions safe` for edits and tests only).

## Experimental

These work and are tested, but they aren't the main path and may change or go away before 1.0.
`cli-baton help all` lists every command.

**Other commands.** `quota` shows usage, the next reset and the predicted wall per subscription (Codex,
Claude Code and Antigravity 1.5.22 or newer are asked live, which uses no tokens);
`run` sends one prompt with failover; `dashboard`, `queue`, `lessons` and `track-record` show what
the relay keeps on this machine.

```bash
npx cli-baton run "summarize what changed in src/" --model fast
npx cli-baton quota                        # usage, next reset and predicted wall per subscription
```

**A Claude Code hook.** `watch` already covers this; the hook is the older way. `npx cli-baton hooks
install` adds an opt-in Claude Code hook to this project. When Claude hits its usage limit, you get
a desktop notification to run `npx cli-baton continue`, and cli-baton routes around Claude until the
reset. `hooks uninstall` removes it.

**Inside Claude Code, Codex or Gemini CLI**, as an MCP server. Tell Codex "continue where
Claude left off" and it picks up the Claude Code session for this folder (`baton_pickup`). Your
agent can also hand work to another model, or check quota before a long job.
[Setup for each CLI](MCP.md):

```bash
claude mcp add baton -- npx -y cli-baton mcp
```

**In your own code**, as a library (`createGateway()` runs in your process, no server):

```bash
npm install cli-baton
```

```js
// quickstart.mjs
import { createGateway } from "cli-baton";

const gw = await createGateway();            // auto-detects installed CLIs and API keys

// One call, structured and validated, with failover across backends.
const r = await gw.run("fast", "Name three prime numbers.", {
  schema: { type: "object", required: ["primes"], properties: { primes: { type: "array", items: { type: "integer" } } } }
});
console.log(r.data.primes, "via", r.target);

// A session that survives backend switches.
await gw.run("best", "We're migrating to Postgres 17; the deadline is March 3.", { sessionId: "migration" });
const next = await gw.run("best", "What's the deadline again?", { sessionId: "migration" });
console.log(next.text, next.handoff ? `(continued from ${next.handoff.from})` : "");

await gw.close();
```

```bash
node quickstart.mjs
```

What the library handles for you:

- **Failover that understands quota walls.** It parses "resets 5:10am" and "Resets in 163h20m",
  and the backend sits out until exactly then, for every process on the machine.
- **Portable sessions** in an [open format](spec/session-v1.md), so other tools can read and
  continue them too.
- **A context compiler** that fits each request to each backend's window and your budget, never
  drops pinned items, and tells you what it kept.
- **Correct process handling.** Prompts go on stdin, output is capped, and the whole process tree
  is killed on timeout or abort, on Windows, macOS and Linux.

Sessions and project memory live in `.clibaton/` in your project; add it to `.gitignore`. Every
error has a class, a code and a fix hint; `npx cli-baton doctor` checks your setup.

### The library, at a glance

| | |
| --- | --- |
| `gw.run(model, input, opts)` | `model` is an alias (`"best"`) or a pinned target (`"@codex"`). `opts`: `schema`, `validate`, `sessionId`, `context`, `budget`, `mode`, `signal`, `timeoutMs`, `tags` |
| `gw.stream(...)` | text deltas; failover only before the first delta |
| `gw.status()` | every target's state (ready / cooling until … / unavailable / over-budget) |
| `gw.on(event, fn)` | `attempt`, `cooldown`, `handoff`, `checkpoint`, `result`, `error` (redacted) |
| `gw.sessions` | `get`, `list`, `note` (pinned facts), `handoff`, `delete` |
| `gw.memory` | one `.clibaton/memory.md` → injected, or rendered to CLAUDE.md / AGENTS.md / GEMINI.md |
| `npx cli-baton serve` | OpenAI-compatible server on 127.0.0.1 with a bearer token |
| `npx cli-baton mcp` | MCP server, so Claude Code, Codex or Gemini CLI can delegate to another model or continue a session elsewhere |

Packages in this repo:

| Package | |
| --- | --- |
| [`cli-baton`](../packages/core) | the library, adapters, server, CLI, testing kit |
| [`cli-baton-jobs`](../packages/jobs) | crash-proof batch jobs: checkpoints, supervisor, quota-aware scheduling, playbooks |
| [`cli-baton-learn`](../packages/learn) | routing that learns from your ratings, per alias and slice |
| [`clients/python`](../clients/python) | stdlib-only Python client for the server |

## Status

Pre-1.0. What has been verified on real CLIs (Windows):
- **Claude Code 2.1 and Codex 0.162:** everything, including `continue`, MCP hosting, the coding
  demo and HandoffBench.
- **agy 1.5:** the ACP handshake. Prompts are refused by its license check, which cli-baton
  classifies as AUTH_REQUIRED.
- **Gemini CLI 0.73**, with your own `GEMINI_API_KEY`: the headless JSON driver, ACP (two turns
  in one native session), and MCP hosting (`baton_pickup`). Google has ended Gemini CLI sign-in for
  individual Google accounts, so an API key (or a Cloud project) is required.

macOS and Linux are covered by CI (3 OSes × Node 22/24) with scripted fakes and a clean-container
quickstart. See [CHANGELOG](../CHANGELOG.md) and [PROGRESS](PROGRESS.md).

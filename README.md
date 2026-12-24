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
- **Your code stays yours.** It needs a git repository, works on a branch of its own, commits after
  every turn, and never merges or pushes to your branches. Don't carry on in the old session meanwhile.

In our tests, eight tasks were cut off by simulated limits at random points. With `relay` **8 of 8**
finished; with nobody there to carry on, **1 of 8** did ([RelayBench](docs/bench/RELAY.md)). Claude Code
can now go on by itself once its limit resets; `relay` does the work during the wait.

**Still at your desk?** `cli-baton continue` opens your next agent with a handoff. In
[our comparison](docs/bench/FREE-PROMPT.md) it finished 6 of 6 jobs; typing "read the last agent's
log" finished 5 of 6, and "read the git diff and carry on" 2 of 6.

**When you don't need it:** a task that fits inside your usage limit. On [eight of those, run
twice](docs/bench/PLAIN-RELAY.md), one agent with a careful prompt got every one right. So did `relay`,
but it took about twice as long and about 50% more tokens.

**Start:** [docs/QUICKSTART.md](docs/QUICKSTART.md), from install to a first finished relay in six steps.

**Status:** beta, and not on npm yet. It works with Claude Code, Codex and Antigravity (and Gemini
CLI with an API key), on your own subscriptions and logins; it runs on your machine and nothing is
hosted. CI runs every test on Windows, macOS and Linux with stand-in agents; the runs with the real
CLIs are recorded in [docs/DECISIONS.md](docs/DECISIONS.md).

## Start here

macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.ps1 | iex
```

It needs Node 22.13+ and git, installs the `cli-baton` command, and runs `cli-baton setup`, which
checks your agents and offers to start the watcher at login (so cli-baton notices when Claude Code
or Codex hits its limit). `cli-baton upgrade` updates it; `cli-baton uninstall` removes it. Prefer
to see each step? [docs/BETA.md](docs/BETA.md) does the same by hand. [Where it keeps things](#where-cli-baton-keeps-things) lists its folders.

Then work as usual. When an agent hits its limit, you get a notification. Then either:

```bash
cli-baton relay --pickup                        # let it finish without you; review the branch later
cli-baton continue                              # or carry on yourself in the next agent
```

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
  with a one-time pairing code. See docs/TROUBLESHOOTING.md, "The dashboard on your phone".
  Done work that isn't merged has a **Create PR** button: it opens the draft pull request
  `relay --pr` would have opened (`cli-baton relay --open-pr --id <id>` does the same).
- **What happened while you were away.** `cli-baton report` (default: the last 12 hours;
  `--since 2d` or a date for more) says how many relays started, finished, were verified, merged
  or got stuck, which ones need you and why, the tokens and the cost at API prices per agent, and
  the pull requests opened. `--json` gives the same as data.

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
  `"permissions"` in the config):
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
  false dones out of 42 runs into none ([real-repo proof](docs/bench/REAL-REPOS.md)).
  [What "done" means, at a glance](docs/DONE-AT-A-GLANCE.md) lists every check in two minutes, and
  [how it decides](docs/DONE.md) has the details.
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

Measured on real CLIs, not mocks ([full results, method and limits](docs/bench/RESULTS.md)):

- **Real agents on real repos, live: 6/6 ended correctly with no intervention** (95% range
  61%–100%), **0 false dones**, median 1.5 turns and 4 minutes a task. Claude Code and Codex, signed
  in on a Windows PC, worked 6 feature requests in Denque and Mnemonist, each judged in a fresh clone
  ([results](packages/core/bench/real-repos/results/2026-12-19-real-claude-codex.md)). It ran once,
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
- **Unattended, through walls ([RelayBench](docs/bench/RELAY.md)):** eight coding and research
  tasks, including an 8-part argument parser and a 7-part job queue, each with walls placed at
  random points inside the work. With `relay`, **8/8 finished** and passed their hidden tests, even
  though both agents hit their limits mid-turn in 7 of them and the relay had to wait out a reset.
  The same walls with nobody carrying on: **1/8**.
- **Unattended agents can't fake "done" ([real-repo proof](docs/bench/REAL-REPOS.md#everything-at-once)):**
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
- **[A real refactor](examples/coding-handoff)** started on Claude, hit a wall, and was finished by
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
- Phone notifications on ntfy, Telegram or Discord tell you when a relay is done, stuck or waiting
  ([setup](docs/TROUBLESHOOTING.md#phone-notifications); `cli-baton notify --test` tries them).
- Other tools can follow relays: `cli-baton events [--follow] [--json]`, the MCP tool `baton_events`,
  or a signed webhook (`cli-baton events --webhook <https url>`;
  [details](docs/TROUBLESHOOTING.md#relay-events-and-webhooks)).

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

`watch --install` starts it at every login (no admin rights) and `watch --uninstall` removes it. It reads only newly
written bytes, so it costs nothing while you work.

Headless (`--print`, `run --agent`) there's no one to approve, so the agent can only read unless
you add `--allow-edits`. Then it edits in this folder in the permission mode you chose (auto by
default; `--permissions safe` for edits and tests only).

## Experimental

These work and are tested, but they aren't the main path and may change or go away before 1.0.
`cli-baton help all` lists every command.

**Other commands.** `quota` shows usage, the next reset and the predicted wall per subscription;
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
[Setup for each CLI](docs/MCP.md):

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
- **Portable sessions** in an [open format](docs/spec/session-v1.md), so other tools can read and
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
| [`cli-baton`](packages/core) | the library, adapters, server, CLI, testing kit |
| [`cli-baton-jobs`](packages/jobs) | crash-proof batch jobs: checkpoints, supervisor, quota-aware scheduling, playbooks |
| [`cli-baton-learn`](packages/learn) | routing that learns from your ratings, per alias and slice |
| [`clients/python`](clients/python) | stdlib-only Python client for the server |

## Where cli-baton keeps things

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| The app (install scripts) | `%USERPROFILE%\.cli-baton\app` | `~/.cli-baton/app` | `~/.cli-baton/app` |
| Shared state (usage limits, the relay list, events, the watcher) | `%USERPROFILE%\.cli-baton\state` | `~/Library/Caches/cli-baton` | `$XDG_STATE_HOME/cli-baton` (else `~/.local/state/cli-baton`) |
| Each project's sessions, relays and lessons | `.clibaton\` in the project | `.clibaton/` in the project | `.clibaton/` in the project |

`CLI_BATON_HOME` sets the app folder and `CLI_BATON_STATE_DIR` the shared state folder, on any
system. On Windows, cli-baton before 0.2.0 kept its state in `%LOCALAPPDATA%\cli-baton`; the first
run of 0.2.0 copies it to the new folder once and changes nothing in the old one. `cli-baton doctor`
says which folder is in use.

## Docs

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
quickstart. See [CHANGELOG](CHANGELOG.md) and [PROGRESS](docs/PROGRESS.md).

## License

[MIT](LICENSE)

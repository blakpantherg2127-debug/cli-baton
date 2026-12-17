# cli-baton

**When your coding agent hits its usage limit, the task keeps going on your other agents, and it
finishes even if you've walked away.**

Works with Claude Code, Codex and Antigravity (and Gemini CLI with an API key), on your own
subscriptions and logins. It runs on your machine; nothing is hosted.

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
to see each step? [docs/BETA.md](docs/BETA.md) does the same by hand.

Then work as usual. When an agent hits its limit, you get a notification. Then either:

```bash
cli-baton continue                              # carry on yourself in the next agent, handoff loaded
cli-baton relay --pickup --verify "npm test"    # or let it finish unattended; review the branch later
```

- **`continue`** finds your latest Claude Code, Codex or Antigravity session for this folder,
  writes a handoff (what you asked for, decisions and corrections, files changed, test state) and
  opens the next ready agent in your terminal, already reading it. `--show` previews the handoff
  for free.
- **`relay`** works on a branch of its own. Each turn goes to the best ready agent, with your
  tests and a checkpoint commit after every turn. When an agent hits its limit, the next one
  continues. When every agent is at its limit, it waits for the earliest official reset. It stops
  when your tests pass. Add `--review` and a *different* agent reviews the whole diff before it
  counts as done.
- **Agents switch on their own.** In `relay`, an agent that makes no progress for 2 turns in a row
  hands the work to the next one. In `run` and `continue`, an agent that hits its limit mid-answer
  or mid-session is replaced by the next ready one, which is told what was already done. cli-baton
  keeps a track record of which agent finishes which kind of task (`cli-baton track-record`) and
  tries the one that finishes first. `--no-switch` and `--no-learn` turn either off.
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

## What `relay` can and can't do

It edits code without you watching, so here is exactly what it does:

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
- **Official edit modes, no bypass flags.** Edits go through each vendor's own edit mode (Claude
  `acceptEdits`, Codex `workspace-write`, Antigravity `accept-edits`). Whether an agent may run
  shell commands is up to that agent's own settings, not cli-baton.
- **Your tests decide "done", and can't be gamed.** It runs your `--verify` command after every
  turn, on your machine. Before it says done, your `--check` commands must pass too (and any
  `--hidden-check`, which agents never see), no protected
  file (`--protect "tests/**"`, and any file a check names) may have changed, and at least as many
  tests must pass as before the change, with any test file, snapshot or golden file the work changed passing in
  its original version too (so tests rewritten to fit broken code don't count), and the type check, lint
  and `go vet` your project already has must still pass if they passed at the start, with their original configuration if the work turned a rule off (a comment that silences one is named in the summary), and no credential may be written into the code. `--clean-verify` repeats it all in a fresh checkout. On Denque, Mnemonist
  and Lunr this turned 24 false dones out of 42 runs into none ([real-repo proof](docs/bench/REAL-REPOS.md)).
  [How it decides a task is done](docs/DONE.md) has the details, and [the same at a glance](docs/DONE-AT-A-GLANCE.md) fits in two minutes.
- **It puts right what agents leave behind.** An agent that switched branches has its work brought
  back to the relay's branch; a stale git lock or a hooks path the agent changed is undone; a dev
  server or watcher it left running is stopped (Linux, macOS and Windows); edits it made in your own
  checkout are reported, never reverted. Each prints a `note:` line.
- **New dependencies are named.** Every package the work adds or changes is listed in the summary
  with its version and file, for you to review before you merge.
- **Removed names are named.** A public function, method or class the work removes or renames
  (JavaScript and TypeScript, Python, Go, Rust) is listed in the summary: the tests pass without
  it, but code outside the project may still call it.
- **Nobody has to answer its agents.** Every agent is told nobody can answer questions while it
  runs, so where the goal is unclear it should choose and say what it chose. One that stops to ask
  anyway has its question quoted back and is told to carry on; the summary lists what was asked.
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
> keys. It is not a hosted service, it does not rotate accounts, it adds no permission flags, and it
> respects every limit it sees. You are responsible for using each provider within its terms.

## Does it actually work?

Measured on real CLIs, not mocks ([full results, method and limits](docs/bench/RESULTS.md)):

- **Task completion after a forced switch: 100% of the no-switch baseline** across 44 real runs
  of coding and research tasks (Claude → Codex and Codex → Claude). Without the handoff, the next agent
  finished only 76%: it missed exactly the requirements and corrections that existed only in the
  conversation.
- **Claude → Antigravity (agy): 80% of baseline on 2 tasks** (6 runs), against 63% without the
  handoff. That's below the 85% bar. On the research task the handoff didn't help agy, which is the open
  gap for this pair. More runs wait for agy's quota reset.
- **Unattended, through walls ([RelayBench](docs/bench/RELAY.md)):** eight coding and research
  tasks, including an 8-part argument parser and a 7-part job queue, each with walls placed at
  random points inside the work. With `relay`, **8/8 finished** and passed their hidden tests, even
  though both agents hit their limits mid-turn in 7 of them and the relay had to wait out a reset.
  The same walls with nobody carrying on: **1/8**.
- **Unattended agents can't fake "done" ([real-repo proof](docs/bench/REAL-REPOS.md#everything-at-once)):**
  37 ways agents and projects go wrong (claiming done, editing or overfitting the check, skipping,
  untracking or rewriting tests, breaking lint or a typecheck the tests don't run, leaving a dev
  server running, asking questions nobody answers, main moving on, a suite that watches for
  changes, hanging, crashing, hitting a limit…) on 15 real feature requests in three languages
  (Denque, Mnemonist and Lunr in JavaScript, Go's own `container` packages, and gyp-next, the
  Python copy npm ships inside node-gyp): **537/540 runs ended correctly, 0 false dones**; the 3
  others were a bug in the bench's own scripted edit, and finish correctly with it fixed. With its
  test command alone deciding, 315/540 ended correctly, with 210 false dones. These are scripted
  agents, so this proves what the relay catches, not how
  often real agents finish.
- **Fact retention: 97.9–98.3%** of the current facts reach the next agent, corrections included,
  even when the handoff is squeezed into a quarter of the transcript.
- **[A real refactor](examples/coding-handoff)** started on Claude, hit a wall, and was finished by
  Codex from "Continue the task." alone. Hidden tests: 9/9.

## More ways to use it

**1. From your terminal**, when an agent walls:

```bash
npx cli-baton continue                     # open the next agent here, with the handoff loaded
npx cli-baton relay --pickup --verify "npm test"   # or let cli-baton finish it unattended
npx cli-baton continue --on gemini --prompt "finish step 4"
npx cli-baton continue --print --allow-edits --verify "npm test"   # headless: one agent turn, edits allowed
npx cli-baton run "summarize what changed in src/" --model fast
npx cli-baton quota                        # usage, next reset and predicted wall per subscription
```

**Never miss a wall:** `npx cli-baton watch` notices when Claude Code **or Codex** hits its usage
limit, even when you use them directly. It reads their own structured log records (Claude's
`quotaLimits`, Codex's rate-limit windows), so it gets the exact reset time. cli-baton then routes
around that agent until the reset and notifies you. With `watch --relay "npm test"`, a wall also
starts `relay --pickup` in that folder, and the task carries on without you. `watch --install`
starts it at every login (per user, no admin rights: your Startup folder on Windows, a LaunchAgent on
macOS, a systemd user service on Linux), and `watch --uninstall` removes it. Only one watcher runs at
a time. It uses native file
events and reads only newly written bytes, so it costs nothing while you work. On this
maintainer's real logs (1.9 GB) it found every Claude and Codex wall, with the vendors' own reset
times.

Want a heads-up when Claude walls? `npx cli-baton hooks install` adds an opt-in Claude Code hook
to this project. When Claude hits its usage limit, you get a desktop notification to run
`npx cli-baton continue`, and cli-baton routes around Claude until the reset. `hooks uninstall`
removes it.

In the interactive agent, approvals work as they always do: the agent asks you. Headless
(`--print`, `run --agent`) there's no one to ask, so the agent can only read unless you add
`--allow-edits`. That turns on each vendor's official edit mode for this folder (Claude
`acceptEdits`, Codex `workspace-write`, Gemini `auto_edit`), never a "skip all permissions" mode.

**2. Inside Claude Code, Codex or Gemini CLI**, as an MCP server. Tell Codex "continue where
Claude left off" and it picks up the Claude Code session for this folder (`baton_pickup`). Your
agent can also hand work to another model, or check quota before a long job.
[Setup for each CLI](docs/MCP.md):

```bash
claude mcp add baton -- npx -y cli-baton mcp
```

**3. In your own code**, as a library (`createGateway()` runs in your process, no server):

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

## What you get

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
- [Beta testers](docs/BETA.md) · [Troubleshooting](docs/TROUBLESHOOTING.md)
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

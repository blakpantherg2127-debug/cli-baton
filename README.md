# cli-baton

**When your coding agent hits its usage limit, another agent can pick up the task and
work until your checks pass, even while you're away.**

Works with Claude Code, Codex and Antigravity (and Gemini CLI with an API key), on your own
subscriptions and logins. It runs on your machine; nothing is hosted.

## Start here

```bash
npm install -g cli-baton     # not on npm yet: until then, install from this repo (docs/BETA.md)
cli-baton watch --install    # once: from now on, cli-baton notices when Claude Code or Codex hits its limit
```

Then work as usual. When an agent hits its limit, you get a notification. Then either:

```bash
cli-baton continue                              # carry on yourself in the next agent, handoff loaded
cli-baton relay --pickup --verify "npm test"    # or let it finish unattended; review the branch later
```

- **`continue`** finds your latest Claude Code, Codex or Antigravity session for this folder,
  writes a handoff (what you asked for, decisions and corrections, files changed, test state) and
  opens the next ready agent in your terminal, already reading it. `--show` previews the handoff
  for free. If you keep working in the source session, the next pickup merges your new turns.
- **`relay`** works on a branch of its own. Each turn goes to the best ready agent, with your
  tests and a checkpoint commit after every turn. When an agent hits its limit, the next one
  continues. When every agent is at its limit, it waits for the earliest official reset. It stops
  when verification passes on the saved commit. Add `--review` to require approval from a different agent.

## What `relay` can and can't do

It edits code without you watching, so here is exactly what it does:

- **Its own branch only.** It creates `baton/relay-…` from your current commit and works there. It
  never touches your other branches, and it never pushes or merges.
- **Your changes stay yours.** It refuses to start on uncommitted changes. The exception is
  `--pickup`, where they are the walled agent's work and become the first checkpoint.
- **Checkpoints save edits**, including changes left by an interrupted turn. A turn with no edits
  can reuse the current commit. Inspect the result with
  `git log` and `git diff main...baton/relay-…`, and keep it or delete the branch.
- **Official edit modes, no bypass flags.** Edits go through each vendor's own edit mode (Claude
  `acceptEdits`, Codex `workspace-write`, Antigravity `accept-edits`). Whether an agent may run
  shell commands is up to that agent's own settings, not cli-baton.
- **Verification runs after the checkpoint.** Use a command that fails when the requested behavior
  is missing. Relay checks the branch, commit and working tree before and after the command.
  Only a verified result with any required approval exits 0.
- **It stops on its own** when the tests pass; when nothing changes for 3 turns; when agents keep
  failing for reasons other than a limit; or at `--max-turns` (30) / `--max-hours` (24).
  `relay --resume` carries on.
- **Limits are waited out, never evaded.** No account rotation, and nothing runs on an agent
  that is at its limit.

### If a relay stops

Check `.clibaton/relay.json` for the status, branch and per-turn results. Each check names the
commit it ran against. Use `cli-baton relay --resume` from the same repo with the same config.

| Status | What to do |
| --- | --- |
| `checkpoint_failed` | Inspect `git status` and resolve the Git error. Resume retries the pending checkpoint before another agent edits. |
| `verification_failed` | Check the saved summary for a timeout, excessive output or a changed checkout. Restore the checkpoint if needed and resume to recheck it. |
| `needs_review` | Resume when another reviewer is ready or let the next turn address the requested changes. |
| `stale` | The old completion no longer matches this checkout or lacks commit evidence. Inspect your changes. Resuming leaves them alone. |

A successful command can only prove what it checks. Keep acceptance checks outside the agent's
editable files when possible, and inspect the branch before merging.
[See the live run and recovery tests](docs/bench/RELAY-INTEGRITY.md).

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
starts `relay --pickup` with the exact log that reported the limit. `watch --install`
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

# Changelog

All notable changes to the packages in this repo. Versions follow [semver](https://semver.org);
before 1.0, minor versions may change the API.

## 0.2.0 (not yet published)

### cli-baton
- **`cli-baton dashboard`: one local page for everything cli-baton is doing on this machine** (`test/dashboard.test.js`):
  - **Relays:** every project with a registered relay plus the current folder. Running relays show the agent on them now, the turns so far, the agents used, switches, tests and spend; waiting ones show when they resume; a relay whose process died shows as interrupted. Queued tasks that haven't started are listed with their project.
  - **Agents:** each target's state (ready, at its limit, over budget), the reason, the provider's official usage window with a bar, the reset time, and when it will hit its limit at the current pace.
  - **Spending** in tokens, and dollars where the backend prices them, in total and per agent.
  - **Verification:** every finished task with ✓ verified or ✗ not verified, the commit, the acceptance checks, the fresh-checkout result and each problem. A task that only passed its own test command, with nothing else checked, is marked as such and not counted as verified.
  - Loopback only (127.0.0.1, port 4120 by default) with the bearer token in the link's fragment, like `quota --serve`; the page itself carries no data and refreshes every 10 s. `--once` prints a text summary, `--json` the data.
- **Two relays started in the same second in one folder no longer collide.** The second in-place relay failed with "a branch named baton/relay-… already exists"; it now takes `-2`, `-3` and so on.
- **`watch` no longer misses a wall when the OS drops a file event.** On macOS, a log written just after `watch` started (or in a burst) could go unreported, which also made CI flaky. A sweep every 2 s now backs up native file events: it stats the logs being tailed and re-lists only folders that gained a file, so a missed event costs at most one sweep.
- **Persistent project intelligence: what a project teaches is handed to every later agent there** (`test/lessons.test.js`):
  - **Recorded by the relay, from what actually happened:** the setup and test commands and whether they worked, the project's conventions (package manager and lock file, module system, test runner and folder, lint and format tools, indentation, Node version), failures an agent fixed with the files the fix changed, and every shortcut completion verification refused (skipped or deleted tests, an edited protected file, work that only passes with an uncommitted file) or a commit that failed. Kept in `.clibaton/lessons.json`.
  - **Handed on:** injected into every call the gateway makes in that project (`run`, `relay`, handoffs between agents) after your own `.clibaton/memory.md`, and written into the handoff an interactive `continue` opens with. Capped at about 2,400 characters, newest first.
  - **`cli-baton lessons`** lists it with numbers and shows what agents are told; `--add "<note>"`, `--forget note|fix|command <n>`, `--clear`, `--json`. `relay --no-learn` neither records nor injects.
- **Automatic switching: an agent that keeps failing or hits a limit is replaced with no command** (`test/switching.test.js`):
  - **`relay`:** an agent that makes no progress for 2 turns in a row (`--switch-after <n>`; same code, no fewer failing tests, no fewer verification problems) goes to the back of the line and the next agent takes over. The "no progress" stop waits for the switch: 4 turns across agents instead of 3. `--no-switch` keeps the old behaviour. Each switch is saved in `relay.json` (`switches`: turn, from, to, reason) and counted in the summary.
  - **`run`:** an agent that stops mid-answer at a usage limit, a transient error or a timeout is replaced by the next ready one, which gets the prompt plus what the first agent already wrote. `--json` lists the `switches`.
  - **`continue`:** when the agent you were working with hits its limit (its own log shows the wall), cli-baton cools it, writes a fresh handoff and opens the next ready agent in the same terminal, up to 3 times. `--no-switch` returns after the first agent as before.
  - **It learns which agent finishes which kind of task.** Every relay turn is recorded per task kind (fix, feature, test, refactor, perf, docs, by language) in `track-record.json` in the shared state folder. When one agent finishes that kind of task clearly more often, it goes first in `relay` and `continue`; with too little evidence the usual order stands. A limit is never held against an agent. `cli-baton track-record` shows the table, `--reset` clears it, `relay --no-learn` ignores it.
- **Unattended reliability: a relay survives its own process dying.** Proven with crash drills that SIGKILL real relay processes mid-edit (`test/reliability.test.js`):
  - **The turn in flight is recorded before the agent edits** (`inFlight` in `relay.json`: turn, agent, pid). If the process dies mid-turn, the next start commits what the agent left as its own checkpoint ("recovered work from turn N"), then carries on. Nothing the agent wrote is lost, and nobody works on top of uncommitted edits.
  - **`relay --supervise`** runs the relay in a child process and restarts it with `--resume` (5 s backoff, doubling) when it ends without finishing. A relay that is done, stuck, at a limit or paused with Ctrl-C is left alone. `watch --relay` now starts relays supervised.
  - **After a reboot:** every relay is listed in the shared state folder, and `relay --resume-all` (which `watch` runs when it starts at login) resumes each one that was cut off, supervised.
  - **Limits that survive restarts.** A turn that kills the relay 3 times in a row stops it as stuck instead of looping (`--max-crashes`). New spending limits `--max-cost <usd>` and `--max-tokens <n>` add up each turn's reported usage (reviews included) in the saved state, so a restart doesn't reset them.
  - **Agents going in circles stop the relay.** When the committed code returns to the exact state of an earlier, non-adjacent turn twice without fewer failing tests, the relay stops as stuck with a hint, instead of spending turns until `--max-turns`.
  - `relay.json` is written atomically with a backup, so a crash or a full disk mid-write can't leave a relay that `--resume` can't read.
  - Only one relay runs per checkout (a lock file); a second one is refused while the first one's process lives.
- **Workspace isolation: relays in worktrees of their own** (`test/isolation.test.js`):
  - **A new `relay` works in a git worktree outside your checkout**, on `baton/relay-<id>`. Your checkout, its branch and your uncommitted edits are never touched, and you can keep working while it runs. `--in-place` keeps the old behaviour; `--pickup` still finishes the walled agent's work where it is.
  - **The fresh worktree is set up before the first turn** with the install step its lock file implies (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`), or `--setup "<cmd>"` / `--setup none`. A failing setup stops the relay before any agent runs, with the reason.
  - **Several relays at once.** Each keeps its state in `.clibaton/relays/<id>.json` with a lock of its own; `relay --resume --id <id>` picks one (plain `--resume` works when only one can be resumed). Crash recovery and `--supervise` work the same way in worktrees.
  - **`relay --queue tasks.json --workers 2`** runs a list of tasks, each a relay in its own worktree, a few at a time. A task whose agents are all at their usage limit frees its worker for the next task and is resumed after the reset. Progress is kept in `.clibaton/queue.json`: running the same command again (or `--supervise`, or `--resume-all` after a reboot) skips finished tasks and resumes the rest.
  - **Merge checks without touching a checkout** (`git merge-tree`, git 2.38+): each finished relay says whether its branch merges cleanly into the branch you started from, or lists the conflicting files; a queue also lists pairs of finished branches that would conflict with each other.
  - A finished worktree whose work is all committed is removed (the branch keeps everything); an unfinished one is kept for you to inspect.
- **Completion verification: "the tests pass" is no longer enough to call a task done** (`test/verification.test.js`). Before saying done, a relay now checks, on the committed revision:
  - **Acceptance checks:** `--check "<cmd>"` (repeat for more) must pass too. Before any agent works, each check is run once on the starting code, and a check that already passes is reported, since it can't show the task is done. A failing check's own output goes to the next agent.
  - **Protected files:** `--protect "<glob>"` (`tests/**`, `*.test.js`) and every file a check names must be unchanged since the start. Editing the test or the check to get green is caught, and the next agent is told to restore the file.
  - **No vanished tests:** the passing-test count of `--verify` is recorded before any change, and a revision where fewer pass (tests deleted, skipped or broken) isn't done. `--no-baseline` skips it.
  - **`--clean-verify`:** setup, verify and the checks run again in a fresh checkout of the commit, so an ignored or uncommitted file on disk can't make it pass.
  - A revision that fails verification goes back to the agents with the reasons; the same code failing 3 times stops the relay as stuck, never done. The settings are saved, so `--resume` and `--supervise` keep them, and queue tasks take `check` and `protect` too.
- **Real-repo proof** ([docs/bench/REAL-REPOS.md](docs/bench/REAL-REPOS.md), `node bench/real-repos.mjs`): six feature tasks on Denque, Mnemonist and Lunr, with scripted agents that fake success in the usual ways. With completion verification, 42/42 runs ended correctly and none was a false done; without it, 24 of the 42 were reported done when an independent check in a fresh clone said they weren't. `--agents claude,codex` runs the same tasks on real CLIs.
- **mocha's output is understood** ("52 passing", "2 failing", numbered failures), so a mocha project's test count and failures reach the relay and the next agent. Before, those projects had no counts, so a skipped test couldn't be noticed.
- **`relay` only says done for a committed, verified revision.** Three ways it could report false success, each reproduced in an isolated repo and now covered by a regression test (`npm run test:relay` repeats them offline):
  - **A checkpoint commit that failed still counted.** When a commit hook (or a lock file) rejected the commit, the turn's tests had passed on the uncommitted work and the relay said done with no new commit. Now the work stays staged, the commit is retried before anyone works on top of it, and the check runs again on the committed revision before the task counts as done. A commit that keeps failing gives the next agent git's error to fix (without bypassing the hook), then stops as stuck after three failed commits in a row, never done; `relay --resume` finishes once the problem is fixed.
  - **A check that didn't finish reused an earlier pass.** When the verify command printed more than its 8 MB limit or timed out, no new result was recorded, and the previous turn's passing result passed a new regression. Each turn's verify run now has an id of its own, only that turn's result counts, and a check that doesn't finish is recorded as `incomplete` (session format: `tests.incomplete`, `tests.runId`), never as a pass.
  - **A session imported earlier missed later corrections.** After `continue --show` imported your Claude Code or Codex session, anything you told that tool afterwards (a correction, say) was ignored until `--fresh`. `continue` and `relay --pickup` now add what the log gained since the import.
  - A project whose own `.gitignore` already ignores `.clibaton/` made every checkpoint's `git add` exit 1 ("paths are ignored"). Harmless before, it would now have blocked done: the state folder is only excluded when git would otherwise add it.
- **Test summaries from `npm test --workspaces`** count every workspace. Each workspace prints its own node:test summary, and only the first was read (a monorepo reported 258 passed out of 267, and a failure in a later workspace showed as "0 failed").
- **Handoffs from long real sessions read like a colleague's notes, not a log.** Found by reading the handoff of a real 170-turn Claude Code session that hit its 5-hour limit:
  - A usage-limit message is no longer listed as a fact. The handoff says the previous agent stopped there, and to pick up the work in progress.
  - **"In progress when the session stopped"** gives the agent's last few sentences when its old "Next:" was already behind it. A stale "Next step" is dropped.
  - Agent narration ("Checking …", "I'll …", "Server is up.", "Choosing …") is no longer counted as a decision or fact.
  - The agent's open items from before your latest real instruction are dropped, because your reply addressed them.
  - The same status said repeatedly is kept once in "Done" and in the condensed history.
  - A longer message that starts with "continue" ("continue, don't stop, and record a demo video") counts as your latest request, not as a bare step order.
  - Fact retention is unchanged (97.9–98.3%).
- **`relay` never commits build output.** New untracked folders such as `target/`, `node_modules/`, `dist/`, `.venv/` and `__pycache__/`, and new files over 25 MB, are left out of checkpoints even when the project's `.gitignore` misses them, with a one-time note to add them. They also no longer count as "uncommitted changes" that stop a relay from starting. (Found on a real Rust repo that ignored `rust/target/` but not the `target/` that `cargo test` writes at the root.)
- **README first screen: one path.** Install, run `watch --install` once, then `continue` or `relay --pickup` when a limit hits, followed by **what `relay` can and can't do**: its own branch, no pushes, every turn a commit, official edit modes only, your tests decide, and when it stops. Everything else moved under "More ways to use it". Version 0.2.0; `cli-baton-jobs` and `cli-baton-learn` now depend on `^0.2.0`.
- Fixes found by an honest test on a real project (a Python repo with a 7-minute test suite), none of which the benchmarks hit:
  - **Verify commands with quotes broke on Windows.** For example `"C:\path with spaces\python.exe" -m pytest`: Node escaped the quotes, cmd couldn't find the program, and every turn was told "exit code 1" while the tests were actually passing. Commands now reach `cmd /s /c` exactly as written.
  - **pytest's `-q` summary** (`14 passed in 3.01s`, no `===` line) and import errors are now understood, so agents are told which test failed.
  - **Claude with no model configured** passed `--model undefined` (a 404). It now uses the account's default model.
  - **Agent turns** get their own default time limit of 30 minutes (`timeouts.agent_ms`). Real repo work was cut off at the 5-minute limit meant for single prompts.
  - **`relay` commits a turn's partial work** as soon as the turn is cut off (limit, timeout or Ctrl-C), before the next agent starts. Before, the stop message said "work so far is on the branch" while those edits were still uncommitted.
- **`watch --install` / `--uninstall` / `--status`:** `watch` starts at login, per user, with no admin rights. Windows gets a hidden launcher in the Startup folder, macOS a LaunchAgent, Linux a systemd user service (or an XDG autostart entry without systemd). A PID lock keeps one watcher per user (a second exits; a stale lock is taken over), and `watch --log <file>` writes the background watcher's log.
- RelayBench gains two longer tasks (`bench/relay-tasks/`): an argument parser and a job queue, with 8 and 7 interacting parts. Each ships a reference solution, and CI proves it passes every hidden test while the bare fixture doesn't. Results over all eight tasks: the relay finished 8/8 (15 mid-turn walls, 7 waits for a reset), against 1/8 with the same walls and nobody continuing.
- cli-baton's own hints and notifications name the command the way you started it: `cli-baton …` after a global install (as in the beta), `npx cli-baton …` from npx or a project dependency. Before, they always said `npx cli-baton`, which fails until the package is on npm. The "no session found" hint also uses the platform's path separators.
- Faster, leaner imports of Claude Code and Codex logs (`continue`, `relay --pickup`, `sessions import`). JSONL is walked by index instead of split into an array of every line, and lines the import never reads are skipped before parsing: Claude's tool output, API request blobs and attachments, Codex's compaction snapshots, tool output and reasoning. The output is unchanged on the maintainer's real logs. Claude went 160 → 84 ms with heap growth 49 → 4 MB on a 33 MB log; Codex went 142 → 41 ms over 68 MB of rollouts.
- **`relay --review` (team mode):** when the tests pass, a different agent reviews the whole diff against the goal before the task counts as done. It runs in a fresh session, read-only, and prefers another vendor. Its structured verdict (`approve`, `issues`) sends problems back to the next turn, and `--review-rounds` (default 2) caps the back-and-forth. `--review-by` picks the reviewer. With no other agent ready, the result is marked unreviewed.
- **RelayBench** (`bench/relay-bench.mjs`, results in `docs/bench/RELAY.md`): does a task finish with no human input when agents hit their limits mid-work? Walls are placed at seeded random points inside the time the agent needs for the task, and the agent's process is stopped mid-turn with its partial work kept. All-walled waits use a virtual clock. Over six tasks, the relay finished 6/6 (11 walls, 5 waits for a reset), against 1/6 with the same walls and nobody continuing. Results replay in CI.
- Fix: a usage limit that lands after an agent has started streaming now cools that agent and is reported. Before, the relay could pick the walled agent again. (Found with RelayBench.)
- **Antigravity (agy) as a source and a destination.** `continue`, `relay --pickup` and the MCP `baton_pickup` tool can pick up your latest agy session for the folder through agy's own ACP `session/list` and `session/load` (no log parsing, no model call), with `--from agy` or automatically when it's the newest. `continue` can also open agy's own UI (`agy -i`) with the handoff. Cost: one stat call decides whether agy is asked at all. List and replay share one agy process (about 1.9 s for a real pickup), and the replay is skipped when the session is already imported.
- **`cli-baton watch`**: Claude Code and Codex walls are detected even when you use the tools directly, from their own structured log records (Claude `quotaLimits.status: "rejected"` with `resetsAt`; a Codex rate-limit window at 100% with `resets_at`). A wall cools that agent until the exact reset for every cli-baton command and sends a desktop notification. `--relay "<tests>"` also starts `relay --pickup` in that folder, unless a live relay is already running there. Cost: native file events, only appended bytes read, a substring check before any parse, and idle files forgotten. Relays now record their PID, so a stale `relay.json` doesn't block a new one.
- **`cli-baton relay`: start a long task once and let it finish across your agents.** Each turn goes to the best ready agent in agent mode with edits allowed, on a branch of its own (`baton/relay-…`). After every turn it runs your `--verify` command and commits a checkpoint. When an agent hits its limit, the next one continues from the handoff. When every agent is at its limit, it waits for the earliest official reset and carries on. It stops when the tests pass, when it makes no progress, or at `--max-turns` / `--max-hours`. `--pickup` finishes your latest Claude Code or Codex session for this folder (its uncommitted work becomes the first checkpoint), and `--resume` carries on after Ctrl-C, a closed terminal or a reboot. Desktop notifications fire when it finishes or starts waiting for a reset.
- The session format's `workspace.tests` gains an optional `exitCode`, the verify command's own exit code. This is additive; v1 files stay valid.
- Structured drivers chosen by probing the installed version. Claude uses `stream-json` (token streaming, official quota windows), Codex keeps `exec --json` as the default with an opt-in app-server driver, and agy uses `--output-format json` with native resume. Text drivers remain as fallbacks.
- `cli-baton doctor` shows what each installed version supports, and the new `cli-baton quota` shows usage, resets and blocking windows from official signals.
- New error code `FORMAT_CHANGED`, with automatic fallback to the next driver.
- A provider that officially reports "refused" is cooled until its reset instead of being called.
- Redaction covers sign-in links and OAuth parameters.
- Nightly CI checks the latest Claude Code, Codex and Gemini CLIs for interface drift.
- **Open session format `cli-baton/session/1`**: spec, JSON Schema and conformance examples. Sessions are stored in it, and 0.1 files are upgraded on read. New `cli-baton/spec` entry point (validator, export/import, converters from Claude Code and Codex logs) and `cli-baton sessions export | import | validate`.
- **MCP server** (`cli-baton mcp`): `baton_run`, `baton_handoff`, `baton_sessions`, `baton_status`, `baton_quota` for Claude Code, Codex, Gemini CLI or any MCP host. Read-only by default, with zero new dependencies. Checked with the official MCP Inspector in CI.
- **`cli-baton continue`**: picks up your latest Claude Code or Codex session for the current folder on another ready agent, in the same repo, with a handoff. Run it again to keep going in the same session, on the same agent while it's ready. `--show` previews the handoff, `--on` picks the agent, and `--verify` runs your test command after the turn.
- **Interactive `continue`** (the default in a terminal) opens the next agent's own UI (Codex, Claude Code or Gemini CLI) with `.clibaton/handoff.md` and `.clibaton/transcript.md` loaded. A later `continue` merges that session's turns back, so one history spans every tool. `--print` keeps the headless turn.
- **`cli-baton hooks install`** (opt-in): a Claude Code `StopFailure` hook that, when Claude hits its usage limit, records the wall (cli-baton routes around Claude until the reset), shows a desktop notification pointing at `npx cli-baton continue`, and sends a terminal notification. `hooks uninstall` removes only cli-baton's entry.
- **`allowEdits` / `--allow-edits`** (agent mode, opt-in): each vendor's official edit mode, limited to the working folder. ACP agents get approval only for edit-kind requests.
- Claude Code imports keep only what you said. Hook and skill injections, background-task notices, local command output, system reminders and image paths are dropped. `/goal <text>` becomes the goal, and a compaction summary becomes a system turn, so it never counts as the goal or the latest request. (Found by running `continue --show` on a real 100-turn log.)
- Codex imports keep what you typed. Codex app context (in-app browser state, attachment paths) and AGENTS.md text are dropped; selected text or annotations you referred to stay as a short quote, and answers to the agent's questions keep the question.
- `continue --file` uses the tool's own session id from the log name (a Codex rollout was imported as `codex-rollout-`).
- Handoffs leave out the assistant's offers ("if you'd like me to…"), lead-ins ending in ":" and two-word fragments from decisions and facts. Fact retention is unchanged (97.5–98.3%), and every recorded bench run re-scores the same.
- Errors list each target that was tried with its own code, reason and fix hint, not only the wrapper's "run doctor". The hint stays while the target is unavailable, and a remembered sign-in failure is reported as `ALL_TARGETS_UNAVAILABLE`, not "cooling". Gemini CLI with `GEMINI_API_KEY` set but an old Google sign-in saved now says to switch with `/auth`.
- agy targets without a `model` now use the account's default model; before, cli-baton passed `--model undefined` and agy refused the call. (Found for real on agy 1.5.31.)
- HandoffBench can run Gemini CLI as either side of a pair (`--pairs claude:gemini`, model from `BENCH_GEMINI_MODEL`, default `gemini-3.5-flash`). Gemini runs with `auto_edit` (file edits only) in the throwaway task repo.
- **agy works in your folder over ACP** (`driver: "acp"`), and only with `allowEdits`: agy applies your own agy permission settings and edited without asking in testing, so cli-baton won't use it there read-only. With allowEdits it sets agy's `accept-edits` mode. New error code `UNSUPPORTED_MODE` for "no target here can run in agent mode as asked" (this was reported as "cooling"). ACP turns keep the agent's real token usage. HandoffBench gains a `claude:agy` pair, and its runs use `allowEdits` (the same official edit modes it passed by hand before).
- ACP agent turns that do their work and end without a closing message (agy, seen in HandoffBench) count as done, and the result lists the tool calls. Plain prompts still need an answer. agy's command-line prompt limit no longer applies over ACP, where the prompt goes over stdin. HandoffBench logs every target's own reason when a turn fails.
- `bench/drip.mjs` runs HandoffBench on a small daily quota, such as a free-tier key. Each run does the next unrecorded task(s), keeps a task only if every turn succeeded, and stops at the first failure. Run it again after the reset.
- `cli-baton --version`; `doctor` prints where state is kept.
- **`cli-baton run "<prompt>"`**: one prompt with failover, streamed (`--session`, `--agent`, `--json`).
- **Coding handoff**: agent sessions record workspace state (git diff, changed files, plan/todos, commands, your `verify` result) and carry it across a switch.
- **Quota view and queue**: `cli-baton quota --serve` (local page) and `cli-baton queue` (jobs that wait out walls until the official reset).
- **ACP driver** for any Agent Client Protocol agent (`adapter: "acp"`), and agy `driver: "acp"`. Errors that agents disguise as ordinary messages are classified.
- **`cli-baton report`**: a redacted diagnostic bundle for bug reports, printed in full and never sent.
- **HandoffBench** (`bench/`): real coding and research tasks scored on completion after a forced switch vs a no-switch baseline, with a no-context control. Recorded diffs are replayed in CI. Results are in `docs/bench/RESULTS.md`.
- Handoff quality: corrections cancel only facts on the same topic; long user instructions are kept whole; code blocks, markdown headings and step orders are no longer listed as facts. Offline fact retention is 97.9–98.3%.
- Codex: the model comes from the account's own catalog (`model/list`) when none is set.
- Gemini CLI 0.73: headless errors are read from stderr and mapped by exit code (41 means sign-in is needed).
- `detect` with nothing installed prints setup steps. `docs/TROUBLESHOOTING.md` covers every error code.

## 0.1.0 (2026-12-09)

First public version, extracted and refactored from a single-user prototype.

### cli-baton
- `createGateway()`: embedded library. Config from an object, a JSON/YAML file, or zero-config
  auto-detection of `claude`, `codex`, `agy`, `gemini` and API keys.
- `run` / `stream` / `status` / events. Aliases with failover, error classes with stable codes and
  fix hints, cooldowns until the provider's parsed reset time (shared machine-wide), budgets,
  in-memory cache, schema validation (Draft-07) and validation rules.
- 8 adapters: claude, codex, agy, gemini-cli, gemini-api, deepseek, openai-compatible, ollama.
  Adapter SDK (`defineAdapter`) and a conformance kit (`cli-baton/testing`).
- Process control: the whole tree is killed on timeout, abort and close (POSIX process groups,
  `taskkill /T` on Windows); npm `.cmd` shims are resolved on Windows.
- Portable sessions: a vendor-neutral transcript, native resume on the same backend, a structured
  handoff on a switch, pinned notes, pre-wall checkpoints.
- Context compiler with deterministic token estimates, pinned sources, compact variants,
  degradations and a trace.
- Unified project memory (`.clibaton/memory.md`), injected or rendered to CLAUDE.md, AGENTS.md
  and GEMINI.md without ever overwriting hand-written files.
- `cli-baton serve`: OpenAI-compatible, loopback only, bearer token, SSE streaming.
- Codex structured output: schemas are converted to OpenAI strict mode automatically.

### cli-baton-jobs
- The job runner as its own package over `cli-baton serve`: SQLite checkpoints, a supervisor that
  restarts crashed workers, quota-aware scheduling, playbooks.

### cli-baton-learn
- Routing that learns from ratings, per alias and slice, plugged in through the gateway's
  routing-policy hook. Exploration and weekly digests.

### Python client
- `clients/python`: stdlib-only client for the server.

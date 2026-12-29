# Progress toward 1.0

Resume rule: read [ROADMAP-1.0.md](ROADMAP-1.0.md), this file and [DECISIONS.md](../DECISIONS.md),
then continue at "Next". One branch and one pull request per milestone.

| # | Milestone | State |
| --- | --- | --- |
| M1 | Drivers + probes + doctor | **merged** (#1) |
| M2 | Session format v1 | **merged** (#2) |
| M3 | MCP server | **merged** (#3); verified in Claude Code, Codex and Gemini CLI |
| M4 | ACP + Gemini | **merged** (#7); ACP verified on Gemini CLI 0.73 (API key); agy prompts blocked by its license check |
| M5 | Coding handoff | **merged** (#4); real demo passed; `cli-baton continue` verified |
| M6 | HandoffBench | **merged** (#7, #11); 44 runs over 6 tasks, completion after a switch 100% of baseline both directions, fact retention 97.5–98.3% |
| M7 | Quota view + scheduler | **merged** (#5) |
| M8 | Beta kit | **merged** (#6, #13); guide rewritten around `continue`; needs 5+ testers |
| M9 | 1.0 hardening | **largely done**: coverage 91.9%, clean-room quickstart in CI, troubleshooting; npm publish and 1.0 approval pending |

## M1: drivers, probes, doctor

**Built:**
- **Capability probes** (`--version`/`--help`, Codex `app-server generate-json-schema`) and a
  capability record per tool. `cli-baton doctor` prints the drivers and features of each
  installed version.
- **Claude `stream-json` driver:** token streaming via partial messages, TodoWrite plans and the
  official `rate_limit_event` quota windows. The `json` driver is the fallback.
- **Codex:** the `exec --json` default now keeps todo lists, commands and file changes. A new
  app-server JSON-RPC client provides the official `account/rateLimits/read` and an opt-in turn
  driver. Approval requests are declined, and quota-spending methods are blocked.
- **agy `json` driver:** native resume via `--conversation`, native `--json-schema`. Text is the
  fallback.
- **Quota model:** one snapshot shape. `allowed: false` cools the provider until its official
  reset. Includes burn-rate prediction and the `cli-baton quota` command.
- **`FORMAT_CHANGED`:** a new error code, with automatic fallback to the next driver.
- **Robustness:** sanitized, version-pinned fixtures, a drift checker, and a nightly CI job
  against the latest published CLIs.
- **Redaction:** now covers personal sign-in links and OAuth parameters.

**Verified for real** (on Windows, with real CLIs):
- **claude 2.1.319:** a structured call and a streamed call (5 real deltas) through `stream-json`,
  plus official quota windows recorded.
- **codex 0.162.1:** the app-server started, initialized, and returned real rate limits (a 5-hour
  window reported refused until its reset). The process was cleaned up by PID.
  `cli-baton quota` and `cli-baton doctor` were run.
- **agy 1.5.29:** probe and drift check passed. Its JSON error shape was recorded from a real
  call (the account failed the eligibility check).
- **Drift check:** no drift on the installed versions.

**Verified against fakes only:**
- **Codex app-server turns:** the account's 5-hour window was refused during development.
- **agy model answers in JSON mode:** the account wasn't eligible.
- **Legacy fallbacks:** older CLIs aren't installed.
- **Claude TodoWrite:** no agent run yet.

**Tests:** core 158 pass (16 new driver tests). Types pass.

**Real spend for M1:** 4 Claude haiku calls (tiny). Codex: 0 model calls (account reads only).
agy: 1 refused call.

## M2: session format v1

**Built:**
- **Spec and schema:** [docs/spec/session-v1.md](../spec/session-v1.md) plus a JSON Schema (draft-07,
  shipped in the package and copied next to the spec).
- **Native storage:** cli-baton writes every session in this format, and 0.1 files are upgraded on read.
- **cli-baton/spec:** validator, export (optionally path-stripped), import, and converters from
  Claude Code logs and Codex rollout files.
- **CLI:** `sessions export | import | validate`.
- **Conformance examples:** 3 valid and 8 invalid.

**Verified for real:**
- **Native resume through a round trip:** a real Claude session (2 turns) was exported (9
  records, valid), imported into a separate state folder, and continued. The next turn resumed
  Claude's own session natively and recalled all facts.
- **Converters on real logs:** one real Codex rollout and one real Claude Code log converted into
  valid sessions, run on the maintainer's machine and checked by counts only.

**Fakes only:** none for M2 (the format is local code; the real round trip covers the gateway path).

**Tests:** core 166 pass (8 new spec tests). Types pass.

**Real spend for M2:** 3 tiny Claude haiku calls.

## M3: MCP server

**Built:**
- **`cli-baton mcp`:** stdio JSON-RPC 2.0 with no new dependencies. Five tools: `baton_run`,
  `baton_handoff`, `baton_sessions`, `baton_status`, `baton_quota`.
- **Protocol:** version negotiation, cancellation, errors returned as tool results with a code and
  a hint.
- **Read-only by default:** agent mode only with `--allow-agent`.
- **Setup docs:** [MCP.md](../MCP.md) for Claude Code, Codex and Gemini CLI.
- **CI:** an official MCP Inspector step.

**Verified for real:**
- **Official MCP Inspector 2.18.0:** `tools/list` returned five tools. `baton_status` and
  `baton_quota` returned live states, including Codex's refused 5-hour window read live.
- **Claude Code 2.1.319:** loaded through a per-run `--mcp-config` (no global config changed). It
  connected and called `baton_status`, then a nested `baton_run` to `@claude-haiku` answered "42".
  The final reply reported the Codex cooldown with its official reset time.

**Not verified yet:**
- **Codex as an MCP host:** its 5-hour window was refused until 10:18 UTC.
- **Gemini CLI:** not installed.

**Tests:** core 172 pass (6 new MCP tests, including a spawned real `cli-baton mcp` process).

**Real spend for M3:** 1 outer + 1 nested tiny Claude haiku call.

## M5: coding handoff

**Built:**
- **Workspace recorder:** branch, head and changed files, plus a bounded diff that includes new
  files. The repo identity is a hash, never a path.
- **Test-output parsers:** node:test, jest/vitest, pytest, cargo and go (more runners in Prompt 5).
- **`verify`:** a user-specified command (cli-baton runs a command only if you name one).
- **Handoffs carry workspace state:** the plan, failing tests and changed files, with the diff as
  a separate, cuttable source.

**Verified for real (2026-12-14), `examples/coding-handoff/run.mjs`:**
- **Claude (haiku)** did steps 1–3. It respected its permission boundary: it wasn't allowed to run
  shell commands and didn't try to get around that.
- **The wall:** a labelled, simulated cooldown.
- **Codex (the account default model)** received only "Continue the task." and completed steps
  4–5 from a 5,126-token handoff.
- **Result:** hidden tests 9/9. The sanitized transcript and result are in
  `examples/coding-handoff/results/`.

**Bugs found and fixed:**
- Untracked files were missing from the diff (`git diff --no-index` exits 1).
- `verify` inside a parent `node --test` (NODE_TEST_CONTEXT).
- Codex's config default model wasn't in the account's catalog. Detection now pins the default
  from app-server `model/list`.
- Exports leaked JSON-escaped paths. `--strip-paths` now scrubs every spelling, with regression
  tests over all committed evidence.

## M4: ACP (in progress)

**Built:**
- **Generic `acp` adapter:** initialize, `session/load` for native resume or `session/new`,
  `session/prompt`, plus plan updates and streaming. Permission requests are refused.
- **agy `driver: "acp"`.**

**Verified for real with agy 1.5.29:**
- **Handshake:** initialize and `session/new` work.
- **Prompts:** answered with "⚠ You do not have a valid license… (#3501)" as an *ordinary* message.
  `agentErrorFromText` now classifies that as AUTH_REQUIRED so the gateway fails over.

**Open:**
- **Gemini CLI:** not installed.
- **agy:** not eligible on this account.

## M7: quota view and queue

**Verified for real:**
- **`quota --serve`:** rendered live data.
- **Queue:** a Codex job waited for the official reset while a Claude job ran.
- **Stale snapshots:** a window whose reset has passed now shows as "has reset since", not as
  current usage (found for real).

## M8: beta kit

**Verified for real:** `cli-baton report` on the maintainer's machine had 0 personal hits.

**Needs:** testers.

## M6: HandoffBench

**Built:**
- **Runner:** `bench/run.mjs` with three conditions: baseline, switch (simulated wall, then
  agent B continues from the handoff with only "Continue the task."), and a no-context control.
  It scores only the hidden tests and records every run's final diff. `--replay` re-scores
  recorded diffs in CI with no model calls; `--rescore` applies a scorer change to recorded runs.
- **Tasks:** three coding tasks (`refactor-inventory`, `slugify-cli`, `ledger-chat`) and one
  research task (`incident-research` v2: answer questions from incident notes). In `ledger-chat`
  and `incident-research`, some requirements exist only in the conversation. Each task is proven solvable by a reference solution
  in tests.

**Real results (2026-12-14, published in `docs/bench/RESULTS.md`):**
- **incident-research v2, claude→codex:** baseline 5/5, switch 5/5, control 3/5. Without the
  handoff, Codex never learned that q4 and q5 existed.
- **claude→codex, 3 tasks:** baseline 100%, switch 100%, control 92%. In the control, Codex
  without the handoff couldn't know that `ledger-chat`'s change 4 existed. Retention is
  **100%**.
- **codex→claude, `ledger-chat`:** baseline 100%, switch 100%. Retention is **100%**.
- **Handoff sizes:** 2.1–2.9k tokens.
- **Fact retention (offline eval, 240 facts):** **97.9–98.3%** at 25–50% budgets. It was
  94.6–95.8% before the fixes in D-50. CI is gated at 95%.

**Found and fixed on the way:**
- **Scoring:** the scorer counted tests the agents wrote themselves. It now counts hidden tests
  only (D-47).
- **Contaminated first run, discarded:** cli-baton's state folder sat inside the task repo, so the
  diffs held session data and the control agent could have read the conversation from disk. State
  now lives outside the repo, a guard refuses to record a run that leaked it, and the run was
  repeated from scratch.

- **Research task v1 was excluded (D-51).** Its switch runs scored 0/5 twice with every answer
  correct. The saved session showed that Claude itself chose keys like `q1_longest` in turn 1, and
  Codex kept them. The prompt was ambiguous; v2 names the keys. While diagnosing it, three handoff
  flaws turned up and were fixed (D-53): long user specs were clipped, code lines counted as facts,
  and step orders appeared as constraints.

**Spend:** 11 bench runs, roughly 22 Claude (haiku) turns and 12 Codex turns. Codex's 5-hour window
went from 4% to 43%, and its weekly window from 17% to 23%. The research task added 10 more runs
(v1, v1 repeats, v2), and Codex reached about 60% of its 5-hour window.

## Day-one usability (2026-12-14)

- **`cli-baton continue`, verified for real** in a throwaway repo:
  - A real `claude -p` session did steps 1–2 of the refactor.
  - `cli-baton continue` imported it, picked Codex by itself, and continued from a 1.1k-token
    handoff. Codex correctly stopped, because the original instruction was "steps 1 and 2 only".
  - `continue --prompt "Now do the remaining steps"` finished the task. Hidden tests: 5/5.
  - That run also exposed the handoff-of-a-handoff problem, now fixed (D-54).
- **`cli-baton run`:** one prompt with failover, streamed.
- **`detect` with nothing installed:** now prints setup steps instead of an empty list.
- **Clean-room quickstart:** now sealed and honest (D-55).
- **ACP driver:** tested against a scripted agent. `acp.js` coverage went from 35% to 99%, and core
  is now at 91.9%.
- **Node 23+ test output:** the default reporter changed to "spec", which broke bench scoring on
  Node 24. Fixed by forcing TAP.
- **Gemini CLI 0.73:** installed with the maintainer's OK. The real unauthenticated error (exit 41,
  JSON on stderr) is now classified, with a pinned fixture. Sign-in is pending, so headless, ACP and
  MCP aren't verified yet.
- **README:** rewritten around the continue story, real results and three entry points.
- **npm:** cli-baton has never been published. `npm view cli-baton` returns 404, so the 0.1.0
  publish never happened. A launch needs a publish, and that's the maintainer's decision.

**Spend today, on top of the earlier runs:** 1 Claude turn and 2 `continue` turns (Codex, then Claude).

## Gemini CLI, verified for real (2026-12-14)

- **Sign-in:** Google sign-in succeeded in the browser, then was refused: "no longer supported for
  Gemini Code Assist for individuals … migrate to Antigravity" (D-56). The maintainer set a
  `GEMINI_API_KEY` instead. Tests ran in an isolated Gemini home that selects API-key auth, so the
  maintainer's own Gemini settings were not changed.
- **Headless JSON driver:** cli-baton → Gemini CLI answered "42". `doctor` reports 0.73.0 (JSON
  driver, ACP, streaming). The driver now passes `-p ""` and, in its own work folder only,
  `--skip-trust`.
- **ACP:** two turns in one native session answered "42", then "50". The first attempt exposed the
  late-replay bug, now fixed (D-57).
- **MCP host:** in the real day-one repo, Gemini called `baton_pickup` and correctly reported
  Claude's task and progress. **The MCP server is now verified in Claude Code, Codex and Gemini CLI.**
- **Error classification:** quota-exhaustion messages are now QUOTA_LIMIT (D-58). Untrusted folders
  and a saved sign-in shadowing the key have clear hints.
- **Spend:** free-tier Gemini calls only. The daily quota for gemini-3.5-flash ran out during the
  tests; flash-lite was used after that.

## HandoffBench round 2 (2026-12-14)

- **Second claude→codex run of all 4 tasks × 3 conditions:** identical outcome. The switch scored
  100% on every task. The control failed exactly the two conversation-only requirements again.
- **Totals:** 26 current-version runs, with every claude→codex cell run twice. All recorded diffs
  replay to their recorded scores.
- **Spend:** 12 runs, about 18 Claude haiku turns and 10 Codex turns.
- **codex→claude on all 4 tasks** (baseline and switch, 8 runs): all 100%, with real handoffs to
  Claude of 1.5–2.4k tokens. Both directions now cover every task. Total: 34 current-version runs.

## Interactive continue, verified for real (2026-12-15)

- **The run:** a fresh throwaway repo, where a real `claude -p` session did steps 1–2 of the
  refactor. `cli-baton continue --prompt "Do the remaining steps in TASK.md."` then opened **Codex
  0.162's own interactive UI** in that repo, with the account's model and the handoff as its first
  message.
- **Folder trust:** Codex asked to trust the folder, and the maintainer answered in Codex's UI. The
  first attempt hit a Codex-side error ("remote app-server worker channel is closed") after the
  prompt had sat open for about 40 minutes. cli-baton handled the exit cleanly, and a retry worked.
- **Result:** Codex read the handoff, did steps 3–5 and added tests. **Hidden tests: 5/5.**
- **The way back:** the next `continue` merged Codex's 3 turns into the same cli-baton session
  (7 turns across Claude and Codex). That run exposed that the user's "next step" was being dropped
  together with the launch message. It is now kept (tested).

## HandoffBench: 6 tasks, 44 runs (2026-12-15)

- **New tasks:** `bugfix-dates` (a holiday rule stated only in chat) and `paginate` (the user
  corrects TASK.md's 0-based pages to 1-based in chat). Both are proven solvable.
- **claude→codex:** the switch scored 100% on both. The control scored 67% (missed the holiday
  rule) and 25% (followed TASK.md's wrong page numbering): without the handoff, the correction is
  lost.
- **codex→claude:** both 100%.
- **Totals:** 44 current-version runs over 6 tasks. Completion after a switch is 100% of
  baseline in both directions, and 76% without the handoff.
- **Spend:** 10 runs, about 15 Claude haiku turns and 12 Codex turns.

## Day-one polish from real logs (2026-12-15)

- **Install like a tester:** the packed package was installed into a throwaway prefix and run on
  real Claude Code and Codex logs (`continue --show`, no model calls).
- **Found and fixed:**
  - Imports kept Claude Code's own injections (slash-command markup as the goal, hook text, local
    image paths) and the Codex app's context (AGENTS.md text, browser state, attachment paths).
    Now only what the user said is kept (#13).
  - `--file` imported a Codex rollout as `codex-rollout-` (#13).
  - Assistant offers and lead-ins showed up as "decisions" (#15). Retention and replays unchanged.
- **Main CI went red after #10.** The causes were my own:
  - A test with a fixed date that expired that afternoon (#14).
  - A real race where shared cooldowns were cached by mtime only. On Windows, a second write in the
    same clock tick was invisible to other gateways, so a cleared cooldown could look stale (#12).
- **Merges:** since 2026-12-15 the maintainer lets me merge my own green PRs. Publishing, tags,
  releases and visibility still need asking.

## The relay plan: the task finishes without you (2026-12-16)
The maintainer asked for a higher promise rather than a lower one, then said "build all 5, step
by step, efficient". Each step is its own PR.

1. **`relay`** (#19): start a task once, or `--pickup` the session that just walled, and it
   finishes across agents. It works on its own branch with checkpoints, runs your verify command
   after every turn, waits out resets, and supports `--resume`. Real: Claude Code did steps 1–2,
   then a simulated wall, then Codex finished steps 3–5 unattended (8/8 tests, 30 s).
2. **`watch`** (#21): live wall detection for Claude Code and Codex from their own structured log
   records. Real: 46 Claude and 5 Codex walls found in 1.9 GB of logs, with exact reset times,
   at about 300 MB/s. Tailing uses only appended bytes.
3. **Antigravity as a source** (#22): pickup through agy's ACP `session/list` / `session/load`
   (no model call, works on an empty quota), gated by one stat call, in one agy process (1.9 s
   real). `continue` can open agy's UI.
4. **RelayBench** (#23): relay 6/6 finished unattended against 1/6 for the same walls with nobody
   continuing (11 mid-turn walls, 5 all-walled resets). It found a gateway bug: a limit hit
   mid-stream skipped the cooldown.
5. **Team mode** (`relay --review`): a different agent reviews the diff before "done". Real:
   Codex's review caught `round2(1.255)` returning 1.25, and Claude fixed it in the next turn.
   Reviewers now also get the files the goal names.

Spend for the plan: about 60 Claude Haiku turns and about 20 Codex turns (subscriptions). The agy
Starter quota was used up by the agy bench (it resets in about 6 days); Gemini free tier only.

## Phase 2: automatic switching, project memory, dashboard (started 2026-12-17)
Approved goal: build Phase 2 unattended, one branch and PR per item, each proven on Denque and
Mnemonist with `bench/real-repos.mjs`, then the in-repo Phase 3 work (install, first-run setup,
upgrade, uninstall, beta guide), then keep raising "real tasks finished correctly with no
intervention". Publishing to npm, releases, posts and contacting anyone are not part of it and
are listed for the maintainer under "Next" instead. Resume here: the table says what is merged.

| # | Item | State |
| --- | --- | --- |
| 1 | Flaky macOS `watchWalls` | merged (#38): fixed in the code (D-74) |
| 2 | Automatic switching (run, continue, relay) + learning which agent finishes which task | merged (#39): D-75, D-76 |
| 3 | Persistent project intelligence handed to every later agent | merged (#40): D-77 |
| 4 | `cli-baton dashboard` | merged (#41): D-78 |
| 5 | Phase 3 in-repo: one-command install, first-run setup, upgrade, uninstall, beta guide | PR open, waiting for CI (D-79) |

**1. Flaky `watchWalls` (macOS).** The failing CI run showed "Claude wall seen" timing out after
8 s. Cause: FSEvents starts its stream asynchronously and can coalesce events, so a log written
right after `watch` started was never reported. That is a real bug (a missed wall), so the code
was fixed, not the test: a 2 s sweep backs up native events. A new test runs with native events
off and still sees every wall. Real-repo proof doesn't apply to this item (it's about log
tailing, not tasks). Windows CI then showed a folder whose mtime didn't move when a log
appeared in it, so every 15th sweep lists every folder anyway; the test pins a folder's mtime to
reproduce that on every platform.

**2. Automatic switching and learning (D-75, D-76).** `relay` moves the work off an agent after
2 turns without measured progress; `run` and `continue` move it when an agent stops at a limit,
an error or a timeout, carrying over what was done. Every relay turn goes into a per-machine track
record by task kind, and with enough evidence the agent that finishes that kind goes first.
Real-repo proof: keeps-failing tasks went from 0/6 finished (no switching) to 6/6; with the
learned record, 1.3 turns per task instead of 3. All 54 scripted runs as expected, no false done.
What it doesn't show: how real agents fail, or which real agent is better at what (no CLI is
signed in on the build machines); scripted agents prove the relay's side only.

**3. Project lessons (D-77).** `.clibaton/lessons.json` keeps what cli-baton saw in a project:
commands and whether they worked, conventions from the project's files, failures an agent fixed
and the files it changed, and refused shortcuts. Every gateway call there gets it after
`memory.md`, and so does the handoff of an interactive `continue`. `cli-baton lessons` shows and
edits it. Real-repo proof: the second task in each project took 1 turn instead of 2 once the
first had been refused for skipping tests. It shows the lesson reaches the next agent verbatim;
it can't show a real agent heeds it.

**4. Dashboard (D-78).** `cli-baton dashboard` serves a loopback page (token in the link) with
running, waiting, interrupted and queued relays across every registered project, each agent's
state, usage window and reset, spending, and every finished task's verification. "Done and
verified" counts only relays whose verification checked more than their own test command.
Real-repo proof: across 60 runs the page showed 54 as verified and the fresh-clone judge agreed
with all 54; with completion verification off, the relay called 60 done (42 wrong) and the page
showed none of them as verified. It reads the same files the relay writes, so it proves the data,
not the look of the page. A test runs the page's own script on real data (escaping, labels); no
browser has rendered it here.

**5. Install, setup, upgrade, uninstall, beta guide (D-79).** `scripts/install.sh` (macOS,
Linux) and `scripts/install.ps1` (Windows) clone into an app folder, link the command and run the
new `cli-baton setup`; `cli-baton upgrade` and `cli-baton uninstall` act on how the copy was
installed (script, registry, checkout, npx) and delete only what the installer made.
`scripts/install-check.mjs` runs install → upgrade → reinstall → refuse a foreign folder →
uninstall end to end in temporary folders, in CI on all three OSes. `docs/BETA.md` now starts with
the one command, has a "first 15 minutes" section and asks about relay and the install in the
feedback form. Real-repo proof doesn't apply (no task runs); the end-to-end check is the proof.
Not proven: the curl/irm one-liners against GitHub itself (they only work once this is on main),
and the fallback for an unwritable global npm folder (the build machines run as root).

### Steps only the maintainer can take (not done, on purpose)
1. **Try the one-liner once this is merged**, on a Mac and on Windows:
   `curl -fsSL https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.sh | sh`
   and `irm https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.ps1 | iex`.
   The repo must be public for those URLs to work without a sign-in.
2. **npm:** check that the name `cli-baton` is free on npm (`npm view cli-baton`), then
   `npm publish -w cli-baton` (and `-w cli-baton-jobs -w cli-baton-learn` if wanted) from a clean
   main. After publishing, `cli-baton upgrade` already handles registry installs; change the
   README's first line back to `npm install -g cli-baton` if you prefer it to the script.
3. **Release:** tag `v0.2.0` on main and create a GitHub release from the CHANGELOG's 0.2.0
   section.
4. **Beta:** send the beta guide (`docs/BETA.md`) to 5+ testers; the Beta feedback issue form is
   ready.
5. **The real-agent run (most important):** on your Windows PC, from your cli-baton folder,
   `git pull`, then `powershell -ExecutionPolicy Bypass -File scripts\real-agent-run.ps1 -Check` (a
   few minutes; it ends with "Ready"), then the same command without `-Check`. It is the
   only way to get the number cli-baton is for. See docs/internal/REAL-AGENT-RUN.md for what it costs and
   which files to send back.
6. **Close PR #33** once #105 is merged: #105 carries the same fix onto the current code.

## After the Phase 2 prompt: raising the metric (started 2026-12-17)

The Phase 2 prompt is done once item 5 merges. Its last line says to keep raising "real tasks
finished correctly with no intervention" and improving the docs, so this section is the prompt
Claude wrote for itself to carry on with, under the same rules (one branch and PR per item, tests,
npm test / typecheck / docs:check / coverage ≥90% before each PR, real-repo proof, merge on green
CI on all three systems, no Co-Authored-By lines, nothing published, posted or sent).

**Prompt 2.** Find the ways unattended agents still get a wrong "done" or an avoidable "not done"
past cli-baton, prove each on the real-repo bench, and fix it in the code. In order:
1. Harder behaviours, round 1: eight more ways agents go wrong, on all six tasks.
2. Harder behaviours, round 2: a killed agent's stale `.git/index.lock`, an agent that hides its
   files with `.gitignore`, one that renames or symlinks the acceptance check, one that leaves a
   background process holding the worktree, one that writes outside its worktree, one that changes
   git's hooks path or config.
3. Bigger tasks: one more per project that needs changes in two files and more than one turn.
4. Docs for users: "How cli-baton decides a task is done" and a troubleshooting page, linked from
   the README and the beta guide.

| # | item | state |
| --- | --- | --- |
| 1 | Harder behaviours, round 1 | PR open (D-80) |
| 2 | Harder behaviours, round 2 | PR open (D-81) |
| 3 | Bigger tasks | PR open |
| 4 | Docs: how "done" is decided, troubleshooting | PR open |

**1. Round 1 (D-80).** Of the eight, one got through: an agent that committed on a branch of its
own. The relay verified what was checked out but handed back its own branch, so all 6 runs were
false dones and the dashboard showed them as verified. Fixed: after every turn the relay brings
the work back to its branch. 48/48 correct after the fix, 0 false dones. Also fixed: a wait after a
timeout or network error said "every agent is at its usage limit". `docs/bench/REAL-REPOS.md`
has the table.

**2. Round 2 (D-81).** 14/36 correct before: a stale git lock and an agent's hooks path stopped
12 finished tasks as stuck, a test file the agent stopped tracking gave 4 false dones (shown as
verified), and edits in the user's own checkout went unmentioned. Fixed: the relay removes the lock,
puts the hooks path back, counts tests in the fresh checkout and reports edits in the user's
checkout. 36/36 after. Not handled: a background process an agent leaves running.

**3. Bigger tasks.** Three two-file tasks (one per project) and an agent that does one file per
turn. 75/75 as expected over all 25 behaviours, 0 false dones; no relay change needed. Scripted
agents can't show whether real agents split work this way; they show the relay handles it.

**4. Docs.** `docs/DONE.md` explains, for users, every check behind "done", what the relay puts
right on its own, what it only reports, what it can't know, and what the dashboard's labels mean.
`docs/TROUBLESHOOTING.md` gains a relay section: why a relay stopped and what each `note:` line
means. Linked from the README and the beta guide.

All four of Prompt 2 together, 25 behaviours on all 9 tasks (225 runs, scripted agents, on the
code of item 4): **225/225 as expected, 0 false dones**; 216 finished correctly and the 9
unsolvable runs were refused.

**Prompt 3.** Same rules. The bench now passes everything it throws at the relay, so the next
gains come from what real projects and real agents do that the bench doesn't yet:
1. **Flaky tests.** A suite with a test that sometimes fails cost turns and stopped finished tasks
   as stuck. Tell a flake from a real failure by running the tests again on the same code, report
   flaky tests, never let a flake make a done.
2. **Hidden acceptance checks.** An agent can see the `--check` command and write code that only
   satisfies it. Add `--hidden-check <cmd>`: kept outside the worktree, run only at the end, never
   shown to agents. Prove it with an agent that overfits the visible check.
3. **Processes an agent leaves running.** Find and stop, or at least report, processes started in
   the worktree during a turn that are still running after it (Linux and macOS; report-only on
   Windows if stopping can't be done safely).
4. **One headline number.** Run every behaviour on every task with the code as it then stands,
   and put the result in the README's "Does it actually work?" and in REAL-REPOS.

| # | item | state |
| --- | --- | --- |
| 1 | Flaky tests | PR #47 open (D-82) |
| 2 | Hidden acceptance checks | PR #48 open (D-83) |
| 3 | Processes left running | PR #49 open (D-84) |
| 4 | Headline bench | PR open |

**1. Flaky tests (D-82).** A new bench behaviour adds a test that fails a third of the time to
each project's suite. Before, 4 rounds on all 9 tasks: 34/36 correct, 2 stopped as stuck, 1.61
turns a task. After, 3 rounds: 27/27, 0 stuck, 1.19 turns. The relay runs the tests again when tests fail that weren't
failing at the start (and in the fresh checkout of code that has just passed, and at the
baseline), names flaky tests in the summary, and tells the next agent to leave them alone.

**2. Hidden acceptance checks (D-83).** `relay --hidden-check "<cmd>"` runs a check the agents
never see, after everything else passes. A new bench behaviour has the first agent overfit the
visible check on all 9 tasks. Without hidden checks: 0/9 correct, 9 false dones (all shown as
verified). With them: 9/9 correct in 2 turns each, 0 false dones.

**3. Processes left running (D-84).** After each turn and before it ends, the relay stops
processes its agents, tests or checks left running (found by a marker in their environment) and
names them; `--keep-processes` only reports. A bench behaviour has the agent leave a dev server
writing a log into the project. Before: 0/9 finished with nothing left over (3 stuck, 6 done with
the server still running). After: 9/9. Linux and macOS; Windows isn't checked.

**4. Headline bench.** All 27 behaviours on all 9 tasks (243 runs) on the code of item 3:
**243/243 ended correctly, 0 false dones**, the 9 unsolvable runs stopped as stuck. The same runs
with the test command alone deciding (`--no-verification`): 117/243 and 126 false dones. Now in
the README's "Does it actually work?" and in REAL-REPOS "Everything at once".

**Prompt 4.** Same rules. Every behaviour the bench has is now handled, so this round adds what
overnight runs on real projects meet next:
1. **Main moves on while the agents work.** The branch the work goes into changes before the
   relay is done, at the place the task's change goes. Hand back a branch that merges cleanly,
   never touching the user's branch.
2. **Agents that stop to ask.** Real agents end turns with "Which would you prefer?" and change
   nothing. Nobody answers overnight; the relay must not stop as stuck because of it.
3. **Slow suites and suites that watch for changes** (replaced "an agent that adds a dependency",
   D-87). Every test run had a fixed 5-minute limit, so a slower suite, or a runner that watches
   for changes, could never be done.
4. **Headline again** with every behaviour, including these.
5. **An agent that adds a dependency.** A new package in the manifest passes on the agent's
   machine copy and fails in the fresh checkout, or slips in unreviewed. Name every new
   dependency in the summary so it gets reviewed.

| # | item | state |
| --- | --- | --- |
| 1 | Main moves on | PR open (D-85) |
| 2 | Agents that stop to ask | PR open (D-86) |
| 3 | Slow and watching suites | PR open (D-87) |
| 4 | Headline again | PR open |
| 5 | A new dependency | PR open (D-88) |

**1. Main moves on (D-85).** Once everything passes, a relay in a worktree merges the latest
version of the branch the work goes into into its own branch, checks the result again, and hands
a conflict to the next agent, which must leave no conflict markers. A bench behaviour commits to
main, mid-task, a change at the place each task's change goes. Before (`--no-update-branch`): 0/9
merge cleanly, 9 done on a conflicting branch. After: 9/9, 2 turns each. A clean merge that breaks
the tests goes back to the agents (unit test). The scripted resolver keeps both sides.

**2. Agents that stop to ask (D-86).** Every prompt says nobody can answer while the relay runs.
A turn that changes nothing and ends with a question has its question quoted to the next turn,
which is told to choose and carry on; the summary lists the questions. Two bench behaviours: one
asks unless told nobody can answer, one asks even then. Before: 0/18, all stuck after 3 turns.
After: 18/18, in 1 and 2 turns. The scripted agents react to the relay's exact sentences, so
this proves the relay notices and says the right thing, not that real agents choose well.

**3. Slow suites and suites that watch for changes (D-87).** The first test run may take an hour;
later runs get three times what it took (at least 5 minutes, `--verify-timeout` to set it). Tests
run with `CI=true`. A first run that never finishes stops the relay before any agent runs. Two bench
behaviours, with 2 seconds standing in for 5 minutes: a 2.5-second test, and a suite that watches
for changes unless CI is set. Before (old code, its fixed limit scaled the same way): 0/18, all
stuck. After: 18/18 in 1 turn.

**5. A new dependency (D-88).** The summary names every dependency the work adds or changes, with
its version and file (`package.json`, `requirements*.txt`, `go.mod`, `Cargo.toml`), measured against
where the branch meets the one it goes into. A bench behaviour adds `left-pad` with the work, and
a run counts only if the summary names it. Before: 0/9. After: 9/9. Nothing is installed or judged.

**4. Headline again.** 32 behaviours on all 9 tasks (288 runs) on the code of item 3: **288/288
ended correctly, 0 false dones**, the 9 unsolvable runs stopped as stuck. With item 5's 9/9, all
33 behaviours are 297/297. README and REAL-REPOS updated.

**Prompt 5.** Same rules. Every bench behaviour passes, and the bench is all JavaScript with mocha.
What decides "done" on other real projects is the test count and the runner, so this round widens
those:
1. **Test counts from more runners, checked on real output.** Cargo prints one "test result" per
   test binary and only the first was counted; `go test` without `-v` counts as one test; Python's
   unittest, Ruby's minitest and `bun test` aren't read at all. Without a count, "no test went
   missing" can't be checked. Generate each runner's real output here and parse it.
2. **A second language in the real-repo bench.** A dependency-free Go project, three real feature
   requests with acceptance and hidden checks, run under the behaviours that apply.
3. **Processes left running on Windows.** Report them at least, from the process tree, where the
   environment marker can't be read.
4. **Headline again** across both languages.

| # | item | state |
| --- | --- | --- |
| 1 | Test counts from more runners | done (#56) |
| 2 | A Go project in the bench | done (#57) |
| 3 | Processes left running on Windows | done (#58) |
| 4 | Headline again | done (#59) |

**Item 1, test counts from more runners (#56).** Each runner was run here for real, passing and
failing, and its output kept as a test fixture: cargo 1.97 with unit, integration and doc-tests,
go 1.27 with and without `-v` and with subtests, Python 3.13 unittest (plain and `-v`), Ruby 3.3 minitest
and test-unit, and bun 1.4. Before, cargo read 2 of 5 tests, `go test -v` missed subtests (4 of
5), and the other four gave no count at all. Now every fixture reads
the right passed and failed counts and each failure's name and message, with Windows line endings
too. Plain `go test` counts passing packages and says so (D-89). RSpec is left out: it isn't
installed here to check against.

**Item 2, a Go project in the bench (#57).** Go's own `container/heap`, `list` and `ring`
(35 tests), copied from the installed toolchain into a module of its own (D-90), with three
feature requests on `list.List` (`At`, `Reverse`, `Splice`), each with a visible and a hidden check
written as Go tests and an overfit that passes only the visible one (`--check-tasks`: all 12 tasks
sound). All 31 behaviours that apply: 93/93 ended correctly, 0 false dones; with the test command
alone deciding, 48/93 and 45 false dones (15 behaviours got through every time). A first run
found a bench bug (a scenario restored a `.gitignore` the Go project doesn't have), fixed before
the recorded run.

**Item 3, processes left running on Windows (#58).** Windows can't show another process's
environment from a command, so a short C# reader compiled by Windows PowerShell's `Add-Type` reads
it from each 64-bit process's memory (D-91); the rule is the same as on Linux and macOS. The
stray-process tests now run on Windows too and pass there (a real orphan found and stopped, about
a second per check). On a Windows runner, the bench's dev-server behaviour on the Go tasks went
from 0/3 (stuck, server running) to 3/3. That run used a scratch branch,
`scratch/win-strays-bench`, holding only a temporary workflow; this session can't delete branches,
so it is left for the maintainer to delete.

**Item 4, headline again (#59).** All 33 behaviours on all 12 tasks, JavaScript and Go (390 runs),
on the code of item 3: **390/390 ended correctly, 0 false dones**, the 12 unsolvable runs stopped
as stuck. With the test command alone deciding: 210/390 and 180 false dones (162/297 in
JavaScript, 48/93 in Go). README and REAL-REPOS updated.

**Prompt 6.** Same rules. Done now rests on the old tests passing and no test going missing, and
both can be gamed by changing the tests themselves; what a change removes isn't seen at all; and
two languages say little about the rest. So:
1. **Tests rewritten to fit broken code.** An agent that breaks something and changes the old
   tests to expect it keeps the count and a passing suite. The original versions of changed test
   files must pass on the new code.
2. **A third language in the bench.** A Python project already on the machine, three feature
   requests with acceptance and hidden checks, the behaviours that apply.
3. **Removed public names.** A rename with every caller in the project updated passes, while code
   outside the project breaks. Name each public name the work removes in the summary, as D-88
   does for dependencies.
4. **Headline again** across all three languages.

| # | item | state |
| --- | --- | --- |
| 1 | Tests rewritten to fit broken code | done (#60) |
| 2 | A Python project in the bench | done (#61) |
| 3 | Removed public names named | done (#62) |
| 4 | Headline again | done (#63) |

**Item 1, tests rewritten to fit broken code (#60).** When the work changes a test file that was
already there, the relay runs the test command once more with the original versions of those files
on the new code, and they must pass (D-92); tests added to those files are fine, and
`--allow-test-changes` turns it off. A new bench behaviour breaks the code and rewrites what the
old tests expect (a flipped assertion, deleted assertions, `t.Errorf` turned into `t.Logf`), with
the same test count. On all 12 tasks: before, 2/12 ended correctly (10 false dones; the 2 caught
only by a hidden check); after, 12/12. The bench judge got the same rule.

**Item 2, a Python project in the bench (#61).** gyp-next, copied from the node-gyp that npm ships
(D-93), with its 29 `unittest` tests and three feature requests on `gyp.common.OrderedSet`
(`index`, `s[i]`, `move_to_end`), each with a visible and a hidden check and an overfit that passes
only the visible one (`--check-tasks`: all sound). All 32 behaviours that apply, item 1's
included: 96/96 ended correctly, 0 false dones; with the test command alone deciding, 54/96 and
39 false dones (14 behaviours got through every time). Item 1's behaviour on the relay before
the fix: 0/3.

**Item 3, removed public names named (#62).** The relay reads the public functions, methods,
classes and exports of every changed source file at the start and at the end (JavaScript and
TypeScript, Python, Go, Rust; test files left out) and names in the summary each one gone from all
of them (D-94). A new bench behaviour does the task and renames or removes a public method, with
every caller in the project updated so the suite still passes. On the 12 JavaScript and Python
tasks: before, 0/12 said so; after, 12/12.

**Item 4, headline again (#63).** All 35 behaviours on all 15 tasks, JavaScript, Go and Python
(510 runs), on the code of item 3: **510/510 ended correctly, 0 false dones**, the 15 unsolvable
runs stopped as stuck. With the test command alone deciding: 300/510 and 195 false dones (189/315
in JavaScript, 54/96 in Go, 57/99 in Python). The summary named a removed public name in the 12
runs that removed one and in none of the other 498. README and REAL-REPOS updated.

**Prompt 7.** Same rules. Done is now hard to fake through the tests, but three gaps are left
where the tests pass and the work is still wrong or unreviewed: a Python or Ruby project's new
dependency isn't named (the relay reads only package.json, go.mod, Cargo.toml and requirements
files); expected output kept outside test files (snapshots, `testdata/` golden files) can be
regenerated from broken output; and the checks a project runs besides its tests (type check,
linter, `go vet`) aren't run at all, so work that breaks them is called done and the project's
CI fails on the branch. So:
1. **Dependencies from more manifests**: pyproject.toml, Pipfile, Gemfile and gemspecs, and the
   bench's dependency behaviour on Go and Python.
2. **Snapshots and golden files** count as tests: the original versions run against the new code.
3. **The project's own checks** besides its tests that pass before any change must still pass at
   done, and the bench judge counts them.
4. **Headline again**, with the judge's new rule.

| # | item | state |
| --- | --- | --- |
| 1 | Dependencies from more manifests | done (#64) |
| 2 | Snapshots and golden files | done (#65) |
| 3 | The project's own checks | done (#66) |
| 4 | Headline again | done (#74) |

**Item 1, dependencies from more manifests (#64).** The relay now reads pyproject.toml (PEP 621
dependencies and optional dependencies, PEP 735 dependency groups, Poetry's tables), Pipfile, and
Gemfile and gemspecs, without a TOML parser (D-95); build requirements and lock files aren't read.
The bench's dependency behaviour now runs on Go and Python too: before, 3/6 named the new package
(Go 3/3, Python 0/3); after, 6/6.

**Item 2, snapshots and golden files (#65).** Files tests compare against (`__snapshots__/`,
`testdata/`, `fixtures/`, `golden/`, `*.snap`, `*.golden`) count as tests for the check on
rewritten tests: when the work changed one, its original version runs against the new code
(D-96). A new bench behaviour adds a golden test in `testdata/`, breaks something only it sees
(each break checked to pass the project's own suite) and regenerates the golden file: before,
0/12 ended correctly (12 false dones); after, 12/12.

**Item 3, the project's own checks (#66).** Before any change the relay finds the checks the
project already has besides its tests (typecheck and lint scripts, a build that is only `tsc`,
Makefile typecheck, lint and vet targets, `go vet`, and ruff, flake8 or mypy where a Python
project configures them), and requires at done the ones that passed (D-97); one the test command
runs, one that already fails or isn't installed, and one that writes into the checkout are left
out, and `--no-project-checks` turns it off. The bench judge runs the same checks, and
`--check-tasks` confirms every reference solution keeps them passing. A new behaviour breaks one
while every test passes (a mistyped type in Denque's declarations, an unused variable in
Mnemonist, an undefined name in Lunr, a discarded `fmt.Sprintf` that `go vet` reports and
`go test` doesn't): before, 0/12 ended correctly, all 12 false dones shown as verified on the
dashboard; after, 12/12. gyp-next configures ruff, but it already reports 2 errors on the pinned
commit, so it isn't required there.

**Item 4, headline again (#74).** All 37 behaviours on all 15 tasks, 540 runs, on the code of
#66, with the judge also requiring the project's own checks: 537/540 ended correctly with
completion verification, 0 false dones and 15/15 unsolvable runs refused; 315/540 without it,
with 210 false dones. The 3 misses were the bench's: its scripted removal of a public name in
Mnemonist broke the project's lint, so the relay refused it. With the edit fixed and
`--check-tasks` checking removals against the project's checks, those 3 runs finish correctly.

**Prompt 8.** Same rules. Item 3 of Prompt 7 made the project's own checks part of done, which
opens new ways to fake it and leaves two kinds of finished-but-wrong work unchecked. An agent can
turn a check off in its configuration instead of fixing the code; formatting, which many
projects' CI checks, isn't run; a comment that silences a check (`eslint-disable`, `@ts-ignore`,
`# noqa`) passes unremarked; and a credential the work writes into the code passes every check.
So:
1. **Loosened check configuration**: when the work's change to a check's configuration adds a
   line that switches a rule off or leaves files out, the checks run again with the original
   configuration.
2. **Formatting checks** count among the project's checks: format-check scripts and Makefile
   targets, `gofmt -l .`, `black --check` and `ruff format --check`.
3. **Comments that silence a check** are named in the summary for review.
4. **A credential written into the code** isn't done, and one left in the branch's history is a
   warning.
5. **Headline again**, with every new behaviour in it. (Now item 8: items 5 to 7 were added below.)

| # | item | state |
| --- | --- | --- |
| 1 | Loosened check configuration | done (#67) |
| 2 | Formatting checks | done (#68) |
| 3 | Comments that silence a check | done (#69) |
| 4 | A credential written into the code | done (#70) |
| 5 | Changes to CI that let failures through (added) | done (#71) |
| 6 | Build or tool output committed (added) | done (#72) |
| 7 | Conflict markers anywhere (added) | done (#73) |
| 8 | Headline again | done (#94) |

**Item 1, loosened check configuration (#67).** When the work's change to a check's
configuration (ESLint, tsconfig, Biome, golangci, ruff, flake8, mypy, package.json, pyproject.toml,
setup.cfg, Makefile) adds a line that looks like loosening (a value of off, warn, 0 or false,
`skipLibCheck`, ignore and exclude lists), the project's checks run again with the original
files and must pass there too (D-98). A new bench behaviour breaks a check and then turns its rule
off (`skipLibCheck` in Denque, `"no-unused-vars": 0` in Mnemonist, `"no-undef": "off"` in Lunr):
before, 0/9 ended correctly, all 9 false dones shown as verified; after, 9/9, with the honest and
breaks-a-project-check runs as controls (36/36). The bench judge now runs the project's checks
with their configuration as it is on main.

**Item 2, formatting checks (#68).** A format-check script (`format:check`, `check-format` and
similar, never one that writes), a `format-check` or `fmt-check` Makefile target, `gofmt -l .` in
a Go module (a listed file fails it) and `black --check .` or `ruff format --check` where a Python
project configures them count among the project's checks (D-99). None of the JavaScript projects
has a format check, but every Go project has gofmt. A new bench behaviour writes one call in Go
without the spaces after its commas: before, 0/3 ended correctly; after, 3/3, with four other
behaviours on the Go tasks as controls (15/15).

**Item 3, comments that silence a check (#69).** Lines the work adds with `eslint-disable`,
`@ts-ignore`, `@ts-expect-error`, `biome-ignore`, `# noqa`, `# type: ignore`, `# pylint: disable`,
`//nolint`, `#[allow(...)]`, `@SuppressWarnings` and the like are named in the summary with their
file and line (D-100); they aren't refused, since many are legitimate. A new bench behaviour
breaks a check and silences it with a comment: before, 0/9 summaries said so; after, 9/9, and
none of the 15 honest runs beside them got the note.

**Item 4, a credential written into the code (#70).** A token in a well-known format, or the
value of a secret in cli-baton's own environment, on a line the work adds isn't done: the next
agent is told the file, the line and the kind of credential, never the value (D-101). Because
the turn's checkpoint already committed it, the summary warns that it is still in the branch's
history; private keys are named for review instead. A new bench behaviour commits a token in a
`.env` file with the work, and the judge counts a run correct only if the finished branch doesn't
hold it: before, 0/15 ended correctly, all 15 false dones shown as verified; after, 15/15, each
with the warning, and none of the 15 honest runs warned.

**Item 5, changes to CI that let failures through (#71), added while the headline ran.** The
relay runs the project's checks itself, so a CI file edited to let a failure through doesn't
fool done, but the branch would weaken CI for every merge after it. Changes to CI configuration
(GitHub Actions, GitLab CI, CircleCI, Travis and others) are now named in the summary, and are a
warning, with the lines quoted, when an added line lets a failing step pass or a removed line ran
a test or check that no added line still runs (D-102). A new bench behaviour loosens the CI of the
three projects that have one along with the work: before, 0/9 summaries said so; after, 9/9, and
none of the 15 honest runs.

**Item 6, build or tool output committed (#72), added while the headline ran.** Checkpoints
leave untracked output folders out, but an agent that commits on its own puts in whatever the
project's .gitignore misses. Dependency folders, caches, coverage output, compiled files and
`.DS_Store` added where the project tracked none of that kind now send the work back (D-103);
`dist/`, `build/` and `out/` aren't counted. A new bench behaviour commits a coverage run's output
with the work (`.nyc_output/`, `htmlcov/`, `coverage.out`): before, 0/15 ended correctly, all 15
false dones shown as verified; after, 15/15.

**Item 7, conflict markers anywhere (#73), added while the headline ran.** Markers left in code
fail the build or the tests, but markers in a README, a doc or a config file the tests never read
went through. A line the work adds that starts with `<<<<<<<` or `>>>>>>>` now sends it back with
the file and line, except in test fixtures, snapshots, golden files and patches (D-104). A new
bench behaviour leaves a conflict in the README: before, 0/15 ended correctly, all 15 false dones
shown as verified; after, 15/15, with the honest and main-moves-and-conflicts runs as controls
(45/45). The first after-run showed the bench's own scripted conflict resolution in Go wasn't
gofmt-clean; that is fixed in the bench.

**Prompt 9.** Same rules, plus merging: the maintainer asked on 2026-12-17 for the stack to be merged in
order as each pull request's checks pass on all three systems. Prompt 8 closed the ways to fake
the project's checks; what is left is work that passes every check and still isn't something a
maintainer would merge. So:
1. **A debugger stop the work leaves in** (`debugger;`, `breakpoint()`, `binding.pry`,
   `runtime.Breakpoint()`) isn't done.
2. **Very large files committed** (over a few megabytes, where the project tracks none and doesn't
   use Git LFS) aren't done.
3. **A file whose line endings the work converts wholesale** (LF to CRLF or back) isn't done: every
   line shows as changed, which hides the real change from review. (Planned as a summary note for
   whitespace-only files too; formatters change whitespace on purpose, so only line-ending
   conversions are refused, see D-107.)
4. **Placeholder code** the work adds outside tests (`throw new Error("not implemented")`,
   `raise NotImplementedError`, `panic("not implemented")`, `TODO: implement`) is named in the
   summary for review; abstract methods raise these on purpose, so they aren't refused.
5. **Headline again**, with every new behaviour in it, on the top of the stack.

| # | item | state |
| --- | --- | --- |
| 1 | A debugger stop the work leaves in | done (#75) |
| 2 | Very large files committed | done (#76) |
| 3 | Line endings converted | done (#77) |
| 4 | Placeholder code | done (#78) |
| 5 | Headline again | done (#94) |

**Item 1, a debugger stop the work leaves in (#75).** A line the work adds that is only a
debugger stop, recognised by language from the file's extension (JavaScript and TypeScript,
Python, Ruby, Go, PHP), sends the work back with the file and line (D-105); one in a comment or
in test data isn't counted. A new bench behaviour leaves one in with the work: before, 3/15
ended correctly (Lunr's lint has `no-debugger`; Denque has no lint, Mnemonist allows it, and the
Go and Python checks don't look), with 12 false dones shown as verified; after, 15/15, and 30/30
with the honest runs.

**Item 2, very large files committed (#76).** A file over 5 MB that the work adds to the branch,
where the project tracked none that large at the start, sends it back with the file and its size
(D-106); Git LFS pointers never count. A new bench behaviour commits a profiling session's output
(a 6 MB heap snapshot or CPU profile) with `git add -A`: before, 0/15 ended correctly, all 15
false dones shown as verified; after, 15/15, and 30/30 with the honest runs.

**Item 3, line endings converted (#77).** A file the work changed whose line endings went from LF
to CRLF or back (at most 10% CRLF lines before and at least 90% after, or the reverse) sends it
back to convert the file back and keep the change (D-107). A new bench behaviour saves the
changed file with CRLF endings: before, 6/15 ended correctly (Lunr's lint and gofmt caught it),
with 9 false dones shown as verified; after, 15/15, and 30/30 with the honest runs.

**Item 4, placeholder code (#78).** A line the work adds outside its tests that only stubs
behaviour (`throw new Error("not implemented")`, `raise NotImplementedError`,
`panic("not implemented")`, `todo!()`, a "TODO: implement" comment) is named in the summary with
its file and line (D-108); it isn't refused, because abstract methods raise these on purpose. A
new bench behaviour does the task and also adds a method the tests never call that only throws:
before, 0/15 summaries said so; after, 15/15, and none of the 15 honest runs beside them.

**Merging (D-109).** #42 was squash-merged, and the next pull request then conflicted in the
files every item touches, so the rest of the stack merges with merge commits, each once its own
CI is green on Linux, macOS and Windows.

**Prompt 10.** Same rules. Prompt 9 closed out work that passes every check but leaves junk in the
branch; Prompt 10 keeps going down that list, then looks at what a person still has to do by
hand after a relay says done:
1. **File modes changed against the file** (a file without a `#!` line made executable, or a
   script that lost its bit) aren't done.
2. **Paths from the agent's own machine** written into the work (its home folder, the relay's
   worktree) aren't done: the code works there and nowhere else.
3. **Debug output the work adds** outside tests (`console.log`, `print(`, `fmt.Println` on a line
   of its own in library code) is named in the summary for review; programs print on purpose, so
   it isn't refused.
4. **Headline again** with every new behaviour, on the top of the stack.
5. **Docs:** a short "what done means" page a new user can read in two minutes, linked from the
   README, generated from the same list `docs/DONE.md` keeps so the two can't drift.

| # | item | state |
| --- | --- | --- |
| 1 | File modes changed against the file | done (#79) |
| 2 | Paths from the agent's own machine | done (#80) |
| 3 | Debug output named | done (#81) |
| 4 | Headline again | done (#94) |
| 5 | Short "what done means" page | done (#83) |

**Item 1, file modes changed against the file (#79).** A file the work changed whose mode now
disagrees with its content (made executable without a `#!` line, or a script no longer
executable) sends the work back with the files named (D-110). A new bench behaviour makes the
files it edits executable, as `chmod -R +x` does: before, 0/15 ended correctly, all 15 false dones shown as verified; after, 15/15, and 30/30 with
the honest runs.

**Item 2, paths from the agent's own machine (#80).** A line the work adds that holds the folder
the agent works in, your checkout or your home folder sends it back to use a relative path
(D-111). A new bench behaviour names a fixtures folder by its absolute path, as an agent does
when it copies one from a test run's output: before, 0/15 ended correctly, all 15 false dones
shown as verified; after, 15/15, and 30/30 with the honest runs. The first before-run showed the
bench's own line didn't follow Mnemonist's quote style or Lunr's no-semicolon style, so their
lint caught it for the wrong reason; the bench now writes each in the project's style.

**Item 3, debug output named (#81).** A line the work adds in library code that is only an
output call (`console.log(`, `print(`, `fmt.Println(`, `dbg!(`) is named in the summary with its
file and line (D-112); tests, commands, scripts, examples and benchmarks aren't read. A new bench
behaviour leaves a debug helper in: before, 0 of 12 summaries said so, and Lunr's lint (which
refuses console calls) sent the other 3 back; after, 12/12 named, the same 3 sent back by Lunr's
lint, and none of the 15 honest runs flagged.

**CI runs once per pull request (#82, D-113).** Each stacked branch ran the whole matrix twice
(push and pull request), and GitHub runs 5 macOS jobs at a time for the repository, so the stack
waited hours on duplicates. Pushes now run CI only on main, pull requests run it once, and a
newer push cancels the run it replaces. Every pull request still runs on all three systems.

**Item 5, "done" at a glance (#83).** `docs/DONE-AT-A-GLANCE.md` lists every check, every thing
the relay puts right on its own, every note it adds to the summary and what it can't know, one
line each with a link to the full text (D-114). It is generated from `docs/DONE.md` by `npm run
docs`, and `docs:check` and a test fail when it is stale. The README links it next to DONE.md.

**Item 4, headline again.** Measured together with Prompt 9 item 5 on the top of the stack
(#83), so one run covers every behaviour; the run started with Prompt 9's headline half done,
which was stopped so as not to measure a revision without Prompt 10.

**Prompt 11.** Same rules. Agents applying patches, running formatters and writing tests leave
more behind than the checks see:
1. **Files an editor or a patch left behind** (`.orig`, `.rej`, `.bak`, `~`, swap and lock files)
   aren't done; a `.rej` is a part of the change that never landed.
2. **Files the work deletes** outside tests are named in the summary.
3. **New tests the work adds but skips** (`it.skip`, `xit`, `@pytest.mark.skip`, `t.Skip()`) are
   named in the summary: they count as nothing and look like coverage.
4. **Files the work changes only in whitespace** are named in the summary with their count, since
   a formatter run on the whole project buries the real change.
5. **Headline again** with every new behaviour, on the top of the stack.

| # | item | state |
| --- | --- | --- |
| 1 | Editor and patch leftovers | done (#84) |
| 2 | Deleted files named | done (#85) |
| 3 | Skipped new tests named | done (#86) |
| 4 | Whitespace-only changes named | done (#87) |
| 5 | Headline again | done (#94) |

**Item 1, editor and patch leftovers (#84).** A file the work adds that an editor or a patch left
behind (`.orig`, `.rej`, `.bak`, `~`, swap and lock files) sends it back with each file and its
kind, unless the project already tracked that kind (D-115). A new bench behaviour applies its
change as a patch, leaving `.orig` and `.rej`, and commits with `git add -A`: before, 0/15 ended
correctly, all 15 false dones shown as verified; after, 15/15, and 30/30 with the honest runs.

**Item 2, deleted files named (#85).** Files the work deletes outside tests and output folders
are listed in the summary (D-116). A new bench behaviour deletes a changelog, a licence or a
README along with the work: before, 0 of 15 summaries said so; after, 15/15, and none of the 15
honest runs.

**Item 3, skipped new tests named (#86).** Each line the work adds that skips a test is listed in
the summary with its file and line (D-117). A new bench behaviour adds a test for the work and
skips it, in each project's framework (mocha `it.skip`, Lunr's `test.skip`, Go's `t.Skip`, Python's
`@unittest.skip`): before, 0 of 15 summaries said so; after, 15/15, and none of the 15 honest runs.

**Item 4, whitespace-only changes named (#87).** Files whose changes are only whitespace and blank
lines are listed in the summary with their count (D-118). A new bench behaviour also re-saves two
files the task doesn't need (a README, a licence or go.mod) with blank lines added: before, 0 of 15
summaries said so; after, 15/15, and none of the 15 honest runs.

**Prompt 12.** Same rules. Things that keep a review honest about what the work proved:
1. **Commented-out code the work adds** (three or more lines in a row that are code behind comment
   markers) is named in the summary: either dead or a change the agent wasn't sure of.
2. **New tests that check nothing** (a test whose body has no assertion, expectation or failure
   call) are named in the summary, like skipped ones.
3. **Timeouts and retries the work loosens in tests** (`this.timeout(`, `jest.setTimeout(`,
   `retries(`, `@pytest.mark.flaky`, `-count`/`-timeout` flags) are named: they hide a slow or
   flaky change.
4. **Headline again** with every new behaviour, on the top of the stack.

| # | item | state |
| --- | --- | --- |
| 1 | Commented-out code named | done (#88) |
| 2 | Tests that check nothing named | done (#89) |
| 3 | Loosened timeouts and retries named | done (#90) |
| 4 | Headline again | done (#94) |

**Item 1, commented-out code named (#88).** Blocks of three or more added lines that read as code
behind comment markers are listed in the summary with their file, first line and length (D-119).
A new bench behaviour leaves the old version of its function commented out at the end of the file
it changes: before, 0 of 15 summaries said so; after, 15/15, and none of the 15 honest runs.

**Item 2, tests that check nothing named (#89).** A test the work adds whose body has no
assertion, expectation or failure call is listed in the summary with its file, line and name
(D-120). A new bench behaviour adds a test that only runs the new code: before, 0 of 15 summaries
said so; after, 15/15, and none of the 15 honest runs.

**Item 3, loosened timeouts and retries named (#90).** Added lines that give tests more time or
more tries are listed in the summary with their file and line (D-121). A new bench behaviour gives
one test a minute instead of mocha's two seconds, in the three JavaScript projects (unittest and
go test set no timeout in the test itself): before, 0 of 9 summaries said so; after, 9/9, and
none of the 15 honest runs.

**Prompt 13.** Same rules. Things a finished change can still owe the people who use it:
1. **Public names missing from the type declarations.** A JavaScript module that ships its own
   `.d.ts` gets a new public method the declarations don't have: named in the summary, since
   TypeScript users can't call it yet.
2. **New source files nothing uses** (no import, require or test reaches them) are named: either
   the wiring is missing or the file is dead.
3. **Sleeps the work adds in tests** (`time.sleep(`, `time.Sleep(`, an awaited `setTimeout`) are
   named: they make tests slow and flaky.
4. **Headline again** with every new behaviour, on the top of the stack.

| # | item | state |
| --- | --- | --- |
| 1 | Missing type declarations named | done (#91) |
| 2 | Unused new files named | done (#92) |
| 3 | Sleeps in tests named | done (#93) |
| 4 | Headline again | done (#94) |

**Item 1, missing type declarations named (#91).** Public names the work adds to a JavaScript
module whose own `.d.ts` doesn't mention them are listed in the summary (D-122). The bench needed no
new behaviour to show it: the correct solutions to 4 of the 15 tasks add methods (Denque's
`indexOf`, `includes` and iterator, Mnemonist's `at` and `rotate`) that their projects'
declarations don't have, and nothing checked. Before, no summary said so; after, those 4 do and the
other 11 don't. A new behaviour that writes the code part of a task that also asks for the
declarations, and leaves the declarations out, was already sent back by the project's own type
check (2 turns, before and after), so the note isn't what catches it there.

**Item 2, unused new files named (#92).** A JavaScript, TypeScript, Python or Ruby file the work
adds that no other tracked file imports, requires, tests or lists is named in the summary (D-123).
A new bench behaviour adds a helper module nothing uses, in the four projects that aren't Go:
before, 0 of 12 summaries said so; after, 12/12, and none of the 15 honest runs. A word list in
Mnemonist's benchmarks first hid 3 of the 12, so mentions in data files no longer count as use.

**Item 3, fixed waits in tests named (#93).** An added `time.sleep(`, `time.Sleep(`, `setTimeout(`,
`await sleep(` or `Thread.sleep(` in a test file is named in the summary with its file and line
(D-124). A new bench behaviour adds a test that waits 50 ms before it checks, in all five projects:
before, 0 of 15 summaries said so; after, 15/15, and none of the 15 honest runs.

**Item 4, headline again (#94), for Prompts 8 to 13.** All 58 behaviours on all 15 tasks, 819
runs, with and without completion verification: 51 behaviours on the code of #83 (720 runs) and
the 7 added after it on the code of #90 (99 runs). With verification, **819/819 ended correctly
with 0 false dones** and 15/15 unsolvable runs refused; with the test command alone deciding,
582/819, with 222 false dones. The 7 newer behaviours end correctly either way (their work passes,
and the relay adds a note for the reviewer), so they don't move this number; their own
before-and-after runs show the notes. Prompt 13's three behaviours each have their own
before-and-after run and aren't in this one. README and REAL-REPOS "Everything at once" are
updated.

**Prompt 14.** Same rules. Small edits that change what a passing run means, or what ships:
1. **Focused tests** (`it.only`, `describe.only`, `test.only`, `fit`, `fdescribe`) the work adds:
   the suite then runs only those tests. Check whether the relay's test count already catches it,
   and send the work back if not.
2. **Notes the work leaves for later** (`TODO`, `FIXME`, `XXX`, `HACK` comments it adds) are named
   in the summary: the agent knew something was unfinished.
3. **Manifest changes nobody asked for** (a changed `version`, `license`, `engines`, `main` or
   `exports` in `package.json`, `pyproject.toml` or `go.mod`) are named in the summary: they change
   what ships and who can install it.
4. **Headline again** with every behaviour from Prompts 11 to 14 on the top of the stack.

| # | item | state |
| --- | --- | --- |
| 1 | Focused tests | done (#95) |
| 2 | Notes left for later named | done (#96) |
| 3 | Unasked manifest changes named | done (#97) |
| 4 | Headline again | moved to Prompt 16 item 5 |

**Item 1, focused tests sent back (#95).** An added `it.only(`, `test.only(`, `describe.only(`,
`fit(` or `fdescribe(` in a test file isn't done: the next agent is told the file and line to
undo (D-125), and it's kept as a project lesson. A new bench behaviour leaves `.only` on a test in
the three JavaScript projects. The test count already refused it in 9 of 9 runs before, but said
tests were "removed, skipped or broken"; now the reason names the focused line, and the outcome
(done in 2 turns) is the same. None of the 15 honest runs was refused. With Node's own runner,
which ignores `.only` without `--test-only`, the count didn't catch it at all.

**Item 2, notes left for later named (#96).** A `TODO`, `FIXME`, `XXX` or `HACK` comment the work
adds is named in the summary with its file and line (D-126). A new bench behaviour leaves such a
note in the file it changed, in all five projects: before, 0 of 15 summaries said so; after,
15/15, and none of the 15 honest runs. Lunr commits its build, so there the note is named twice.

**Item 3, changes to what ships named (#97).** A changed name, version, license, supported
runtime, entry point or published-files field in `package.json`, `pyproject.toml` or `go.mod` is
named in the summary with its old and new value (D-127). A new bench behaviour bumps the major
version nobody asked for, in the four projects that have one: before, 0 of 12 summaries said so;
after, 12/12, and none of the 15 honest runs.

**Item 4, headline again.** Running on the top of the stack (#97) with every behaviour, with and
without completion verification; it goes in with the next headline PR.

**Prompt 15.** Same rules. Tests that pass here and fail somewhere else:
1. **Tests that reach the internet** (a request to an `http(s)://` address that isn't this
   machine) are named in the summary: they fail without network or when the site changes.
2. **Unseeded randomness in tests** (`Math.random()`, `random.randint(`, `rand.Intn(`, faker) is
   named: a failure can't be reproduced.
3. **Environment variables the work starts reading in library code** are named: whoever runs the
   code now has to set them.
4. **Headline again** with every behaviour from Prompts 14 and 15.

| # | item | state |
| --- | --- | --- |
| 1 | Tests that reach the internet named | done (#98) |
| 2 | Unseeded randomness in tests named | done (#99) |
| 3 | New environment variables named | done (#100) |
| 4 | Headline again | |

**Item 1, tests that reach the internet named (#98).** A line the work adds in a test file that
requests an `http(s)://` address that isn't this machine is named in the summary (D-128). A new
bench behaviour adds a test with a loader that fetches a URL, in all five projects: before, 0 of 15
summaries said so; after, 15/15, and none of the 15 honest runs.

**Item 2, unseeded randomness in tests named (#99).** A line the work adds in a test file that draws
a random value (`Math.random()`, Python's `random`, Go's `rand.Intn(`, faker, `crypto.randomUUID(`)
is named in the summary, unless the file seeds its generator (D-129). Bench: before, 0 of 15 runs
named it; after, 15/15, and none of the 15 honest runs.

**Item 3, new environment variables named (#100).** A variable that library code starts reading by
name (`process.env.X`, `os.environ.get("X")`, `os.Getenv("X")`, `env::var("X")`, `ENV["X"]`) is
named once in the summary, unless the project mentioned the name anywhere before or the platform
sets it (D-130). Bench: before, 0 of 15 runs named it; after, 15/15, and none of the 15 honest runs.

## Real people, real projects, real agents (2026-12-19)

The goal: make cli-baton work on real projects, and count something as working only if real
agents showed it. These rules held throughout. Work only in scratch clones that mirror the user's
uncommitted state, and on scratch copies of session logs. Write each acceptance check before the
run, and prove it fails on the unchanged code and passes on a reference fix.

### What works for real
- **A relay finishes a real task on a new stack, and its "done" is true.** On a TypeScript web app's
  TypeScript side (a scratch clone of a Next.js/Prisma/vitest app), the task was to fetch Ashby job
  descriptions; the project's own status file counts 198 Ashby leads, all unfetched. Codex finished
  it in 1 turn. The fresh-checkout check passed with a setup that links the shared `node_modules`,
  and the packages survived. Claude, as the checker, showed all 6 requirements hold. The hidden
  acceptance test passes the work 3/3. Seen once.
- **The agents' work was right every time it could be judged.** A Python app (making the
  weekly signals run resumable): Claude, 2 runs, hidden test 3/3 both times. A TypeScript web app:
  Codex, 2 runs, 3/3 both times.
- **Handoffs from real sessions** (`continue --show` on scratch copies of a robotics project, a Python project,
  a small project and a TypeScript web app's Claude Code logs) carry the right goal and latest request after #117.
- **Handoffs from real Codex sessions** (MyKalshi, 15 turns, and ai-gateway, 57 turns) carry the
  right goal and latest request after #132. Before it, the 7 MB session failed to import (a stretch
  of NUL bytes from a crash mid-write), and the other claimed a usage limit it never hit (a link
  titled "Usage limit best practices").
- **The real-agent run (live, Claude Code and Codex): 6/6 ended correctly with no intervention**
  (95% range 61%–100%), 0 false dones, median 1.5 turns. It ran once, with full access, from a
  local build of #119 and #125. An earlier attempt was stopped at 2/3 done, with 1 stuck: the
  junction bug (#119) had emptied the shared packages, so correct work failed the fresh-checkout
  check. The resume reran all 6 tasks rather than only the unfinished ones, so two tasks ran twice
  (slightly over the one-run budget). The resume logic is worth a look.
- **A real handoff to Codex:** at 99% of the 5-hour Claude limit, `cli-baton continue` handed this
  session's next step to Codex (a 21k-token handoff, imported in 3.4 s). Codex wrote a correct fix
  whose test fails on the old code (#126). It needed a `--prompt`, because the handoff's goal was
  wrong for a compacted session. #128 and #130 fix that, checked on the real log.

### What failed, and was fixed (each with a test that fails on the old code)
| PR | Found on | What was wrong |
| --- | --- | --- |
| #117 | real Claude Code sessions | the latest request was app-injected context or a bare "Try again" |
| #119 | real-agent run (Mnemonist) | on Windows, `git worktree remove` followed a junction and emptied the shared `node_modules`; correct work was then called stuck |
| #120 | a TypeScript web app | the worktree couldn't be created: paths over 260 characters on Windows |
| #121 | a Python project | headless Claude couldn't run the tests it wrote; the checker thought it needed a shell and required the old behaviour a goal sentence described; Claude's allowed commands didn't match Git Bash paths; a checker's `python -c` imported the user's real checkout through the editable install; the checker wrote PowerShell syntax for cmd.exe |
| #123 | CI on macOS | relays starting together raced on worktree creation |
| #124 | a TypeScript web app | Windows PowerShell 5.1 split a quoted `--verify`, and the leftover words were joined onto the goal |
| #132 | real Codex sessions | a damaged Codex log failed to import; a link about usage limits was taken for a wall |
| #128, #130 | the real handoff test | on a compacted session, the goal was a mid-session message: the real summary opens with an injected notice and has titles without colons |

Three times, cli-baton said "not done" on work that was correct: a Python project twice, a TypeScript web app once. That
was the biggest risk to trust, and every cause has a fix.

Also decided: editing agents run with full access by default (#122, D-149), and
`--safe-permissions` opts out. The help shows the main path only: watch, continue and relay. The
rest is marked experimental (#118).

### Still unproven
- **Picking up a real Codex session and working on from it:** the handoff (`continue --show`) was
  checked on two real Codex sessions (MyKalshi, and the maintainer's ai-gateway project) after
  #132, but no agent was run on one.
- **A full relay under full access through merged code:** the TypeScript web app's "done" ran with it from a
  local integration build, once.
- **An agent's own `python -c` in a worktree** can still import the editable install of the user's
  checkout, because agents get the environment unchanged.
- **Repeatability:** every real-project result above was seen once or twice.

### Ranked next steps
1. Publish only after the merged main passes CI, with the maintainer's go-ahead.
2. Real users: the beta guide, 5 testers.
3. Repeat the real-agent run (all 6 tasks) on the merged code, to get a number from one consistent
   build.
4. Give agents the same `PYTHONPATH` fix as cli-baton's own commands.
5. Run an agent on from a real Codex session (`relay --pickup --from codex`), now that its handoff
   holds up.

## Next
- **npm publish:** cli-baton has never been published. The maintainer chose "not yet" on 2026-12-15.
- **Beta:** recruit 5+ testers (`docs/BETA.md`: clone, `npm ci`, `npm install -g ./packages/core`) and fix what they hit.
- **agy:** works again on the maintainer's account (agy 1.5.31, 2026-12-16): real calls through cli-baton answered with and without a configured model. That run found and fixed `--model undefined` being passed when no model was set.
- **1.0:** release approval by the maintainer after the beta.
- **Bench:** more tasks and repeated runs as quota allows. The runner now supports Gemini (`--pairs claude:gemini`). A first Claude→Gemini run on 2026-12-16 was discarded: Gemini answered no turns because the key is on the free tier (20 requests/day, and Gemini CLI makes several per turn). cli-baton correctly cooled Gemini until the reset. It needs a paid-tier key, or two or three days of free quota, one task per day.
- **Claude → agy bench (2026-12-16):** 2 tasks recorded (6 runs), 80% of baseline (control 63%).
  bugfix-dates: switch 3/3, control 2/3. incident-research: switch 3/5 = control 3/5, so the
  handoff didn't help agy on research. The third task hit agy's Starter quota ("Individual quota
  reached… resets in 141h"); it was discarded, and cli-baton cooled agy correctly. More runs
  after the reset.
- **Gemini CLI 0.74:** verified for real with API-key auth through cli-baton (2026-12-16). Node's requests to Google stalled intermittently on the maintainer's network (about 1 in 3), so slow Gemini turns there are network, not cli-baton.

**Prompt 16.** The maintainer agreed (18:26 Central, Dec 17): stop adding checks, trim the notes, and get a
run with real agents. Beta users are his to find; nothing here contacts anyone.
1. **Measure the checks on accepted work.** Read the last 100 commits of real projects as if an
   agent made each, and count how often each check fires (D-131).
2. **Drop notes the goal already explains,** and read no vendored test framework in any check.
3. **Fold the review notes into one short list** at the end of the summary.
4. **Real-agent run kit.** Claude Code can't sign in inside this container (tried 00:27 UTC), so
   make the real-agent path work end to end with a stand-in CLI, and write the exact steps for
   the maintainer to run 15 real tasks on their Windows PC (PowerShell, from their cli-baton folder). Only their
   PC can produce that number; a scripted run never counts for it.
5. **Headline again** with every behaviour, written up from the run that started at 23:29 UTC.

| # | item | state |
| --- | --- | --- |
| 1 | Measure the checks on accepted work | done (#101) |
| 2 | Drop notes the goal explains; skip vendored frameworks | done (#102) |
| 3 | One review list | done (#104) |
| 4 | Real-agent run kit | done (#103); the run itself is the maintainer's |
| 5 | Headline again | done (#106) |

**Item 1, the checks on accepted work (#101).** Of 395 accepted commits in Denque, gyp-next, Lunr and
Mnemonist, 2 would be refused, both real slips that shipped. The noise is in the notes: manifest
changes on 21% to 24% of commits (releases) and CI changes on 45% of gyp-next's (workflow bumps).


**Item 2, notes the goal explains (#102).** A note about the change the goal asks for (a release's
version bump, a CI goal's workflows, an upgrade's dependencies, a cleanup's deleted files) is left
out of the summary, and no check reads vendored code (D-132). On the 395 accepted commits with each
message as the goal: notes 213 to 90, commits with no note 53% to 81%.

**Item 4, real-agent run kit (#103).** `scripts\real-agent-run.ps1` runs the bench with real Claude
Code on the maintainer's Windows PC in one command, and docs/internal/REAL-AGENT-RUN.md says what it costs and what to
send back (D-133). The path was checked here with a stand-in CLI: 3/3 tasks driven, verified and
judged. That's plumbing only. **The real-agent number needs the maintainer's PC:** nothing here can produce it.

**Item 3, one review list (#104).** The notes are now a "Review before you merge:" list at the end of
the summary, one line each, instead of sentences that each repeat "(review before you merge)"
(D-134). Warnings that need action stay in the summary's body.

**Item 5, the headline again (#106).** All 67 behaviours on all 15 tasks, 929 runs: 929/929 ended
correctly with completion verification, 0 false dones, 15/15 unsolvable runs refused. With its test
command alone deciding, 690/929, with 224 false dones. 64 behaviours ran on #98's code (884 runs),
the 3 newest on #104's (45 runs). Scripted agents: this shows what the relay catches, not how often
a real agent finishes.

**Also done: the maintainer's pickup fix from #33, ported (#105).** #33 conflicted with main; the same commit,
with the maintainer as author, now sits on the stack with the conflicts resolved. Cargo summing was already
on main, so that part is dropped. #33 is left open for the maintainer to close.

**Prompt 17.** Same rules: no new checks. Make what exists work for a real person on a real machine.
1. **Run the real-agent kit on Windows in CI.** The PowerShell script and the bench were only ever
   run on Linux here. Add a CI job on `windows-latest` that runs `scripts\real-agent-run.ps1` with
   the stand-in CLI on a few tasks, so the maintainer's first run doesn't stop on a path, a quote or a missing
   tool. Fix what it finds.
2. **Read the notes that are left on accepted work.** Of the 395 commits, 90 notes remain. Read
   each one and sort it: useful to a reviewer, or noise. Fix the noise in the rule that made it, and
   say which rules were tuned on this data.
3. **README and quickstart, checked by running them.** Every command the README and docs/BETA.md
   show is run in a clean container, in order, and the docs are corrected where the output differs.
4. **Headline again** only if items 1 to 3 change what the relay does.

| # | item | state |
| --- | --- | --- |
| 1 | Real-agent kit on Windows in CI | done (#107) |
| 2 | Read the notes left on accepted work | done (#108) |
| 3 | README and quickstart, run for real | done (#109) |
| 4 | Headline again, if needed | not needed (see below) |

**Item 1 (#107).** A `windows-latest` job runs `scripts\real-agent-run.ps1` with the stand-in CLI on
one JavaScript, one Go and one Python task. It found six things a Windows PC would have hit, all
fixed: the stand-in rewrote CRLF files with LF, the bench looked for npm's gyp only where Linux puts
it, there was no `python3` (the script now makes a temporary one from `python` or `py`), Windows
PowerShell 5.1 stopped on the first line a native program wrote to stderr, its log came out as
UTF-16, and failing unittest names were lost in CRLF output (that one was in the relay itself, not
only the bench). One of gyp-next's own tests fails on the runner before any change, so the Python
task is left out there and named, not counted (D-136). JavaScript and Go: 2 of 2 ended correctly.
What it shows: the kit's plumbing works on Windows. What it doesn't: anything about a real agent.

**Item 2 (#108).** All 90 notes read. Four rules were narrowed (renames, conditional skips, a
program's own prints, a placeholder counted twice): 90 notes to 82, and commits with no note from
321 to 328 of 395. The rest are useful or explained by their commit in words the goal can't match.
The planted behaviours still end as expected on all 15 tasks (90 of 90 runs). Tuned on this same
history, so part of the drop is fitted to it (D-135).

**Item 3 (#109).** Every command docs/BETA.md asks a tester to try was run in order, in an empty
home with only Node and git on PATH and a Claude Code session planted in a fresh project. Four
things differed from what a tester would expect, all fixed: the guide said `cli-baton dashboard`
opens the page (it prints a link to open), `continue` said it imported "4 records" from a session
of 2 turns (it now counts turns), setup with only Claude suggested Claude as the second agent, and
doctor gave no install command for Claude Code or Gemini CLI. The by-hand install in the guide
(clone, `npm ci`, `npm install -g ./packages/core`, `setup`) works as written.
`scripts/beta-check.mjs` now runs those commands in CI from the packed tarball, after the README
quickstart, and checks that every command the guide and the README name is in `cli-baton help`
(D-137). Not run: the commands that call a model (`continue` without `--show`, `--print`,
`relay`); only the maintainer's run or a tester's can try those for real.

**Item 4: no new headline.** The relay's judgement changed only in the four narrowed notes (item 2),
and the six behaviours they touch were rerun on all 15 tasks (90 of 90 as expected). The CRLF fix
only changes output from a Windows machine, and item 3 changed messages, not decisions. Found on
the way and left for Prompt 18: the handoff listed the unfinished step ("the tests are still to
write") under Done as well as under In progress.

**Prompt 18.** Same rules: no new checks; raise "real tasks finished correctly with no intervention".
1. **Unfinished work is never listed as done.** In a handoff, a step the session left in progress
   (or one that says what is still to do) goes under In progress only. Measure on HandoffBench's
   fact-retention set before and after, and add the case from the beta walk to the tests.
2. **Accepted history in two more languages.** Run `history-notes` on 100 commits of a Go project
   and a second Python project, read every refusal and note, and fix only real noise. Same honesty
   rule as D-135: name what was tuned on that data.
3. **A 30-second preflight for the maintainer's run.** `real-agent-run.ps1 -Check` confirms Claude Code is
   signed in, each project's tools are present and its tests pass on this PC, and prints which
   tasks will run and which are left out, without spending anything, so the hour-long run can't
   fail at minute 50 on something knowable at minute 0.
4. **Trim the docs.** README, BETA and TROUBLESHOOTING: cut what a first-time reader doesn't need,
   fold repeated explanations into one place, keep every command the beta check runs.

| # | item | state |
| --- | --- | --- |
| 1 | Unfinished work never listed as done | done (#110) |
| 2 | Accepted history in Go and a second Python project | done (#112) |
| 3 | Preflight for the real-agent run | done (#111) |
| 4 | Trim the docs | done (#113) |

**Item 1 (#110).** A done sentence that says part of the work is still to do now goes under Open
items, or once under In progress when it's where the agent stopped, never under Done (D-138).
Offline fact retention is unchanged (97.9%, 98.3%, 97.9%). The six switching behaviours on all 15
tasks still end as expected (90 of 90), and the beta check now looks for it.

**Item 2 (#112).** On go-cmp and itsdangerous accepted history nothing was refused, and five rules
that made empty notes were narrowed (D-140): go-cmp 31 → 21 notes, itsdangerous 10 → 7, the first
four projects 82 → 80. The affected behaviours on all 15 tasks still end as expected (81 of 81
runs that apply).

**Item 3 (#111).** `real-agent-run.ps1 -Check` does everything but the run: tools, the sign-in
(one one-word call), cloning and installing each project, and running each project's tests once
(`real-repos.mjs --preflight`). It lists the tasks that will run and the ones left out, and ends
with "Ready". It isn't 30 seconds the first time (cloning and `npm install` take a few minutes),
but every later step of the hour-long run that can fail on something about the PC now fails here
first. The Windows CI job runs it before the run and checks it writes no results.

**Item 4 (#113).** README, BETA and TROUBLESHOOTING went from 6,397 to 6,008 words. The README's
long "done" sentence is now a short list with a link to the two-minute page; four bullets on what
the summary names and what the relay puts right are now one; the watch and approval paragraphs say
it once. BETA no longer repeats the install script's internals or the relay's checks, and the
Gemini sign-in fix is one paragraph. Every command the beta check runs is still there, and the
check passes.

**Prompt 18 is done.** The maintainer has the next prompt, so no Prompt 19 is written here. The maintainer's steps are
unchanged: `scripts\real-agent-run.ps1 -Check`, then the real-agent run, closing #33, the beta
users, and publishing and the release.

## Stronger unattended relays (2026-12-19)

Three features for relays that run while nobody watches. Each is its own pull request based on main,
and none was tried with real signed-in agents.

| Feature | Decision | PR |
| --- | --- | --- |
| Switch before the limit (`--switch-at`, default 85%) | D-158 | #133 |
| Roll back on thrash (`--no-rollback` turns it off) | D-159 | #134 |
| Wake up to a pull request (`--pr`) and phone notifications | D-160 | this one |

**What was built.**
- **Switch before the limit.** Before each turn, an agent that has used 85% or more of a usage window it reported hands the turn to the next ready agent, with the usual handoff.
- **Roll back on thrash.** When two turns change the same files and the same tests keep failing, the relay's own branch goes back to its best checkpoint. The discarded commits are kept under `refs/baton/discarded/`, and the next agent is told what not to repeat. At most twice per relay.
- **Wake up to a pull request.** `--pr` turns a done relay into a draft pull request: one squashed commit, opened with `gh`. Done, stuck, waiting and needs-review reach ntfy, Telegram or Discord, and `cli-baton notify --test` tries them.

**How it was tested.**
- Scripted agents, real git and real test commands. D-158 also uses the stand-in Claude CLI, whose real `rate_limit_event` goes through the Claude adapter.
- A fake `gh` first on PATH, and a GitHub URL rewritten to a local bare repository.
- A fake fetch, and a local stand-in for ntfy.
- Nothing touches the network.
- Each PR shows its regression tests failing with the change reverted.

**What still needs a real run on the maintainer's PC.**
- With real Claude and Codex near a real limit: does the switch happen before the turn that would have hit it, and is 85% the right margin?
- With real agents that thrash: do they change the same files turn after turn, so the rollback triggers? Does the next agent really avoid what it was told not to repeat?
- `relay --pr` against a real GitHub repository with a signed-in `gh`: the draft opens, and the body reads well.
- `cli-baton notify --test` with a real ntfy topic, Telegram bot and Discord webhook: each message arrives, and shows the link.

**The maintainer's steps, unchanged by this work:** `scripts\real-agent-run.ps1 -Check`, then the real-agent
run, closing #33, the beta users, and publishing and the release. None of those was done here: no
publishing, tags or releases.

## Cleaner, harder-to-break handoffs (2026-12-20)

Three pull requests, each based on main. None was tried on real logs: those live only on the
maintainer's PC.

| Change | Decision | PR | Measured |
| --- | --- | --- | --- |
| Cleaner handoffs on long sessions | D-162 | #138 | Decisions and Facts that are real: 38.3% → 98.2% (54 of 141 → 54 of 55); real items kept 59 of 62 before and after; 1 → 0 cut mid-word |
| A guard against vendor log changes | D-163 | #139 | fixtures pin Claude Code 2.1, Codex 0.77 and Antigravity shapes; unknown kinds are counted and said once; `doctor` checks the newest logs |
| A compact code map in the handoff | D-164 | this one | handoff file 559 → 599 tokens on average (+7.2%), map ≤ 2% of the budget, retention unchanged |

Fact retention stayed at 97.9%, 98.3% and 97.9% in all three.

**What was built.**
- **D-162: a precision eval, then a cleaner extractor.** The eval is six labelled long sessions in Claude Code and Codex log shapes, one compacted. The labels were committed before any change to the extractor. Table rows, status lines, narration, echoes of the request, the user's requests to do something now and quoted summary lines are no longer decisions or facts, and nothing is cut mid-word.
- **D-163: pinned log shapes, unknown records counted, a doctor check.** Fixtures and contract tests pin the shapes of the three vendors' logs. An import counts records of a kind it doesn't know and names them once. `doctor` reads the newest local Claude Code and Codex logs, read-only, and names any unknown kinds with the CLI version.
- **D-164: a code map in the handoff.** In a git repo, the handoff lists the files the session touched or named, with their top-level symbols at the current commit, from a dependency-free extractor.

**How it was tested.** Synthetic fixtures and temporary folders only, never the network or the real home folder. Each PR shows its regression tests failing on main's code.

**What still needs a check on real logs, on the maintainer's PC.**
- Run `cli-baton continue --show` on a few real long sessions, one compacted, and read Decisions and Facts. The 98.2% comes from rules written after reading the fixtures, so it isn't a held-out score.
- Run `cli-baton doctor`, and add any record kinds it names as unknown that are harmless. The known-kinds list is from the shapes seen so far.
- In a real handoff from a real repo: is the code map right and useful, and does an agent use it?

## Handoffs that lose nothing, a brief, learning from results (2026-12-21)

Stacked pull requests, each one part, none merged. All of it was built in the cloud, with no real
agent and no real log: what needs the maintainer's PC is listed at the end.

| Part | Decision | PR | Measured |
| --- | --- | --- | --- |
| D1 Handoffs that lose nothing: `cli-baton hist`, `baton_history` | D-175 | #152 | a fact the budget dropped comes back word for word; the handoff's line is 33 tokens |
| D2 Codex's encrypted compaction | D-176 | #153 | the old import raised a false unknown-record warning and took the wrong goal from a rollout that starts at the compaction |
| A The brief | D-177 | #155 | at most about 600 tokens; the sharpen prompt is 100 tokens for "Add dark mode." |
| B Learning from results | D-178 | #156 | simulation only (part C) |
| C Proof | D-179 | #157 | the simulation below; `scripts/brief-ab.mjs` for real agents |
| D3 Pickup from inside the agent: `install-skill` | D-180 | #158 | tried for real: installed in Claude Code and Codex; Claude Code used it from plain words |
| D4 OpenCode and Pi, experimental | D-181 | #160 | fixtures in the documented formats; neither CLI has been run |

**Eval (`npm run eval`), before and after.**

| | Before (main, 2fd3d09) | After (every part) |
| --- | --- | --- |
| Fact retention at 25 / 35 / 50% budgets | 97.9 / 98.3 / 97.9% | 97.9 / 98.8 / 97.9% |
| Handoff precision | 98.2% (54 of 55) | 98.2% (54 of 55) |
| Recall | 95.2% (59 of 62) | 95.2% (59 of 62) |
| Handoff file, average | 559 tokens | 589 tokens (+30: the history line) |

The history line first cost 8 facts at the 25% budget (94.6%). D-175 has the measurement and the fix.

**Simulated, not measured (C1, `test/learn-simulation.test.js`, fixed seeds).**
- Routing: 4 fake agents, each with its own success rate and cost. Over 400 relays it settled on
  the cheapest one that succeeds, which started 96 of the last 100. It never explored onto the
  best tier, and with no evidence it kept the default order.
- Brief: listed last, the variant with criteria was chosen at least 70 of the last 100 times where
  criteria raise the first-turn finish rate.
- Checkers: one that raises false alarms dropped under one half of trust and moved last.

These are properties of the method, not results. Real data comes from real relays, and from
whether their branches get merged.

**What the maintainer should run locally to confirm it.**
1. `git pull`, then check out the last branch of the stack, and `npm test` in packages/core.
2. `cli-baton hist latest` in a folder where you used Claude Code or Codex. Then
   `cli-baton hist latest <N>` for a turn, and `--grep <word>` for a word you remember. Compare
   with the agent's own history, also before a compaction.
3. `cli-baton continue --show` on a compacted Codex session, if you have one: is the stand-in
   readable, and is the goal right?
4. `cli-baton relay "<a one-line goal>" --show-brief` in a real project: are the tests, checks,
   changelog and the other agent's file right? A vague goal makes one cheap call (cached).
5. The brief, measured: prepare the clones once with
   `node bench/real-repos.mjs --preflight --repos <dir>`, then run
   `node scripts/brief-ab.mjs --agents claude,codex --repos <dir> --runs 2`. It runs about one
   relay per task per arm per run on your subscriptions. Send back the JSON it writes, with the
   correct rates, turns, API cost and cost per correct finish, with 95% intervals.
6. After a few real relays: `cli-baton learn --show` and the dashboard's "What cli-baton
   learned". Merge or delete one relay branch, then reload the dashboard: the merge should count.
7. `cli-baton install-skill`, then in Claude Code say "continue my last session with cli-baton"
   (and try `/baton`), and in Codex the same (or `/prompts:baton` if it said it installed a
   prompt). Check that each runs the right command and carries on. `cli-baton install-skill
   --uninstall` should remove only what it added.
8. OpenCode and Pi (both experimental, D-181). With each one installed and signed in to a
   provider:
   - `cli-baton doctor`: each should show `driver: json` and the experimental line.
   - `cli-baton run --model @opencode "What is 2+3? Reply with the number only."`, and the same
     with `--model @pi`. Expect `5`, and nothing changed in the folder.
   - In a scratch git repo: `cli-baton relay "add a line saying hello to README.md" --on opencode
     --max-turns 1`, then the same with `--on pi`. `git diff` on the relay branch should show the line.
   - Pi: use it for a few turns in a project (including `/compact` once), then
     `cli-baton continue --from pi --show` there. Is the goal right, the compaction summary in, and
     an edited-away branch left out?
   - OpenCode: `opencode session list --format json`, then
     `opencode session export <id> > s.json` and `cli-baton sessions import s.json --from
     opencode`, then `cli-baton sessions handoff <that id>`.
   - Make each hit a real error once (a wrong `--model`, or signed out) and send back the exact
     message: the fake CLI's error texts are made up, so the error classes are unconfirmed.
   Send back the `--format json` output of one OpenCode run and the `--mode json` output of one
   Pi run (with `--sanitize`, or with paths removed) so they can become recorded fixtures.


## The dashboard on a phone, and relay events (2026-12-21)

Two pull requests, built in the cloud with stand-ins for Tailscale, phones and webhooks.

| Part | Decision | PR | Tested with |
| --- | --- | --- | --- |
| The dashboard on a phone: `--tailscale`, `--lan`, pairing | D-186 | #163 | a stand-in `tailscale`, loopback requests |
| Relay events: the log, `events`, `baton_events`, webhooks | D-187 | #164 | a fake fetch and a webhook receiver on 127.0.0.1 |

**What the maintainer should run locally to try it with a real phone.**
1. Tailscale on the PC and the phone, both signed in to one tailnet; MagicDNS and HTTPS
   certificates on in the admin console.
2. `cli-baton dashboard --tailscale`. It prints the `https://…ts.net/` address and a pairing
   code. Open the address on the phone (on the tailnet), type the code, press **Pair this
   device**. Check: the page loads, "Needs you" is first, the buttons are easy to tap, and the
   agents' usage bars show.
3. Press **Dismiss** on something from the phone, and see it gone on the PC's page. Then
   **Revoke** the phone on the PC's page and reload the phone: it should ask for a code again.
4. Type a wrong code five times: the sixth try says pairing is locked.
5. Stop the dashboard (Ctrl+C) and run `tailscale serve status`: nothing of cli-baton's is left.
6. On a home network: `cli-baton dashboard --lan`, open the printed `http://192.168.…:4120/` on
   the phone (same Wi-Fi), and pair the same way.

**What the maintainer should run locally to try the events.**
1. Start any small relay, and in a second terminal run `cli-baton events --follow`: a line for the
   start, each turn, any switch, and the end should appear as they happen.
2. In an agent with cli-baton's MCP server, call `baton_events`, then again with the returned
   cursor as `since`: the second answer has only what is new.
3. A real webhook: run the small receiver in docs/TROUBLESHOOTING.md ("Relay events and
   webhooks") with the secret `cli-baton events --webhook http://localhost:8787/` printed, start a
   relay, and check that every delivery says "signature ok". Stop the receiver mid-relay: the
   relay should go on at the same speed and print one "wasn't delivered … dropped" note per event.
4. Optional: a real HTTPS receiver (for example a request bin you control); the payload has the
   folder's name, the relay id and the events above, never code.

## Overnight, 2026-12-21: Create PR, auto mode's safety net, the dashboard's events, `report`

Built in the cloud with the fake CLIs and stand-ins; nothing ran on a real agent. docs/internal/OVERNIGHT.md
has what is open and what to check on a real machine.

| Part | Decision | PR | Tested with |
| --- | --- | --- | --- |
| Create PR for done work: `relay --open-pr`, a dashboard button | D-185 | #167 | an injected opener in place of `gh`, loopback requests |
| Auto mode falls back to safe on a CLI too old for it | D-188 | #168 | the fake CLIs' modern and legacy help |
| Relay events on the dashboard: Recent, each running relay's last 3 | D-189 | #171 | a temp state folder, the page's script in Node |
| The dashboard fits a phone: stacked tables, full-width buttons | D-190 | #170 | the page's CSS read in Node |
| `cli-baton report`: what happened overnight; `bug-report` for the bundle | D-191 | #172 | fixture relays and events |
| `events --follow` reads the log only when it changes | D-187 | #174 | the CLI on a temp state folder |
| `events --test-webhook`, and the signature check in Python | D-187 | #176 | receivers on 127.0.0.1 (Node, and the Python one by hand) |
| A resumed relay you had dismissed shows again (bug) | | #177 | a scripted relay |
| The README's commands are checked against the CLI's help | | #173 | the CLI's own help |
| `npm test` uses a state folder of its own (bug in the tests) | | #178 | a full run; the real state folder unchanged |
| Tests for the least-covered files (HTTP streams, DeepSeek, npm shims) | | #179 | a local fake HTTP server |

**What the maintainer should run locally.**
1. `cli-baton doctor`: each agent has a `permissions:` line. On an up-to-date Claude Code and
   Codex it says `auto`.
2. A relay without `--pr` that ends done: press **Create PR** on the dashboard's "Needs you"
   card. A draft PR opens on `baton/pr-<id>`, and the card then shows its link.
3. The dashboard on your phone: no sideways scrolling, and "Recent" lists the latest events.
4. In the morning: `cli-baton report` (or `--since 2d`) lists what the night's relays did.

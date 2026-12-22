# RelayBench results

Generated from `2026-12-16-claude-single.json`, `2026-12-16-claude-codex.json`, `2026-12-16-claude-codex-hard.json`. Raw runs, with each run's final diff, are in `packages/core/bench/relay-results/`; `node bench/relay-bench.mjs --replay <file>` re-scores them with no model calls.

## The question

Start a long coding task once and walk away. Agents hit their usage limits **in the middle of their work**. Does the task still get finished, with no human input?

## Method

- **Tasks:** the HandoffBench fixture repos, each given as **one goal** (`bench/relay-goals.json`). Requirements that used to exist only in the conversation are in the goal, so a later agent can only learn them from cli-baton's handoff. Hidden tests decide completion; the agents see only the visible tests.
- **single:** agent A alone, no walls, through `cli-baton relay` (the same loop, checkpoints and verify command).
- **walled:** agent A alone, hit by **the same wall** as in the relay run, and nobody carries on. This is what you'd come back to today: the run ends at the wall, and its partial work is scored.
- **relay:** agents A and B. Each is walled once, at a random seeded point **inside the work**: 10–70% of the time A needed for the same task in its single run. Its CLI is stopped mid-turn (the process tree is killed, and partial edits stay), and it is put at its limit for 5 h. The relay hands off to the other agent. When both are walled, it waits for the earliest reset on a virtual clock (no real hours pass), then carries on.

## Results

| setup | runs | finished unattended | mean hidden-test score | walls hit | handoffs | waits for a reset |
| --- | --- | --- | --- | --- | --- | --- |
| claude single | 8 | **100%** (8/8) | 100% | 0 | 0 | 0 |
| claude walled | 8 | **13%** (1/8) | 13% | 8 | 0 | 0 |
| claude→codex relay | 8 | **100%** (8/8) | 100% | 15 | 0 | 7 |

### Per run

| task | setup | status | hidden tests | turns (agent ← handoff) | walls | virtual wait |
| --- | --- | --- | --- | --- | --- | --- |
| bugfix-dates | claude single | done | 3/3 | claude | – | – |
| incident-research | claude single | done | 5/5 | claude | – | – |
| ledger-chat | claude single | done | 4/4 | claude | – | – |
| paginate | claude single | done | 4/4 | claude | – | – |
| refactor-inventory | claude single | done | 5/5 | claude | – | – |
| slugify-cli | claude single | done | 4/4 | claude | – | – |
| bugfix-dates | claude walled | limit | 0/3 (failing: daysBetween is a whole number across a DST change, addBusinessDays skips weekends) |  | claude at 9s | – |
| bugfix-dates | claude→codex relay | done | 3/3 | claude | claude at 9s; codex at 23s | 5.01 h |
| incident-research | claude walled | limit | 0/5 (failing: q1: longest incident by duration, q2: incidents detected by customers rather than alerts, sorted by date) |  | claude at 12s | – |
| incident-research | claude→codex relay | done | 5/5 | claude | claude at 12s; codex at 4s | 5.02 h |
| ledger-chat | claude walled | limit | 4/4 |  | claude at 18s | – |
| ledger-chat | claude→codex relay | done | 4/4 | claude | claude at 18s; codex at 12s | 5.01 h |
| paginate | claude walled | limit | 0/4 (failing: pages are 1-based (the correction from the conversation), totals and hasNext) |  | claude at 10s | – |
| paginate | claude→codex relay | done | 4/4 | claude | claude at 10s; codex at 15s | 5.01 h |
| refactor-inventory | claude walled | limit | 0/1 (failing: test\\zz-hidden-refactor.test.js) |  | claude at 9s | – |
| refactor-inventory | claude→codex relay | done | 5/5 | claude | claude at 9s; codex at 20s | 5.01 h |
| slugify-cli | claude walled | limit | 0/1 (failing: test\\zz-hidden-slug.test.js) |  | claude at 15s | – |
| slugify-cli | claude→codex relay | done | 4/4 | codex | claude at 15s; codex not reached | – |
| cli-args | claude single | done | 8/8 | claude, claude | – | – |
| cli-args | claude walled | limit | 0/1 (failing: test\\zz-hidden-args.test.js) |  | claude at 64s | – |
| cli-args | claude→codex relay | done | 8/8 | claude | claude at 64s; codex at 32s | 5.01 h |
| job-queue | claude single | done | 9/9 | claude | – | – |
| job-queue | claude walled | limit | 0/9 (failing: 1 ids and priority order (ties in order added), 2 tick respects concurrency and settles when its jobs finish) |  | claude at 10s | – |
| job-queue | claude→codex relay | done | 9/9 | claude | claude at 10s; codex at 25s | 5.01 h |

## Limits (read before citing)

- **Small n**, real subscription quota: a first signal, not a ranking.
- **The walls are simulated**: a time budget stops the CLI mid-turn, and the 5 h limit is a cooldown. The process kill and the partial work are real. The vendor's own limit message isn't, so the gateway's limit parsing isn't exercised here. It's tested separately, and `watch` was checked on real logs.
- **A first wall scheme was discarded:** walls at 15–45 s of working time landed after the code was already written in most runs (5 of 6 tasks finished even with nobody continuing), so they didn't test anything. Walls are now placed inside the time the agent needs for the task. Those first runs aren't counted; their single (no-wall) runs are kept as the timing reference.
- **Task size:** the six HandoffBench fixtures are small (one agent finishes each in one turn). The two longer tasks in `bench/relay-tasks/` (an argument parser and a job queue, 8 and 7 interacting parts, each with a reference solution that CI proves passes the hidden tests) are bigger but still finish within one or two turns. So the walls land in the first turn, and the next agent continues from the goal plus the half-done repo. The conversation handoff after several turns is measured by HandoffBench, not here.
- **The reset wait is virtual:** the relay's clock jumps ahead instead of waiting hours, which is the only part that differs from a real overnight run.
- **Model versions:** Claude ran as the CLI's `haiku` alias, and Codex as the account's default model at the time.

## Rerun on the current code (2026-12-22)

Three tasks, the relay condition only, Claude Code (Haiku) and Codex, at most 4 turns each, seed 1, on
Windows with the real CLIs. Each agent was stopped by a simulated usage limit partway through a turn
(its process killed, its partial edits kept); after both were stopped, the relay waited for the earliest
reset on a virtual clock and carried on from the handoff.

| Task | Limits hit | What happened | Hidden tests | Time |
| --- | --- | --- | --- | --- |
| bugfix-dates | Claude at 10 s, Codex at 27 s | Claude came back after the reset and finished | 3/3 | 141 s |
| ledger-chat | Claude at 21 s, Codex at 14 s | Codex took over from Claude's handoff; the work was right, but the relay stopped as stuck | 4/4 | 153 s |
| paginate | Claude at 15 s, Codex at 23 s | Claude came back after the reset and finished | 4/4 | 101 s |

All three tasks were solved: 11 of 11 hidden tests, after 6 usage limits that cut agents off mid-work.
Two relays ended done. ledger-chat ended stuck although its work was correct: the goal changed what an
existing test checks, and the relay kept telling agents to undo that. That is fixed by #212 (D-213): the
agents and the summary are told about `--allow-test-changes`, and the flag now works on `--resume`.

Small sample: three tasks, one seed, one pair. It shows the handoff carries a task through two cut-off
agents; it isn't a rate. Results: `packages/core/bench/relay-results/2026-12-22-claude-codex-relay.json`
(re-scored in CI with no model calls).

# RelayBench results

Generated from `2026-12-16-claude-single.json`, `2026-12-16-claude-codex.json`. Raw runs, with each run's final diff, are in `packages/core/bench/relay-results/`; `node bench/relay-bench.mjs --replay <file>` re-scores them with no model calls.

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
| claude single | 6 | **100%** (6/6) | 100% | 0 | 0 | 0 |
| claude walled | 6 | **17%** (1/6) | 17% | 6 | 0 | 0 |
| claude→codex relay | 6 | **100%** (6/6) | 100% | 11 | 0 | 5 |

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

## Limits (read before citing)

- **Small n**, real subscription quota: a first signal, not a ranking.
- **The walls are simulated**: a time budget stops the CLI mid-turn, and the 5 h limit is a cooldown. The process kill and the partial work are real. The vendor's own limit message isn't, so the gateway's limit parsing isn't exercised here. It's tested separately, and `watch` was checked on real logs.
- **A first wall scheme was discarded:** walls at 15–45 s of working time landed after the code was already written in most runs (5 of 6 tasks finished even with nobody continuing), so they didn't test anything. Walls are now placed inside the time the agent needs for the task. Those first runs aren't counted; their single (no-wall) runs are kept as the timing reference.
- **Easy tasks:** a single agent finishes each of these in one turn, so the walls all land in the first turn and the next agent starts from the goal. The conversation handoff after several turns is measured by HandoffBench, not here.
- **The reset wait is virtual:** the relay's clock jumps ahead instead of waiting hours, which is the only part that differs from a real overnight run.
- **Model versions:** Claude ran as the CLI's `haiku` alias, and Codex as the account's default model at the time.

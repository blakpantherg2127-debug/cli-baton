# Where the time goes in a relay cut off halfway

A job cut off halfway took about 10 minutes on average, against 2 for one that isn't interrupted. This page
splits those minutes and tokens as far as the saved results allow (`packages/core/bench/hard-relay-results/`),
says what they don't show, and lists the work cli-baton did twice that D-275 stopped.

## The seven runs (2026-12-27: Claude Code stopped, Codex finishing)

| task | total s | Claude before the stop, s | Codex turns | check rounds | check s (derived) | the rest, s | work tokens | check tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| attrs-kw-only-marker | 494 | 124 | 1 | 1 | 72 | 298 | 119,063 | 15,932 |
| jsyaml-merge-key-leak | 277 | 56 | 1 | 1 | 72 | 149 | 84,147 | 11,604 |
| markdownit-reference-budget | 750 | 89 | 2 | 2 | 144 | 517 | 160,017 | 35,142 |
| attrs-generator-on-setattr | 477 | 91 | 1 | 1 | 72 | 314 | 121,617 | 13,283 |
| markdownit-reference-token | 442 | 91 | 1 | 1 | 72 | 279 | 91,981 | 13,421 |
| semver-whitespace-redos | 958 | 103 | 3 | 3 | 216 | 639 | 236,747 | 45,635 |
| pino-level-comparison | 809 | 81 | 2 | 2 | 144 | 584 | 91,129 | 36,033 |
| **average** | **601** | **91 (15%)** | **1.6** | **1.6** | **113 (19%)** | **397 (66%)** | **129,243 (84%)** | **24,436 (16%)** |

For comparison, the plain prompt, not interrupted: 118 s and 62,809 tokens on average over nine tasks.

- **Measured:** total seconds, how long Claude ran before it was stopped, turns, check rounds (one per turn
  whose tests passed, plus one per refusal), and the tokens of the work and of the checks. Claude's own tokens
  before the stop are not in these numbers.
- **Derived, not measured in these runs:** the check seconds, as check rounds times 72 s, the average of the
  40 checks the same model made of the same tasks with nothing else running (`2026-12-26-check-*.json`:
  69.6 s and 74.7 s).
- **Not split:** "the rest", two thirds of the time, is Codex's turns (with the tests it ran itself), the
  relay's own test runs, the setup of the worktree, the project's own checks before and after, and the
  commands the checkers gave. The saved results only have totals for these. From D-275 on, a relay records
  each part (`timing` in its state, and in each run the bench saves), so the next run fills this table.

What the table does show: the sent-back runs cost the most. The three with more than one turn averaged
839 s against 423 s for the four with one, and each refusal added a whole Codex turn and another check
round. Their refusals and what D-273 did about them are in [HARD-TASKS.md](HARD-TASKS.md).

## Work done twice, and stopped (D-275)

Only waste that is certain: the same work on the same code. No check was dropped.

| what | how often | now |
| --- | --- | --- |
| The relay's own test command run again by a checker, on the commit where it had just passed | Every check round of every run here: each request ended "The project's tests run with `node <work>/test.mjs`", a checker showed it by running the whole suite, and it ran again on each later commit | Not run again when the checker gives the relay's own test command and it passed there with exit 0. The suite's own time isn't in the saved results. |
| One command run once per requirement that names it, on the same commit | Whenever a checker backs several requirements with the same command (`npm test` for "keep lint passing" and "keep the tests passing", say) | Run once per commit. A command that changed files is undone and runs again if asked. |
| A project command run on the code from before any change, once per check round (D-263) | Every round in which "keep `npm test` passing" fails as before: a fresh copy of the project, its setup (an `npm ci`, say) and the command, again | Once per relay. The result is kept with the relay, so a resume doesn't redo it either. |

## Measure it

`BENCH_CODEX_MODEL=gpt-6.1-sol node packages/core/bench/hard-relay.mjs --agent codex --arms cut` then read
`timing` in each run: milliseconds and counts for `agent` (turns, without the test run after them), `tests`
(the relay's own test runs), `check` (the checkers' answers), `checkCommands` (the commands they gave) and
`before` (copies of the code from before any change).

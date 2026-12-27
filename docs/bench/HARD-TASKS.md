# Hard tasks: does `relay` get more right than a plain prompt?

A trial, not a full benchmark: it was meant to show whether there is anything for relay's check to catch.
**There wasn't.** One strong agent with a plain prompt got every task right.

## Method

[Twelve tasks](../../packages/core/bench/hard-tasks/README.md), each a real merged change in a real project
(attrs, Werkzeug, js-yaml, markdown-it, pino, node-semver, Starlette) with a long list of requirements. Hidden
tests decide, and the project's own tests must still pass. Nine ran here, on Windows, with Codex
(gpt-6.1-sol). The agent got a repository with one commit, so the real change wasn't in its history.

- **plain:** the request, then "Work in this repository until it is finished, and run the tests before you
  say you are done."
- **again:** the same session, then told once to go through the request and fix what is missing.
- **relay:** `cli-baton relay` with the request and the project's test command.

## Results (2026-12-24)

| | tasks | right | wrong "done" | seconds (average) | tokens (average) |
| --- | --- | --- | --- | --- | --- |
| plain | 9 | 9 | 0 | 118 | 62,809 |
| again | 9 | 9 | 0 | 209 | 104,975 |

Relay ran on two of them, with Codex also checking (in a fresh session):

| | plain | relay |
| --- | --- | --- |
| jsyaml-merge-key-leak | right, 110 s, 69,771 tokens | right, 201 s, 75,594 tokens |
| attrs-kw-only-marker | right, 130 s, 52,510 tokens | right, 248 s, 95,677 tokens |

**A weak checker is expensive.** The first relay run on attrs-kw-only-marker had Claude Haiku as its checker
by mistake. Haiku refused finished work twice (once it misread the code, once its own test command didn't
run), and the relay took 645 s and 250,605 tokens for the same result.

With [the earlier test](PLAIN-RELAY.md), that is 25 of 25 right with a plain prompt and a strong model.
So: use relay for work that has to go on past a usage limit with nobody there. Don't expect it to make a
strong agent more often right.

## Work cut off halfway (2026-12-27)

`relay` with Claude Code (Opus) first and Codex (gpt-6.1-sol) second, on the same tasks. The real Claude Code
was stopped 5 to 35 seconds after its first file change, with its usage-limit message; Codex had to finish.
**All seven that ran came out right.** Two of the nine (werkzeug-plain-int, jsyaml-large-int-roundtrip) did
not run: the trial had a cap on Codex usage and reached it.

| | Claude stopped | result | Codex turns | seconds | tokens | of them the check |
| --- | --- | --- | --- | --- | --- | --- |
| attrs-kw-only-marker | after 124 s, 2 files changed | right | 1 | 494 | 134,995 | 15,932 |
| jsyaml-merge-key-leak | after 56 s, 5 files | right | 1 | 277 | 95,751 | 11,604 |
| markdownit-reference-budget | after 89 s, 9 files | right | 2 | 750 | 195,159 | 35,142 |
| attrs-generator-on-setattr | after 91 s, 1 file | right | 1 | 477 | 134,900 | 13,283 |
| markdownit-reference-token | after 91 s, 10 files | right | 1 | 442 | 105,402 | 13,421 |
| semver-whitespace-redos | after 103 s, 5 files | right | 3 | 958 | 282,382 | 45,635 |
| pino-level-comparison | after 81 s, 7 files | right | 2 | 809 | 127,162 | 36,033 |
| average | | 7 of 7 | | 601 | 153,679 | 24,436 |

The tokens leave out what Claude used before it was stopped. The plain prompt, not interrupted, took 118 s
and 62,809 tokens on average over the nine tasks.

**The check caught nothing real, and it cost time.** It sent finished work back in three of the seven. Each
time the code was already right: the version from before it was sent back passes the hidden tests. The turns
that followed added tests, a page of documentation and, in markdown-it, changes to the project's own settings
that nobody asked for. Those three averaged 839 s and 201,568 tokens; the other four 423 s and 117,762. Why:

- `npm test` fails in untouched markdown-it and node-semver on this Windows PC. Since D-263, a project command
  that failed the same way before any change doesn't count against work asked to keep it passing. That was
  built after these runs and has not been tried with real agents.
- The checker's own command was wrong (an option the test runner doesn't have; a script of its own that failed
  where the project's full `npm test` passes). Since D-273, for a sentence that only asks to keep the project's
  suite passing, such a command counts only if it didn't fail exactly the same way before any change, and a
  check whose own script never parsed checks nothing. Not yet tried with real agents.

### The check alone

Codex checking the real solution, and one that leaves something out. "Smaller" sends the change and the
places the request names instead of whole files (D-238). One task was run twice.

| | refused incomplete work | approved the real solution | tokens (average, first nine) |
| --- | --- | --- | --- |
| whole files | 10 of 10 | 5 of 10 | 15,484 |
| smaller | 10 of 10 | 6 of 10 | 15,324 |

So it does notice missing work, and it refuses about half of the real solutions. Sending less saved almost
nothing in total. Every wrong refusal, sorted (D-273): on werkzeug-plain-int, semver-whitespace-redos and
markdownit-reference-budget the checker read the request right and the real change does less than it said
(it still accepts `0x10` as a chunk size; it doesn't collapse whitespace in SemVer and coerce; it sets the
budget only when there are reference definitions). Those three requests now say what the real changes do, so
check runs from before 2026-12-27 aren't comparable on them. The rest were "keep `npm test` passing" refused
for want of proof (twice), and one script of the checker's own that failed; D-273 deals with both.

## Limits (read before citing)

- **Seven cut-off runs, one each,** always Claude Code first and Codex second, stopped within about two minutes.
  7 of 7 still allows a failure rate of up to about 35%. The limit message was imitated.

- **Corrected on 2026-12-25:** the tokens of "again" (first given as 167,784) and of the Haiku-checked run
  (452,896) were too high. cli-baton counted a resumed Codex session's earlier turns twice (D-237).
- **One agent, one run per task.** 9 of 9 still allows a failure rate of up to about 30%.
- **Uninterrupted relay ran on two tasks only.** More runs couldn't show it getting more right than 9 of 9.
- **Some of these changes are public and old** enough to be in training data (node-semver 2023, pino 2024).
  attrs-kw-only-marker was merged the day of the test.
- **Not measured:** weaker models, vague requests and jobs of several hours.
- The agents' logs were searched: none opened the hidden tests or used the web.

Run it: `BENCH_CODEX_MODEL=gpt-6.1-sol node packages/core/bench/hard-relay.mjs --agent codex` (setup in the
tasks' README; `--arms cut` and `--arms check` for the two above). Raw runs, with each diff, are in `packages/core/bench/hard-relay-results/`.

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

## Limits (read before citing)

- **Corrected on 2026-12-25:** the tokens of "again" (first given as 167,784) and of the Haiku-checked run
  (452,896) were too high. cli-baton counted a resumed Codex session's earlier turns twice (D-237).
- **One agent, one run per task.** 9 of 9 still allows a failure rate of up to about 30%.
- **Relay ran on two tasks only.** More runs couldn't show it getting more right than 9 of 9.
- **Some of these changes are public and old** enough to be in training data (node-semver 2023, pino 2024).
  attrs-kw-only-marker was merged the day of the test.
- **Not measured:** weaker models, vague requests, jobs of several hours, and work cut off halfway.
- The agents' logs were searched: none opened the hidden tests or used the web.

Run it: `BENCH_CODEX_MODEL=gpt-6.1-sol node packages/core/bench/hard-relay.mjs --agent codex` (setup in the
tasks' README). Raw runs, with each diff, are in `packages/core/bench/hard-relay-results/`.

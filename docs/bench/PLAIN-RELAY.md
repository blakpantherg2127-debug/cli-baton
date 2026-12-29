# Is `relay` better than one agent with a careful prompt?

With no usage limit in the way: does the check behind relay's "done" catch mistakes a plain prompt lets
through?

## Method

Eight tasks that existed before this test: six real feature requests in Denque and Mnemonist, and two
specs with eight and seven parts. Two rounds: Claude Opus first, and Codex (gpt-6.1-sol) first.

- **Plain:** the goal, then "Work in this repository until it is finished, and run the tests before you say
  you are done. I'm away, so nobody can answer questions." One turn.
- **Relay:** `cli-baton relay` with the goal and the project's test command. Nothing else.

Both had the same permissions, and neither was told about the checks that judged it: an acceptance check,
a hidden check, the project's own tests and its type check.

## Results (2026-12-23, 16 runs each)

| | right when it said "done" | wrong "done" | seconds (average) | tokens (average) |
| --- | --- | --- | --- | --- |
| plain, Opus | 8 of 8 | 0 | 47 | 58,027 |
| relay, Opus first | 8 of 8 | 0 | 107 | 86,708 |
| plain, Codex | 8 of 8 | 0 | 78 | 31,587 |
| relay, Codex first | 8 of 8 | 0 | 126 | 46,114 |

**No difference in what got done.** The best models didn't claim a wrong "done" once, so relay's check had
nothing to catch, and it isn't free. What relay adds is carrying on past a usage limit
([RelayBench](RELAY.md): 8 of 8 finished, against 1 of 8 with nobody there).

## Again, five days later (2026-12-28, 32 runs)

The same tasks, after changes to what the check reads and runs, and to how often cli-baton asks git and the agents:

| | right when it said "done" | wrong "done" | seconds (average) | tokens (average) |
| --- | --- | --- | --- | --- |
| plain, Opus | 8 of 8 | 0 | 49 | 63,800 |
| relay, Opus first | 8 of 8 | 0 | 84 | 74,951 |
| plain, Codex | 8 of 8 | 0 | 70 | 27,553 |
| relay, Codex first | 8 of 8 | 0 | 95 | 36,113 |

What relay adds, compared with the plain prompt of the same round:

| | 23 December | 28 December |
| --- | --- | --- |
| Opus first | 128% longer, 49% more tokens | 71% longer, 17% more tokens |
| Codex first | 62% longer, 46% more tokens | 36% longer, 31% more tokens |
| both together | 86% longer, 48% more tokens | 50% longer (30 seconds a task), 22% more tokens |

**An earlier Codex round that evening** (16 more runs, 8 of 8 each, 85 and 120 seconds, 29,752 and 37,363 tokens) isn't in the
table: it ran before the last of those changes and with a game open on the same computer. **There the check caught a real
mistake.** On cli-args the agent's first version passed the project's tests, and the check sent it back: the help text was
indented wrongly for options without a short name. That version fails one of the eight hidden tests; the one after it passes
all eight. The check sent nothing else back in the 24 relay runs of that day. The plain prompt got cli-args right too, so this shows
that the check can catch a mistake, not that relay is right more often.

## Limits (read before citing)

- **The tasks are clear and small:** most took an agent about a minute. Vague requests, long jobs and weaker
  models, where a wrong "done" is likelier, aren't measured here.
- **One judge's check was wrong and was changed after the runs.** The Denque.from check wanted `capacity: 2`
  to trim three starting items; the request only says to pass options on, and the constructor itself
  doesn't trim. That line was dropped and the four recorded results, both arms alike, were judged again.
  Before that, each row read 7 of 8. The check in the
  repository still had that line until 2026-12-28, so denque-from was judged again in that evening's first
  round too, both arms alike.
- **Eight runs a row** can't show a rare failure: 0 of 16 still allows a rate of up to about 20%.
- Earlier results with scripted agents ([REAL-REPOS.md](REAL-REPOS.md)) show what the check catches when an
  agent does go wrong. They don't show how often real ones do.

Run it: `BENCH_CLAUDE_MODEL=opus BENCH_CODEX_MODEL=gpt-6.1-sol node packages/core/bench/plain-relay.mjs --first claude`. Raw runs, with
each final diff, are in `packages/core/bench/plain-relay-results/`.

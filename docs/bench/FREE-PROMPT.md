# Is `continue` better than the prompt you'd type for free?

The fair objection to `cli-baton continue`: just tell the next agent "read the git diff and carry on".

## Method

One agent (Claude Opus) does the first part of a task, once. That exact state (files, git diff, its own
log) is copied to four next agents (Codex, gpt-6.1-sol), alike in everything but what they are told.
Hidden tests, which no agent sees, decide what got finished. One turn each, two runs per task.

- **diff:** "Another agent was working here and hit its usage limit. … Read the git diff and carry on."
- **paste:** the same, plus the user's first and latest messages pasted in.
- **log:** "Its log is at <path>. Read the log and carry on."
- **cli-baton:** what `cli-baton continue` gives the next agent, made by its real code from the real log.

In two tasks (`bench/tasks-long/`) the rules arrive over five messages, one is corrected, and the limit
hits on the fifth, before any work on it. In the third (`refactor-inventory`) the whole spec is a file in
the repository, so the handoff has little to add.

## Results (2026-12-23, 6 runs each)

| told | finished the job | hidden tests | tokens (average) |
| --- | --- | --- | --- |
| diff | 2 of 6 | 12/34 | 21,274 |
| paste | 0 of 6 | 11/34 | 22,962 |
| log | 5 of 6 | 32/34 | 37,947 |
| **cli-baton** | **6 of 6** | **34/34** | 28,974 |

- **"Read the git diff"** finished only the task whose spec is in the repository, and there it was as good
  as cli-baton and cheaper. A diff shows what was done, not what was asked for next.
- **Pasting messages** lost the rule that was in a message nobody pasted; the agents said so and guessed.
- **Reading the log** is the real rival. It missed once in six and used about 30% more tokens.

## Limits (read before citing)

- **Small:** three tasks, two runs each, one pair of agents, one direction, one machine.
- **Two of the tasks were written for this test,** by cli-baton's side, to have rules spread over the
  conversation. Sessions like that gain most from a handoff.
- **Hidden tests are strict:** one missing name or header fails several at once, so read "finished the
  job", not the test count. The pasted-prompt agents got most of the other rules right.
- **The limit is simulated** (Claude Code's limit reply added to a copy of its log).
- **Sessions are short** (five messages). How the log prompt does on a session of many megabytes, where
  cli-baton should matter most, isn't measured.
- **Two earlier rounds were thrown out** as invalid, not for their scores (cli-baton tied in both): in the
  first the last message said to stop there, and one free agent had used an installed cli-baton; in the
  second the first agent finished the whole task before it was cut off.
- Codex's own cli-baton skill is switched off for all four, and a run that reaches cli-baton is flagged
  (none did).

Run it: `BENCH_CLAUDE_MODEL=opus BENCH_CODEX_MODEL=gpt-6.1-sol node packages/core/bench/free-prompt.mjs --reps 2`

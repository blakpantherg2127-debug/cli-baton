# Orchestration protocol (prototype for `cli-baton crew`)

Two agents share this branch: the local session (Windows, real CLIs, reviewer and merger) and the
cloud session (builds items). QUEUE.md holds the work; orchestra-log.jsonl records every failure of
the orchestration itself, so the future `crew` command is designed from real evidence.

## Logging (both sessions)
Append one JSON line to orchestra-log.jsonl for every problem with the process (not with the code
being built), then push:
{"at":"<ISO time>","by":"local|cloud","kind":"<kind>","item":<n or null>,"what":"<one sentence>","healed":true|false,"how":"<what fixed it, or what a tool should do>"}
Kinds: unreachable (a session can't see or message the other), tool-missing, stale (an item sat
without progress), ci-cancel, ci-flake, conflict, review-reject, quota (a usage limit stopped work),
manual (a step a person or agent did by hand that a tool should do), hook (a git hook or CI rule got
in the way), other. Keep "what" free of secrets, personal paths and emails.

## Self-healing (the local session applies these every hour; the cloud may apply 1, 3, 4)
1. CI job cancelled by GitHub with no failed test: re-run once; after that it counts as passed.
2. CI failure in a test the PR didn't touch: find out whether it's flaky or a real race; fix it in
   its own small PR first (as with #191), then merge main into the blocked branch.
3. A PR conflicts with main: merge main into it (never rebase); resolve docs by keeping both sides,
   D-numbers in order.
4. An item TAKEN for 3 hours or more with no PR and no commits on a branch: mark it
   "STALE (taken <time>)", log kind "stale", and the other session may take it.
5. A review finds a problem: small, push a fix to the branch; larger, set "CHANGES: <what, why>".
   Three CHANGES on one item: the local session finishes it itself.

## Pivoting (when one side has no more room)
- The cloud is silent for 2 of its hourly checks (no queue commit, no PR activity) or says it hit a
  usage limit: the local session takes the next OPEN item itself and logs kind "quota" or "stale".
- The local session is near its own usage limit: it only reviews and merges (no building, no real
  agent calls) and marks the remaining local work "OPEN (cloud may take)".
- Both at a limit: nothing is lost; items stay OPEN, and work resumes after the resets.
- Real-CLI checks run only locally, at most 2 agent calls an hour, on the cheapest model.

## What gets folded into `crew` later
Every log line with "healed": false, or kind "manual", is a feature the tool must do itself.
The local session writes a short summary of the log into docs/PROGRESS.md on main once a day.

- **The check stays with the agents you named** (`certify.js`, `relay.js`, D-356). With `--on claude,agy`,
  the agent that checks the work against what was asked, and a `--review` reviewer, now come only from the
  named agents: another of them first, then a fresh session of the one that did the work. Found for real:
  Antigravity couldn't check, and the check went to OpenCode, which wasn't named. When none of them can
  check, the relay says so ("no agent among the ones you named (claude, agy) could check the work") instead of
  sending the code elsewhere. `--review-by` still names the reviewer outright.

## Decision
- **D-356 Naming agents with `--on` also names who may see the code to check it.** Someone who names agents
  may not want their code sent anywhere else.

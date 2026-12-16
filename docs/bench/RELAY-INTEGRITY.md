# Unattended relay and recovery check

On 2026-12-16 a live Codex relay fixed a test-reporting bug in a separate clone of
cli-baton. A second clean checkout of the resulting commit passed the external checks
and all 273 tests in that checkout.

## The task

The project runs three npm workspaces. At baseline `b703e79`, `parseTestOutput`
reported 261 passes for a log containing 261, 5 and 4 passes. The expected total was 270.
A corrected instruction added support for Node's spec reporter, mixed TAP and spec logs,
Windows line endings and explicit zero counts. It also required preserving failure names.

The external check lived outside the working tree. It failed on the baseline with 261
instead of 270. It checked the summed counts, a mixed CRLF example with 12 passes and four
failures, a named failure, a spec-only example and the exact set of changed files.

## Live results

| Run | What happened |
| --- | --- |
| Preview and pickup | The original Codex log had one turn when previewed. Four more turns appeared, including the correction. Pickup merged all four, with one copy of the correction. |
| Recovery | Windows rejected the nested CLI's inherited desktop process registration. Git also rejected a literal exclusion for an already ignored directory. Relay stopped with `checkpoint_failed`. After fixing both launch paths, resume ran the check on the unchanged baseline, saw exit 1, and continued. The next turn produced `a19a0634`, which passed. |
| Fresh unattended run | A new clone received the original Codex log by explicit file path. One Codex turn, no manual intervention, produced `354eb648bb4b864ff3e51e8d4cdf14bcea0d6956`. Only `packages/core/src/workspace.js` and `packages/core/test/workspace.test.js` changed. The source log stayed unchanged. |
| Independent verification | Relay ran the external checks and the workspace test file on the committed revision. All 12 focused tests passed. Another clone of exactly that revision installed from the lockfile and passed the external checks and `npm test` with 264 core, 5 jobs and 4 learning tests. The checkout stayed clean. |

The live commits are local to disposable test clones. The parser change and three regression
tests from the unattended run were incorporated into this checkout. The 273 count belongs to
the independent checkout, before adding the relay fixes and their tests.

## Fault injection

A separate clone used the live patch with scripted writer and reviewer responses. Git,
its hook, the verification processes and the relay state machine ran for real.

1. A rejecting pre-commit hook stopped the relay with `checkpoint_failed`. Both source files
   stayed staged. No verification or review ran.
2. After the hook accepted the checkpoint, resume verified it and the reviewer requested a change.
   The next verification exceeded 8 MiB of output. Its status was `verification_failed` with no exit
   code, even though the preceding revision had passed. No second review ran at that point.
3. After quieting the check, resume verified the same commit with 13 passing tests and obtained
   approval. The number of writer calls stayed at two. Only then did relay return `done`.

## Repeat the offline checks

From the repository root after `npm ci`, run `npm run test:relay`. The tests use temporary
Git repositories and local stand-ins. They cover rejected and rewritten commits, missing
approvals, verification overflow, retry, changes after completion, amended session logs
and watcher selection. No provider quota is required.

## Limits

The live runs used Windows, Node 22.22.0 and Codex CLI 0.162.1. Antigravity returned a
quota limit and stayed on cooldown. Claude was excluded. A second live vendor, an
overnight reset and a live reviewer were outside the evidence from this run. A green
result only covers the behavior exercised by the chosen command.

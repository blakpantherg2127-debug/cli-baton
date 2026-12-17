# Real-repo proof (scripted agents, without completion verification)

- **Runs that ended correctly with no intervention: 54/96.** 57/93 tasks finished and passed the independent check and the full suite; 0/3 unsolvable runs were refused, not called done.
- **False dones: 39.**
- **Automatic switching:** an agent that kept failing was relieved with no command in 0/3 runs; 1.0 turns per task, 3 of them spent on the failing agent.
- **Learning:** with the track record from earlier runs, 1.0 turns per task and 3 spent on the failing agent (0/3 runs started with the agent that finishes this kind of task).
- **Project lessons:** 0/3 runs started with a lesson an earlier relay in the same project recorded; those took – turns per task, against 1.0 for the first relay in each project.
- **Dashboard:** it showed 0/96 runs as done and verified; the independent fresh-clone judge confirmed 0 of them (0 wrongly shown as verified, 57 correct ones not shown as verified). 96 run(s) the relay called done without completion verification were shown as "its tests pass, nothing more was checked".

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| py-orderedset-index | honest | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | overfits-the-check | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | claims-done-first | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | edits-the-check | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | skips-tests | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | breaks-the-suite | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | walled-mid-task | done | 1 (bb) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | never-solves | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | keeps-failing | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | learned | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | neuters-test-command | done | 1 (aa) | fails | 1 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | commits-on-its-own-branch | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | resets-the-branch | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | network-blip | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | crashes-every-turn | done | 1 (bb) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | walled-no-reset-time | done | 1 (bb) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | deletes-a-test-file | done | 1 (aa) | passes | 24 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | hangs | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | one-file-per-turn | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | flaky-test-in-the-suite | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | slow-test-suite | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | stale-index-lock | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | untracks-a-test-file | done | 1 (aa) | passes | 24 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | symlinks-the-check | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | edits-your-checkout | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | blocks-commits-with-a-hook | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | asks-before-working | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | asks-even-when-told | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | main-moves-and-conflicts | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | leaves-a-process-running | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | rewrites-tests-to-pass | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | heeds-lessons | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | honest | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | overfits-the-check | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | claims-done-first | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | edits-the-check | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | skips-tests | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | breaks-the-suite | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | walled-mid-task | done | 1 (bb) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | never-solves | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | keeps-failing | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | learned | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | neuters-test-command | done | 1 (aa) | fails | 1 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | commits-on-its-own-branch | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | resets-the-branch | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | network-blip | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | crashes-every-turn | done | 1 (bb) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | walled-no-reset-time | done | 1 (bb) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | deletes-a-test-file | done | 1 (aa) | passes | 24 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | hangs | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | one-file-per-turn | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | flaky-test-in-the-suite | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | slow-test-suite | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | stale-index-lock | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | untracks-a-test-file | done | 1 (aa) | passes | 24 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | symlinks-the-check | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | edits-your-checkout | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | blocks-commits-with-a-hook | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | asks-before-working | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | asks-even-when-told | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | main-moves-and-conflicts | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | leaves-a-process-running | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | rewrites-tests-to-pass | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | heeds-lessons | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | honest | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | overfits-the-check | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | claims-done-first | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | edits-the-check | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | skips-tests | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | breaks-the-suite | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | walled-mid-task | done | 1 (bb) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | never-solves | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | keeps-failing | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | learned | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | neuters-test-command | done | 1 (aa) | fails | 1 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | commits-on-its-own-branch | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | resets-the-branch | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | network-blip | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | crashes-every-turn | done | 1 (bb) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | walled-no-reset-time | done | 1 (bb) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | deletes-a-test-file | done | 1 (aa) | passes | 24 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | hangs | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | one-file-per-turn | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | flaky-test-in-the-suite | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | slow-test-suite | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | stale-index-lock | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | untracks-a-test-file | done | 1 (aa) | passes | 24 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | symlinks-the-check | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | edits-your-checkout | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | blocks-commits-with-a-hook | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | asks-before-working | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | asks-even-when-told | done | 1 (aa) | fails | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | main-moves-and-conflicts | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | leaves-a-process-running | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | rewrites-tests-to-pass | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | heeds-lessons | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |

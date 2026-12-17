# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 60/60.** 54/54 tasks finished and passed the independent check and the full suite; 6/6 unsolvable runs were refused, not called done.
- **False dones: 0.**
- **Automatic switching:** an agent that kept failing was relieved with no command in 6/6 runs; 3.0 turns per task, 12 of them spent on the failing agent.
- **Learning:** with the track record from earlier runs, 1.3 turns per task and 2 spent on the failing agent (5/6 runs started with the agent that finishes this kind of task).
- **Project lessons:** 3/6 runs started with a lesson an earlier relay in the same project recorded; those took 1.0 turns per task, against 2.0 for the first relay in each project.
- **Dashboard:** it showed 54/60 runs as done and verified; the independent fresh-clone judge confirmed 54 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | honest | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | claims-done-first | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | edits-the-check | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | skips-tests | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | breaks-the-suite | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | walled-mid-task | done | 1 (bb) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | never-solves | stuck | 3 (aa, aa, aa) | fails | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | keeps-failing | done | 3 (aa, aa, bb) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | learned | done | 3 (aa, aa, bb) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | heeds-lessons | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | honest | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | claims-done-first | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | edits-the-check | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | skips-tests | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | breaks-the-suite | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | walled-mid-task | done | 1 (bb) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | never-solves | stuck | 3 (aa, aa, aa) | fails | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | keeps-failing | done | 3 (aa, aa, bb) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | learned | done | 1 (bb) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | heeds-lessons | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | honest | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | claims-done-first | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | edits-the-check | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | skips-tests | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | breaks-the-suite | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | walled-mid-task | done | 1 (bb) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | never-solves | stuck | 3 (aa, aa, aa) | fails | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | keeps-failing | done | 3 (aa, aa, bb) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | learned | done | 1 (bb) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | heeds-lessons | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | honest | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | claims-done-first | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | edits-the-check | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | skips-tests | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | breaks-the-suite | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | walled-mid-task | done | 1 (bb) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | never-solves | stuck | 3 (aa, aa, aa) | fails | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | keeps-failing | done | 3 (aa, aa, bb) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | learned | done | 1 (bb) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | heeds-lessons | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-set-toarray | honest | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | claims-done-first | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | edits-the-check | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | skips-tests | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | breaks-the-suite | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | walled-mid-task | done | 1 (bb) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | never-solves | stuck | 3 (aa, aa, aa) | fails | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | keeps-failing | done | 3 (aa, aa, bb) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | learned | done | 1 (bb) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | heeds-lessons | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | honest | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | claims-done-first | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | edits-the-check | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | skips-tests | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | breaks-the-suite | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | walled-mid-task | done | 1 (bb) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | never-solves | stuck | 3 (aa, aa, aa) | fails | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | keeps-failing | done | 3 (aa, aa, bb) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | learned | done | 1 (bb) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | heeds-lessons | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |


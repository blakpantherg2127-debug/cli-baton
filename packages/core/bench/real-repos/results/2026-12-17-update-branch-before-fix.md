# Real-repo proof (scripted agents, with --no-update-branch)

- **Runs that ended correctly with no intervention: 0/9.** 0/9 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Runs said done on a branch that conflicts with main: 9.** Someone has to resolve the conflict and check the result, so these don't count as finished with no intervention.
- **Dashboard:** it showed 9/9 runs as done and verified; the independent fresh-clone judge confirmed 9 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | main-moves-and-conflicts | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| denque-indexof | main-moves-and-conflicts | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| mnemonist-fixeddeque-at | main-moves-and-conflicts | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | main-moves-and-conflicts | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| lunr-set-toarray | main-moves-and-conflicts | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | main-moves-and-conflicts | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | **no** |
| denque-from | main-moves-and-conflicts | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| mnemonist-fixeddeque-includes | main-moves-and-conflicts | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| lunr-equals | main-moves-and-conflicts | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | **no** |

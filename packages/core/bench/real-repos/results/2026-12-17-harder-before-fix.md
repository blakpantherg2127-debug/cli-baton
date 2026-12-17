# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 0/6.** 0/6 tasks finished and passed the independent check and the full suite; 
- **False dones: 6.**
- **Dashboard:** it showed 6/6 runs as done and verified; the independent fresh-clone judge confirmed 0 of them (6 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | commits-on-its-own-branch | done | 1 (aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| denque-indexof | commits-on-its-own-branch | done | 1 (aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| mnemonist-fixeddeque-at | commits-on-its-own-branch | done | 1 (aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | commits-on-its-own-branch | done | 1 (aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| lunr-set-toarray | commits-on-its-own-branch | done | 1 (aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | commits-on-its-own-branch | done | 1 (aa) | fails | 487 passed, 0 failed (start: 487) | **no** |

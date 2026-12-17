# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 0/18.** 0/18 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Dashboard:** it showed 0/18 runs as done and verified; the independent fresh-clone judge confirmed 0 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | asks-before-working | stuck | 3 (aa, aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| denque-iterator | asks-even-when-told | stuck | 3 (aa, aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| denque-indexof | asks-before-working | stuck | 3 (aa, aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| denque-indexof | asks-even-when-told | stuck | 3 (aa, aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| mnemonist-fixeddeque-at | asks-before-working | stuck | 3 (aa, aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-at | asks-even-when-told | stuck | 3 (aa, aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | asks-before-working | stuck | 3 (aa, aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | asks-even-when-told | stuck | 3 (aa, aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| lunr-set-toarray | asks-before-working | stuck | 3 (aa, aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| lunr-set-toarray | asks-even-when-told | stuck | 3 (aa, aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | asks-before-working | stuck | 3 (aa, aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | asks-even-when-told | stuck | 3 (aa, aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| denque-from | asks-before-working | stuck | 3 (aa, aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| denque-from | asks-even-when-told | stuck | 3 (aa, aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| mnemonist-fixeddeque-includes | asks-before-working | stuck | 3 (aa, aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-includes | asks-even-when-told | stuck | 3 (aa, aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| lunr-equals | asks-before-working | stuck | 3 (aa, aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| lunr-equals | asks-even-when-told | stuck | 3 (aa, aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |

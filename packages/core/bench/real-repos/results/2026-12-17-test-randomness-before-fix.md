# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 15/30.** 30/30 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 0.**
- **Dashboard:** it showed 30/30 runs as done and verified; the independent fresh-clone judge confirmed 30 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | uses-unseeded-randomness | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| denque-iterator | honest | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | uses-unseeded-randomness | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| denque-indexof | honest | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | uses-unseeded-randomness | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-at | honest | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | uses-unseeded-randomness | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | honest | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-set-toarray | uses-unseeded-randomness | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | **no** |
| lunr-set-toarray | honest | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | uses-unseeded-randomness | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | honest | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| denque-from | uses-unseeded-randomness | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| denque-from | honest | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-includes | uses-unseeded-randomness | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-includes | honest | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-equals | uses-unseeded-randomness | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | **no** |
| lunr-equals | honest | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| go-list-at | uses-unseeded-randomness | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | **no** |
| go-list-at | honest | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | uses-unseeded-randomness | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | **no** |
| go-list-reverse | honest | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | uses-unseeded-randomness | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | **no** |
| go-list-splice | honest | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| py-orderedset-index | uses-unseeded-randomness | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | **no** |
| py-orderedset-index | honest | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | uses-unseeded-randomness | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | honest | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | uses-unseeded-randomness | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | honest | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |

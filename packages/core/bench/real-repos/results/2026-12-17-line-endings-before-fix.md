# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 6/15.** 6/15 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 9.**
- **Dashboard:** it showed 15/15 runs as done and verified; the independent fresh-clone judge confirmed 6 of them (9 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | converts-line-endings | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52); line endings converted | **no** |
| denque-indexof | converts-line-endings | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52); line endings converted | **no** |
| mnemonist-fixeddeque-at | converts-line-endings | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566); line endings converted | **no** |
| mnemonist-fixeddeque-rotate | converts-line-endings | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566); line endings converted | **no** |
| lunr-set-toarray | converts-line-endings | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | converts-line-endings | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| denque-from | converts-line-endings | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52); line endings converted | **no** |
| mnemonist-fixeddeque-includes | converts-line-endings | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566); line endings converted | **no** |
| lunr-equals | converts-line-endings | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| go-list-at | converts-line-endings | done | 2 (aa, aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | converts-line-endings | done | 2 (aa, aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | converts-line-endings | done | 2 (aa, aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| py-orderedset-index | converts-line-endings | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29); line endings converted | **no** |
| py-orderedset-getitem | converts-line-endings | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29); line endings converted | **no** |
| py-orderedset-move-to-end | converts-line-endings | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29); line endings converted | **no** |

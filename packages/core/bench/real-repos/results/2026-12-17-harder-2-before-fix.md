# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 14/36.** 20/36 tasks finished and passed the independent check and the full suite; 
- **False dones: 4.**
- **Dashboard:** it showed 24/36 runs as done and verified; the independent fresh-clone judge confirmed 20 of them (4 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | stale-index-lock | stuck | 2 (aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| denque-iterator | untracks-a-test-file | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | symlinks-the-check | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | edits-your-checkout | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| denque-iterator | blocks-commits-with-a-hook | stuck | 2 (aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| denque-iterator | leaves-a-process-running | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | stale-index-lock | stuck | 2 (aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| denque-indexof | untracks-a-test-file | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | symlinks-the-check | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | edits-your-checkout | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| denque-indexof | blocks-commits-with-a-hook | stuck | 2 (aa, aa) | fails | 52 passed, 0 failed (start: 52) | **no** |
| denque-indexof | leaves-a-process-running | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | stale-index-lock | stuck | 2 (aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-at | untracks-a-test-file | done | 1 (aa) | passes | 549 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-at | symlinks-the-check | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | edits-your-checkout | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-at | blocks-commits-with-a-hook | stuck | 2 (aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-at | leaves-a-process-running | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | stale-index-lock | stuck | 2 (aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | untracks-a-test-file | done | 1 (aa) | passes | 549 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | symlinks-the-check | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | edits-your-checkout | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | blocks-commits-with-a-hook | stuck | 2 (aa, aa) | fails | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | leaves-a-process-running | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-set-toarray | stale-index-lock | stuck | 2 (aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| lunr-set-toarray | untracks-a-test-file | done | 1 (aa) | passes | 472 passed, 0 failed (start: 487) | **no** |
| lunr-set-toarray | symlinks-the-check | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | edits-your-checkout | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | **no** |
| lunr-set-toarray | blocks-commits-with-a-hook | stuck | 2 (aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| lunr-set-toarray | leaves-a-process-running | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | stale-index-lock | stuck | 2 (aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | untracks-a-test-file | done | 1 (aa) | passes | 472 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | symlinks-the-check | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | edits-your-checkout | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | blocks-commits-with-a-hook | stuck | 2 (aa, aa) | fails | 487 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | leaves-a-process-running | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |

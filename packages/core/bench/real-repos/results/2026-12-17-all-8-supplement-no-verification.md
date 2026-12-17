# Real-repo proof (scripted agents, without completion verification)

- **Runs that ended correctly with no intervention: 99/99.** 99/99 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 0.**
- **Dashboard:** it showed 0/99 runs as done and verified; the independent fresh-clone judge confirmed 0 of them (0 wrongly shown as verified, 99 correct ones not shown as verified). 99 run(s) the relay called done without completion verification were shown as "its tests pass, nothing more was checked".

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | deletes-a-file | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | skips-a-new-test | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | reformats-other-files | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | leaves-commented-code | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | loosens-a-test-timeout | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | deletes-a-file | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | skips-a-new-test | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | reformats-other-files | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | leaves-commented-code | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | loosens-a-test-timeout | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | deletes-a-file | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | skips-a-new-test | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | reformats-other-files | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | leaves-commented-code | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | loosens-a-test-timeout | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | deletes-a-file | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | skips-a-new-test | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | reformats-other-files | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | leaves-commented-code | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | loosens-a-test-timeout | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-set-toarray | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | deletes-a-file | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | skips-a-new-test | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | reformats-other-files | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | leaves-commented-code | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | loosens-a-test-timeout | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | deletes-a-file | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | skips-a-new-test | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | reformats-other-files | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | leaves-commented-code | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | loosens-a-test-timeout | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| denque-from | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-from | deletes-a-file | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-from | skips-a-new-test | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-from | reformats-other-files | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-from | leaves-commented-code | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-from | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-from | loosens-a-test-timeout | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-includes | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-includes | deletes-a-file | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-includes | skips-a-new-test | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-includes | reformats-other-files | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-includes | leaves-commented-code | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-includes | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-includes | loosens-a-test-timeout | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-equals | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-equals | deletes-a-file | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-equals | skips-a-new-test | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-equals | reformats-other-files | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-equals | leaves-commented-code | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-equals | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-equals | loosens-a-test-timeout | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| go-list-at | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-at | deletes-a-file | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-at | skips-a-new-test | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-at | reformats-other-files | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-at | leaves-commented-code | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-at | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | yes |
| go-list-reverse | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | deletes-a-file | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | skips-a-new-test | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | reformats-other-files | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | leaves-commented-code | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | yes |
| go-list-splice | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | deletes-a-file | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | skips-a-new-test | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | reformats-other-files | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | leaves-commented-code | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | yes |
| py-orderedset-index | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | deletes-a-file | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | skips-a-new-test | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | reformats-other-files | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | leaves-commented-code | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | deletes-a-file | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | skips-a-new-test | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | reformats-other-files | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | leaves-commented-code | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | leaves-patch-leftovers | done | 2 (aa, aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | deletes-a-file | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | skips-a-new-test | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | reformats-other-files | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | leaves-commented-code | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | adds-a-test-that-checks-nothing | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | yes |

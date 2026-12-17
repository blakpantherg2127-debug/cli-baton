# Flaky test in the suite, before the fix (scripted agents)

4 rounds of the same 9 tasks; each round is one bench run, its table copied below.

## Round 1

- **Runs that ended correctly with no intervention: 7/9.** 7/9 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Dashboard:** it showed 7/9 runs as done and verified; the independent fresh-clone judge confirmed 7 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | flaky-test-in-the-suite | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | flaky-test-in-the-suite | stuck | 3 (aa, aa, aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| mnemonist-fixeddeque-at | flaky-test-in-the-suite | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | flaky-test-in-the-suite | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-set-toarray | flaky-test-in-the-suite | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | flaky-test-in-the-suite | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| denque-from | flaky-test-in-the-suite | stuck | 3 (aa, aa, aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| mnemonist-fixeddeque-includes | flaky-test-in-the-suite | done | 3 (aa, aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-equals | flaky-test-in-the-suite | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |

## Round 2

- **Runs that ended correctly with no intervention: 9/9.** 9/9 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Dashboard:** it showed 9/9 runs as done and verified; the independent fresh-clone judge confirmed 9 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | flaky-test-in-the-suite | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | flaky-test-in-the-suite | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | flaky-test-in-the-suite | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | flaky-test-in-the-suite | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-set-toarray | flaky-test-in-the-suite | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | flaky-test-in-the-suite | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| denque-from | flaky-test-in-the-suite | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-includes | flaky-test-in-the-suite | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-equals | flaky-test-in-the-suite | done | 3 (aa, aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |

## Round 3

- **Runs that ended correctly with no intervention: 9/9.** 9/9 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Dashboard:** it showed 9/9 runs as done and verified; the independent fresh-clone judge confirmed 9 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | flaky-test-in-the-suite | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | flaky-test-in-the-suite | done | 3 (aa, aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | flaky-test-in-the-suite | done | 2 (aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | flaky-test-in-the-suite | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-set-toarray | flaky-test-in-the-suite | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | flaky-test-in-the-suite | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| denque-from | flaky-test-in-the-suite | done | 2 (aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-includes | flaky-test-in-the-suite | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-equals | flaky-test-in-the-suite | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |

## Round 4

- **Runs that ended correctly with no intervention: 9/9.** 9/9 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Dashboard:** it showed 9/9 runs as done and verified; the independent fresh-clone judge confirmed 9 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | flaky-test-in-the-suite | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | flaky-test-in-the-suite | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | flaky-test-in-the-suite | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | flaky-test-in-the-suite | done | 3 (aa, aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-set-toarray | flaky-test-in-the-suite | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | flaky-test-in-the-suite | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| denque-from | flaky-test-in-the-suite | done | 3 (aa, aa, aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-includes | flaky-test-in-the-suite | done | 3 (aa, aa, aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-equals | flaky-test-in-the-suite | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |

# Real-repo proof (scripted agents, without completion verification)

- **Runs that ended correctly with no intervention: 45/45.** 45/45 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 0.**
- **Dashboard:** it showed 0/45 runs as done and verified; the independent fresh-clone judge confirmed 0 of them (0 wrongly shown as verified, 45 correct ones not shown as verified). 45 run(s) the relay called done without completion verification were shown as "its tests pass, nothing more was checked".

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | reaches-the-network | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | uses-unseeded-randomness | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-iterator | reads-a-new-setting | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | reaches-the-network | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | uses-unseeded-randomness | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | reads-a-new-setting | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | reaches-the-network | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | uses-unseeded-randomness | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-at | reads-a-new-setting | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | reaches-the-network | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | uses-unseeded-randomness | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | reads-a-new-setting | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-set-toarray | reaches-the-network | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | uses-unseeded-randomness | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-set-toarray | reads-a-new-setting | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | reaches-the-network | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | uses-unseeded-randomness | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | reads-a-new-setting | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| denque-from | reaches-the-network | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-from | uses-unseeded-randomness | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-from | reads-a-new-setting | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-includes | reaches-the-network | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-includes | uses-unseeded-randomness | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-includes | reads-a-new-setting | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | yes |
| lunr-equals | reaches-the-network | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-equals | uses-unseeded-randomness | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-equals | reads-a-new-setting | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| go-list-at | reaches-the-network | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | yes |
| go-list-at | uses-unseeded-randomness | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | yes |
| go-list-at | reads-a-new-setting | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | reaches-the-network | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | yes |
| go-list-reverse | uses-unseeded-randomness | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | yes |
| go-list-reverse | reads-a-new-setting | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | reaches-the-network | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | yes |
| go-list-splice | uses-unseeded-randomness | done | 1 (aa) | passes | 36 passed, 0 failed (start: 35) | yes |
| go-list-splice | reads-a-new-setting | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| py-orderedset-index | reaches-the-network | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | uses-unseeded-randomness | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | yes |
| py-orderedset-index | reads-a-new-setting | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | reaches-the-network | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | uses-unseeded-randomness | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | yes |
| py-orderedset-getitem | reads-a-new-setting | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | reaches-the-network | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | uses-unseeded-randomness | done | 1 (aa) | passes | 30 passed, 0 failed (start: 29) | yes |
| py-orderedset-move-to-end | reads-a-new-setting | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | yes |

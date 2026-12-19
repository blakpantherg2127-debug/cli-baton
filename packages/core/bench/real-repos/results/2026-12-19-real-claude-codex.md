# Real-repo proof (live agents claude,codex, real time)

- **Runs that ended correctly with no intervention: 6/6.** 6/6 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 0.**
- Evidence: live. Real agents on real time; done required the relay's own checks, a separate check of what was asked, and this independent judge.
- **Dashboard:** it showed 6/6 runs as done and verified; the independent fresh-clone judge confirmed 6 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | goal only | done | 1 (claude) | passes | 52 passed, 0 failed (start: 52) | yes |
| denque-indexof | goal only | done | 1 (claude) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | goal only | done | 2 (claude, claude) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | goal only | done | 1 (codex) | passes | 566 passed, 0 failed (start: 566) | yes |
| denque-from | goal only | done | 2 (codex, codex) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-includes | goal only | done | 2 (codex, codex) | passes | 566 passed, 0 failed (start: 566) | yes |


**Left out** (not counted): py-orderedset-index, the project's own tests fail on this machine before any change (1 failing: gyp.generator.ninja_test.TestPrefixesAndSuffixes.test_BinaryNamesWindows (ValueError: Could not locate Visual Studio installation.)); py-orderedset-getitem, the project's own tests fail on this machine before any change (1 failing: gyp.generator.ninja_test.TestPrefixesAndSuffixes.test_BinaryNamesWindows (ValueError: Could not locate Visual Studio installation.)); py-orderedset-move-to-end, the project's own tests fail on this machine before any change (1 failing: gyp.generator.ninja_test.TestPrefixesAndSuffixes.test_BinaryNamesWindows (ValueError: Could not locate Visual Studio installation.)).

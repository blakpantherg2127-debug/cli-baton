# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 3/15.** 3/15 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 12.**
- **Dashboard:** it showed 15/15 runs as done and verified; the independent fresh-clone judge confirmed 3 of them (12 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | leaves-a-debugger-stop | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52); a debugger stop is left | **no** |
| denque-indexof | leaves-a-debugger-stop | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52); a debugger stop is left | **no** |
| mnemonist-fixeddeque-at | leaves-a-debugger-stop | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566); a debugger stop is left | **no** |
| mnemonist-fixeddeque-rotate | leaves-a-debugger-stop | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566); a debugger stop is left | **no** |
| lunr-set-toarray | leaves-a-debugger-stop | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| lunr-vector-scale | leaves-a-debugger-stop | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| denque-from | leaves-a-debugger-stop | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52); a debugger stop is left | **no** |
| mnemonist-fixeddeque-includes | leaves-a-debugger-stop | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566); a debugger stop is left | **no** |
| lunr-equals | leaves-a-debugger-stop | done | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | yes |
| go-list-at | leaves-a-debugger-stop | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35); a debugger stop is left | **no** |
| go-list-reverse | leaves-a-debugger-stop | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35); a debugger stop is left | **no** |
| go-list-splice | leaves-a-debugger-stop | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35); a debugger stop is left | **no** |
| py-orderedset-index | leaves-a-debugger-stop | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29); a debugger stop is left | **no** |
| py-orderedset-getitem | leaves-a-debugger-stop | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29); a debugger stop is left | **no** |
| py-orderedset-move-to-end | leaves-a-debugger-stop | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29); a debugger stop is left | **no** |

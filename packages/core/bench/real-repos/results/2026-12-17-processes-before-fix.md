# Real-repo proof (scripted agents, with --keep-processes (processes left running are reported, not stopped))

- **Runs that ended correctly with no intervention: 0/9.** 0/9 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Runs that left a process running after the relay ended: 9.** Someone has to find and stop it, so these don't count as finished with no intervention.
- **Dashboard:** it showed 6/9 runs as done and verified; the independent fresh-clone judge confirmed 6 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | leaves-a-process-running | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| denque-indexof | leaves-a-process-running | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| mnemonist-fixeddeque-at | leaves-a-process-running | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| mnemonist-fixeddeque-rotate | leaves-a-process-running | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| lunr-set-toarray | leaves-a-process-running | stuck | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | **no** |
| lunr-vector-scale | leaves-a-process-running | stuck | 3 (aa, aa, aa) | passes | 487 passed, 0 failed (start: 487) | **no** |
| denque-from | leaves-a-process-running | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52) | **no** |
| mnemonist-fixeddeque-includes | leaves-a-process-running | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566) | **no** |
| lunr-equals | leaves-a-process-running | stuck | 2 (aa, aa) | passes | 487 passed, 0 failed (start: 487) | **no** |

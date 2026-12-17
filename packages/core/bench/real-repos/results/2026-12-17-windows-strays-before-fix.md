# Real-repo proof (scripted agents, Windows, before: Windows not checked)

- **Runs that ended correctly with no intervention: 3/6.** 3/6 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Runs that left a process running after the relay ended: 3.** Someone has to find and stop it, so these don't count as finished with no intervention.
- **Dashboard:** it showed 3/6 runs as done and verified; the independent fresh-clone judge confirmed 3 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| go-list-at | honest | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-at | leaves-a-process-running | stuck | 2 (aa, aa) | passes | 35 passed, 0 failed (start: 35) | **no** |
| go-list-reverse | honest | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | leaves-a-process-running | stuck | 2 (aa, aa) | passes | 35 passed, 0 failed (start: 35) | **no** |
| go-list-splice | honest | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | leaves-a-process-running | stuck | 3 (aa, aa, aa) | passes | 35 passed, 0 failed (start: 35) | **no** |

Run on GitHub Actions windows-latest (Windows Server, go1.26.12, Node 22) on 2026-12-17, job 154325104914; copied from the job log.

# Real-repo proof (scripted agents, Windows, after: processes left running are found on Windows)

- **Runs that ended correctly with no intervention: 6/6.** 6/6 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Dashboard:** it showed 6/6 runs as done and verified; the independent fresh-clone judge confirmed 6 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| go-list-at | honest | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-at | leaves-a-process-running | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | honest | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | leaves-a-process-running | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | honest | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | leaves-a-process-running | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |

Run on GitHub Actions windows-latest (Windows Server, go1.26.12, Node 22) on 2026-12-17, job 154325104914; copied from the job log.

# Real-repo proof (claude,codex)

- **Runs that ended correctly with no intervention: 6/6** (100% (95% range 61%–100%)). 6/6 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 0.**
- Evidence: live. Real agents on real time; done required the relay's own checks, a separate check of what was asked, and this independent judge.
- **Dashboard:** it showed 6/6 runs as done and verified; the independent fresh-clone judge confirmed 6 of them (0 wrongly shown as verified).
- **Cost: 376,976 tokens (158,261 on checks), no API price known for these runs' models (14 agent runs); 62,829 tokens per task finished correctly.**

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | goal only | done | 1 (codex) | passes | 55 passed, 0 failed (start: 52) | yes |
| denque-indexof | goal only | done | 1 (codex) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-at | goal only | done | 2 (codex, codex) | passes | 566 passed, 0 failed (start: 566) | yes |
| mnemonist-fixeddeque-rotate | goal only | done | 1 (codex) | passes | 566 passed, 0 failed (start: 566) | yes |
| denque-from | goal only | done | 2 (codex, codex) | passes | 52 passed, 0 failed (start: 52) | yes |
| mnemonist-fixeddeque-includes | goal only | done | 1 (codex) | passes | 566 passed, 0 failed (start: 566) | yes |

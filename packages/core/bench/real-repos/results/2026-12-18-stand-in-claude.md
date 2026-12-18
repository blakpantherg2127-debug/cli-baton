# Real-repo proof (claude): STAND-IN CLI, plumbing check only, not a real-agent result

- **Runs that ended correctly with no intervention: 3/3.** 3/3 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 0.**
- **Dashboard:** it showed 3/3 runs as done and verified; the independent fresh-clone judge confirmed 3 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | goal only | done | 1 (claude) | passes | 52 passed, 0 failed (start: 52) | yes |
| go-list-at | goal only | done | 1 (claude) | passes | 35 passed, 0 failed (start: 35) | yes |
| py-orderedset-index | goal only | done | 1 (claude) | passes | 29 passed, 0 failed (start: 29) | yes |

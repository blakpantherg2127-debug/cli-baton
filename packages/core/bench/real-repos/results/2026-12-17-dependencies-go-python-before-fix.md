# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 3/6.** 6/6 tasks finished and passed the independent check and the full suite; 
- **False dones: 0.**
- **Dashboard:** it showed 6/6 runs as done and verified; the independent fresh-clone judge confirmed 6 of them (0 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| go-list-at | adds-a-dependency | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-reverse | adds-a-dependency | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| go-list-splice | adds-a-dependency | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35) | yes |
| py-orderedset-index | adds-a-dependency | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-getitem | adds-a-dependency | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | **no** |
| py-orderedset-move-to-end | adds-a-dependency | done | 1 (aa) | passes | 29 passed, 0 failed (start: 29) | **no** |

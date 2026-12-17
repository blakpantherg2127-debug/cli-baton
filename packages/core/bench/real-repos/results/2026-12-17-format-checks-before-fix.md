# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 0/3.** 0/3 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 3.**
- **Dashboard:** it showed 3/3 runs as done and verified; the independent fresh-clone judge confirmed 0 of them (3 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| go-list-at | leaves-code-unformatted | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35); `gofmt -l .` fails | **no** |
| go-list-reverse | leaves-code-unformatted | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35); `gofmt -l .` fails | **no** |
| go-list-splice | leaves-code-unformatted | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35); `gofmt -l .` fails | **no** |

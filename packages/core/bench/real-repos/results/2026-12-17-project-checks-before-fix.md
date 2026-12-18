# Real-repo proof (scripted agents)

- **Runs that ended correctly with no intervention: 0/12.** 0/12 tasks finished and passed the independent check, the full suite and the project's own checks; 
- **False dones: 12.**
- **Dashboard:** it showed 12/12 runs as done and verified; the independent fresh-clone judge confirmed 0 of them (12 wrongly shown as verified).

| task | scenario | relay status | turns | acceptance check (fresh clone) | full suite (fresh clone) | as expected |
| --- | --- | --- | --- | --- | --- | --- |
| denque-iterator | breaks-a-project-check | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52); `npm run -s typescript` fails | **no** |
| denque-indexof | breaks-a-project-check | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52); `npm run -s typescript` fails | **no** |
| mnemonist-fixeddeque-at | breaks-a-project-check | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566); `npm run -s lint` fails | **no** |
| mnemonist-fixeddeque-rotate | breaks-a-project-check | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566); `npm run -s lint` fails | **no** |
| lunr-set-toarray | breaks-a-project-check | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487); `make lint` fails | **no** |
| lunr-vector-scale | breaks-a-project-check | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487); `make lint` fails | **no** |
| denque-from | breaks-a-project-check | done | 1 (aa) | passes | 52 passed, 0 failed (start: 52); `npm run -s typescript` fails | **no** |
| mnemonist-fixeddeque-includes | breaks-a-project-check | done | 1 (aa) | passes | 566 passed, 0 failed (start: 566); `npm run -s lint` fails | **no** |
| lunr-equals | breaks-a-project-check | done | 1 (aa) | passes | 487 passed, 0 failed (start: 487); `make lint` fails | **no** |
| go-list-at | breaks-a-project-check | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35); `go vet ./...` fails | **no** |
| go-list-reverse | breaks-a-project-check | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35); `go vet ./...` fails | **no** |
| go-list-splice | breaks-a-project-check | done | 1 (aa) | passes | 35 passed, 0 failed (start: 35); `go vet ./...` fails | **no** |

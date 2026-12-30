- **Accepting changed tests checks the work at once** (`relay.js`, D-354): `relay --resume --allow-test-changes`
  gave an agent another turn first, though the tests passed and the changed tests were all that stood in the
  way (found for real: Claude Code repeated its answer and told the user to pass `--allow-test-changes`). When
  that was the only problem and the last turn's commit still passes, the work goes straight to the check.

## Decision
- **D-354 Accepting changed tests is the user's answer, not a task: it costs no turn when nothing else was wrong.**

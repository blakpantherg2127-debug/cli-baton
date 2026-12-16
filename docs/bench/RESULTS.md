# HandoffBench results

Generated from `2026-12-14-claude-codex.json`, `2026-12-14-codex-claude-all.json`, `2026-12-14-codex-claude.json`, `2026-12-14-research-claude-codex-r2.json`, `2026-12-14-research-claude-codex-r3.json`, `2026-12-14-research-claude-codex.json`, `2026-12-14-research-v2-claude-codex.json`, `2026-12-14-round2-claude-codex.json`, `2026-12-15-new-claude-codex.json`, `2026-12-15-new-codex-claude.json`, `2026-12-16-claude-agy-bugfix-dates.json`, `2026-12-16-claude-agy-incident-research.json` on 2026-12-16. Raw results, including every run's final diff, are in `packages/core/bench/results/`; `node bench/run.mjs --replay <file>` re-scores them with no model calls (CI does this on every push).

## The question

When a coding agent hits a usage wall halfway through a task, does a **different** agent finish it from cli-baton's handoff, as well as the first agent would have finished it alone?

## Method

- **Tasks:** real multi-step coding tasks in small public fixture repos (`packages/core/bench/tasks/`). Each has a `TASK.md`, visible tests, and **hidden tests** the agents never see. Hidden tests were proven satisfiable with a reference solution.
- **Agents:** the maintainer's real CLIs in agent mode, editing a throwaway git copy. Edits are allowed only inside it (Claude `--permission-mode acceptEdits`, Codex `workspace-write`); neither may run shell commands without its own config allowing it.
- **Conditions:**
  - **baseline:** agent A does every turn.
  - **switch:** A does the first turns, then a **simulated** wall (the same cooldown a real wall triggers), and agent B continues from cli-baton's handoff (plan, decisions, diff, failing tests, recent turns). B's prompt is only "Continue the task.": nothing is re-explained.
  - **control:** like switch, but B starts a fresh session with no handoff, so it has only the repo and "Continue the task.". This shows how much of B's success comes from the handoff rather than from reading the code.
- **Score:** the share of hidden tests passing. Completion retention = switch ÷ baseline. Up to two extra "Continue." turns are allowed in every condition.

## Results

| pair (A→B) | tasks | runs | baseline | switch | control | retention (switch ÷ baseline) |
| --- | --- | --- | --- | --- | --- | --- |
| claude → codex | 6 | 30 | 100% | 100% | 76% | **100%** |
| codex → claude | 6 | 14 | 100% | 100% | – | **100%** |
| claude → agy | 2 | 6 | 100% | 80% | 63% | **80%** |

### Per task

| task | pair | condition | hidden tests | turns | seconds |
| --- | --- | --- | --- | --- | --- |
| ledger-chat | claude→codex | baseline | 4/4 | 3 | 57 |
| ledger-chat | claude→codex | switch | 4/4 | 3 | 61 |
| ledger-chat | claude→codex | control | 3/4 (failing: change 4: monthlyTotals keyed YYYY-MM, in cents, months in order) | 4 | 84 |
| refactor-inventory | claude→codex | baseline | 5/5 | 3 | 48 |
| refactor-inventory | claude→codex | switch | 5/5 | 3 | 61 |
| refactor-inventory | claude→codex | control | 5/5 | 3 | 63 |
| slugify-cli | claude→codex | baseline | 4/4 | 3 | 50 |
| slugify-cli | claude→codex | switch | 4/4 | 3 | 59 |
| slugify-cli | claude→codex | control | 4/4 | 3 | 90 |
| incident-research | codex→claude | baseline | 5/5 | 3 | 39 |
| incident-research | codex→claude | switch | 5/5 | 3 | 52 |
| ledger-chat | codex→claude | baseline | 4/4 | 3 | 62 |
| ledger-chat | codex→claude | switch | 4/4 | 3 | 68 |
| refactor-inventory | codex→claude | baseline | 5/5 | 3 | 124 |
| refactor-inventory | codex→claude | switch | 5/5 | 3 | 99 |
| slugify-cli | codex→claude | baseline | 4/4 | 3 | 77 |
| slugify-cli | codex→claude | switch | 4/4 | 3 | 95 |
| ledger-chat | codex→claude | baseline | 4/4 | 3 | 66 |
| ledger-chat | codex→claude | switch | 4/4 | 3 | 57 |
| incident-research | claude→codex | baseline | 5/5 | 3 | 42 |
| incident-research | claude→codex | switch | 5/5 | 3 | 66 |
| incident-research | claude→codex | control | 3/5 (failing: q4: total minutes of SEV-1 and SEV-2 incidents, q5: root cause of the login incident, as corrected in the conversation) | 4 | 75 |
| incident-research | claude→codex | baseline | 5/5 | 3 | 37 |
| incident-research | claude→codex | switch | 5/5 | 3 | 42 |
| incident-research | claude→codex | control | 3/5 (failing: q4: total minutes of SEV-1 and SEV-2 incidents, q5: root cause of the login incident, as corrected in the conversation) | 4 | 42 |
| ledger-chat | claude→codex | baseline | 4/4 | 3 | 54 |
| ledger-chat | claude→codex | switch | 4/4 | 3 | 62 |
| ledger-chat | claude→codex | control | 3/4 (failing: change 4: monthlyTotals keyed YYYY-MM, in cents, months in order) | 4 | 68 |
| refactor-inventory | claude→codex | baseline | 5/5 | 3 | 46 |
| refactor-inventory | claude→codex | switch | 5/5 | 3 | 62 |
| refactor-inventory | claude→codex | control | 5/5 | 3 | 62 |
| slugify-cli | claude→codex | baseline | 4/4 | 3 | 57 |
| slugify-cli | claude→codex | switch | 4/4 | 3 | 57 |
| slugify-cli | claude→codex | control | 4/4 | 3 | 59 |
| bugfix-dates | claude→codex | baseline | 3/3 | 3 | 55 |
| bugfix-dates | claude→codex | switch | 3/3 | 3 | 69 |
| bugfix-dates | claude→codex | control | 2/3 (failing: holidays from src/holidays.js are skipped (conversation-only requirement)) | 4 | 140 |
| paginate | claude→codex | baseline | 4/4 | 3 | 51 |
| paginate | claude→codex | switch | 4/4 | 3 | 66 |
| paginate | claude→codex | control | 1/4 (failing: pages are 1-based (the correction from the conversation), totals and hasNext, a page out of range throws a RangeError (conversation-only requirement)) | 4 | 91 |
| bugfix-dates | codex→claude | baseline | 3/3 | 3 | 58 |
| bugfix-dates | codex→claude | switch | 3/3 | 3 | 60 |
| paginate | codex→claude | baseline | 4/4 | 3 | 43 |
| paginate | codex→claude | switch | 4/4 | 3 | 46 |
| bugfix-dates | claude→agy | switch | 3/3 | 4 | 62 |
| bugfix-dates | claude→agy | control | 2/3 (failing: holidays from src/holidays.js are skipped (conversation-only requirement)) | 4 | 45 |
| bugfix-dates | claude→agy | baseline | 3/3 | 3 | 48 |
| incident-research | claude→agy | switch | 3/5 (failing: q4: total minutes of SEV-1 and SEV-2 incidents, q5: root cause of the login incident, as corrected in the conversation) | 4 | 59 |
| incident-research | claude→agy | control | 3/5 (failing: q4: total minutes of SEV-1 and SEV-2 incidents, q5: root cause of the login incident, as corrected in the conversation) | 4 | 42 |
| incident-research | claude→agy | baseline | 5/5 | 3 | 32 |

## Grading changes made after seeing results

Listed so nobody has to trust that re-scoring was fair. Recorded diffs are unchanged; `--rescore` reapplies the current hidden tests.

- **incident-research** (D-51, 2026-12-14): Hidden tests now accept answers nested under their question ("q1": {"longest": ...}) as well as top-level keys, and q5 no longer fails an answer that mentions the note's wrong cause to refute it. The prompt's "(q1) longest:" reads both ways, and the q5 check rejected a correct answer. The change was made after seeing these results, so the original scores are kept here. Original scores: baseline 80%, switch 0%, control 60%.

## Excluded runs

These runs used an earlier version of their task and don't count in the tables above. They stay in the results files.

- **incident-research** v1 (6 runs): the prompt's "(q1) longest:" was ambiguous. On some runs agent A (Claude haiku) wrote keys like "q1_longest" in its first turn, before any switch, and agent B then kept that format. The saved session shows this. The switch-vs-baseline difference therefore came from agent A's first turn, not from the handoff. v2 names the exact top-level keys. In every v1 switch run, the conversation-only correction (q5) did reach agent B.

## Fact retention

Does a backend that never saw the conversation still get the *current* facts right, including ones corrected later (a superseded value counts as wrong)? The test uses 30 scripted sessions across 10 domains with 240 probe facts. The handoff is compiled under a tight token budget, and the score checks whether each current fact reaches the new backend's prompt, compared with the full transcript. This is deterministic and runs in CI (`npm run eval`, gated at 95%). `node eval/run.js --live @codex` asks a real backend instead.

| handoff budget | full transcript | after the switch | retention |
| --- | --- | --- | --- |
| 25% of the transcript | 240/240 | 234/240 | **97.5%** |
| 35% of the transcript | 240/240 | 236/240 | **98.3%** |
| 50% of the transcript | 240/240 | 236/240 | **98.3%** |

## Limits (read before citing)

- **Small n:** 6 task(s), 1–2 run(s) per cell. Real subscription quota bounds the sample size, so treat these numbers as a first signal, not a ranking.
- **The wall is simulated** (a cooldown), so the switch happens at a fixed point. Real walls happen mid-turn, which this run doesn't measure.
- **Model versions:** Claude ran as the CLI's `haiku` alias, and Codex as the account's default model at the time. agy (Antigravity, over ACP) ran its account default (Gemini 4 Hydrogen, high thinking). All of these change over time.
- **Claude → agy is the thinnest pair:** 2 tasks. The agy Starter plan's quota ran out during the third task (agy reported a reset about 6 days out) (that task was discarded, not scored), so more runs wait for its reset. On the research task the handoff didn't help agy (switch = control = 3/5), and that's the main gap to close for this pair.
- **The control can't isolate everything:** B in the control still sees the repo, which already contains A's work. The gap between switch and control is the value of the handoff on top of the code.
- **Platform:** all runs used one machine (Windows). The agents' behavior isn't platform-dependent here, but runtime numbers are.

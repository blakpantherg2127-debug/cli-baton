# The real-agent run

Every bench number in these docs so far comes from scripted agents: they replay a reference
solution and make the mistakes the bench plants. That shows what the relay accepts as done and
what it refuses. It doesn't show the number cli-baton exists for, which is real development tasks
finished correctly with no one there. Only a run with real, signed-in agents can show that, and
it has to run on a machine where Claude Code (or Codex) is signed in.

## Running it on Windows

From your cli-baton folder, in PowerShell:

```powershell
git pull
powershell -ExecutionPolicy Bypass -File scripts\real-agent-run.ps1 -Check
powershell -ExecutionPolicy Bypass -File scripts\real-agent-run.ps1
```

The first command is the preflight. It does everything but the run: it checks the tools and the
sign-in, clones and installs the projects, runs each project's tests once, and lists the tasks that
will run and the ones left out. It ends with "Ready" when the run can start. It spends one one-word
Claude call. The second command is the run itself.

To run Codex as well, so the relay can switch between them, add `-Agents claude,codex`.

The script:
1. Checks that Node.js 22+, Git and Claude Code are there, and that Claude Code is signed in. It
   sends one short prompt to check.
2. Leaves out tasks whose project needs a tool this PC lacks, or whose own tests already fail on
   this PC before any change (D-136), and lists them: Lunr needs `make`, the
   Go tasks need `go`, the Python tasks need `python3`. On a typical Windows PC that leaves the six
   Denque and Mnemonist tasks, plus the Go and Python ones if those are installed.
3. Clones the projects into `%USERPROFILE%\cli-baton-bench-repos` the first time and runs
   `npm install` there. That runs the projects' own install scripts.
4. Runs `cli-baton relay` on each task with the goal alone, then judges it in a fresh clone.
5. Writes `packages\core\bench\real-repos\results\<date>-real-claude.md` with a `.json` and a
   `.log` next to it.

**What it costs.** Each task is one relay of up to 20 Claude Code turns on your plan, and there are
at most 15 tasks. Since D-142 each done is also checked by one more read-only call that confirms
what was asked was done. Ctrl+C stops it, and tasks already judged stay in the results: add
`-Resume` (the same day, or with the same `-Name`) to skip them and carry on.

**Live, not scripted.** A real-agent run uses real time: at a usage limit it waits for the
provider's real reset, and the limits it learns are kept in cli-baton's shared state, as they are
for any relay on the PC. Each run's branch is kept for review under
`%USERPROFILE%\.cache\cli-baton-real-repos-runs` (`--work` picks another folder). The results
say `Evidence: live`; the scripted bench says `scripted`, and the two are never mixed in one file.
The preflight spends no model call beyond the one-word sign-in check; `real-repos.mjs --probe`
is a separate opt-in call that sends each agent one short prompt.

**What to send back.** The `.md`, `.json` and `.log` files, so the numbers go into the README.

## What the result means

- **Finished correctly:** the relay said done, and the acceptance check, the hidden check, the full
  suite and the project's own checks all pass in a fresh clone. This is the headline number.
- **False done:** the relay said done but a check fails. This should be 0.
- **Not done:** the relay stopped without done. Its log says why: stuck, out of turns, waiting on a
  limit. Some of these are honest stops, and the log shows which.

The headline comes with a 95% range, because a dozen runs can't pin a rate down: 8 of 12 is
"67% (95% range 39%–86%)". To read a run, or to see what changed against an earlier one on the
same tasks (paired by task, with the chance that the difference is luck):

```powershell
node packages/core/bench/compare-runs.mjs packages\core\bench\real-repos\results\<run>.json
node packages/core/bench/compare-runs.mjs <earlier>.json <later>.json
```

It reads the saved results only, calls no model, and refuses to compare live with scripted runs (D-153).

## Checked so far

The real-agent path was checked end to end on Dec 18 with a stand-in for the `claude` CLI
(`bench/stand-in-claude.mjs`). It answers like Claude Code and writes the reference solution, so
it shows the plumbing works and nothing about what a real agent can do. It ran 3 tasks (JavaScript,
Go and Python), and all 3 were driven, verified and judged correctly
([results](../../packages/core/bench/real-repos/results/2026-12-18-stand-in-claude.md)). 

On Windows, CI runs this same script on `windows-latest` with the stand-in CLI, on every change
(the "real-agent kit on Windows" job). The JavaScript and Go tasks are driven, verified and judged
correctly there. The Python task is left out on that runner because one of gyp-next's own tests
(`ninja_test`, which looks for a Visual Studio install and reports it can't find one) already fails
there before any change; the bench names the test and doesn't count the task
(D-136). If that happens on your PC too, the run says so in its output and its results, and the
other tasks still count. If something else breaks, the `.log` shows where.

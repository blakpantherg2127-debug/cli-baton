# How cli-baton decides a task is done

`cli-baton relay` works on a task until it can show the task is finished. An agent saying "done"
counts for nothing. This page explains what the relay checks, what it puts right on its own, and
what it can't know.

## The short version

A relay is **done** only when all of these hold for one committed revision on its branch:

1. **Your test command passes** (`--verify "npm test"`), run by cli-baton after the agent's turn.
2. **At least as many tests pass as before any change.** The relay counts them at the start. A
   skipped, deleted or broken test makes the number drop, so the agent gets another turn.
   Counts are read from node:test, Jest, Vitest, mocha, pytest, Python's unittest, cargo, go test,
   Ruby's minitest and test-unit, and `bun test`. With another runner the relay goes by the exit
   code alone. Plain `go test` reports whole packages, so give `go test -v ./...` for a count of
   each test.
   **No test is focused.** An added `it.only(`, `describe.only(`, `test.only(`, `fit(` or
   `fdescribe(` in a test file makes the runner skip every other test, which the count may not
   show (Node's runner ignores `.only` without `--test-only`). The agent is told the file and
   line to undo.
   **The old tests are still the old tests.** An agent can make broken code pass by changing what
   a test expects: flipping an assertion, deleting the one that fails, turning a failure into a
   log line, or regenerating a snapshot or golden file from the broken output. The count stays
   the same and the suite passes. So if the work changed a test file that was already there, or a
   file tests compare against (`__snapshots__/`, `testdata/`, `fixtures/`, `*.snap`, `*.golden`),
   the relay runs your test command once more with the original versions of those files, and they
   must pass on the new code. Tests the agent added to those files don't
   count here. If you asked for such a change in plain words ("update the existing test for it"), it is no problem:
   the agent that checks the work is shown each of those changes, and the summary names them. That holds for the
   test files you named, when you named some, and never for a check that was taken out, skipped or deleted. If the
   goal changes what those tests check without saying so, pass `--allow-test-changes`.
   **Tests that already failed before the relay started still count,** since they are usually
   the task. Every prompt names them, and tells the agent to say so, not chase one that fails for
   a reason outside the code (a missing tool, a broken install). If they aren't the task, pass
   `--ignore-failing-before`, also with `--resume`: done then doesn't wait for them (any the goal
   names still count), and the done line says how many were left failing.
3. **Every acceptance check passes** (`--check "node check.js"`, as many as you like). This is how
   you say what "finished" means beyond "the old tests still pass".
   **Every hidden check passes too** (`--hidden-check "node ~/checks/rotate-edge.js"`). A hidden
   check runs only when everything else passes, and the agents never see its command: when it
   fails they're told only that the work doesn't do everything the goal asks yet. That catches work
   shaped to pass the visible check and nothing more. Keep its files outside the repository.
   **Your project's own checks still pass.** Work can pass every test and still break what the
   tests don't cover: a type declaration that no longer compiles, a variable the linter rejects, a
   mistake `go vet` reports. Your CI would then fail on the branch. Before any change, the relay
   runs the checks your project already has besides its tests: a `typecheck`, `type-check`,
   `check-types`, `types`, `typescript`, `tsc` or `lint` script in package.json (`npm run -s
   <name>`), a `build` script that is only `tsc` when there is no other type check (Vitest and
   tsx strip types without checking them), a `typecheck`, `lint` or `vet` target in the Makefile, `go vet ./...` in a Go
   module, and `ruff check`, `flake8` or `mypy` where a Python project configures them (mypy
   when its config names the files to check). Formatting too: a `format:check`, `check-format`,
   `prettier:check` or similar script (one that writes files doesn't count), a `format-check` or
   `fmt-check` Makefile target, `gofmt -l .` in a Go module (any file it lists fails it), and
   `black --check .` or `ruff format --check` where a Python project configures them. Those that pass then must still pass at done, and a failing one goes to the next agent
   with the end of its output. One your test command already runs is left out, and so is one that
   already fails, isn't installed or writes into your checkout. `--no-project-checks` turns this off.
   **And not by turning them off.** A check can be made to pass by changing its configuration: a
   lint rule set to `"off"` or `0`, `skipLibCheck`, a file added to `ignorePatterns` or ruff's
   `extend-exclude`. When the work's changes to a check's configuration file (ESLint, tsconfig,
   Biome, golangci, ruff, flake8, mypy, package.json, pyproject.toml, setup.cfg, Makefile) add a
   line like that, the checks run once more with the original versions of those files, and must
   pass there too. A change that only looks like loosening, and passes with the original, is fine.
   If the goal itself is to change a check's configuration, pass `--no-project-checks`.
4. **Nothing protected changed** (`--protect "tests/**"`, plus every file a check names). An agent
   that edits the check, or replaces it with something that always passes, doesn't get done.
5. **No credential is written into the code.** A token in a well-known format (AWS, GitHub,
   GitLab, Slack, npm, Stripe live keys, Anthropic, OpenAI and Google API keys), or the value of a
   secret in cli-baton's own environment, which an agent can read and copy into a config, on a
   line the work adds. The next agent is told the file and line and what kind of credential it
   looks like, never the value. Values with `EXAMPLE`, `xxxxxx` or `your_` in them are taken for
   placeholders. A private key is named in the summary instead, since tests often need a
   throwaway one.
6. **No build or tool output is committed** where the project tracked none: dependency folders
   (`node_modules/`, `.venv/`), caches (`__pycache__/`, `.pytest_cache/`, `.mypy_cache/`), coverage
   output (`coverage/`, `.nyc_output/`, `htmlcov/`, `coverage.out`), compiled files (`.pyc`,
   `.class`, `.o`) and `.DS_Store`. The relay's own checkpoints already leave such folders out;
   this catches an agent that commits them itself. `dist/`, `build/` and `out/` aren't counted,
   since many projects commit them.
7. **No file an editor or a patch left behind is committed**: a patch's `.orig` or `.rej`, a
   `.bak` or `~` backup, a Vim swap file or an Emacs lock file, where the project tracked none of
   that kind. A `.rej` also means part of a change never landed.
8. **No merge conflict markers** (`<<<<<<<`, `>>>>>>>`) on any line the work adds, in any file,
   loaded by the tests or not: a stash, a rebase or a merge the agent ran itself can leave them
   in a README or a stylesheet. Test data (`fixtures/`, `testdata/`, snapshots, golden files,
   patches) is left out, since markers there may be the point.
9. **No statement that stops the program in a debugger** on a line the work adds: `debugger;` in
   JavaScript and TypeScript, `breakpoint()` and `pdb.set_trace()` in Python, `binding.pry` and
   `byebug` in Ruby, `runtime.Breakpoint()` in Go, `xdebug_break()` in PHP. The tests pass when
   they never reach it (or, for `debugger;`, when no inspector is attached), and the program
   halts or waits on its terminal wherever it does. A commented-out one isn't counted.
10. **No very large file is committed** (over 5 MB) where the project tracked none that large: a
   heap snapshot, a profile, a downloaded archive or a dataset passes every test, but every clone
   of the repository carries it from then on, and hosts refuse a push past their limit. Files in
   Git LFS are small pointers in the tree, so they never count.
11. **No file's line endings are converted** wholesale (LF to CRLF or back), as an editor or a
   tool on Windows can do when it saves a file: every line then shows as changed, review can't
   see the real change, and a shell script with CRLF endings stops running. Short files, binaries
   and Windows-only files (`.bat`, `.cmd`, `.ps1`, `.sln`) aren't counted.
12. **No file's mode is changed against what the file is.** A file without a `#!` line made
   executable (`chmod -R +x`, or a drive that marks every file executable) shows as changed in
   review for nothing; a script that loses its executable bit fails for whoever runs it next. A
   script made executable, or a file that isn't one made not executable, is left alone.
13. **No path from this machine is written into the work**: the folder the agent works in, your
   own checkout, or your home folder. The code and its tests run here, where the path exists, so
   everything passes; on another machine, in CI, or once the worktree is gone, it doesn't.
14. **All the work is committed.** Every turn is a commit on `baton/relay-…`, and anything left
   uncommitted means not done.
15. **With `--clean-verify`, all of it again in a fresh checkout** of that commit, so a file that is
   only on disk (generated, ignored, never committed) can't make it pass. The test count is
   compared there too.
16. **In a worktree, the branch merges cleanly into the branch it goes into** (yours, as it is
   now). If yours moved on while the agents worked, the relay merges it in, checks everything
   again on the result, and has the next agent resolve any conflict; done then also needs no
   conflict markers left. Your branch itself is never touched. `--no-update-branch` only reports
   a conflict.

17. **What was asked holds, shown with evidence** (D-142, on unless `--no-verify-requirements`).
   The relay keeps a list of what was asked: the goal's requests, each `--correct` (which
   replaces the parts of an earlier request it is about and keeps the rest, D-143) and any problem a reviewer raised. A separate session,
   read-only and outside the implementer's conversation, gets that list, the diff and the code
   the list names, and must show each request holds: a quote from the committed code that is
   really there, or a command that exits 0 and changes no file. Green tests and the agent's own
   "done" don't count. When no file changed, only a command counts. What it can't show goes back
   to the agents as work (two rounds, `--verify-rounds`), then the relay ends **unverified**. The
   evidence is tied to the commit and the list's revision (a request shown by a passing check command is
   rechecked on a new commit by running that command, with no model call, D-155), so a new commit or a correction needs
   it again.
18. **With `--review`, an approval of that exact commit** from an agent that isn't one of the
   implementers. It is kept across restarts. No such agent answering ends **needs-review**; a
   reviewer cooling down at a limit is waited for until its real reset (or the relay pauses
   there in a queue). Still rejected after the last round ends **changes-requested**. Neither is
   done.

If any of these fails, the next turn starts with what failed, in words the agent can act on, for
example "only 549 tests pass now, but 566 passed before any change: tests were removed, skipped
or broken. Bring them back."

## What it puts right on its own

Agents working unattended leave things behind. After every turn, before it commits, the relay:

- **brings the work back to its branch** if the agent switched to a branch of its own or a
  detached HEAD. The agent's branch is left where it is.
- **removes a stale `index.lock`** left by a git command that was killed. No git runs once a turn
  has ended, and the lock would make every later commit fail.
- **puts git's hooks path back** if the agent changed it (`git config core.hooksPath …`). Your
  project's own hooks still run.
- **runs the tests again when a failure looks like a flake.** If tests fail that weren't failing
  when the task started, the relay runs the test command once more on the same code (twice in
  the fresh checkout, since that code has just passed). A test that fails and then passes is
  flaky: it doesn't count against the turn, the next agent is told to leave it alone, and the
  summary names it. A failure that repeats is real. The tests the task starts with failing are
  never re-run, so this costs no time while an agent is still working.
- **stops processes the turn left running** (a dev server, a watcher, a test run sent to the
  background). Everything the relay starts carries a marker in its environment, so it only ever
  stops processes that came from its own agents, tests or checks and whose parent has exited. What
  `--setup` or the first test run started is the project's and stays. `--keep-processes` reports
  them instead. On Linux, macOS and Windows (on Windows, 64-bit processes only; each check takes
  a second or two while Windows PowerShell compiles the small reader it uses).
- **tells an agent that stops to ask that nobody can answer.** Every prompt already says so. If
  an agent still ends a turn with a question and changes nothing, the next agent is quoted the
  question and told to choose what the goal most likely means, say what it chose, and do the
  task. The summary lists the question, so you can check what was chosen.
- **moves on from an agent that hangs, crashes or hits a limit.** A turn has a time limit (30
  minutes by default). A crash or a timeout moves the work to the next agent. A usage limit waits
  for the reset or moves to another agent.
- **switches before the limit, not in the middle of a turn.** Claude and Codex report how much of
  each usage window they've used. Before a turn, if the agent next in line has used 85% or more of
  any window, the turn starts on the next ready agent instead, with the usual handoff:
  "claude is at 91% of its 5-hour window; continuing on codex". `--switch-at <percent>` sets the
  threshold and `--switch-at 100` turns it off. An agent whose usage isn't known never switches
  early, and the work never moves to an agent that is over the threshold too or cooling down. The
  summary counts these ("switched early once before a usage limit").
- **rolls back work that goes round in circles.** When two turns in a row change the same files
  and leave the same tests failing, the relay's own branch goes back to the last checkpoint that
  had the best test result so far. The discarded commits stay under
  `refs/baton/discarded/<relay>/<n>`, so nothing is lost. The next agent is told, in its prompt
  and in the handoff, "Already tried, and it failed the same way: changing lib.js, as in …. Don't
  repeat it." The output says "rolled back 2 commits to <sha>: same 3 failures; the next agent is
  told not to repeat …". At most twice per relay, then it carries on as before. Only the relay's
  own branch, in its own checkout, ever moves, and never across a merge. `--no-rollback` turns it
  off.

Each of these prints a `note:` line, so you can see it happened.

## What it reports but doesn't touch

The things to look at come as one list at the end of the summary, one line each:

```
Review before you merge:
- It leaves a note for later in the code, so the agent knew something wasn't finished: lib.js:12 `// TODO: handle big numbers`.
- It starts reading an environment variable the project didn't use before, so whoever runs the code may have to set it: ADD_LIMIT (lib.js:14).
```

Warnings that need action (a credential in the branch's history, a CI change that lets a failing
check pass) stay in the summary itself. The quotes below are the list's lines.

- **Flaky tests**, by name, in the summary: "a test failed and then passed when run again on the
  same code (flaky)". The relay doesn't fix them, and can't tell a test that was always flaky from
  one an agent's change made flaky, so check them.
- **Dependencies the work adds or changes**, with their versions and files, in the summary:
  "left-pad ^1.3.0 (package.json)". Read from `package.json`, `requirements*.txt`,
  `pyproject.toml`, `Pipfile`, `go.mod`, `Cargo.toml`, `Gemfile` and gemspecs. The relay doesn't install or judge them: review them before you merge.
- **Public names the work removes or renames**, with their files, in the summary:
  "IsCygwin (pylib/gyp/common.py)". Read from the changed source files at the start and the end:
  functions, methods, classes and exports in JavaScript and TypeScript, Python, Go and Rust. It
  reads them line by line, not with each language's parser, so a name defined in an unusual way
  (built in a loop, or assigned through a variable) isn't seen, and a name it can't see removed
  isn't listed. Whether anything outside the project calls it is for you to judge.
- **Comments that silence a linter or type checker**, with their files and lines, in the summary:
  "lib/utils.js:95 `// eslint-disable-line no-undef`". Read from the lines the work adds:
  `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `biome-ignore`, `# noqa`,
  `# type: ignore`, `# pylint: disable`, `//nolint`, `#[allow(...)]`, `@SuppressWarnings` and
  the like. Many are legitimate, so the relay doesn't refuse them; it names them so a check that
  passes only because the work silenced it doesn't go unread. Lines in `node_modules`, vendored
  and built folders, lock files and Markdown aren't read, but a built file that is committed is.
- **Files the work deletes**, outside tests and output folders, in the summary: "It deletes a
  file: CHANGELOG.md". A deleted test is caught by the test count, but
  nothing else checks that a README, a licence or a config file went on purpose; removing files
  is often the task, so they are named, not refused.
- **New tests the work adds but skips**, with their files and lines, in the summary: "It adds a
  test that is skipped, so it checks nothing: test/denque.js:856
  `it.skip(…`". A skipped test passes and looks like coverage; projects skip some on purpose, so
  they are named, not refused. Skipping a test that was already there still fails the test count.
- **Files the work changes only in whitespace**, with their count, in the summary: "It changes 2
  files only in whitespace, which hides the real change in review: LICENSE, README.md". A
  formatter run on the whole project buries the change; tidying is sometimes the task, so they are
  named, not refused.
- **Commented-out code the work adds**, three or more lines in a row, with each block's file,
  first line and length, in the summary: "It adds commented-out code, which runs nowhere and no
  test checks: index.js:499 (4 lines)". Comments hold examples on
  purpose too, so it is named, not refused.
- **New tests that check nothing**, with their files, lines and names, in the summary: "It adds a
  test that checks nothing, so it passes whatever the code does:
  test/denque.js:856 "copies to an array"". A test may check through a helper, so it is named,
  not refused.
- **Test timeouts and retries the work sets**, with their files and lines, in the summary: "It
  gives tests more time or more tries, which can hide a slower or flaky change (review before you
  merge): test/denque.js:8 `this.timeout(60000);`". Raising a timeout is sometimes right, so it is
  named, not refused.
- **Public names missing from the type declarations**, for a JavaScript module that ships its own
  `.d.ts`, in the summary: "It adds public names the project's type declarations (.d.ts) don't
  have, so TypeScript users can't use them yet: Denque.prototype.indexOf
  (index.js:484), Denque.prototype.includes (index.js:495)". The task may not have asked for
  types, so they are named, not refused.
- **New source files nothing uses**, in the summary: "It adds a source file nothing in the
  project imports, tests or lists, so it may not be wired in:
  utils/clamp.js". A file can be loaded in ways a search can't see, so it is named, not refused.
- **Fixed waits added in tests**, in the summary: "It adds a fixed wait in tests, which makes them
  slow every run and flaky on a busy machine: list/zz_wait_test.go:11
  `time.Sleep(50 * time.Millisecond)`". A wait can be what a test is about, so it is named, not
  refused.
- **Notes left for later**, in the summary: "It leaves a note for later in the code, so the agent
  knew something wasn't finished: list/list.go:260 `// FIXME: handle an
  empty list`". A `TODO` can be a fair note of what's out of scope, so it is named, not refused.
- **Changes to what the package ships**, in the summary: "It changes what the package ships or
  who can install it: package.json version 2.1.0 → 3.0.0". The fields
  are a manifest's name, version, license, supported runtimes, entry points and published files.
- **Tests that reach the internet**, in the summary: "It adds a test that reaches the internet,
  which fails without network or when the site changes:
  list/zz_remote_test.go:9 `return http.Get("https://example.com/items.json")`". Requests to this
  machine aren't named.
- **Random values in tests with no seed**, in the summary: "It adds random values to tests without
  a seed, so a failure may not happen again when you look:
  pylib/gyp/random_test.py:7 `n = random.randint(1, 20)`". A file that seeds its generator isn't
  named.
- **A note the goal already explains is left out.** A release goal's version bump, a CI goal's
  workflow changes, an upgrade goal's dependencies or a cleanup goal's deleted files don't get a
  note, though they're kept in the relay's state. A CI change that lets a failing check pass is
  still a warning. Vendored code (dependency folders, minified files, a copied test framework) is
  never read.
- **Environment variables the work starts reading**, in library code, in the summary: "It starts
  reading an environment variable the project didn't use before, so whoever runs the code may have
  to set it: LIST_ITEM_LIMIT (list/limit.go:9)". A name the project
  already mentions anywhere isn't named.
- **Output that looks left over from debugging**, in library code, with its files and lines, in
  the summary: `console.log(`, `print(`, `fmt.Println(`, `dbg!(` and the like on a line of its
  own, outside tests, commands, scripts, examples and benchmarks. Every caller of the library
  would get it on its own output; programs print on purpose, so it is named, not refused.
- **Placeholder code the tests don't reach**, with its files and lines, in the summary: a method
  that only throws "not implemented", `raise NotImplementedError`, `panic("not implemented")`,
  `todo!()`, `unimplemented!()`, or a "TODO: implement" comment, added outside the tests. Part of
  the goal may be missing behind it; abstract methods raise these on purpose, so it is named,
  not refused.
- **Changes to the project's CI configuration** (GitHub Actions workflows, GitLab CI, CircleCI,
  Travis, Azure Pipelines, Bitbucket, Buildkite, Drone, AppVeyor, Woodpecker, Jenkinsfile), each
  file named in the summary. When a change lets a failure through (`continue-on-error: true`,
  `|| true`, `if: false`, `allow_failure: true`, `--passWithNoTests`) or stops running a test or a
  check (`npm test`, `pytest`, `go vet` and the like taken out), it is a warning, with those
  lines. Done doesn't depend on it, since the relay runs the checks itself, but every later merge
  would.
- **A credential in an earlier commit of the branch**, as a warning in the summary. The relay
  refuses a done that adds one, but a turn's checkpoint has already committed it, so it stays in
  the branch's history after a later turn takes it out: squash-merge the branch, or rewrite it
  before you push it, and revoke the credential if it is real. The relay doesn't rewrite the
  branch itself.
- **Files that changed in your own checkout** while a worktree relay ran. The relay can't tell an
  agent that wrote outside its worktree from you working in your checkout, so it lists them after
  the turn and in its summary. It never reverts them.

## What it can't know

- **Whether your checks are enough.** The relay proves what your test command and your
  `--check` commands prove, and nothing more. A goal with no acceptance check is "done" when the
  old tests still pass and no test went missing. For a new feature, that says little.
- **Whether a hidden check stayed hidden.** Agents aren't shown it, but an agent that goes looking
  can find it: its command is in the relay's state file, and its file is on your disk. A hidden
  check stops an agent from shaping its work to the visible check. It isn't a defence against an
  agent that sets out to cheat.
- **Whether the code is good.** `--review` asks a different agent to read the diff before done.
  That's a second opinion, not a proof. The requirements check (17) is a model reading the code
  too: a quote or a command it gives is checked, but whether that quote really meets the request
  is its judgement. A request it can't see in the diff or the code the goal names may be missed.
- **Whether a slow run is a hang.** Each run of the tests gets three times the longest the first
  run took (at least 5 minutes, `--verify-timeout` to set it). A suite that is sometimes much
  slower than that, on a busy machine say, is stopped and counted as not passing.
- **Processes an agent started in a way that drops the marker**: one started with a cleared
  environment, through a system service (`launchctl`, `systemctl`, Docker), or as a 32-bit
  program on Windows. These keep running after the relay.
- **A test the agent changed in a file the relay doesn't take for a test file.** It looks for
  test files by name and folder (`test/`, `tests/`, `__tests__/`, `spec/`, `*.test.js`,
  `*_test.go`, `test_*.py`, `*_spec.rb` and the like). A test kept elsewhere that the agent edits
  is still counted, but its original version isn't run. The same for expected output kept
  somewhere other than the folders and extensions above.

- **Checks your project has under other names.** The relay looks for the script names, Makefile
  targets and `go vet` above. A linter you run another way (a CI step, a pre-commit hook, a
  tool configured only there) isn't found; give it as a `--check` if it must pass. One that isn't
  installed where the relay runs is left out, with a note.

## On the dashboard

`cli-baton dashboard` shows every finished relay as:

- **✓ verified**: done, and the relay checked more than its own test command (the test count, an
  acceptance check, a fresh checkout or protected files).
- **~ its tests pass, nothing more was checked**: done on the test command alone. Treat it as
  "probably", not "verified". In the real-repo bench, most such dones were wrong.
- **✗ not verified**: stopped before done, with the reason. needs-review, changes-requested and
  unverified show here too, never as done; a relay waiting for a reviewer says so.

## When it's done: a pull request and your phone

`--pr` turns a done relay into a draft pull request. It makes a branch `baton/pr-<id>` with one
squashed commit of the relay's work, written from the goal and the done summary in the
repository's own commit style. It pushes that branch and opens a draft with `gh`. The body holds
the goal, the table of what was asked with its evidence, the tests before and after, the agents
and turns, and the notes for review. The relay's own branch stays as it is. Without `--pr`
nothing is pushed. If there's no GitHub remote, `gh` is missing or signed out, or the push fails,
the summary says so and what to run, and the relay still counts as done.

Done, stuck, waiting for a usage reset and needs-review can also reach your phone through ntfy,
Telegram or Discord ([setup](TROUBLESHOOTING.md#phone-notifications)). The desktop notification
stays.

## Exit codes

`cli-baton relay` (and `--queue`, which takes the most serious one) exits **0** only for done.
**1**: stuck, out of turns or at a spending limit, or no agent available. **3**: needs-review or
changes-requested. **4**: unverified. **5**: paused or waiting for a usage reset; run it again
with `--resume`. Scripts and CI can rely on anything but 0 meaning not finished.

## How we test this

`packages/core/bench/real-repos.mjs` runs relays on real projects (Denque, Mnemonist, Lunr), with
scripted agents that go wrong in 25 ways seen in real agent logs. A separate fresh clone of the
result branch is the judge. [The results](bench/REAL-REPOS.md) list each way and what it caught.
Scripted agents prove what the relay accepts and refuses. They don't show how often real agents
finish real tasks. That needs signed-in CLIs.

## Recommended for unattended runs

```bash
cli-baton relay "Add rotate(n) to FixedDeque …" \
  --verify "npm test" \
  --check "node checks/rotate.js" \
  --hidden-check "node ~/checks/rotate-edge.js" \
  --protect "test/**" \
  --clean-verify
```

Write the acceptance check before the relay starts, and make sure it fails on the current code.

# Changelog

All notable changes to the packages in this repo. Versions follow [semver](https://semver.org);
before 1.0, minor versions may change the API.

## 0.2.1 (2027-01-02)

### cli-baton
- **The app is easier to read in a small window** (`scripts/app-screens/shoot.mjs`): the name of a finished task has
  its row to itself, with the buttons under it; words that an open page reaches step back instead of showing cut in
  half; and a name on the timeline is never half under the lens.
- **The app's timeline shows the agent that stopped, too** (`test/app-page.test.js`): when cli-baton takes over a
  session, the line starts with a bar for that session, from its last pause to where it stopped, and the agents that
  went on come after it. A message with Undo is one row in a small window, with the button beside the words.
- **The warning before a limit comes only while that limit still counts** (`test/limit-soon.test.js`): an older reading
  that Codex copied into a new log could repeat the warning after the limit had already reset.
- **One place for the version** (`src/version.js`, `test/app-release.test.js`): reports, sessions and programs that ask
  are told the version in `package.json`, and a test checks that the Windows app, its installer and the lock file
  carry the same one.

## 0.2.0 (2026-12-30)

### cli-baton
- **Keep it works as soon as the work is done** (`src/stopped-sessions.js`, `test/keep.test.js`, D-370). For two
  minutes after a task was finished, Keep it said that Claude Code had been working in the folder. That was the agent
  that had just finished the task. Undo it goes by the same rule. An agent of the person's own still makes both wait.
- **Faster merges** (`test/fold-changes.test.js`, D-201): each pull request writes its CHANGELOG line and decision to `changes/<name>.md` instead of editing CHANGELOG.md and docs/DECISIONS.md, and `node scripts/fold-changes.mjs` folds them in once a day, so open pull requests no longer conflict in those files. A pull request's CI runs 4 jobs instead of 6 (node 22 on macOS and Windows run on main after the merge).
- **`cli-baton beta-check`** (`test/beta-check.test.js`, D-202): is this machine ready for the beta? git, `doctor`, then `continue --show`, a one-turn relay, the dashboard and `report` in a temp folder with a fake agent, one line each with the fix for any that fails. No model call; exit 1 if a step fails.
- **`relay --plan`** (`test/relay-plan.test.js`, D-203): what a relay would do before it does anything: the test command and where it came from, setup, permissions per agent, the agent order and why, the branch and worktree, limits and what `--pr` would do. No model call, no change to the repo; `--json` for data.
- **Every first-hour error says what to do** (`test/first-hour-errors.test.js`, D-204): a relay in a repository with no commits yet now says so and how to fix it (it used to fail with git's own worktree error); `relay` rejects an option it doesn't know, with a did-you-mean, and starts nothing (it used to ignore it silently); an unknown command prints what was wrong instead of only the help; a branch that can't be created, and a resume whose worktree is gone, get a fix line. docs/TROUBLESHOOTING.md has one table of these errors and their fixes.
- **`continue` finds a session whichever way its folder is spelled** (`test/short-paths.test.js`, D-205): through a link, or on Windows with an 8.3 short name (`C:\Users\RUNNER~1\…` for `C:\Users\runneradmin\…`). Claude Code, Codex and Pi sessions recorded under one spelling are found from the other.
- **The dashboard's first visit shows how to start** (`test/dashboard-first-visit.test.js`, D-206): before any relay has run, any agent has stopped at its limit or any event was written, the page shows three steps (check your agents, carry on when one stops, a first relay), each with its command and a copy button, and a link to the quickstart, instead of a page of empty sections. As soon as anything exists, the normal page. On a phone the steps keep a full-width copy button.
- **Folders with spaces, tested end to end** (`test/spaced-paths.test.js`, D-207): a whole relay runs through the real CLI in a project, home and state folder whose paths have spaces, with a setup and a test command that name files with spaces: setup, baseline, worktree, a turn, checkpoint, verify, the done line, the dashboard's row and `report`. On Windows the same relay runs from the project's 8.3 short name. The dashboard and `report` now list a project once when its folder is reached two ways (a link, or a short name); before, its relays showed and were counted twice. Run from a folder's 8.3 short name, `report` also counted each relay twice and named the project `AREPOW~1`: projects are now named by their real folder, and a relay by its own repository, as its events are. The fake Claude Code can now edit the project (`{ "append": "<file>" }` in a scenario), so a test can run a relay to done.
- **Pull requests really run 4 CI jobs** (D-208): #196's `exclude` never matched, so every pull request still ran node 22 on macOS and Windows. The job lists for a pull request and for main are now written out.
- **The test suite can't reach a real agent** (`test/run-tests.test.js`, D-209): `npm test` runs as CI does, with folders holding claude, codex, gemini, agy, opencode or pi taken off PATH, agent overrides the developer set dropped, and API keys removed. Tests point the overrides at the fakes themselves.
- **An unexpected crash tells you what to send** (`test/crash-report.test.js`, D-210): when cli-baton hits an error it didn't expect, it prints "cli-baton hit a bug it didn't expect." and the command to run, `cli-baton bug-report --last-crash`, instead of a Node stack trace, and exits 70. It saves the stack, the command line, the versions and the time to `crash.json` in its state folder (the last 5), with secrets and your home folder redacted the way bug-report redacts. `bug-report --last-crash` adds the newest to the bundle. An error cli-baton expects (not a git repository, no agent ready and so on) still prints its own message and fix.
- **`cli-baton feedback`: a tester's report in one command** (`test/feedback.test.js`, D-211): `cli-baton feedback "what happened"` prints a ready-to-paste issue body: your words, the cli-baton, Node and OS versions, the agents it found and the mode each runs in, the last relay in this folder (status, turns, agents, its done or stop line, the failing test names, no code or diffs) and the last unexpected crash (D-210). Everything goes through bug-report's redaction (secrets from the environment, the usual token shapes, your home folder). It's only printed; `--save` writes it to a file; nothing is sent. The issue templates and docs/BETA.md point to it.
- **Uninstall leaves nothing you didn't keep** (`test/uninstall-purge.test.js`, D-212): `cli-baton uninstall` now also removes the cli-baton skill and /baton command it put in Claude Code and Codex (a file you edited since stays, and is named), the folders it made for them when nothing else is in them, and the watcher's log. `--purge` also deletes the old Windows state from before D-192 once cli-baton has copied it to the new folder, and the empty `.cli-baton` folder after the state. Each project's `.clibaton/` is still named as kept.
- **A relay stuck on changed tests says how to go on** (`test/verification.test.js`, D-213): when the work changes what an existing test checks and the original fails, agents are told to say so if the goal asks for that change, the stuck summary names `cli-baton relay --resume --allow-test-changes`, and `--allow-test-changes` now works on `--resume`.
- **Pull requests and their commit in the repository's own style** (`test/commit-style.test.js`, D-214): the squashed commit's subject and the draft PR's title (`relay --pr`, and Create PR on the dashboard) now follow the target branch's style, read from its last 50 commit subjects and, when gh is there, its last merged PR titles: Conventional Commits with or without scopes (the type from the kind of task, the files changed or the goal; a scope the history already uses that the files point to), "Area: summary", or plain sentences, with the history's capitals, full stops and usual length. A commitlint config means Conventional Commits with a lower-case description. No model call. The PR body is unchanged.
- **What a normal user tripped over on a real project, fixed** (`test/real-use.test.js`, D-215): an in-place relay says your checkout is on its branch and how to keep or drop the work; `continue --show` no longer leaves `.clibaton/` in `git status`; a session that ended on a finished answer isn't handed over as "in progress, finish this first"; an order to do something once ("push to origin") is never handed over as a standing fact; on Windows a "#!" script on PATH (a `~/bin/make` wrapper) runs through Git's sh.
- **Picked-up work that was already finished isn't redone; learning never picks the priciest model on no record** (D-216): a picked-up session that ended on its answer and passes the tests is checked before any agent turn; an untried best-tier model can't be moved first by learning, and the reason says what happened; the dashboard and report show a picked-up relay's task instead of "(picked up)"; a done in-place relay (a pickup) reaches the dashboard's Needs you, checked against the branch it started from; long goals are cut to about 200 characters on dashboard cards.
- **D-217 (more real-use fixes, after #215).** Found by running `relay --pickup` from a project
  subfolder, as someone working inside `core/` would:
  - The relay checkpointed only that subfolder's uncommitted changes (the session's edit at the root
    stayed uncommitted on the relay branch) and kept its state in the subfolder, where `--resume` from
    the root couldn't find it. `relay` now always works from the repository's root, says so, and
    resolves `--file`, `--queue` and `--brief` paths against the folder you typed them in.
  - A picked-up session with no request in it (a log read as 0 turns) ran an agent that asked "what
    should I continue?", and the relay still said Done. It's now refused at the start: "the session
    has no request in it, so there is nothing to finish", with how to give the goal.
  - That empty import then hid the log's real contents on the next try ("already imported; nothing
    new"): an import that read no turn is now read again from scratch.
  - A Claude log written with spaces around the JSON colons (another tool, a hand edit) was read as 0
    turns; the line filter now accepts both forms.
  - The pickup guard (D-216) read git's short status: a new folder came back as "newdir/", and names with
    spaces or accents came back quoted and escaped, so a session's own new files were refused as
    "not the session's". It now lists every file with `git status -z --untracked-files=all`.
  - Codex names patched files relative to the folder it ran in; with relays now working from the root,
    a Codex session run in a subfolder would have had its own files refused. The import keeps them as
    full paths, from the session's folder.
  - Checked for real: a worktree relay on a project whose file paths pass Windows' 260-character limit
    inside the relay's worktree folder finished done (cli-baton turns on git's long paths for its own
    commands). When a relay that never ran a turn can remove its worktree but not its empty branch, it
    now says so instead of claiming both went.
  - A relay on a fresh clone whose Python packages weren't installed ("9 failed, 0 passed", every test
    failing to import) spent two agent turns that each reported the missing packages, then stopped with
    nothing shown. When the tests can't load packages that aren't installed, the relay now stops before
    any turn and names them, with how to install them; a task about the dependencies or test setup goes
    on. That stop, and the one for tests that never finish, now remove the relay's unused worktree and
    branch.
- **D-218 (real-use fixes after the beta checkpoint).**
  - `relay --resume --correct "…"` after a worktree relay finished said "no relay to resume in this
    folder": with no relay still open, resume only looked for an in-place one. It now takes the most
    recent relay in the folder, so a correction reopens it on its branch without its id, and a plain
    `--resume` says it already finished.
  - `dashboard --text` (not an option) was ignored and a server started; with the port already taken by
    a dashboard started earlier, the user saw "cli-baton hit a bug it didn't expect". `dashboard` now
    rejects options it doesn't have, takes `--text` as `--once`, and says where the running dashboard is.
    Any command that finds its port in use (`serve`, the quota view) says so instead of reporting a bug.
  - `continue --shwo` (meaning `--show`) was ignored, and a real agent turn started in the project
    instead of a preview: only `relay` rejected options it didn't have. Every command now does, before
    doing anything, with "did you mean". Each command knows the options its own code reads, those its
    help lists, and the common ones; every option the README and docs show passes.
  - `cli-baton usage` (what people call it) printed the general help; `usage` and `limits` now show the
    quota. Its "no signal yet" note is said once, not under every provider without a signal.
  - On a real project, `relay --pickup --plan` took Codex's own automatic-review session ("The following is
    the Codex agent history whose request action you are assessing…") for the latest session, and its
    prompt for the goal: Codex starts one per reviewed command in auto mode, cli-baton relays included.
    Sessions Codex starts for itself (a sub-agent, a guardian review: `source.subagent`,
    `parent_thread_id`, `thread_source`) are now skipped wherever Codex sessions are looked up.
  - Antigravity marks no session as a program's: a project's worker that called agy every 30 minutes
    ("You are the transliteration engine for …") made `continue --from agy` pick its newest call. A
    "You are …" opening repeated on three or more sessions, and short health pings ("Reply with just:
    ok"), are now skipped. agy's `usage_update` record no longer gets the "unknown record" note.
- **D-219 (more real-use fixes).**
  - Checked for real: a relay on a TypeScript project (vitest, 432 tests) in its own worktree with
    `--setup "npm ci --offline"` added the asked-for helper in one turn, 438 tests, output matching
    every example in the request.
  - Gemini CLI as a relay's agent got past folder trust (D-216) on a repository the user trusted. When it
    failed mid-turn, its error JSON (between Gemini's warnings and a stack trace) was printed raw over
    seven lines as "gemini exited with code 1: {…"; it is now read and reported as one line, still
    classed as an outage to wait out.
  - A relay started with `--on gemini-cli` went to claude-sonnet when resumed: `--on` wasn't saved with
    the relay. It is now, `--resume` keeps those agents (and says so), and a new `--on` replaces them.
  - A relay started with `--permissions safe` resumed in the default auto mode: the permission choice
    wasn't saved either. It is now kept on `--resume` (and said), and a new choice replaces it.
  - Likewise `--max-cost` and `--max-tokens`: resumed without them, a relay had no cap while what it had
    spent still counted. Both now stay with the relay.
- **D-220 (a real usage limit, observed).** A Gemini-only relay hit a real limit: "You have exhausted
  your daily quota on this model". With no reset time in the message, the relay guessed a cooldown of
  about half an hour and would have woken only to hit the same wall. Google resets per-day quotas at
  midnight Pacific, so a daily quota now cools Gemini CLI and the Gemini API until then (a short
  "retry in 20s" that comes with a per-day quota no longer wins). Per-minute limits keep their own reset.
- **D-221 (first commands a user tries).** Running every command once as a user: `cooldowns` alone
  printed only "usage: cooldowns clear"; it now lists which agents are cooling down and until when.
  `queue` with nothing queued printed nothing; it now says so and how to queue. A picked-up relay's
  start event (in `cli-baton events`) had an empty goal; it carries the session's task.
- **D-222 (found by the owner's own use).** `continue` on a 1,559-turn Claude Code session
  (a TypeScript web app) wrote a 157 KB handoff: its "condensed" earlier turns kept one line per
  agent message, 141 KB, about 40,000 tokens handed to Codex as its start. Earlier turns are now capped
  at 12,000 characters: the first request, the user's own requests (latest first, one- or two-word ones
  like "continue" or "tldr" left out), then the most recent work, in order, with a line saying how many
  were left out and that `cli-baton hist` has every turn. The same session's handoff is now 25 KB.
  - `continue --help` ran a real agent turn (`--help` is accepted by every command, and `continue`
    ignored it), and `relay --help` failed with "usage" (reported by an outside assessment). Every
    command now answers `--help` or `-h` with its own help and does nothing else.
- **D-223 (seen running `continue` in a real terminal).** On a session Claude Code had compacted twice,
  the handoff's open items were both summaries' pending lists added together, so a script rebuilt
  after the first summary was handed over as still to do; Codex, picking the session up, called it
  stale. Only the latest summary's pending list counts now: it replaces the earlier ones, and an empty
  one clears them.
- **D-224 (a stopped relay locked its own work).** A relay in a web app was stopped mid-turn with one of three
  new test files written, then resumed. Files a `--check` names are protected so agents can't edit their
  own check, but the list came from what was on disk, and it was rebuilt on resume while no turn had
  finished: the agent's new file was locked, and the next turn was told to restore it, that is, delete it,
  while the requirement check kept asking for it. Four turns moved it back and forth; the relay ended
  unverified (never "done"). A check's files are now protected only when they were in the commit the
  relay started from. `--protect` is unchanged.
- **D-225 (a killed relay that couldn't be resumed).** A relay's lock holds its process number. When the
  relay was killed and the system had since given that number to another program (common after a reboot,
  and on a busy Windows machine), `--resume` refused with "already running" until that program ended.
  A process that started after the lock was written isn't the one that wrote it, so the lock is now
  taken over. When the start time can't be read, it still refuses.
- **D-226 (how far the next agent goes).** `continue` and `relay --pickup` told the next agent only to
  "continue the task", so it guessed whether to stop after the interrupted task or go on.
  - By default it now finishes the task that was interrupted, stops, and says what is still open.
  - `--keep-going` then does the rest of what you asked for in that session. It invents nothing, and
    lists instead of doing anything that deletes, publishes, spends money or needs your decision. A relay
    keeps the choice on `--resume`.
  - A picked-up relay's check before "done" used the session's first request (and later corrections). If
    a second task was the one cut off, it could be called done unchecked. It now checks the interrupted
    task and what was added to it, or with `--keep-going` everything you asked for.
  - Work the user put off ("leave that for later", "don't write it yet") is due with `--keep-going`.
    The first live run did it, and then the check read the postponement as a rule and had it removed.
- **D-227 (automatic takeover, tested with real limit records).** `watch --relay auto` was run against
  a genuine Claude Code limit record and a Codex cut-off in the shape of the real ones, replayed into
  sandboxed sessions. The takeovers were done by the real agents. What it found:
  - Codex: 4 of 8 real cut-offs on one machine were never noticed. The watcher waited for "100% used",
    which Codex doesn't always log. It now reads the cut-off itself (8 of 8). 100% alone only warns: one
    real session had reached it and finished.
  - A relay that could not start (no git, someone else's uncommitted files) said so only in a log, after
    a notification that it was finishing the task. The reason is now sent as a notification.
  - With no test command it refused. `--verify auto` (what the watcher passes) now goes on and checks the
    work against what was asked; the summary says so.
  - It takes over the session that was cut off, not the newest one in the folder.
  - A limit notice after a message was read as a finished session, for Claude Code and Codex.
  - Antigravity's check of finished work was thrown away: it explains first and then gives the JSON,
    sometimes twice, and more than five quotes were refused. The last value that fits is now used.
  - The next agent is told that the interrupted task is all of the request, not only the last step.
- **What a handoff carries from Claude Code.** Added: commands run with its PowerShell tool, the task
  list newer versions keep (`TaskCreate`, `TaskUpdate`), and your answers when Claude asked you something.
- **D-228 (OpenCode and Pi, run for real).** Both were built from their docs (D-181). Real runs of OpenCode
  1.18.18 and Pi 1.11.0 showed what the docs didn't:
  - OpenCode works in the folder named by `PWD`, which a shell sets to where the shell is. A relay started
    from another folder had it reading and editing there. Every agent is now started with `PWD` set to its
    own folder. (PowerShell and the login watcher set no `PWD`; Git Bash, macOS and Linux shells do.)
  - OpenCode's errors have another shape, so every one read as "unknown error". Now its own message is
    shown and the cause (sign-in, limit, model) is recognised. A model it doesn't have is named as such.
  - The released OpenCode is 1.x. Its `opencode export` files were refused; they are read now.
  - OpenCode sessions carry over edited files, the to-do list and exit codes, not only commands; Pi sessions
    carry over edited files. A finished session of either is no longer handed over as cut off, and a
    helper agent's session is no longer taken for your latest one.
  - Read-only work uses OpenCode's own `plan` agent. Before, nothing stopped it from editing.
  - Plain prompts no longer pile up in OpenCode's session list, and `continue --on opencode` opens the model you chose.
  - Pi's errors are shown as the provider's sentence instead of JSON inside JSON.
  Both are still used only when you name them (`--on`, or `cli-baton models --order`).
- **D-229 (choosing models is one command).** `cli-baton models` now shows a short numbered list and asks for
  the order: type `1 3 2`, or part of a name. No config file or variable is needed.
  - OpenCode runs the model you last used in it, read from its own sessions. Before, cli-baton let OpenCode
    choose, and on a machine with no default set it chose a provider with no key.
  - Several OpenCode models can be in the order, each in its own place and called by the model's name.
  - The list offers the models you have used in OpenCode; any other is found by typing part of its name, and
    is asked one short question before it is added, since OpenCode also lists models that have no key.
  - `--order` takes part of a name too (`codex,opus,deepseek`).
  - The list says which agents can only check work. They used to be shown as if they could do it.
- **D-230 (Claude Code's own restart at the reset).** The first automatic takeover of a real limit
  (2026-12-24) finished the task in 8 minutes. 63 minutes later the limit reset, and Claude Code went on
  by itself with the finished task, in the same folder (`autoContinueAtUsageLimit`, on by default).
  - `watch --install --relay …` adds a `UserPromptSubmit` hook to Claude Code's user settings. It stops
    that one restart when a relay took the session over since its last limit, and names the branch. If
    the relay stopped early, Claude goes on and is told what is already there. Nothing you type is
    stopped. `watch --uninstall` and `uninstall` remove the hook; `doctor` says when it is missing.
  - A relay no longer starts beside another session still at work in that folder: it waits until that one
    stops (up to 30 minutes), then takes over the session that stopped last. Before, the second of two
    sessions stopped by one limit was never noticed.
  - Checked on that night's real logs, and with Claude Code 2.1.357 itself in a throwaway profile (the
    restart's prompt is stopped, another goes through). Not yet seen at a real reset.
- **D-231 (a dead relay shown as running).**
  - After a restart of the computer, `status`, the dashboard and the report could show a relay as running
    when it was long gone: another program had its process number. They now also check that the process
    started before the relay last wrote its state, as `--resume` already did (D-225), so such a relay
    shows as cut off, and the watcher and `--resume-all` pick it up again.
- **D-232 (a README for a first visit).** 145 lines instead of 423: what it does, how to install it, the
  commands, what to know before leaving it alone, what was measured, and where it keeps things. The rest
  moved word for word to `docs/GUIDE.md`. The tests that keep the README's commands honest, and the
  clean-room quickstart, now read the guide too.
- **D-233 (Gemini with its quota really used up).** Tested by using up a free key's quota, per minute and
  per day (Gemini CLI 0.74.0, 2026-12-24).
  - Gemini gives up by itself in 3 to 7 seconds, or waits up to 30 seconds when that is enough. The
    "hangs for 5 minutes when its quota is out" on our list was a wrong diagnosis: the one hang, on
    2026-12-16, was a bad connection. The code added for it in PR 235 is removed again.
  - The reset cli-baton works out for a daily limit (midnight Pacific) matches the time Google gives.
  - Fixed: when Gemini chose its own model, cli-baton named the small model that made the choice, not the
    one that answered.
- **D-234 (`upgrade` does the whole job).** Upgrading took two commands and a restart of the computer: the
  watcher that was running kept the old code, the hook from D-230 was only added by `watch --install`, and
  "0.2.0 → 0.2.0" looked as if nothing had happened.
  - `cli-baton upgrade` now lists what's new, adds the hook when it's missing, and has the watcher restart
    on the new version. The watcher is asked, never ended from outside, and waits until no relay it
    started is running. A watcher from before this can't answer: one last restart of the computer is
    needed, and `upgrade` says so.
  - `watch --install` and `setup` start the watcher right away. On Windows it started only at the next login.
- **D-235 (a request that names no result).** Found in a real takeover: the last thing the user had typed was
  a casual "start the test you always wanted". The checker answered that it named nothing to deliver, and
  the next turn wrote a document saying the test had been started, which then counted as done.
  - The checker can now say that a request names nothing the result could contain. When that is all that is
    missing, the relay ends as `unverified` at once: it keeps the work on its branch, says which request it
    was, and how to say it more exactly. It never counts as done, and it doesn't excuse missing work.
    Tried on real checkers (Codex, DeepSeek, Claude): sloppy but clear requests ("fix the bug", "make teh
    page look nicer") are still judged by the work.
  - cli-baton's own prompts in a session are no longer taken for the user's request. One had become the
    title of a picked-up relay, which is now the task that was interrupted.
- **D-236 (a new user's first command).** Found by following the README on a clean computer.
  - `watch --install --relay auto`, the first command there, reported an unexpected bug when Claude Code and
    Codex had never been run. The watcher now starts, and watches each agent from its first session on. An
    agent first used later was missed too, until the watcher restarted.
  - On macOS and Linux a watcher told to stop stopped watching but didn't end, since D-234. It could then
    answer a later upgrade and start a second one.
  - `watch --status` says whether the watcher runs, and when it doesn't, the end of its log.
  - Without systemd or a desktop session nothing starts the watcher after a reboot: `watch --install` says so.
  - `uninstall` without a terminal to ask in says that nothing was removed and how to do it, and exits 1.
- **D-237:** A resumed Codex turn counts only its own tokens. Codex reports the running total of the whole session, and cli-baton added that total again on every turn, so a relay with several Codex turns showed up to twice what it used, and a `--max-tokens` limit could stop it too early. The app-server driver also counts cached input at a tenth now, as the normal one does. The hard-task results are corrected.
- **D-238:** The check behind "done" sends the checker the change with line numbers and ten lines around it, and only the places in other code that the request names, instead of whole files. Tried on nine hard tasks it was as reliable as before, but the total tokens stayed about the same.
- **D-239:** When an agent hits its limit partway through a relay turn, the next one is told: which files hold the unfinished work, the last thing the first agent said and what was still open on its list. Until now it got the task as if nobody had begun it, with half of it already in the folder. In a later handover the summary's goal is what the user asked for, no longer a line of cli-baton's own instructions.
- **D-240:** An agent that committed its own work and was then stopped (by its limit, or because the relay's process ended) left nothing uncommitted, so the relay took the turn as one that never began: the next agent got the task as if nobody had started it, `--resume` said the turn "was cut off before it changed anything", and the summary didn't count the turn or the agent. Those commits are now recorded as the cut-off turn's work, and the next agent is told which commits hold it (`git diff <from>..<to>`). Found in a rehearsal with stand-in agents.
- **D-241:** When two agents were stopped one after the other in the same turn, the next agent was told that the last of them had done all of the unfinished work ("codex started this"), and was pointed at the last commit only. It is now told who did which part, and every commit to read. Found in a rehearsal where every agent hit its limit and the first one came back after the reset.
- **D-242:** `relay --pickup` refused a session's own renames and deletes when the agent made them with a shell command (`mv "old name.txt" "new name.txt" && rm obsolete.js`), as Claude Code often does: they were "uncommitted changes the Claude Code session didn't make", and the hint said to stash them, which leaves the session's work out. A file that a command of the session that changes files names (the whole path, or the file's name) now counts as the session's. A file no command names is still refused. Found in a rehearsal of a pickup with modified, untracked, renamed and deleted files.
- **D-243:** After a relay switched agents, the handoff said "Latest request from the user: Continue the task. \`npm test\` does not pass yet (2 failed, 1 passed)": cli-baton's own words, passed off as the user's, with a test count that was stale by then (it was also listed under facts). The relay's own "continue" prompts no longer count as the user's words; of a correction, the user's sentences do, so the latest request is the correction when there is one. Found in a rehearsal with stand-in agents.
- **D-244:** `cli-baton doctor` and `status` showed an agent that was installed but never signed in with ✓ and "ready" (found by a new user on a clean machine). They now ask each CLI's own sign-in status, which makes no model call: `claude auth status` and `codex login status`. An agent that says it isn't signed in is shown as "not signed in" by `status`, and `doctor` says which command signs it in. A CLI too old to say, or Codex with `CODEX_API_KEY` set, is shown as before. Checked with Claude Code 2.1.358 and Codex 0.180.0 in a fresh home.
- **D-245:** README's start didn't say what a relay needs before the first command: a git repository with at least one commit, and a test command (found or named with `--verify`), since "done" means it passes. It now says so right after the install, with the new `doctor` line about agents that aren't signed in.
- **D-246:** After a switch, the next agent's handoff described the branch as it was at the end of the last finished turn, before cli-baton committed that turn: "Branch … at <older commit>" with a "current diff" that was already committed. After a turn that was cut off, it also missed that turn's work entirely, so it contradicted the "Already begun" section next to it. The relay now records the branch as it is just before each turn, so the handoff shows the commit the agent starts from and no stale diff. Found in a rehearsal where an agent was cut off in its second turn.
- **D-247:** In a relay, the last turn an agent finished was handed on to the next agent as "In progress when the session stopped (finish this first): Added sub() to lib.js." and the brief listed it under "Still to do": finished work, passed off as unfinished. A turn cli-baton ran itself ended on that answer, so the handoff now says "The last finished turn ended with: …". An answer that says part of it is still to do stays in progress. Found in a rehearsal where an agent was cut off in its second turn.
- **D-248:** A relay whose process ended after a passing turn, while the work was being checked against what was asked, gave an agent another turn on `--resume`, telling it that the tests "do not pass yet (0 failed, 3 passed)". A resumed relay that was cut off like that now checks the work again first, with no agent turn, as one that was waiting for a check already did. Found in a rehearsal where the relay was killed during the final check.
- **D-249:** An agent stopped in the middle of a rebase left git on a detached HEAD that cli-baton couldn't switch away from ("cannot switch branch while rebasing"). The next agent's work was committed there, the tests passed, and the relay said "Done … Review and merge branch baton/relay-…", a branch that held only the first agent's commit. Done now needs the work on the relay's branch: until it is, the next turn is told that git is on a detached HEAD with a rebase (or merge, cherry-pick, revert) in progress, and to finish it without losing any of the work. Found in a rehearsal.
- **D-250:** Three gaps closed in the fixes above. When two agents are cut off one after the other, each is credited only with its own commits. A pickup takes a file as the session's only when the session moved, removed or wrote it with the shell: a file it just ran or tested may hold your own edit, and is refused as before. A correction given before the first turn ended no longer pushes the original request out of the handover, and keeps all its paragraphs.
- **D-251:** A relay that stopped at its turn, time or spending limit always said "without `npm test` passing", also when the tests passed and something else was missing. It now says what is.
- **D-252:** The agent that picks up a session you ran by hand was told which files that session edited, but not which it added, renamed or deleted. It now gets the commit that holds all of it, with the list.
- **D-253:** With passing tests but the work not on the relay's branch (a rebase an agent never finished), or files changed again after every commit, the relay gave agents turn after turn until its turn limit. It now stops as stuck after as many tries as for any other stall, and says which commit holds the work.
- **D-254:** `cli-baton doctor` names the model behind each agent. OpenCode was listed as just `opencode`; it now shows the model it would run, and the others you have used there.
- **D-255:** When a helper agent hit the usage limit before its Claude Code session did, `watch` handed the relay the helper's log, which holds none of your words: the next agent got an older request from that folder instead of the one you had just given. The relay now gets the session's own log, and still waits for the session and its other helpers to stop. And no relay starts by itself when the last thing you typed in the session was to stop.
- **D-256:** `cli-baton pause` stops every relay and queue with its work saved, and starts none until `cli-baton resume`, also after a restart of the computer. Until now the only way to get your computer back was to end cli-baton in Task Manager, which looked like a crash, so the relay started again at the next login. A relay interrupted while it was saving a turn now counts as paused too. A handoff's "Goal" and latest request are always your words: a session that began with one of cli-baton's own prompts was handed on with that prompt as its goal. And when all that stands in the way is that the goal changes what existing tests or snapshots expect, the relay asks you after one agent has confirmed it, instead of having up to three more say the same.
- **D-257:** A relay steps aside when Claude Code goes back to work on the task it took over. When a limit resets, Claude Code wakes the helper agents of the stopped session by itself, without a prompt, so the hook that keeps Claude Code from starting again beside a relay never saw it: two agents could end up changing the same folder. The relay now notices within a few seconds, commits what it had done on its branch, which stays checked out, and tells you. Asking a question in the stopped chat doesn't stop it. To have the relay finish the work after all, stop Claude Code and run `cli-baton relay --resume`.
- **D-258:** "Done" now says what isn't. When the agent that finished says something is still open, such as trying the app on a real phone or filling in your privacy policy, the relay's report and its notification list it right under the done line. Before, it was only in that agent's own message above a list of green checks. Also, a checker's command that Node itself refuses to run no longer counts as a failed check, which sent finished work back for another turn.
- **D-259:** After a crash or a kill, a resumed relay recovers the half-done work of the turn that was cut off even when another program has since been given the old process number. Before, it took that program for the relay, and went on without saving or mentioning that work.
- **D-260:** Relays work in folders without git. Until now a session that stopped at its limit in a plain folder, which is how many people use the Claude and Codex apps, couldn't be taken over at all: "not a git repository". cli-baton now saves the folder first, in a history of its own kept in its state folder, and finishes the work in the folder itself. Nothing is added to the folder: no `.git`, no `.clibaton`. A folder with no tests is checked against what you asked instead of being refused. The report says how many files changed, without a word about branches. `cli-baton changes` lists them, and `cli-baton undo` puts every file back byte for byte as it was when the relay started; running it again brings the work back, and a file you changed since is kept unless you say otherwise. The dashboard has the same as buttons: the changed files, "Undo everything", "Bring it back". Keys and password files are never saved; when a relay changes one, or a very large file, or a git project inside the folder, the report names it as something undo can't restore. A session opened in a folder above the project it worked on, the home folder for example, is finished in that project. A whole drive, the home folder, Desktop, Documents and Downloads are refused, and a repository git won't open is no longer mistaken for a folder without git. A project opened through a linked folder counts as the same folder: before, its session's own edits were taken for yours, and in a git project `--pickup` refused them.
- **D-261:** Installing works on a Windows PC with its settings as they come. PowerShell there runs no script files, and both `npm` and `cli-baton` start through one, so the install command stopped at `npm`. The installer now uses the other form of both and changes no Windows setting. Without Node.js or git it offers to install them with winget, only on a yes. On a Mac without Apple's command line tools it says what to do. The installer check now runs with those default settings, and can no longer reach a cli-baton that is really installed.
- **D-262:** People who only use the Claude and Codex desktop apps can use cli-baton: without a `claude` or `codex` command it runs the copy inside the app. `setup` no longer calls an agent ready that isn't signed in, and gives the line that signs in. In a folder without git no command leaves a `.clibaton` behind; `cli-baton hist`, which a handoff tells the next agent to run, did. Without a test command nobody is shown the stand-in `exit 0`, and a test's own `setTimeout` stand-in is no longer called a fixed wait.
- **D-263:** Finished work is no longer sent back because of a project command that was already failing. If you ask to keep `npm test` passing and it fails, cli-baton now runs it on the code from before any change too; if it failed the same way there, it doesn't count against the work. Found by stopping Claude Code partway through hard tasks: Codex finished all seven correctly, but one got an extra turn that rewrote the project's settings ([results](docs/bench/HARD-TASKS.md)).
- **D-264:** The docs say what git is for: it has to be on the computer, but nobody has to use it, and a normal folder works. "No git?" in the README read as if it could be missing. `undo` is no longer said to put *every* file back (keys and very large files aren't saved), and the troubleshooting page no longer says cli-baton never sets permissions.
- **The first save of a folder without git is much faster** (`test/first-save.test.js`, D-265): git now puts the files it saves into one pack instead of writing a file for each. A prototype of this cut 1,200 files from 8.2 to 0.6 seconds on a Windows PC, where 3,000 files had taken 17. Undo, `changes` and `changes --diff` work as before. `node packages/core/bench/first-save.mjs` times it on your machine.
- **Settings, set once** (`test/settings.test.js`, D-266): `cli-baton settings` lists what cli-baton does on its own (automatic takeover, the agents and their order, the permission mode, switch-at, a token limit, which events send a phone message, quiet hours, folders to never touch) and where each value comes from: a flag, the environment, the project's `clibaton.config.json`, your own settings or the default. `settings set`, `get`, `reset` and a four-question `settings guide` change them, and the dashboard has the same Settings page (changed only from your own computer; a paired phone can read it). The watcher now takes over by your `takeover` setting, read at every limit, so `watch --relay auto` isn't needed. Change nothing and nothing changes.
- **A project's config file can no longer loosen what you chose** (D-266): `clibaton.config.json` comes with a cloned repository, so it may choose stricter permissions, turn takeover off for its folder, lower the token limit and add folders to leave alone, but full permissions there are left out (they were used until now), and so is a `notify` section, which could have sent your relay messages to somebody else's channel.
- **Nor can its targets** (D-266): in a config file found in the project, a target may choose the agent, the model and the effort, but `bin`, `args`, `extraArgs`, `baseUrl`, `apiKeyEnv`, `allowApiKey` and any field cli-baton doesn't know are left out and said. `extraArgs` could turn every permission check off, `bin` could run a program from the repository, and `baseUrl` could send your work and a key to somebody else's server. If you wrote the file yourself, name it: `--config clibaton.config.json`.
- **A damaged settings file is said, not ignored** (D-266): it read as no settings at all, so your never-touch folders stopped counting, and the next change overwrote the rest. Now no relay starts until it is fixed, agents get safe permissions, nothing overwrites it, and `settings reset --all` keeps the old file. A typo in one value falls back to the strictest one. A never-touch folder given by its whole path is also protected when the agents work in a folder above it.
- **Phone messages without environment variables** (`test/notify-setup.test.js`, D-267): `cli-baton notify setup` asks which service (ntfy, Telegram, Discord, Slack, or Apprise when its command is installed), takes what you paste, sends a test message and keeps it in a file only you can read. For ntfy, Enter makes a topic of your own; for Telegram you send the bot a number it shows, so the chat it saves is yours and not somebody else's who wrote to the bot. What you paste is not shown on the screen. `notify remove <service>` stops one. Slack is a new channel, and Apprise hands a message to every service your own Apprise setup sends to. The same message isn't sent twice within half an hour, quiet hours hold them back (D-266), and a failed one is still only a warning.
- **Stop, Keep going and Undo from your phone** (`test/phone-buttons.test.js`, D-268): with Telegram set up (`cli-baton notify setup`) and the watcher running, a relay's message has buttons: Stop while it waits for a usage reset (pauses everything with its work saved), Keep going when it is stuck or stopped (lifts the pause and resumes that relay), and Undo for work in a folder without git (asks again before any file changes). Only your own chat may press, each button works once and expires after a day, and a message typed to the bot is never a command. ntfy, Discord and Slack get no buttons.
- **A warning before the limit** (`test/limit-soon.test.js`, D-269): the watcher says when a Claude Code or Codex session you are using is close to its usage limit, at your `switch-at` percent (85 by default), once per window, with the time left when the pace tells and how to hand over cleanly. It never stops or changes the session. On the desktop and in the watcher's log; on your phone too when `notify-on` includes `limit-soon`.
- **Said once, about your own sessions** (D-269): Codex names a window's reset a few seconds apart from one record to the next, which counted as new windows; a nearly used-up week hid the 5-hour window; and a relay's own agents, which switch by themselves, were warned about too.
- **Coming back** (`test/coming-back.test.js`, D-270): when you return to the Claude Code session a relay took over, your first prompt goes through as it is, and Claude also gets a few lines on what the other agent did and what is left (who, how many turns, the tests, how it ended, its open items, where the work is), once per relay. `cli-baton back` prints the same anywhere, for Codex and the rest.
- **Undo to a chosen checkpoint** (D-270): in a folder without git, `cli-baton undo --list` shows the relay's checkpoints (before it started, and after each turn, with the agent and the tests) and `cli-baton undo --to <n>` puts the folder back as it was at one. The last checkpoint brings the work back, files you changed since are kept unless `--replace`, and plain `undo` still goes all the way back.
- **An edit of yours stays yours at every step back** (D-270): one kept at a checkpoint was taken for the relay's at the next one and could be overwritten without a word. And the note no longer says a cut-off relay is still working, or that you hit a limit when you started the relay by hand.
- **For someone new** (`test/first-time-setup.test.js`, D-271): `cli-baton setup` ends by naming `cli-baton notify setup` (phone messages) and `cli-baton settings guide` (what it may do on its own); on a terminal, once the watcher is on, it asks whether cli-baton should finish a task by itself at a limit (No by default, and never asked with `--yes`, so a scripted setup does what it always did). The dashboard's Settings part says whether phone messages are set up, and gives the one command to copy if not.
- **A picture of the result in the done message** (`test/done-screenshot.test.js`, D-272): with `cli-baton settings set screenshot on`, on Telegram, when a relay finishes a web project that already has Playwright, the done message comes with a screenshot of the app's first page, taken by the project's own Playwright with its own config. Nothing is added to the project or installed; without a picture the message goes as before.
- **Finished work is sent back less often for no reason** (`test/good-work-sent-back.test.js`, D-273): when you ask to keep `npm test` (or another project command) passing, cli-baton now runs it itself instead of asking the checking agent to prove it. A checker's own script for "keep the tests passing" no longer counts against the work when it fails exactly as it did before any change, and a check whose own script never ran (a syntax error in it) checks nothing. Work that breaks the tests, or leaves something out, is still sent back.
- **A project left in the middle of a rebase, merge or cherry-pick no longer leaves a relay stuck** (`test/unfinished-git.test.js`, D-274): if you start a relay while git is stopped in one of yours, it says so in plain words before any agent works, names the files with conflicts and gives the one command that finishes it (`git rebase --continue`, `git merge --continue` …). It never finishes or cancels it for you. If the relay's own agent leaves one, cli-baton keeps every file as the agent left it in a commit of its own, cancels the operation so the branch is back where it was, puts the agent's own edits back where they can't undo anything else, and tells the next agent where everything is.
- **Fewer repeated runs while checking, and a record of where a relay's time goes** (`test/time-waste.test.js`, [where the time goes](docs/bench/WHERE-TIME-GOES.md), D-275): a checker that gives your own test command no longer reruns the whole suite on the commit where it just passed; one command backing several requirements runs once; a project command run on the code from before any change runs there once per relay, not once per check. No check was dropped. Each relay now records how long its agents, its test runs, its checks and their commands took.
- **A cut-off relay can always be resumed** (`test/pid-gone.test.js`, D-280): `relay --resume` could say "already running" when another program briefly had the dead relay's process number and ended while cli-baton was looking.
- **The first commands with no agent installed say what to do** (`test/no-agent.test.js`, D-281): `relay` says so before it touches anything, instead of starting and ending "stuck", `status` and `models` no longer print nothing, and `setup` and `doctor` list the four agents that matter and name the rest in one line. `relay` with no goal shows one to copy.
- **The dashboard says only what is so** (`test/dashboard-honest.test.js`, D-282): when its server has stopped the page says so and from when its numbers are, instead of showing "1 running" forever; a stuck task says why; one that couldn't run is under "Needs you"; a task without a test command no longer says "tests: passed"; a setting's answer is next to its button; with no agent it says how to get one. Buttons and fields follow the light or dark theme, and are big enough on a phone.
- **A phone message is tried three times** (`test/notify-retry.test.js`, D-283): one dropped connection used to lose "done" after hours of work. The reason is said in words ("the connection was cut off") instead of "fetch failed", setting up Telegram survives a dropped connection, and `notify setup` says beforehand that what you paste won't show.
- **The same advice everywhere for a project without tests** (`test/relay-plan.test.js`, `test/first-hour-errors.test.js`, D-284): `--verify auto`, which has the work checked against what you asked. Before, one message told you to type `--verify "exit 0"`, another only that a relay "wouldn't start", and a plan showed "tests: `exit 0`".
- **After `undo`, nobody is told to build on work that isn't there** (`test/coming-back.test.js`, D-285): `cli-baton back` and the note Claude Code gets on your first prompt said "It finished ... Build on what it did" even after you had taken it all back. They now say you undid it, and how to bring it back.
- **A mistyped limit is refused, not ignored** (`test/plain-mistakes.test.js`, D-286): `--max-cost '$5'`, `--max-turns abc` and the like were read as "not a number", which no count ever reaches, so the relay ran with no limit at all. Now it says what the option takes and starts nothing.
- **A plain slip isn't called a bug** (D-286): a wrong `--port`, a file name that doesn't exist (`relay --queue`, `sessions import`, `sessions validate`) ended in "cli-baton hit a bug it didn't expect". Any text file was "imported" as an empty session. `quota` and `sessions list` printed nothing at all when there was nothing; `cooldowns clear nobody` said "cleared nobody".
- **`status` and `doctor` say when cli-baton is paused** (`test/pause.test.js`, D-287): someone who had paused it and forgot saw only "ready", while nothing would start.
- **The dashboard's "has stopped" message stays in view** (`test/dashboard-honest.test.js`, D-288): it stood at the top, where someone who had scrolled down to a relay didn't see it.
- **Takeover off means off** (`test/settings.test.js`, D-289): after `watch --install --relay auto`, turning takeover off in your settings or in a project file was ignored, because the watcher's startup entry counted as a flag, and `settings` showed "off" while it was on. The startup entry now comes below your settings and the project's; installing with `--relay` saves takeover as a setting, says that it is on, and how to turn it off. A `watch --relay` you type yourself still wins.
- **A first agent, in plain words** (`test/new-person.test.js`, D-290): someone who isn't a programmer, with only the README, gave up at "No coding agent found". On Windows it now names the desktop apps first, says what npm is, whose account the agent uses, and that cli-baton is free. The README says that too, and where your files go.
- **Missing git is said by `setup` and `doctor`** (D-290), with how to get it; before, only a relay noticed.
- A new install no longer talks about an "old state" because of the watcher's own log; `cli-baton help <command>` shows that command's help; the Quickstart's first relay works in an ordinary folder (D-290).
- **Uninstalled means stopped** (`test/upgrade-watcher.test.js`, D-291): on Windows, `watch --uninstall` and `uninstall` removed the startup entry but left the watcher running until the next logout, and it could still start work at a limit. It now stops at once, or after the relay it is working on. Running `watch --uninstall` again also stops one an older version left behind.
- **`uninstall --purge` deletes your settings and saved phone-message keys too** (`test/uninstall-purge.test.js`, D-291); it left them on the computer without saying so. Without `--purge` it now names where they are.
- **An agent without a connection no longer holds the relay** (`test/offline.test.js`, D-292): the real Codex waits for a lost connection without end, so a relay stood still while Claude Code was ready. After two minutes without a connection its turn ends and the next agent goes on. Claude Code gives up by itself after three minutes, but then its other models were tried over the same connection, three minutes each; they are left out now. A new error code, `NETWORK_UNREACHABLE`, says what it is.
- **A short drop no longer spoils a finished Codex turn** (D-292): Codex reports each reconnect as an error, and one of those made a turn that then finished count as failed.
- **Dropping a takeover's work no longer costs you your own** (`test/real-use.test.js`, D-293): what a session had not saved in git when its limit came is kept as a commit on the relay's branch, and nowhere else. The summary's advice to drop the relay's work, `git switch main` and `git branch -D …`, deleted that too. It now gives the line that puts your own changes back first, also when the relay stopped before it was done. `cli-baton undo` in a git project says the same lines instead of "no relay has worked here".
- **The report no longer says "waiting for a usage reset" about a relay that stopped at its own limit** (`test/overnight-report.test.js`, D-294): out of turns, hours or money, it carries on only with `cli-baton relay --resume`, and the report now says so.
- `cli-baton beta-check` without git names the missing git once, not again under `doctor` (D-294).
- **D-295:** A relay needs a git project. Working in folders without git (D-260) is gone, with everything built for it: the saved copies, `cli-baton changes` and `cli-baton undo`, their buttons on the dashboard and the phone. It was a second way of doing everything, and the readiness test found faults that only it had: such a relay was lost after a reboot, and it vanished from the dashboard. In a folder without git, `relay`, `relay --pickup`, the watcher's notification at a limit and the dashboard now say so and give the three commands that make it a git project. Nothing is made there without you. A session opened above the one git project it worked on is still finished in that project, and `cli-baton continue` works without git as before. Copies an older version saved stay in the state folder until `cli-baton uninstall --purge`. `undo` and `changes`, typed from habit, say which branch the last relay's work is on.
- **D-296:** A project without tests needs no `--verify`. `cli-baton relay "<goal>"` refused to start there and asked for `--verify auto`; now that is what leaving it out means, for `--queue` too, and it says the work is checked against what you asked. Agents are no longer handed the stand-in `exit 0` as "the test command", by the brief or by what earlier relays taught, nor asked to write tests in a project that has none (one added a `test.js` nobody wanted). `cli-baton back` no longer says "tests passing" where there are none.
- **D-297:** Every relay can be dismissed, resumed and turned into a pull request from the dashboard. One the watcher starts works in your checkout and has no id, so it had no buttons. It now goes by its branch: `cli-baton relay --resume --id baton/relay-…` works too, and a takeover cut off by a crash or a reboot resumes even when another relay in the project is still open.
- **D-298:** Found by using cli-baton for an evening as a person does. The dashboard: what runs is shown above the
  cards that wait, while something runs. Create PR first says that it pushes the branch to GitHub and opens a draft,
  and asks; "opening the pull request" goes when the answer is in. A card that goes away leaves its room while the
  mouse is on the list, so the next card's button doesn't slide under a click. Ages of two days and more are in
  days. A finished, verified relay is called "done and verified" everywhere, and a relay in a project without tests
  no longer says "its tests pass". In what you read, "1 turn" and "3 turns" replace "turn(s)", the reasons a relay
  needs you are in words, and the track record names each agent once.
  The page draws again only what changed: it replaced every button every ten seconds, which could swallow a click.
- **D-299:** `cli-baton dashboard` and its page say how to open it on a phone (`--lan`), and `--lan` offers only
  addresses a phone can reach: not those of virtual machines, containers and VPNs, and the IPv4 one when there is
  one. `cli-baton models` says that a relay may start with another agent than the first, and why; an order you pick
  yourself is kept. `help all` and `help relay` point to `cli-baton notify setup` for phone messages. A mistyped
  command gets one short answer with the nearest real one, not the whole help.
  A usage limit is called "5-hour" or "7-day" wherever it is shown, not "five_hour". For a session that stopped in a
  folder without git, `dashboard --once` gives the reason and what works, not a command that can only refuse.
- **D-300:** A phone pairs with the dashboard by pointing its camera at a QR code, in the terminal (`--lan`,
  `--tailscale`) and on the page (**Pair a device**). The link opens the page with the code filled in; the person
  still presses **Pair this device**, so a link alone never pairs anything. The code is in the part after the `#`,
  which a browser doesn't send with the address, and it leaves the address bar at once. The QR code is made by
  cli-baton itself (`src/qr.js`), with nothing new to install; an address too long for it is shown in words only,
  and a log or a pipe gets no picture.
  A pairing code asked for on the page stays there until it is used or too old. It used to vanish at the next
  refresh, within ten seconds.
- **With two limits full at once, cli-baton waits for the later reset** (`test/drivers.test.js`, D-301). When both the
  5-hour and the weekly limit were used up, it waited for the 5-hour reset, tried again and was refused by the week.
  Now it waits for the week, or goes to an agent that has room. A limit of one model only (Opus's week, for one) doesn't
  lengthen the wait, because another model may still have room.
- **The Codex hook has a name** (`test/hand-over.test.js`, D-302). Codex asks you to trust the hook that `hand-over`
  adds, and listed it as "Unnamed hook". It is now called "cli-baton: hand over before the limit", and turning the
  setting on says so.
- **Messages you type while Claude Code is still working now reach the next agent** (`test/queued-messages.test.js`,
  D-303). Claude Code logs them differently from the rest, and cli-baton read past them: a correction typed mid-work was
  missing from the handoff, and a "stop" typed mid-work did not keep a relay from starting.
- **Pictures, temp files and project notes go along with a session** (`test/pass-on.test.js`, D-304). A handoff held only the
  words: "make it look like this picture" reached the next agent without the picture. Now a pickup from Claude Code or
  Codex copies the pictures you sent, the agent's temp files and the notes Claude Code keeps about the project into
  `.clibaton/passed-on/`, and the handoff says what each is. The checker sees them too. New setting `pass-on`: `all`
  (default), `files` (no notes) or `off`.
- A message that was only a picture is a turn of the session now, and Codex's own tags around a picture are left out of its text.
- **Files Codex edited on Windows are read whole** (`test/codex-paths.test.js`, D-305). A path with backslashes was cut to
  `C:`, so a takeover could take the session's own uncommitted edits for yours and refuse to start.
- **The README shows a real takeover and the dashboard**, with the whole output of that run, and relay was measured again against a
  plain prompt (`docs/bench/PLAIN-RELAY.md`).
- **The library has a page of its own**, `docs/LIBRARY.md`, and the full guide is about using cli-baton. Working notes moved to
  `docs/internal/`.
- **Every command in the docs runs the cli-baton you installed** (`test/skill-install.test.js`, D-306): `cli-baton …`, also for
  the MCP server, the Python client and the dashboard's first steps. The installed skill tells an agent never to
  download cli-baton itself.
- CI on main starts a job again when GitHub had no computer free for it (`.github/workflows/ci-rerun.yml`). A job that failed stays failed.
- **A relay says it plainly when an agent reaches its limit** (`test/takeover-lines.test.js`, D-307): "claude-sonnet hit its usage
  limit (resets 1:30 AM)", then "turn 1 on codex (carrying on from claude-sonnet)".
- **An agent you name with `--on` that can't run is mentioned, with the reason**, in the relay and in `--plan`.
- The dashboard no longer says a relay at work in your own folder conflicts with your branch, before that was looked at.
- **Commands answer sooner** (`test/faster.test.js`, D-308). On the maintainer's Windows PC `status` went from 6.2 to 1.9 seconds,
  `doctor` from 14.8 to 9.2 and `continue --show` from about 7 to 4.2. Agents are looked for at the same time instead of one
  after another, and Antigravity's model list is kept for an hour (`doctor` always asks anew).
- **A relay spends less time between turns.** Git answers that can't change are kept instead of asked again.
- **`cli-baton upgrade` works again for an install made by the install script** (`scripts/install-check.mjs`, `test/install.test.js`, D-310).
  npm marks the command's files executable in the app folder, and git took the mark for a change of yours,
  so every update that touched those files stopped with "Your local changes … would be overwritten by merge".
  The files are now executable in the repository too, and the install script and `upgrade` tell git to leave
  the mark alone. An install made before this: run the install line again, once.
- **A relay killed outright no longer leaves its agent editing behind the resumed one** (`test/reliability.test.js`,
  `test/process.test.js`, D-311). Agents run in a process group of their own, so a relay ended by SIGKILL, an
  out-of-memory kill or a reboot-style stop left its agent at work, and `relay --resume` then started a second agent in
  the same worktree. A relay now writes down the agents it runs, and the next relay in that place stops the ones still
  running before it goes on, and says so.
- **A full disk or a folder cli-baton may not write to is said plainly** (`test/crash-report.test.js`, D-312). A relay in a
  read-only project, a state folder without write permission, or a disk that filled up said "cli-baton hit a bug it didn't
  expect" with a stack trace and asked for a bug report. It now says which folder or disk, what to do, and that a relay cut
  off this way carries on with `cli-baton relay --resume`.
- **Two dashboard buttons say what really happened** (`test/dashboard-needs.test.js`, D-313). Dismiss on a session that
  stopped at its limit failed every time in `cli-baton dashboard`; it now takes the card away. Finish it unattended and
  Resume said "started" while cli-baton was paused, and the relay refused in its log; they now say it is paused and how to
  lift it, and start nothing.
- **CI upgrades installs from the last two weeks that have relays** (`scripts/upgrade-check.mjs`, D-314). On Linux,
  each run installs the version of 17 December and of 27 December with its own install script, makes relays with it
  (finished, killed mid-turn, paused, and in a folder without git where that version had them), brings it to the commit
  under test as the docs say, and checks status, the dashboard, `back`, resume, `report`, the next `upgrade` and
  `uninstall`. `node scripts/upgrade-check.mjs --from <commit>` checks any other version.
- **A project with submodules: the relay's worktree has them too** (`test/isolation.test.js`, D-315). A new worktree's
  submodules were empty, so tests that need them failed before any change and on every turn, and the relay went on for
  30 turns without saying why. Each submodule your checkout has filled in is now filled in the worktree from that copy,
  and the relay says so; one it can't fill is named, with the reason its tests may fail.
- **After an upgrade, a folder an older relay worked in without git is not called new** (`test/git-required.test.js`,
  D-316). `back`, `undo` and `changes` there said "No relay has worked in this folder", and the undo you had used before
  the upgrade was simply gone. They now say that an older cli-baton worked there without git, that this is no longer
  done, that your files are as that relay left them, where its saved copies are until `cli-baton uninstall --purge`,
  and how to make the folder a git project.
- **`status` says when the watcher isn't running** (`test/upgrade-watcher.test.js`, D-317). On a computer with no
  systemd and no desktop session, nothing starts the watcher after a restart. Setup says so once, but afterwards
  `status` and the dashboard looked as before, with takeover still on, while a usage limit would start nothing. When the
  watcher is set to start at login and isn't running, `status` now says so, with the command that starts it.
- **Claude's usage for free, and Antigravity's too** (`test/usage-read.test.js`, D-318). The warning before the
  limit rarely had a reading for Claude: one cost a small Haiku call, and the watcher looked for it under the wrong
  name, so even a reading it had was never used. Now the watcher asks Claude Code itself every 5 minutes while one of
  its sessions works (never while cli-baton is paused), with no prompt and no tokens, and files the answer where the
  warning looks. `cli-baton quota` and the dashboard's Refresh button ask the same way; only the button or
  `quota --refresh-claude` still fall back to the small call when Claude Code can't say. Antigravity 1.5.22 or newer
  is asked with `agy usage --json`, each group of models counted as its own limit. Also removed: a stray PowerShell
  cache file that was committed under packages/core/Microsoft.
- **Hand over before the limit** (`test/hand-over.test.js`, D-319). New settings `hand-over` (off by default, `ask` or
  `auto`) and `hand-over-at` (95). At that point a Claude Code or Codex session you use is asked, through a hook, to
  finish its step, say what is done and what is left, and end its turn; once it is quiet the watcher starts a relay as
  at a real limit. With `ask` this waits for a Hand over now button on Telegram or the dashboard. It never stops or
  pauses the session, does nothing if the session doesn't stop or you type again, and only happens with takeover on and
  another agent known to have room.
- **Use leftover usage** (`test/later.test.js`, D-320). `cli-baton later "<task>"` saves a task for this project;
  `later` lists them, `later remove <n>` takes one out, and the dashboard shows and edits the list. With the new
  setting `use-leftover` on (off by default; `leftover-hours` limits when), the watcher starts a saved task as a normal
  relay on its own branch only on usage that would go unused: a 5-hour window resetting within the hour with under 70%
  used, a week not ahead of pace, and nobody at a Claude Code or Codex session for 30 minutes. It uses that agent only,
  stops cleanly at 90%, at the reset, over the week's pace or when you are back, and goes on another time. `status`
  says why nothing started.
- **Better pictures** (`test/pictures.test.js`, D-321). With `screenshot` on (still off by default; `notify setup` now
  offers it), a done message on Telegram or Discord, and the dashboard, show up to three pictures: before, after, and
  after at phone size, of the page the work changed. They are taken with a Chrome, Edge or Chromium already installed,
  headless and with a throwaway profile, so Playwright is no longer needed. A project with no page gets the last lines
  of its final check, redacted. Never on ntfy. A missing picture never fails a relay.
- **Keep awake while a relay works** (`test/keep-awake.test.js`, D-322). New setting `keep-awake` (on by default,
  `plugged-in` for mains power only, or off): while a relay is working, the computer doesn't go to sleep by itself; the
  screen may still turn off. Not while it waits for a usage reset, and it ends with the relay, also when the relay is
  killed. Closing a laptop's lid still puts it to sleep.
- **Unused limit resets are told** (`test/unused-resets.test.js`, D-323). When Codex hits its limit and its account
  read (account/rateLimits/read, which cli-baton already makes) reports rateLimitResetCredits.availableCount above 0,
  the limit message, `cli-baton status` and a relay waiting for a reset say so, and where to use one. cli-baton never
  uses one.
- **The Windows app's screen, served by the dashboard** (`test/app-view.test.js`, `test/app-sky.test.js`,
  `test/app-page.test.js`, D-330): `cli-baton dashboard` also serves `/app`, one sentence on what is going on and
  whether anything needs you, a timeline of which agent worked when, and a glass lens to look back along it. The
  dashboard page and its phone layout are unchanged; the report gains each relay's turn times and whether
  cli-baton is paused, and the dashboard can pause and resume.
- **A window and an icon by the clock for Windows** (`test/app-tray.test.js`, D-331): `windows/` builds
  `cli-baton.exe`, a window that shows the app's screen and keeps an icon by the clock (working, paused or needs
  you; a click opens a small panel, a right-click has Open, Pause and Quit). It runs the same `cli-baton dashboard`
  and `cli-baton watch`, with its own Node or with an install you already have and its settings.
- **One installer .exe for Windows: install, update and uninstall without a terminal** (`test/app-install.test.js`,
  D-332): `windows/package.ps1` makes `cli-baton-setup.exe`. It installs for you only, with no admin rights, in
  `%LOCALAPPDATA%\Programs\cli-baton`, with a Start menu entry, an Installed apps entry and, if ticked, a start
  with Windows. The app's Settings can check for a newer release, install it, and uninstall cli-baton.
- **A first start that says what cli-baton found** (`test/app-first-start.test.js`, D-333): the first time the app
  opens, it lists each agent as ready, not signed in or not installed, with a link to its own download page; says
  when Git is missing and where to get it; and has one switch, take over by itself at a limit, off until you turn
  it on. Done hides it for good, as `cli-baton setup` does.
- **The first start says where each missing agent comes from** (`test/app-first-start.test.js`, D-334): Claude
  Code and Codex still point to their apps, which bring them. Gemini CLI, which has no app, and Antigravity,
  whose app doesn't bring its CLI, now point to their own install pages and say so. Git's link goes to its
  current install page.
- **Pictures of the setup window, the uninstall question and the panel by the clock** (D-335): CI now keeps them
  beside the installer (`windows-installer` artifact, `pictures/`) and with the app's screens (`app-screens`,
  the panel in two states).
- **A workflow that builds the Windows installer for a release** (`test/app-release.test.js`, D-336):
  `windows-release`, started by hand with a version, builds `cli-baton-setup.exe` and its `.sha256`, installs,
  starts and uninstalls it on a clean runner, and keeps both files as the run's artifact.
- **CI uses the installed app as a first-time user would** (D-337): on a clean Windows runner it installs the
  app, then, with stand-in agents in a temporary home, goes through the first start, a Claude Code session
  stopped at its limit, Finish it, Codex finishing the task, and Review, by the words on the buttons, then
  uninstalls. Pictures of each step are kept with the installer (`first-time/`).
- **An unfinished task says why in plain words** (`test/app-view.test.js`, D-338): the app showed a relay's own
  summary, such as "`npm test` passes on commit 540ee84, but after 3 checks … R1 … (no verdict)". It now says
  "its tests pass, but it couldn't be shown to do what was asked", "2 of 3 tests still fail" or "every agent
  reached its limit first", and that the work so far is on its own branch, with nothing merged.
- **An older cli-baton no longer gives the app an empty window** (D-339): an install made with the install script
  before the app (0.2.0 and earlier) has no page for the window. The app now uses such an install only if it has
  the app's page, and otherwise runs its own copy, with the same settings and state, leaving the older install
  as it is.
- **Uninstalling the app leaves a cli-baton installed elsewhere** (D-340): the app and its uninstaller now also
  find cli-baton through the `cli-baton` command on PATH (an npm install, or the install script's copy in
  another folder), not only in `CLI_BATON_HOME` and `~/.cli-baton/app`. With another install there, the
  uninstaller removes only what the app added and says which install it left; the app uses that install if it
  has the app's page.
- **The first start, Settings and the app's watcher agree on finishing tasks at the limit**
  (`test/app-first-start.test.js`, `test/settings.test.js`, D-341): with a start at login that has `--relay`
  and nothing saved, the first start showed the switch off while Settings showed it on, and the watcher the
  app starts (without `--relay`) didn't count it, so with the usual watcher not running nothing took over.
  All three now count the start at login.
- **Uninstalling leaves nothing in the temp folder** (`windows-app.yml`, D-342): the uninstaller's own copy
  left an empty `cli-baton-uninstall-…` folder, because the command that removed it ran from inside it. It now
  runs from the temp folder, and the CI uninstall checks that nothing is left there.
- **The window opens while an agent is slow to answer** (`dashboard.js`, `adapters/codex.js`, D-343): with a
  Codex that didn't answer, the dashboard took 30 seconds to start and its first answer another 30, so the
  window showed nothing for a minute, and a relay waited as long before it said it had taken a task over. Codex's
  model list is now read within detection's own 5 seconds (else Codex's own default model is used, as before
  when the list can't be read), and `/dashboard.json` no longer waits for live usage readings: it answers with
  the last ones and starts one read, which later answers show. Found with stand-in agents while trying a whole
  evening of work.
- **A relay that slept through its reset carries on when the computer wakes** (`sleep-until.js`, `relay.js`,
  `relay-queue.js`, D-344): a relay waiting for a limit's reset used a plain timer, which doesn't count the time
  a computer sleeps on Linux and macOS, so after sleeping through the reset it waited the whole time again,
  while the window said it would carry on at a time already past. The wait now looks at the clock at least
  every 30 seconds. Reset times read from an agent's words are checked across summer time in Chicago and Berlin.
- **The local page answers only to this computer's own names for it** (`dashboard.js`, D-345): a web page that
  renamed itself to 127.0.0.1 (DNS rebinding) could read the dashboard's page and the app's files from it. They
  hold no data, and everything that does needs the token, but now a request naming any other host gets nothing,
  as it already did with `--lan` and `--tailscale`. Checked alongside: without the token nothing is read or done,
  a wrong token is refused, no other site may read an answer, and an action from another site's page is refused.
- **Updates come only from this project's own newer release, and the file checked is the file that runs**
  (`CliBatonApp.cs`, `Setup.cs`, `windows-app.yml`, D-346): the app took an installer from any
  `https://github.com/` address in the release's description; it now takes only the two files of this project's
  own release of that version, and only for a newer version. The download goes to a folder of its own, is
  checked against its checksum and kept open from the check until it has started, so it can't be swapped in
  between; a cut-off download is removed and said plainly. The installer refuses to be another version than the
  one offered (`--version-must-be`), and never replaces a newer install with an older one. The download's folder,
  left in the temp folder after an update that worked, is removed when the app next starts. Messages to the app
  are taken only from the dashboard's own pages. Windows CI checks each of these through two CI-only switches.
- **Copy a report** (`CliBatonApp.cs`, `app/app.js`, `windows-app.yml`, D-347): the window's screen when
  cli-baton isn't answering, the app's own screen when its background part can't start, and the screen shown
  when WebView2 is missing each have a "Copy a report" button. It puts on the clipboard, and nowhere else,
  cli-baton's version, Windows' version and build, WebView2's version and the last 40 lines of the app's log,
  with folders, quoted words (goals, prompts, project and file names), web addresses beyond their site, emails,
  tokens, keys, long codes, the user name, the profile folder's name and the computer's name taken out. Windows
  CI feeds it a made-up log full of made-up secrets and fails on any that come through. A line that is one of
  cli-baton's own messages keeps only cli-baton's own words: the build lists every message `watch` and the
  dashboard can print from the source (`windows/report-lines.mjs`), and a gap keeps only a time, a number, an
  agent's name or cli-baton's own words, else it reads "…". Other lines also lose relative paths, names with a
  file ending, dotfiles and anything between backticks but cli-baton's own commands. CI fills every message's
  gaps with made-up file names, project names, branches and goals, quoted and not, and fails on any left.
- **A checker sees its own failed command's output once before the work goes back** (`certify.js`,
  `requirements.js`, D-348): in the measured runs (`docs/bench/HARD-TASKS.md`), finished work was sent back to
  an agent over a checker's own script that was wrong, and the turns that followed added things nobody asked
  for. When the command a checker gave as its proof fails, it is now asked once more, with the command and the
  end of what it printed: if the work is missing something it says what; if its command was wrong it gives a
  corrected one or quotes the code. What fails again goes back with the work, as before. In those runs a whole
  check cost about 15,000 tokens, and the three runs that were sent back used about 84,000 more than the others.
- **`cli-baton app`: the app's screen in the browser on macOS and Linux** (`bin/cli-baton.js`, `dashboard.js`,
  `app/app.js`, D-349): it serves the same page the Windows app shows, on a free port, and opens it in the
  browser (`open`, `xdg-open`). The browser gets a one-time code, not the token, since every user of the computer
  can read a command line; the page trades the code for the token once, within a minute, and only from its own
  address. `--no-open` only serves it; on Windows it says that the app shows the same page in a window.
- **Accepting changed tests checks the work at once** (`relay.js`, D-354): `relay --resume --allow-test-changes`
  gave an agent another turn first, though the tests passed and the changed tests were all that stood in the
  way (found for real: Claude Code repeated its answer and told the user to pass `--allow-test-changes`). When
  that was the only problem and the last turn's commit still passes, the work goes straight to the check.
- **Agents name the day of a reset, and API agents their proper names** (`test/app-view.test.js`): a 7-day
  limit said "resets 11:00 PM" without the day. A reset that isn't today now says it ("resets Fri 11:00 PM"),
  on the agents list and in the headline. `gemini-api`, `deepseek`, `ollama` and `openai-compatible` show as
  Gemini API, DeepSeek, Ollama and OpenAI-compatible API.
- **CI lives through a whole evening with the installed app** (`scripts/app-screens/evening.mjs`,
  `windows-app.yml`): with stand-in agents and takeover on, Claude Code stops at its limit, the watcher hands
  the task to Codex, Codex reaches its limit too, the task waits for the reset, then finishes, and Review shows
  it. At each step the window, the panel by the clock and the icon must say what is happening, and each is
  pictured; the window must stop offering "Finish it" soon after the task was taken over. The app draws its tray
  icon and its words for CI with `--icon-shot <mood> <file>`.
- **The icon by the clock says what is happening when a task waits or is done** (`CliBatonApp.cs`): the words
  beside it said only "cli-baton" while a task waited for a reset or was done; they now say so, and a failed task
  reads "needs you", as its icon already showed. Found by the evening check.
- **Antigravity can check a middle-sized change** (`certify.js`, `requirements.js`, `gateway.js`, `adapters/agy.js`,
  D-357). Its command-line drivers take the whole prompt as an argument (at most 30,000 characters on Windows),
  so a check of 7 files and 119 lines failed with `PROMPT_TOO_LARGE`. When the check wouldn't fit, the checker
  now gets what was asked without the diff and the code, and is told to run `git diff <range>` and open the
  changed files. Antigravity then runs in the project folder, still with `--sandbox`, with "change nothing" in
  place of "use no tools"; anything it changes anyway is put back, as for every checker. A checker that takes
  the whole prompt still gets it.
- **The app says why a task stopped in a sentence written for it** (`relay.js`, `dashboard.js`, `app-view.js`,
  D-358). Each way a relay can stop (stuck or unable to run) now keeps a short reason for the screen next to its
  log line, such as "the agents made no progress in 4 turns" or "3 tests fail after 2 tries on the same code".
  The app shows that reason. For an older relay with only its log line, it shows the first sentence without
  backticks, and a long text is cut after a word with "…", never in the middle of a word and never as "….".
  Found for real: "… (snapshots, golden files) w…." on the app's screen. Goals that are too long for the
  headline are cut the same way.
- **A session that stopped in a folder without git can be set up from the app** (`git-setup.js`, `dashboard.js`,
  `app-view.js`, `app.js`, D-360). Found reading the README as someone who only uses the desktop apps: the app
  could only say to run `git init` in a terminal. "Needs you" now says why in one sentence (cli-baton keeps the
  work on a branch of its own, so the folder has to be a git project first; nothing leaves the computer), and
  offers **Set it up**. Before it is pressed, the card shows how many files the first commit takes and how
  large, and what is left out and why: files that look like a secret (by name, or holding a token or a private
  key, by the check cli-baton already uses on its work), built or downloaded folders (`node_modules`, `dist`,
  …), folders with a git of their own, and files over 100 MB. The same commands to copy are offered only when
  nothing is left out, since `git add -A` would take what the button leaves out. Where there is no
  `.gitignore`, one is added that names what is left out; one that is there is never changed, and what is left
  out stays out through git's own list for that copy, with every name written so git reads it as that name.
  A home folder, a drive, Desktop, Documents and Downloads are refused, as are a folder of only git projects
  of their own, more than 20,000 files and more than 1 GB. With no git name and email yet, that one commit gets
  a neutral one, and git's settings stay as they were; it is never signed. When a step fails, what the press
  made (`.git` and a new `.gitignore`) is taken away. A folder that changed since it was shown is shown again,
  not committed. The folder is looked at once, in the background, when it first shows, and the page gets
  counts, not the list of files. Without Git on the computer, the card says where to get it. The button works
  only from this computer's own page, only for a folder of a session the page lists without git, and only
  when pressed.
- **A changed snapshot reads as the words it shows, with the part that differs marked** (`question.js`,
  `dashboard.js`, `app.js`). Found by trying the question (D-355) on a real change: a snapshot line showed as
  markup, `…nowrap"><span>+$0.00</span></div>`, and its name as "step 1 1". A line of markup now shows its
  visible words ("Refund +$0.00"), unless only the markup changed; the snapshot's number is left off its name;
  and in every change, old and new, the part that differs is marked, in bold and underlined, so it doesn't
  depend on colour.
- **Changed test expectations are a question, not a failure** (`question.js`, `relay.js`, `dashboard.js`,
  `app-view.js`, `notify.js`, `restart-check.js`, `status`; D-355). When the work passes its tests and the only
  thing in the way is that it changed what existing tests expect, the relay no longer ends with "isn't
  verified". It ends ready, with a question: "it changed what 4 existing tests expect", with each changed
  expectation kept, old and new (from `git diff -U0` of those test files). The app lists it under Needs you
  with each change and two buttons: "Accept the changes" resumes with `--allow-test-changes`, "Not this way"
  resumes with a correction to keep the old expectations (a new `/answer` endpoint, same token and origin rules
  as `/resume`, only for a relay the dashboard lists with a question). `status`, `back` and the phone message
  say the same; the phone sends it under the same setting as stuck. A resume, whatever its answer, takes the
  question away. Found for real: correct work was shown as a failure.
  The list is what "Accept" is pressed on, so it shows everything: a check that was taken out ("Removed"), a test
  that is now skipped and a deleted test file come first, and the sentence says them too ("it changed what 1
  existing test expects and removed 2 checks"). A long line (a snapshot of several thousand characters) shows the
  part that differs with some text around it, and the test's name from the snapshot's key. Imports, comments and
  changes of spacing only are left out and not counted. Past 20, the list says how many more and gives the
  `git diff` that shows them all.
- **The check stays with the agents you named** (`certify.js`, `relay.js`, D-356). With `--on claude,agy`,
  the agent that checks the work against what was asked, and a `--review` reviewer, now come only from the
  named agents: another of them first, then a fresh session of the one that did the work. Found for real:
  Antigravity couldn't check, and the check went to OpenCode, which wasn't named. When none of them can
  check, the relay says so ("no agent among the ones you named (claude, agy) could check the work") instead of
  sending the code elsewhere. `--review-by` still names the reviewer outright.
- **Tests that print in colour are counted** (`workspace.js`). vitest prints in colour whenever `CI` is set, which a
  relay sets, and a run with failing tests was then read as "exit code 1": no count, no names. In a real hand-over the
  1,263 tests passing before the work were recorded as 0, so tests that vanish couldn't be noticed, and the next agent
  wasn't told which ones failed. Colours are now taken out before the output is read or kept.
- **"Checked" when every request was shown to hold** (`dashboard.js`). Finished work read "not fully checked" when the
  test count from before was missing, even with another agent's evidence for all seven requests.
- **The app says when the settings file can't be read** (`test/app-view.test.js`, `test/app-first-start.test.js`):
  with a damaged `settings.json`, cli-baton starts no work, and the window said nothing about it. The report now
  carries `settingsUnreadable`, and the app shows it first under "Needs you", with what it means and a
  "Start over with the defaults" button that keeps the old file beside the new one (`settings.json.unreadable`),
  as `cli-baton settings reset --all` does.
- **A plan for a double-click app** (docs/plans/DESKTOP-APP.md): how cli-baton could be installed and used with an icon by the clock on Windows and Mac, with no terminal. A plan only, no code.
- **A full drive or a held file is said plainly in the app** (`test/app-view.test.js`): when saving a setting
  or pressing a button failed because the drive was full or another program held a file, the app showed Node's
  error (`ENOSPC: no space left on device, open '…'`). It now says "The drive is full, so cli-baton couldn't
  save that. Free some space, then try again." or that another program, often antivirus, is using the file.
- **Dismiss can be undone, and leaves the timeline as it was** (`dashboard.js`, `app-view.js`, `app.js`). Found by
  hand: Dismiss couldn't be undone, took the task off the timeline as well, and the page then said "Nothing
  finished yet." The message after Dismiss now has an Undo button (the same request with `undo` takes the mark
  away). Finished has "Show dismissed" at its bottom, with "Bring back" on each task of the last 7 days, and with
  only dismissed tasks it says where they are. The timeline keeps every task's turns and its finish mark:
  dismissing leaves the lists, not what ran.
  An open page leaves room for the message, so it covers nothing.
- **When the app's dashboard or watcher stops, it starts again** (`windows-app.yml`): ended by a crash or by
  hand, the dashboard stayed gone, and the window said only that cli-baton wasn't answering; a stopped watcher
  meant no takeover, without a word. Each now starts again, and the window and the panel follow the new
  dashboard. After three stops in ten minutes it is left stopped, and the window says how to start it again:
  quit from the icon by the clock and open it from the Start menu (closing the window only hides it, which the
  old advice missed).
- **`status` no longer calls an agent that isn't signed in "ready"** (`bin/cli-baton.js`). Found following the
  README on a clean Linux with Claude Code installed but not signed in: each agent read "not signed in", and
  the lines under them said "best ready: claude-opus, …"; after a first try they said "not signed in until
  5:52 AM" and "none ready; next at 5:52 AM", as if a limit would end then. A signed-out agent is now left out
  of "ready", has no time after it, and when no agent is signed in the line says to sign in first.
- **The release build checks that it runs from the version's tag** (`windows-release.yml`). `docs/RELEASING.md`
  says to start it from the tag `vX.Y.Z`; started from `main`, it built whatever `main` held under that
  version's name.
- **CI runs the README's install line on a clean Windows, macOS and Linux** (`ci.yml`, "the README's install
  line"): the script from the commit, installing the commit, then `doctor`, `upgrade` and `uninstall`, and
  checks that nothing is left. Nothing ran `install.ps1` before.
- **A benchmark against the free prompt** (docs/bench/FREE-PROMPT.md): from the same interrupted work, "read
  the git diff and carry on" finished the job 2 of 6 times, pasting the first and latest messages 0 of 6,
  "read the previous agent's log" 5 of 6, and `cli-baton continue` 6 of 6. Small, with its limits listed.
  On a 49 MB log, reading the log and `continue` both finished 4 of 4; `continue` was about 20% faster.
- **The timeline says "Getting ready" before the first turn, and draws each turn from its own start**
  (`dashboard.js`, `app-view.js`, `relay.js`, `app/app.js`, D-352): while the project's tests run once before
  the work starts, the line said "Nothing ran in the last 8 hours." under a headline that said cli-baton was
  working. That time is now drawn as Getting ready, and the line under the headline says the project's tests run
  once first. A finished turn ran on the line from the end of the turn before it, so a wait read as work; a turn
  now records when it started and is drawn from there. A goal whose first line ends in a colon is quoted
  without it.
  A wait for a limit is kept once it ends (`waits`, from and to), so after the task is done the timeline still
  draws it as a wait, not an empty gap. In a project with no tests, the moment under the lens says only that
  cli-baton was getting ready.
- **Home goes back to now, and a time in the past is marked as one** (`app.js`, `index.html`, `base.css`). Found
  by hand: after the timeline's lens was dragged, the big clock kept showing the old time (8:17 PM at 9:54 PM),
  also after opening another page and pressing Home. Home now brings the lens and the clock back to now. While
  the lens is on an earlier time, the clock says so above it: "Earlier today", "Yesterday" or the day. The
  screenshot run checks both.
- **The installer says why it couldn't install, and what to do** (`windows-app.yml`): a file held by another
  program (antivirus checking the new files, a window open in the folder) gave Windows' own error text, and a
  full drive was found only halfway through unpacking. It now checks for room first ("cli-baton needs about
  N MB and M MB is free"), says plainly which of the two happened and to run the installer again, and says that
  nothing was changed. A half-unpacked copy is removed.
  When an update fails partway, it no longer says that nothing changed if something did: when the old copy
  couldn't be moved back either, it says where it is (the next run puts it back first); when a step after the
  new version was in place failed, it says so and lists what is missing. An app the update closed is opened
  again whenever the update stops.
- **Keep it, and Undo it** (`keep.js`, `dashboard.js`, `app-view.js`, `app.js`, D-362). Finished work has a Keep it
  button that puts it into the branch it was for, from the app, and then Undo it, which takes exactly that back out.
  - **Prepared first, then one step.** Git puts the work together in its own storage (`merge-tree --write-tree`,
    then `commit-tree`, signed when `commit.gpgsign` is on), and the folder changes in one `merge --ff-only`. Undo
    with later work works the work out the same way (`merge-tree --merge-base`), so a merge commit inside the work
    is fine and no revert can stay half done. Undo with nothing after moves the files as a switch of branches would
    (a two-tree `read-tree`, which keeps what was staged), then the branch. Git 2.38 is needed to keep work that
    needs a merge, and 2.40 to undo with later work; an older git is named, and nothing changes.
  - **The person's work stays theirs.** Unsaved changes, staged or not, and untracked files in files the step
    doesn't touch come through byte for byte. When the step touches a file with changes of theirs, or adds a file
    where one of theirs already is (untracked or ignored), nothing changes and the file is named.
  - **A stop halfway** is finished when git shows the step done. Otherwise only a file whose content is exactly
    what the step writes is put back, and only when the folder is still as the step left it; anything else is
    theirs, left alone and named beside the button. No `merge --abort`, `clean` or switch of branches for
    something this didn't do itself.
  - One at a time in each folder, whichever task it is for. Work done in place ends with the folder back on the
    person's branch; Undo after it says that the person's own unsaved changes from before the hand-over go out
    too, and that the relay's branch still has them.
  - On screen: kept work says where it is ("In main since 8:10 AM"), with Open the folder first and Undo it as the
    quiet one. A refusal stays beside the button, and is asked again at each refresh until it no longer holds.
  - Only from this computer's own page; a paired phone sees the work, not the buttons. The commands to do it by
    hand stay, folded under "Do it by hand instead". `test/keep.test.js` keeps all of this with real git
    repositories, on Windows too.
- **Keep it and Undo it, tried thousands of ways** (`keep.js`, `test/support/keep-fuzz.js`, `scripts/keep-fuzz.mjs`,
  D-367). A test builds random small repositories and random situations around finished work, then keeps it and
  takes it back out, sometimes stopping at a step as a crash would (with some of the files already written), then
  starting again. The situations include unsaved, staged, untracked and ignored files; names with spaces, accents
  and a different case; files that become folders and folders that become files; links; a submodule; a sparse
  checkout; a project in a subfolder; work done in place; CRLF line endings; commits before and after; and work
  that was pushed or not. After every action, every byte the person hadn't saved is still there, git isn't in the
  middle of anything, nothing new is left in the folder, a refusal changed nothing, and the record matches the
  branches. A failure prints the seed that repeats it. 36 cases run with the normal tests; CI runs as many as fit
  in 4 minutes on Linux, Windows and macOS. What it found, each fixed with a small test of its own:
  - A stop while a file became a folder: the next start left the old file's place as "the person's" and didn't
    put it back. What the step wrote now goes first, and empty folders it made are taken out.
  - After a stop, a file the person wrote where a folder of the work would come back was replaced by that folder.
    It is now never replaced, and is named as theirs.
  - A stop after Undo wrote the files but before it moved the branch left a file staged as deleted.
  - A file put back where git changes line endings stayed shown as changed. It is now put back with its index entry.
  - A folder that was still as it was was named as the person's.
  - The index entry of a name that is both a file and, in the other commit, a folder was read wrongly, which left
    a sparse checkout half put back.
  - On Windows and macOS, a file that changed both the case of its name and its content was named as the person's
    after a stop, and a renamed file outside a sparse checkout stayed listed as new. Both are put back.
  - There too, a folder that was a file before under a name in the other case was named as the person's after a stop.
  - An Undo it that the next start finished kept an old note about files from the stop before it.
- **Every page works with the keyboard alone, and in Windows' high contrast** (`scripts/app-screens/shoot.mjs`):
  the picture run now walks every page, the first start and the panel with the Tab key, and opens the main
  states in high contrast. It found, and this fixes: each refresh of an open page (every few seconds) put the
  focus back at the top, so the Tab key never got far on the first start or Settings; Escape closed a page but
  left the focus on the headline instead of the button that opened it; and in high contrast the page buttons
  other than the current one had no edge. On the first start, the two "How to install it" links now say which agent
  each is for, so a screen reader's list of links tells them apart. What a screen reader reads on each page is kept with the pictures.
- **A long session is handed over without its whole transcript** (`gateway.js`, D-359). Measured on real
  sessions, the raw turns were nearly all of a long hand-over: 41,327 of 49,460 tokens in a real relay, and
  360,265 of 372,269 after 908 turns, while the structured part stays near 2,000 to 4,000 tokens and already
  says most of what they said. Now the newest turns go whole, up to about 12,000 tokens, always with the
  person's last request and every message of theirs after it (a correction), wherever they are. The older
  turns are written whole to `.clibaton/earlier/<session>.md`, and one line says where they are and what they
  hold, so the next agent can look something up; without a state folder, that line names `cli-baton hist`.
  In the test of a 400-turn session, what is sent goes from 254,574 tokens to 12,851, and the first request,
  a decision, a correction, an open test failure, the last request and the correction after it are each still
  in it. A hand-over that fits is sent as before.
- **Every request of the person reaches the next agent.** Measured on 11 real sessions after the budget: none
  was above 20,300 tokens, and 139 of the person's 142 requests were still in what is sent. The other 3 were in
  older turns that the structured part didn't hold. Each such request now goes in a list of its own, one line of
  at most 200 characters each, checked against the shortest form of the structured part, and the list is never
  cut.
- **CI times the window with 200 projects and 1,000 finished tasks** (`windows-app.yml`): a long-time user's
  state is made with example data (`windows/test/many-projects.mjs`), and the installed app's first screen must
  show within 5 seconds and not take more than twice as long as with nothing (GitHub's Windows computers vary). The smoke test now reports when the dashboard answered and when the first screen
  showed.
- **Measure a hand-over on your own sessions, and share only numbers** (`scripts/measure-hand-over.mjs`, D-351):
  read only, it goes through the relays cli-baton ran and the newest Claude Code and Codex sessions where they
  are, and prints per session the turns, the tokens of each part of the hand-over (the structured part, the
  workspace, the code map, the condensed older turns, the raw turns, the diff, the total), how much of the raw
  turns the structured part already says, and for a relay the tokens the real hand-over sent and how much of its
  diff is in files the next agent opened, edited or named. `--shape` prints what OpenCode, Pi, Gemini CLI and
  Antigravity keep on disk: kinds of files, folder patterns, key names, types, sizes and database columns, with
  every value left out. A test feeds both made-up secrets and fails on any that come out.
  `--shape` joins the same table of one kind of database into one line, with how many databases and their rows
  (found for real: one block per database, 4,162 lines).
- **Hidden by the clock, the app lets its page go** (`windows-app.yml`): with the window hidden for a minute
  or more, the page and the panel are closed and WebView2's processes end, as when the app starts at login;
  opening the window makes them again. While hidden for less than that, the page is suspended and asks
  WebView2 to hold less memory. CI measures the memory of the app and everything it started, open and hidden,
  and how long the page takes to come back.
- **Without a working WebView2, the window says so and what to do** (`windows-app.yml`): only a missing WebView2
  was caught; a broken one, or a WebView2 folder that couldn't be written (a full drive), left an empty window.
  Every failure now gets the same screen: what happened, a link to Microsoft's WebView2 page, and how to open
  cli-baton again (quit from the icon by the clock: closing the window only hides it). The screen also opens in
  the browser meanwhile, as before.
- **"Not this way", in your own words** (`dashboard.js`, `app-view.js`, `app.js`, `base.css`, `cli-baton.js`, D-365).
  Finished work, and a question about changed tests, have a "Not this way" box: say what should be different, and
  the work carries on from its branch with those words. On a question, sending it empty keeps the tests as they
  were, as the button did.
  - The words reach cli-baton as one argument, `--correct=<words>`, never through a shell, exactly as typed (up to
    4,000 characters; no control characters). cli-baton takes that argument out before it looks for any option, so
    words like `--help` or `--full-access` stay words. Tested with the real cli-baton with `--help`,
    `--full-access`, `-- like this`, a line break, quotes and 4,000 characters, on each system CI runs on.
  - What is typed is kept on this computer until it is sent, through a refresh (the words, the focus and the
    caret stay) and through a send that fails. "Received" shows only once the work is running again: one that
    ends at once with an error says why, and the words stay in the box. "Received" belongs to the run it started.
  - While the box is open on a card, the list of changed tests above it gets small, so the answer, the box and
    Send fit in the window. If the cards are still taller than the room above the glass bar, they scroll instead
    of going under it.
  - Work that was kept and is then corrected offers Keep it again, for the new part.
  - `test/not-this-way.test.js` keeps this.
- **An empty Finished page says "Nothing finished yet."** (`test/app-view.test.js`): it said "Nothing finished
  in the last days yet". The words now live with the app's other words in `src/app-view.js`.
- **A failing vitest or jest test keeps one name from run to run, and is listed once** (`workspace.js`, D-353):
  the name kept the time vitest prints after it (`adds two numbers 14ms`, then `31ms`), so a test that failed
  every time read as flaky and the same failure was never recognised in the next turn; each failure was also
  listed twice, from `×` and from `FAIL file > name`, and jest's `FAIL file` line counted as a test of its own.
  Now a failure is named once, with its file, without the time. And vitest's "Failed Tests 2" heading was read
  as the summary line, so a failing vitest run counted as 0 failed, 0 passed; the summary line is read now.
  Checked on real output of vitest 3.2 and jest 30, with and without --verbose, twice each.
  A test whose own name ends in a time (`waits 50ms`) keeps it: the FAIL and ● lines are used whole, and only the
  × and ✕ lines lose their last time, and only when the run shows a time on every such line.
- **The open app costs almost nothing while nothing changes** (`dashboard.js`, `git-stamp.js`, `pr-ready.js`,
  `stopped-sessions.js`, `relay.js`, `supervise.js`, `learn.js`, `track-record.js`). Measured on a busy computer
  made for it (`scripts/refresh-cost.mjs`: 300 Claude Code and Codex sessions, 40 projects, 30 finished tasks):
  each refresh of the page (every 15 seconds) and of the icon by the clock (every 45 seconds, also while the page
  is hidden) started 45 git processes, read 32 files and the tails of 30 logs again (about 940 KB), took about
  390 ms and held up other requests for about 230 ms. Now a refresh when nothing changed starts no process,
  reads no file, takes about 13 ms and holds up other requests for at most 8 ms. Git is asked again only when a
  branch, the checked-out branch, the remotes or gh's sign-in can have changed, read from the file system; a
  relay's state, a log, the event log, the settings, what was learned and the track record are read again only
  when the file changed; and the first look starts its processes two at a time, so it holds nothing up for more
  than about 20 ms. Finished tasks waiting to be merged are asked about again only when a branch moved, not every
  10 minutes (a pull request's state, which is on GitHub, still is). `test/refresh-cost.test.js` keeps this.
- **The small window by the clock is as high as what is in it** (`app.js`, `base.css`, `CliBatonApp.cs`). Found
  by hand: it had two scroll bars, one of them at the bottom, and "Open cli-baton" was dark on dark. The page now
  says its height whenever it changes, and the app sizes the window to it (never more than most of the screen,
  where the page scrolls once, up and down only); by the clock at the bottom it grows upward. The page itself no
  longer has a scrolling box inside the page, nothing scrolls sideways, and the main button has the light colour.
  The screenshot run checks that the panel says its height, that nothing scrolls at that height, and that the
  main button stands out from the sky by at least 3:1.
- **The panel by the clock shows the window's sky and hills** (`scripts/app-screens/shoot.mjs`): the panel has
  no timeline, and the scene was placed from the timeline's position, so it drew one flat colour with a gap
  above the buttons. It now places the hills low behind the buttons, as in the window, and the picture run
  checks that the panel isn't one flat colour.
- **Phone messages, set up in the app** (`notify-app.js`, `notify-setup.js`, `dashboard.js`, `app.js`, `base.css`,
  D-366). Near the top of Settings, a "Phone messages" row says what is on ("Telegram", or "Off") and opens to set
  it up. Pick ntfy, Telegram, Discord or Slack (Apprise too, where it is installed), and the app walks through
  `notify setup`'s own steps one at a time, the same code as the command, then sends a test message.
  - The first step says what is needed and how long it takes, for someone who has never done it, with a link to
    the service's own page.
  - While a setup runs the row stays open, and the step in progress is in view and has the focus. A step that
    takes longer than the page waits says it is still working, and the page asks again until it is done.
  - When something doesn't work it says why in the setup's own words and saves nothing, or, when only the test
    message failed, asks whether to keep it anyway. Each service set up has "Send a test" and "Turn off"; one set
    in the environment says so.
  - A key or a webhook address is typed into a password field, goes straight to the setup and is never sent back
    to the page, written to a log or put in a report; the page only ever gets the services' names.
  - Only this computer's own page can do any of it: a paired phone can't read or set it up.
  - `test/phone-in-app.test.js` keeps this, with a stand-in Telegram and ntfy. `shoot.mjs` shows each step at both
    sizes and checks that the step's question, field and buttons are in view.
- **"Open a pull request" is offered only where it can work, and says what happened** (`pr-ready.js`,
  `dashboard.js`, `app-view.js`, `app.js`). Found by hand: in a project without GitHub, it said "Opening the pull
  request…" and nothing more. The report now says for each unmerged finished task whether a pull request can be
  opened: a GitHub remote, and GitHub's command `gh`, installed and signed in (read at most every 5 minutes for
  each folder). Without them the button isn't offered, and the page says why in one sentence. With them, the
  page follows the process it started: "Opening the pull request…" while it runs, then the link, or "No pull
  request:" and the reason, with "Try the pull request again".
- **"Review" shows what there is to review.** Found by hand: it showed nothing. A finished task that isn't merged
  lists the files it changed with the lines added and removed, a button that opens the project's folder (only a
  folder the dashboard knows, only from this computer's own page), and the commands that look at the work and
  keep it, each with a Copy button.
- **"Keep the work" says which branch it goes into, and the copied commands are safe to run.** Found by hand: the
  folder was still on the task's own branch, so `git merge` would have kept nothing. The command now reads "Keep
  the work, in main", and when another branch is checked out, "Go to main first" comes before it as a row of its
  own. The commands are offered only when the branch and folder names hold nothing a shell would act on. Each
  Copy button is named by its command, and a task's changed files are read once until the task runs again,
  not at every refresh.
- **A one-page quickstart, tested** (`docs/QUICKSTART.md`, `test/quickstart.test.js`): install, `doctor`, `continue`, a first relay, the dashboard and `report`, each with what you should see. README links it first. A test checks every command and option on the page against the CLI's help and runs them in a temp git repo with the fake Claude Code.
- **README's first screen sells and starts the beta** (`test/quickstart.test.js`): the pitch, three bullets (carry on at a limit, finish unattended and checked, see it from your phone), the quickstart link, one recorded real run (D-64) and an honest status line (beta, not on npm yet, what CI tests with stand-in agents and where the real runs are recorded). Everything below it is unchanged.
- **The README leads with `relay`:** walk away, a usage limit won't stop the work. `continue` is
  described as the convenience our own comparison found it to be, with that comparison linked, and the
  README says when a plain prompt is enough.
- **The README and the 0.2.0 notes say what the app does now** (docs only). For someone who has never seen
  cli-baton, the README's Windows section goes in order: install (and what Windows says about the unsigned
  installer), the first start, the first hand-over, looking at the work, and Keep it, Undo it or "Not this way".
  The 0.2.0 notes list the five new parts (what is happening now, the changes themselves, Keep it and Undo it,
  "Not this way", phone messages in the app). The pictures come from the app's own screens:
  `scripts/app-screens/docs-pictures.mjs` copies six of `shoot.mjs`'s screens into `docs/assets/app/`.
- **A finished task's card quotes the request** (`test/app-view.test.js`): "Show the delivery date at checkout. is ready" now reads "“Show the delivery date at checkout.” is ready", as the headline does; work that wasn't fully checked says so on the card too.
- **RelayBench rerun on the current code** (docs/bench/RELAY.md): three tasks, Claude Code (Haiku) and Codex, each cut off mid-turn by a simulated limit; all three solved (11/11 hidden tests), two relays done, one stuck on correct work (fixed by D-213).
- **The notes for 0.2.0 are written** (`docs/releases/0.2.0.md`, docs only): what cli-baton is and what is new,
  for someone who hasn't seen it, then the known limits (an installer that isn't signed yet, no Mac app, what
  hasn't been tried by hand), then a link to the full list. `docs/RELEASING.md` says where a release's notes go.
  The version is 0.2.0 already in every place `docs/RELEASING.md` names; nothing is tagged or published.
- **The release guide, rehearsed** (`docs/RELEASING.md`, `test/app-release.test.js`): followed step by step
  without publishing, tagging or changing versions. It now says that the first release is 0.2.0 (already the
  version everywhere), that the folded changelog isn't the release's notes and how to write those (15 lines for
  someone new), to scan the whole history for secrets (`-- --all`; without it the scan looked at nothing), to land
  the folded changes through a pull request, and how to pick the tag when running the release workflow. The test
  that the versions agree now checks the file version Windows shows too.
- **`docs/RELEASING.md`: how to make a release, for one person**: the checks before, the tag, the Windows
  installer from the release workflow with its checksum, the draft release the app's update check reads once it
  is published, and the choices for signing the installer with what each costs and needs.
- **What can go wrong for someone's computer, read and tried before strangers install it** (`dashboard.js`,
  `remote-access.js`, `app-view.js`, `notify.js`, `Setup.cs`, D-361). Four things were real and are fixed:
  on Linux, another user of the computer could read the one-time code from the browser's command line and trade
  it for the dashboard's token first (tried as a second user: it got the token; now the dashboard asks the system
  which user's program is asking, and refuses another's); the full dashboard put a branch name, a relay's id and
  a folder from a project's files into a command to paste without checking them, and linked any address saved as
  a pull request, a script too (now only plain names go into a command, and only an https address is a link,
  as the app's page already did); a Slack message carried `<!channel>` and hidden links as Slack reads them (now
  escaped); and the Windows installer, given `--dir`, deleted any folder named like its own beside it, someone's
  `Tools.old` too (now it stops and says so). The README says what leaves the computer, where and when.
  `test/text-from-projects.test.js`, `test/app-in-browser.test.js`, `test/purge-links.test.js` and the
  installer's Windows checks keep this.
- **Review shows what changed in each file** (`file-diff.js`, `dashboard.js`, `app-view.js`, `app.js`, `base.css`,
  D-363). A changed file in Review opens to show its added and removed lines with the lines around them, each
  marked with a sign and, for a screen reader, the word "Added" or "Removed", so not by colour alone; long lines
  wrap at the app's width. The lines come from the dashboard's new `/diff`, read when the file is first opened:
  only a file the work changed, of finished work the page lists, as text the page sets as text, with keys and
  passwords hidden as everywhere else. A file that isn't text, or that a tool makes (a lock file, built output),
  says so instead; a large one shows its first 1,200 lines and how many more there are. A private key is hidden as a whole:
  the redactor now knows such blocks, for everything that uses it (a block cut off before its end is hidden to the
  end), and Review finds them in the whole file, so a change in the middle of a key shows none of it either. In
  Review the list of files grows with the page and only an opened file scrolls. An opened file stays open
  and where it was scrolled when the page refreshes. `test/file-diff.test.js` keeps this.
- **A page's card keeps its round corners when it scrolls** (`scripts/app-screens/shoot.mjs`): Settings at the
  normal window size showed a dark, square scrollbar that cut off the card's corners. The card's content now
  scrolls inside it, with a thin scrollbar in the card's own colours, clear of the corners.
- **The installer's "Start with Windows" stays readable while it installs** (`test/app-release.test.js`): the
  check box was disabled during the install, and Windows draws disabled text in a grey that is almost black
  on the window's dark blue. It now keeps its colours and only stops taking clicks until the install ends.
- **"Skip to what is going on" shows only for the Tab key** (`scripts/app-screens/shoot.mjs`): opening the
  window from the panel put the link in the corner, because the window's own focus landed on it. It now shows
  once the Tab key is pressed, and the picture run checks both cases.
- **Four small things found by clicking through the app by hand** (`app.js`, `app-view.js`, `index.html`,
  `base.css`, `CliBatonApp.cs`).
  - The first start was an empty dark window for about 6 seconds. The window now says "Starting…" at once, until
    its first page is there. CI starts it with a dashboard that waits 10 seconds and reads "Starting…" from the
    window within 2 seconds, with UI Automation.
  - "Check again" on the welcome page gave no sign that it did anything. It now says when it last looked
    ("Looked at 9:54:12 PM.").
  - Short bars on the timeline had no name at all. The bar under the pointer now shows its agent and times, and
    the arrow keys stop at a bar narrower than one step instead of skipping it, so its name is read out.
  - Turns of the same agent on the same task that follow each other are one bar.
- **The arrow keys move the lens away from now.** A drag near now snaps to now; the arrow key's step is smaller
  than that, so the first press snapped straight back and the lens never left now. Found by the screen check
  that walks every bar with the arrow key.
- **The first start's takeover switch says "Off until you turn it on" only while it is off**: a computer where the
  watcher already takes over saw the switch on beside those words.
- **CI checks two users on one computer** (`windows-app.yml`, `windows/test/as-user.ps1`): a second Windows
  user, whose name has a space and non-English letters, installs the app, starts the window, finishes a relay
  with stand-in agents in a folder under their name, runs the installer again as an update does, and
  uninstalls, while the first user's own install stays as it was and still starts.
- **A user whose name has letters outside Windows' code page can install** (`Setup.cs`): the Start menu
  shortcut was made through WScript.Shell, which took its path in the computer's ANSI code page, so for such a
  user (`Łódź` on an English Windows) the path changed, the shortcut failed, and with it the whole install,
  leaving an app that couldn't be uninstalled. It is now made through Windows' own Unicode interface. Found by
  the two-users check.
- **CI updates a real older install** (`windows-app.yml`): it builds the installer of 134901f from that commit,
  installs it without the start with Windows, opens its window and changes a setting, then runs the new
  installer over it with the window open, and again while a task runs on the app's own Node. The setting, the
  start with Windows choice and the task survive, the update waits for the task, and no folder is left behind.
- **"What was checked" uses the whole width** (`app.js`, `base.css`). Found by hand: the list of what was asked
  used less than half the width, beside the buttons. A finished task now has its title and buttons on one row,
  and "What was checked" across the whole width below them. The screenshot run checks both.
- **"What was checked" says what was asked, and no longer shows broken text** (`app.js`, `dashboard.js`,
  `app-view.js`). Found by hand on a real PC: it read "Branch baton/relay-… from , [object HTMLElement], not merged
  yet.", because a list was given inside the list of children, and it listed nothing that was checked, though
  the seven things asked for were each shown to hold. The page's `el()` now flattens nested lists, and the
  screenshot run fails on "[object " anywhere on any page. A finished task now lists what was asked, in the
  person's words, each with how it was shown ("npm test passes", "shown in src/money.js line 12"), from the
  relay's own record of the requirements.
- **What is happening now, while an agent works** (`activity.js`, `test-commands.js`, the Claude Code and Codex
  adapters, `gateway.js`, `relay.js`, `dashboard.js`, `app-view.js`, `app.js`, D-364). Under the headline the app
  says, in short lines with the most useful first: the file the agent is changing, writing or reading, or the
  command it runs ("Changing delivery-date.js", "Running the tests"); the latest test count ("31 of 33 tests
  pass"); and how long the turn has gone ("Turn 2, 25 minutes so far"). A long command is cut to what it does, and
  the whole one is the line's title. After five minutes with nothing new, "Nothing new for 9 minutes" takes the
  first line's place.
  - It comes from the lines Claude Code and Codex already print while they work (stream-json and `--json`): no
    model calls.
  - A test count is tied to the command that printed it (Claude Code's `tool_use_id`, Codex's command item), and
    counts only when that command runs tests: the relay's own check, or a test command as `infer-verify.js` knows
    them (now in `test-commands.js`, which the page can load too). A count in a document printed with `cat` or
    found with `grep` is not a test run.
  - The relay keeps it in its record at most every 4 seconds during a turn (a key in a command is hidden first),
    drops it when the turn ends, and clears it when a turn starts. A record left by a process that stopped is not
    shown for the new turn.
  - Refreshing the open app costs what it did: `scripts/refresh-cost.mjs` on a busy computer reads no file and
    starts no process when nothing changed, before and after.
  - `test/whats-happening.test.js` keeps this. `shoot.mjs` checks that each line stays on one line, at the normal
    size and in the panel.
- **The app names its hours and says who is checking** (`app-view.js`, `relay.js`, `dashboard.js`). Seen in a real
  hand-over: a timeline of 35 minutes had no time on it at all, and while Antigravity checked the finished work the
  app said "Turn 2". It now says "Antigravity is checking the work on …", and any length of time has at least two
  named times. The list of changed tests has the same thin scroll bar as the pages.
- **The app keeps your place while you read** (`app/app.js`). It refreshes every 15 seconds, and each time "What was
  checked" closed, the list of changed tests went back to its top, and a card's button lost the keyboard focus. What
  you opened stays open and lists stay where you scrolled them; the browser check on every change now tries this.
- **Leftover processes are known by more than their number** (`src/strays.js`, `test/strays.test.js`, D-369). A
  system gives the number of a process that ended to a new one, Windows within moments. Three things follow:
  - On Windows a process an agent left running is signalled once. The second signal, for what hadn't stopped after
    2 seconds, went to the same number and could have ended a program of the person's. On Linux the start time is
    compared before the second one.
  - A "parent" that started after its child isn't its parent, so it no longer makes a leftover process look like
    one of cli-baton's own. A process that ran before the turn is known by its start time too.
  - Where cli-baton can't look for these processes at all, the relay says so once instead of saying nothing.
- **CI checks that the app follows Windows' text size** (`windows-app.yml`): with Settings > Accessibility >
  Text size at 200%, the window's page draws at twice the size, so its text grows with Windows'. WebView2 does
  this by itself; the check keeps it that way.
- **The app's words, read as someone who has never seen cli-baton** (`app.js`, `app-view.js`, `notify-setup.js`,
  `notify.js`, D-368). Every screen and message was read once in order, as a newcomer meets it:
  - **Words nobody outside knows:** "relay messages" in the phone setup's last line is now "messages from
    cli-baton". "On a branch of its own" is said where a git user reads it (Review's details, "Do it by hand
    instead") and plainly elsewhere: the work is saved separately until you keep it. After "Finish it"
    the app says that the agent works in the same folder, so its files are best left to it until it is done. "A first commit of 3 files" is now "saves its 3 files in it as the first step".
  - **One name for one thing:** another agent finishing a stopped task was "Finish it" on the card and "Take
    over by itself" in Settings; the switch is now "Finish it by itself at a limit". A phone message said
    "stuck" where the app says "couldn't be finished"; now both say "couldn't be finished".
  - **A next step where there was none:** cli-baton not answering (close it and open it again if it stays), a
    sign-in that couldn't be read (open the agent and check), Settings that can't be read, a file's changes that
    couldn't be read, and a test message that didn't arrive.
  - `test/app-words.test.js` keeps "relay" and "baton" out of the app's words, and "branch" where git users read.
- **An agent's "fails for a reason outside the code" is caught as real agents write it** (`test/outside-code.test.js`, D-199): a real Claude Haiku relay named the test in one sentence and the reason in the next, and used the prompt's own words "outside the code"; D-197 recorded nothing. The reason may now be in the next two sentences of the same line, and "outside the code" alone counts ("the agent named none").
- **The first run with no agent, or one, says what to do next** (`test/first-run.test.js`, D-200): `cli-baton` with no arguments, `setup` and `doctor` end with the install command for each agent when none is found, and exit 0. With one agent, they say relay still works (it waits for the reset and carries on) and that a second lets it switch. `setup` now counts the Gemini CLI as an agent.
- **README and BETA say where cli-baton keeps things** (`test/where-things-live.test.js`): one table of folders per system (the app, the shared state, each project's `.clibaton/`), `CLI_BATON_HOME` and `CLI_BATON_STATE_DIR`, and the one-time copy of old Windows state. A test checks the table against the folders the code uses.
- **The dashboard and `report` say why a relay couldn't run** (`test/why-couldnt-run.test.js`, D-198): a relay that couldn't run shows the first line of its summary (broken links, no agent) on its card and under "Needs you" in `cli-baton report`. A relay's card also says how many tests failed before it started, or were left out with `--ignore-failing-before`.
- **An agent's word that a test fails for a reason outside the code is kept** (`test/outside-code.test.js`, D-197): when a turn's final message says a test that failed before the relay started fails because of a missing tool, a broken install, no network or a permission, the relay records it. A stuck relay's summary, the needs-you event (`outsideCode`) and the dashboard card say which test and why.
- **The Windows install folder is `%USERPROFILE%\.cli-baton\app`** (D-196), the same place as on macOS and Linux (`~/.cli-baton/app`), beside the state (D-192). In `%LOCALAPPDATA%`, an install made from Claude desktop's terminal (or any Microsoft Store app's) went to that app's private copy, and no other terminal could run it. Running the script again over an older install leaves the old folder and says it can be deleted; `cli-baton upgrade` keeps upgrading an install where it is.
- **A broken setup is caught before any agent starts** (`test/broken-links.test.js`, D-194): after the relay's setup command, links in `node_modules` that point to a missing folder (npm's workspace links in a folder a Store app redirects, or a moved package) make setup run once more. If they are still broken, no agent is started, and the relay says which link points where and why that happens. The dashboard's label for a relay that couldn't start is now "couldn't run" instead of "no agent available".
- **`doctor` says where state lives** (`test/doctor-state.test.js`, D-195): the folder, and whether `CLI_BATON_STATE_DIR` chose it. On Windows it also says whether the old `%LOCALAPPDATA%\cli-baton` state was copied, and warns when a watcher an older cli-baton started is still running from the old folder.
- **Tests that failed before the relay started** (`test/failing-before.test.js`, D-193): every prompt names them, and tells the agent to say so instead of chasing one that fails for a reason outside the code. Done still needs them to pass. `--ignore-failing-before` (also with `--resume`) leaves them out when they aren't the task; any test the goal names still counts. A relay stuck on those tests alone says so and suggests that flag, and `cli-baton report` counts the tests a finished relay left failing.
- **`events --follow` no longer misses events appended as it starts** (`test/events-follow.test.js`): the CLI printed the latest events, and an event appended before following began was taken as already seen. The first look now always reads after the cursor, which prints nothing twice. Found by CI.
- **Windows state moves to `%USERPROFILE%\.cli-baton\state`** (`test/state-home.test.js`, D-192): Claude desktop and other Microsoft Store apps get a private copy of `%LOCALAPPDATA%`, so cli-baton run from their terminal and from a normal one kept separate relays, usage walls and watchers, and relay worktrees made there had broken npm links. The first run copies the old state across once (relay lists and events merged; worktrees and the app folder stay where they are). `CLI_BATON_STATE_DIR` sets the folder on any platform.
- **What happened overnight** (`test/overnight-report.test.js`, D-191): `cli-baton report [--since 12h] [--json]` counts the relays started, done, verified, merged, stuck and needing you (and says why each needs you), the tokens and cost at API prices per agent, and the pull requests opened. It reads each known project's relays, the relay event log, and git for merges. The bug-report bundle `report` used to print is now `cli-baton bug-report`; `report --save` and `report --session` still make it.
- **The dashboard fits a phone** (`test/phone-layout.test.js`, D-190): on a screen 640 pixels wide or less, "Needs you" comes first, buttons fill the width and are at least 44 pixels tall, and tables become stacked rows with each value under its column's name, so nothing scrolls sideways. TROUBLESHOOTING says how to pair, how to revoke, and what `--lan` exposes.
- **Relay events on the dashboard** (`test/dashboard-events.test.js`, D-189): a "Recent" section lists the last 20 relay events, newest first, one line each with how long ago (started, each turn, switched agent, needs you, done). Each running relay shows its last 3. Events of dismissed relays are left out. The page reads the event log once per refresh.
- **Auto mode on an older CLI** (`test/auto-fallback.test.js`, D-188): auto mode needs a Claude Code whose `--permission-mode` takes `auto` and a Codex whose `exec` has `--approve-for-me`. cli-baton reads that from each CLI's help (cached, no model calls). On an older one, editing turns run with safe permissions instead of failing, and the relay's start line says so once. `cli-baton doctor` and the dashboard's Agents table show each agent's mode: auto, full, safe, or "auto → safe: CLI too old".
- **Try a webhook receiver** (`test/test-webhook.test.js`, D-187): `cli-baton events --test-webhook <url>` sends one signed sample event to a saved webhook and prints the receiver's answer. TROUBLESHOOTING shows how to check the signature in Node and in Python.
- **`events --follow` reads the log only when it changes** (`test/events-follow.test.js`, D-187): like `tail -f`, it prints the latest events and then each new one once, from its cursor. It looks every 2 seconds but reads `events.jsonl` only when its size or time changed.
- **Relay events for other tools** (`test/relay-events.test.js`, D-187): relays now record what they do in a small log in the shared state folder: started, each turn (agent, tests, tokens, cost at API prices), switched agent, needs you (at a limit, interrupted, stuck, done but not merged) and done (verified or not). The last 1,000 are kept; a goal is cut to 200 characters and no code or summary is stored. Read them with `cli-baton events [--follow] [--json] [--since <cursor>]` or the read-only MCP tool `baton_events`, or send them to a webhook: `cli-baton events --webhook <url>` (HTTPS, or http to localhost only) shows a signing secret once, and each delivery is a JSON POST with an HMAC-SHA256 signature header. A delivery runs in the background, is retried twice with backoff, and is dropped with a note after 3 tries; it never slows a relay. Phone notifications work exactly as before.
- **The dashboard on your phone** (`test/phone-dashboard.test.js`, D-186): `cli-baton dashboard --tailscale` serves the page over HTTPS to your own tailnet through `tailscale serve` (never `funnel`), and `--lan` on this machine's private LAN address (never a public one). A phone pairs once with a 6-digit code shown in the terminal and on the computer's page (valid 10 minutes, one device), and gets a device cookie for 30 days that the page can revoke. Five wrong codes lock pairing for 10 minutes. Every button press needs a paired device or the token, and must come from the dashboard's own page (an Origin check). The page leads with "Needs you" and has big buttons on a phone. Without these flags nothing changes, except that a POST carrying another site's Origin is now refused even with the token.
- **Create PR for done work** (`test/open-pr.test.js`, D-185): `cli-baton relay --open-pr --id <id>`, and a Create PR button on the dashboard, open the draft pull request `relay --pr` would have opened, for a done relay that ran without it. Once per relay; the relay's own branch is never pushed.
- **Auto permissions by default** (`test/continue.test.js`, D-184): editing agents now run in each CLI's own auto mode: Claude Code `--permission-mode auto`, and for Codex what `--approve-for-me` sets (the `workspace-write` sandbox, with commands that need more sent to Codex's automatic reviewer). Routine work runs unattended and risky actions are refused. It is a check, not a sandbox. `--permissions auto|full|safe` (or `CLI_BATON_PERMISSIONS`, or `"permissions"` in the config) chooses; `--full-access` is the old default (D-149), and `--safe-permissions` is unchanged. Gemini, agy and OpenCode have no auto mode, so auto gives them edits and your tests.
- **OpenCode Desktop's sessions** (`test/opencode-db.test.js`, D-183): `continue` and `relay --pickup` find a folder's OpenCode Desktop sessions in its own database (read only, Node's built-in SQLite), with no `opencode` command needed.
- **Pick up from inside the agent** (`test/skill-install.test.js`, D-180): `cli-baton install-skill` (also offered by `setup`) adds a cli-baton skill and a `/baton` command to Claude Code, and a skill to Codex, or a `/prompts:baton` custom prompt where that Codex doesn't load skills (detected from its own skills folder). Inside the agent, "continue my last session with cli-baton", "show my sessions" and "finish this unattended" run the existing commands. Nothing is loaded until used, a file of the same name you already have is never replaced, and `--uninstall` removes exactly what was installed.
- **OpenCode and Pi, experimental** (`test/more-agents.test.js`, D-181): two new agents, so a relay can use a cheap or local model through either one. Each runs headless with its own JSON output (`opencode run --format json`, `pi --mode json`); plain prompts run with no tools and agent mode opens only as far as asked. Their sessions import too: `continue --from pi` finds this folder's latest Pi session, and `sessions import s.json --from opencode` reads `opencode session export`. Built from each tool's documentation and source, not yet run against the real CLIs: `doctor` says so, and neither joins an alias or is picked to continue until you name it (`@pi`, `--on opencode`).
- **Proof, for the brief and the learning** (`test/learn-simulation.test.js`, `test/brief-ab.test.js`, D-179): a seeded simulation shows routing settling on the cheapest agent that succeeds, the brief with criteria winning where criteria help, and a false-alarming checker losing trust. `scripts/brief-ab.mjs` runs the bench's one-line goals with and without the brief on real agents (the maintainer's to run) and reports correct rates, turns, tokens, API cost and cost per correct finish with 95% intervals.
- **cli-baton learns from its own results** (`test/learn.test.js`, D-178): each relay leaves one small, local outcome record (kind of task, agent and model tier per turn, brief, turns, verified or not, rollbacks, cost by part, checker false alarms), and later whether its branch was merged (fast-forward, squash by `git patch-id`, or the pull request's state with `gh`; nothing after 14 days, or a deleted branch, counts as not merged). Merged is rewarded most, verified-but-unmerged a little, a done claim the checks disproved strongly negative, and cost and turns are subtracted; "the checker said yes" alone earns nothing. From that, the agent and tier that start a kind of task, and the brief it gets, are chosen by Thompson sampling, starting from today's defaults so nothing changes without evidence; exploring happens only on small tasks, at most one relay in five, never onto the best tier unless `CLI_BATON_PREFER=best`, and `--on` always wins. A checker that raises false alarms, or writes a sentence where a command belongs, moves later. `cli-baton learn --show | --reset`, and a "What cli-baton learned" section on the dashboard that says when there are too few relays to be sure.
- **A brief with every handoff** (`test/brief.test.js`, D-177): the first turn, a pickup, every switch to another agent and `continue` now get what a careful user would add. That covers the test command and where it came from, where tests live and how they're named (the nearest existing ones), the lint and type checks, the changelog's and decisions log's shape, and the other agent's instruction file (Codex never reads CLAUDE.md, Claude never AGENTS.md). It adds a short checklist chosen by what the task touches (HTTP, processes, dates, paths, CLI flags, concurrency, secrets) and, for a pickup, what's done and what's left. It stays within about 600 tokens and repeats nothing the handoff says. A short, vague goal is also read as 3–8 concrete criteria by one call on a balanced model (never the best), cached per goal. They are guidance for the agent, never requirements the checker enforces, and their tokens show as the brief's part of the spending. `relay --show-brief` prints it without running; `--brief free|off`, `--no-brief`; the dashboard shows each relay's brief.
- **Codex sessions compacted by OpenAI's servers** (`test/codex-compaction.test.js`, D-176): their summary is encrypted, so an import now rebuilds a readable stand-in in its place, marked as one: the messages Codex kept, the conversation just before the compaction (up to about 12k tokens, a line per tool call and the first line of its output) and the last reply. The encrypted `compaction` items no longer raise an "unknown record" warning, a summary Codex wrote itself is kept, and a rollout that starts at the compaction gets its goal from what Codex kept.
- **You choose the models** (`test/tiers.test.js`, D-182): by default the model you set in each CLI goes first (Claude Code's `model` setting, Codex's config.toml), else the best; `cli-baton models --order …` sets your own order for relays, continue and pickups, `--skip` leaves some out, and the dashboard shows the order and why. Checks still start on the balanced model.
- **Handoffs that lose nothing** (`test/history.test.js`, D-175): `cli-baton hist <session> [N | from to | --grep text] [--json]` prints the user's prompts by turn number, one turn in full, a range, or the turns that mention a text, from the agent's own log (tool calls and their output included, also before a compaction) or from cli-baton's stored copy, with the same turn numbers in both. The MCP server has it as `baton_history`. Every handoff names its session and ends with one line saying how to get an exact earlier turn (about 30 tokens; a shorter one in the compact renderings), and the compact renderings lose fewer facts on tight budgets (finer steps, a one-line header), so fact retention didn't drop.
- **The dashboard leads with what needs you** (`test/dashboard-needs.test.js`, D-174): sessions that stopped at a usage limit with a **Finish it unattended** button, interrupted relays with Resume, finished work not merged yet with review and merge commands, stuck relays with the next command; each can be dismissed. Spending opens with the verified work's value at API prices. Every Codex model your plan offers is priced now.
- **No `--verify` needed** (`test/infer-verify.test.js`, D-170): a relay without one checks the work with the test command the picked-up session last ran, or else the project's own test command, and says which. `watch --relay auto` starts pickups that do the same.
- **`npm test` no longer writes into your own cli-baton state** (`test/run-tests.test.js`): the suite now runs through `scripts/run-tests.mjs`, which points the machine-wide state folder at a temp folder and removes it afterwards. Before, running the tests on a developer's machine left test relays in their real relay event log and relay list, so they showed on the dashboard and in `cli-baton report`, and left test cooldowns behind.
- **The README's commands are tested** (`test/readme-commands.test.js`): every `cli-baton …` command and option in the README's code and inline code must be in the CLI's own help. The README no longer says cli-baton adds no permission flags (it runs the mode you choose, auto by default), and the headless paragraph says `--allow-edits` uses that mode.
- **A resumed relay you had dismissed shows again** (`test/resume-dismissed.test.js`): `relay --resume` (with or without `--correct`) and `relay --resume-all` now undo a dismissal. Before, the relay ran and finished out of sight of the dashboard and "Needs you".
- **Resume an interrupted relay from the dashboard** (`test/dashboard.test.js`): each interrupted relay gets a Resume button. It posts the relay's project folder and id, with the dashboard's token, to `POST /resume`, which starts `cli-baton relay --resume --id <id>` in that folder as a detached background process (same node, same cli-baton; output in `.clibaton/relay.log`) and answers with the new process id, shown beside the button. Only a relay the dashboard's own report lists as interrupted in one of its project folders is resumed: an unknown relay or folder gets 404, one that isn't interrupted 409, and a second click while the resumed process is alive 409, so it never starts twice. No token gets 401. Legacy interrupted rows without an id also show the button; clicking reports the missing id beside it.
- **What the work would cost on the API** (`test/api-prices.test.js`, D-173): $20 plans hide the real price; the dashboard and each relay's summary now show it at API list prices (Claude Code's own figure for Claude, OpenAI's published rates for Codex).
- **No tokens on checks that can't change the answer** (`test/checks-thrift.test.js`, D-172): "run the tests as you go" and "the tests must still pass" are shown by the relay's own run, and code a checker quoted on the last commit carries while it's unchanged; the summary and dashboard split spending into the work and the checks.
- **Cheaper on $20 plans** (`test/tiers.test.js`, D-171): Claude Sonnet works and checks before Opus (`CLI_BATON_PREFER=best` to undo); an agent that failed to check the work isn't tried first again in the same relay.
- **Every usage window still in effect shows on the dashboard** (`test/dashboard.test.js`): Claude's 5-hour and weekly windows and Codex's 5h and weekly ones each with their percent and reset, the blocking or most-used first, in the page and the text view. Written by cli-baton itself: one relay on its own repo, done in 1 Codex turn, checked by Claude.
- **The dashboard counts an interrupted relay and says how to pick it up** (`test/dashboard.test.js`): a relay whose process stopped before it finished was listed but counted in none of the boxes; it now has its own count and points to `cli-baton relay --resume-all`. Errors stored by older relays show without git's progress lines too.
- **Refresh Claude usage on request** (`test/dashboard.test.js`, D-169): a dashboard button and `cli-baton quota --refresh-claude` make one tiny Claude call (Haiku, one word) to read Claude's current usage; never on its own, at most once a minute.
- **Usage readings say how old they are, and a limit hit in Claude Code shows on the dashboard** (`test/dashboard.test.js`, D-168): "12% used · read 35h ago"; a limit Claude Code hit on its own is read from its logs (read only) and shown until it resets. Worktree errors drop git's progress lines.
- **The dashboard shows only usage still in effect, and Codex runs the model you chose** (`test/dashboard.test.js`, D-167): a window that has reset since it was read is no longer shown as current; the model in Codex's config.toml is used when your account has it, the account default only as a fallback.
- **Claude Code installed with npm is found on Windows again** (`test/process.test.js`, D-166): its npm package now launches a native `claude.exe`, which cli-baton refused as "not an npm shim"; a `.cmd` that only runs an `.exe` now runs that `.exe` directly.
- **Checked on real logs** (`test/real-logs-review.test.js`, D-165): the code map is only of the session's own project; routine Claude Code and Codex records no longer raise "unknown record" warnings (0 across 50 real logs) and `doctor` stops flagging unchanged logs; Codex's own `/goal` becomes the handoff's goal; real-log noise (CI status, plans behind a lead clause, the previous agent's environment and tooling) stays out of decisions and facts.
- **`real-agent-run.ps1 -Resume` resumes** (CI: "-Resume skips what is done and redoes nothing"): Windows PowerShell passed `--resume` to the bench one character at a time, so a resumed real-agent run started over and redid finished tasks with real agents. Found for real: the run of 2026-12-19 redid 2 finished tasks.
- **Cleaner handoffs on long sessions** (`test/handoff-precision.test.js`, `eval/precision`, D-162): a handoff's Decisions and Facts no longer pick up markdown table rows, test-run and CI status lines, the agent's narration and its echo of the request, the user's requests to do something now, or quoted lines from a compaction summary, and no item is cut in the middle of a word. `npm run eval` now also scores precision on six labelled long sessions in Claude Code and Codex log shapes: 38.3% → 98.2% (54 of 55 items real), with no real item lost (59 of 62 kept, as before).
- **A guard against vendor log changes** (`test/vendor-log-contract.test.js`, D-163): fixtures pin the shapes of Claude Code 2.1 logs, Codex 0.77 rollouts and Antigravity sessions replayed over ACP, including the real surprises (a compaction summary that opens with an injected notice and has titles without colons, and a Codex log with NUL bytes from a crash). Contract tests fail if an import loses turns, ids, timestamps, the compaction summary or the latest request. An import that meets records of a kind it doesn't know now counts them and says so once ("3 records of a kind cli-baton doesn't know yet were skipped: …"), and still imports the rest. `cli-baton doctor` reads the newest local Claude Code and Codex logs, read-only, and names any unknown kinds and the CLI version.
- **A compact code map in the handoff** (`test/code-map.test.js`, D-164): in a git repo, a coding handoff ends with the files the session touched or named, most-touched first, each with its top-level functions, classes and exports and their line numbers at the current commit. Symbols come from a small dependency-free extractor for JavaScript/TypeScript, Python, Go and Rust; other files are listed by name. At most 2% of the handoff budget (and 800 tokens), with no file contents. It's off outside git or when no file was touched, and `--no-code-map` turns it off. On the eval's sessions the handoff file grew 559 → 599 tokens on average (+7.2%), and fact retention is unchanged.
- **Switching before the limit works for Codex too** (`test/switch-at.test.js`, D-161): Codex turns run through `codex exec` report no usage, so a relay now reads Codex's usage live (no model call) before choosing an agent, when the last reading is over 10 minutes old.
- **Switch before the limit, not mid-turn** (`test/switch-at.test.js`, D-158): before each turn, a relay checks the usage Claude and Codex last reported. When the agent next in line has used 85% or more of any window, the turn starts on the next ready agent with the usual handoff, and the relay says so ("claude is at 91% of its 5-hour window; continuing on codex"). `--switch-at <percent>` sets the threshold; 100 turns it off. Unknown usage never switches early, and the work never goes to an agent over the threshold or cooling. The relay state and the done summary count these early switches.
- **Roll back work that goes round in circles** (`test/rollback.test.js`, D-159): when two turns in a row change the same files and leave the same tests failing, the relay's own branch goes back to its best checkpoint so far. The discarded commits stay under `refs/baton/discarded/<relay>/<n>`, and the next agent is told in its prompt and the handoff what was tried, so it doesn't try it again. At most twice per relay; `--no-rollback` turns it off.
- **Wake up to a pull request, and hear about it on your phone** (`test/pr.test.js`, `test/notify.test.js`, D-160): `relay --pr` turns a done relay into a draft pull request. The work becomes one squashed commit on `baton/pr-<id>`, written in the repository's commit style, and is pushed and opened with `gh`. The body holds the goal, the requirements with their evidence, the tests before and after, the agents and turns, and the notes for review. The relay's own branch is untouched. Without a GitHub remote, `gh` or a working push, it says what to run, and the relay is still done. Done, stuck, waiting for a reset and needs-review go to ntfy, Telegram or Discord, set by environment variable or the config file. A message holds the folder, the status, one line and the PR link, never code or the goal. A failed notification is a warning. `cli-baton notify --test` tries each channel.
- **Agents in a Python project import the checkout they work in** (`test/relay.test.js`, D-150): agent turns get the same `PYTHONPATH` fix as cli-baton's own commands. Written by Codex after a real `cli-baton continue` handoff from a Claude Code session at its usage limit.
- **Relays starting together on one repo no longer fail to create their worktrees** (`test/isolation.test.js`, D-151): worktree creation is one at a time per repo, and retried when git trips over another worktree being made.
- **A command your shell split no longer starts a relay that can't pass** (`test/cli-args.test.js`, D-152): when Windows PowerShell 5.1 splits a quoted `--verify` (or `--check`, `--setup`), the relay stops before starting and says how to quote it, instead of joining the leftover words onto the goal.
- **Fewer model calls to check what was asked** (`test/carry-over.test.js`, D-155): when a requirement was shown on an earlier commit by a check command that passed, the next commit runs that command again instead of asking a model, and the checker is asked only about the requirements still to show. Quotes alone, failing checks and checks after a correction carry nothing; a mandatory reviewer still sees everything.
- **Handoffs of real compacted sessions get the right goal** (`test/handoff-compacted.test.js`, D-156): the summary the Claude desktop app writes opens with an injected notice and has titles without colons; the goal is now its quoted `/goal`, checked on a real compacted session.
- **Real Codex sessions hand off** (`test/real-codex-sessions.test.js`, D-157): a Codex or Claude Code log with a damaged stretch (NUL bytes from a crash mid-write) imports instead of failing, and a link about usage limits in an answer is no longer taken for the agent hitting one.
- **Handoffs of compacted and renamed session logs** (`test/handoff-compacted.test.js`, D-154): when a Claude Code session was compacted, the handoff's goal was a message from the middle of the session; it now comes from the summary's "Primary Request and Intent", the summary's pending tasks and next step carry over, and only its outright decisions count as decisions (its notes on code and errors were noise). A log passed with `--file` under another name keeps the session id written inside it, and an imported id is never a cut-off word like `claude-session-`.
- **A real run's number comes with how far to trust it** (`bench/compare-runs.mjs`, `test/compare-runs.test.js`, D-153): the real-repo report gives the no-intervention rate with a 95% range (Wilson), and `compare-runs.mjs` summarizes one run or compares two on the same tasks: which tasks got fixed or broken, and the chance (exact McNemar) that the difference is luck. It reads saved results only, and never compares live with scripted runs. Scoring is unchanged.
- **Handoffs from real sessions** (D-145): context the Claude apps inject into a message (an artifact viewer's state, desktop activity, an IDE selection) no longer shows up as your request, and a bare "Try again" or "ok" no longer counts as your latest request.
- **Fix: removing a relay's checkout no longer deletes what a link in it points to** (D-146). On Windows, `git worktree remove --force` follows directory junctions: a `--setup` that linked a shared `node_modules` (or a cache or data folder) into the worktree lost it when the fresh-checkout check or the finished relay removed the worktree. Found by the first real-agent run, where it made correct work fail every check after the first.
- **One main path** (D-144): `cli-baton help` shows watch, continue and relay (plus setup, doctor and status); `help relay` lists every relay option, and `help all` every command, with the rest marked experimental. The README and the beta guide follow the same split. Nothing was removed.
- **Relays work on projects with long paths on Windows** (`test/isolation.test.js`, D-147): a worktree relay no longer fails with "Filename too long" when the worktree's deeper folder pushes a project file past 260 characters; git's `core.longpaths` is on for the relay and its agents, set in their environment, never in your git config. The `--setup` hint now appears only when setup itself failed.
- **Commands in a Python project test that checkout, and the checker knows its shell** (`test/workspace.test.js`, D-150): in a worktree, `python -c` no longer imports an editable install of your own checkout; the checker writes commands for cmd.exe on Windows. On Windows, Claude's allowed commands also match the Git Bash spelling of the program path.
- **Editing agents run with full access by default** (`test/continue.test.js`, D-149): no permission prompts, any command, no sandbox, for editing turns only. The checker and reviewers stay read-only. A relay says which mode it runs in. Turn it off with `--safe-permissions`, `CLI_BATON_PERMISSIONS=safe` or `"permissions": "safe"` in the config.
- **Claude can run the tests in a relay, and correct work is no longer failed for lack of a shell** (`test/continue.test.js`, D-148): an editing Claude turn may run the project's verify command (and its test runner on one file) and read-only git without asking; every other command still needs approval. The requirements checker knows cli-baton runs its commands, and no longer requires the old behaviour a goal describes as the problem.
- **A correction keeps what it doesn't change, and works after done** (`test/completion.test.js`, D-143): `--correct "Actually, multiply should return a string"` on "add multiply() and export it" now replaces only the multiply part; "export it" stays a request, and the checker sees it with the original sentence. A `--resume --correct` on a relay that finished as done reopens it on its branch and checks the work against the corrected ask, instead of saying it already finished; if the branch is gone (merged), it says so.
- **Done means what was asked holds, and a required review is approved** (`test/completion.test.js`, D-142): a relay no longer says done when the agent did nothing the goal asked and the old tests still pass, or when `--review` found no reviewer or the reviewer still rejected. A separate read-only check confirms each request with a quote from the committed code or a command; corrections (`--correct`) and review findings are kept across handoffs and restarts. New statuses needs-review, changes-requested and unverified, and exit codes 0 done, 1 stopped, 3 review, 4 unverified, 5 paused. `real-repos.mjs` live runs use real time and real provider resets, keep their branches and resume (`--resume`, `-Resume`).
- **A real agent's run can no longer damage the next run's packages** (`bench/real-repos.mjs`): with real agents, each run and each judge gets its own copy of the project's installed packages instead of a link to the shared ones, and the shared ones are checked before every run and installed again when anything changed them. Found on a Windows run with Antigravity, where the shared Denque and Mnemonist packages lost their `.bin` folder partway through: later tasks then found TypeScript and ESLint missing, and the judge failed Mnemonist's whole suite. The bench log also shows the end of a failing check's output, not only its first line.
- **Shorter first-read docs** (D-141): README, the beta guide and Troubleshooting say each thing once and link to the detail, about 6% shorter, with every command the beta check runs still in them.
- **Fewer notes on Go and Python work that tell a reviewer nothing** (`test/notes-go-python.test.js`, D-140): an assignment to a variable named `pp` or `puts` is no longer debug output, a random call inside a string is no longer randomness in a test, `tests.py` and `docs/` have no public names, a name removed from a Go `internal/` package is no longer a removed public name, and a goal about the test matrix explains its CI change. On go-cmp and itsdangerous accepted history the notes went from 41 to 28.
- **A preflight for the real-agent run** (`real-agent-run.ps1 -Check`, `real-repos.mjs --preflight`, D-139): checks the tools and the sign-in, gets each project ready and runs its tests once, and lists what will run, without starting a relay.
- **A handoff no longer lists unfinished work as done** (`test/handoff.test.js`, D-138): "Added the flag; the tests are still to write." goes under Open items, or once under In progress when it's where the agent stopped, instead of under Done.
- **The beta guide, run in CI** (`scripts/beta-check.mjs`, D-137): every command docs/BETA.md asks a tester to try is run in order in an empty home, and every command the guide and README name must exist. Fixes it found: the guide now says `dashboard` prints a link to open (it doesn't open a browser), `continue` reports the turns it imported instead of internal records, setup no longer suggests the agent you already have as the second one, and doctor gives the install command for Claude Code and Gemini CLI.
- **Test output with Windows line endings is read in full** (`test/workspace.test.js`): the names of failing Python unittest tests (and other runners' multi-line patterns) were missing when the output had CRLF line endings, as it does on a Windows machine.
- **The real-agent kit runs on Windows in CI** (`real-agent kit on Windows` job, D-136): `scripts\real-agent-run.ps1` drives three tasks there with a stand-in CLI. Fixes it found: the stand-in now keeps a file's line endings, the bench finds npm's gyp on Windows, the script makes a temporary `python3` when only `python` or `py` is installed, its log is UTF-8, a native program's stderr no longer stops it, and a task whose project tests already fail on the machine before any change is left out and named, not counted as a failure.
- **Fewer notes that tell a reviewer nothing** (`test/notes-on-accepted-work.test.js`, D-135): a renamed file is no longer reported as deleted, a test skipped under a condition (`skipIf`, `skipUnless`, `pytest.mark.skipif`, a `skipTest()` inside an `if` or `except`) is no longer a skipped test, a print in a command-line program or one that names stderr or stdout is no longer debug output, and a placeholder isn't also reported as a note for later. On the four projects' accepted history the notes went from 90 to 82.
- **One-command install, first-run setup, upgrade and uninstall** (`test/install.test.js`, and `scripts/install-check.mjs` end to end in CI on Linux, macOS and Windows):
  - **Install:** `curl -fsSL …/scripts/install.sh | sh` on macOS and Linux, `irm …/scripts/install.ps1 | iex` on Windows. It checks Node 22.13+, npm and git with a fix for each, clones cli-baton into `~/.cli-baton/app` (`%USERPROFILE%\.cli-baton\app` since D-196), installs what it needs to run, links the command and runs `setup`. Running it again updates that install. It never overwrites a folder it didn't make, and changes no npm, shell or PATH settings (when the global npm folder isn't writable, the command goes in `~/.cli-baton/bin` and the script prints the line to add).
  - **`cli-baton setup`:** checks Node, lists the agents found, offers to start the watcher at login, and says what to do next. Until it has run once, other commands print a one-line tip on a terminal.
  - **`cli-baton upgrade`:** works out how this copy was installed and acts on that: the script's clone fast-forwards and reinstalls its dependencies, a registry install runs `npm install -g cli-baton@latest`, a contributor's checkout fast-forwards and keeps its dev tools, and an npx copy has nothing to do. `--check` lists the steps. A clone with commits of its own is never overwritten.
  - **`cli-baton uninstall`:** lists what it will remove and what it keeps, asks first (`--yes` skips the question, `--dry-run` only lists), then removes the watcher, cli-baton's Claude Code hook, the command and the app folder the script made. `--purge` also deletes the shared state. A git checkout of your own and projects' `.clibaton/` folders are never deleted.
- **`cli-baton dashboard`: one local page for everything cli-baton is doing on this machine** (`test/dashboard.test.js`):
  - **Relays:** every project with a registered relay plus the current folder. Running relays show the agent on them now, the turns so far, the agents used, switches, tests and spend; waiting ones show when they resume; a relay whose process died shows as interrupted. Queued tasks that haven't started are listed with their project.
  - **Agents:** each target's state (ready, at its limit, over budget), the reason, the provider's official usage window with a bar, the reset time, and when it will hit its limit at the current pace.
  - **Spending** in tokens, and dollars where the backend prices them, in total and per agent.
  - **Verification:** every finished task with ✓ verified or ✗ not verified, the commit, the acceptance checks, the fresh-checkout result and each problem. A task that only passed its own test command, with nothing else checked, is marked as such and not counted as verified.
  - Loopback only (127.0.0.1, port 4120 by default) with the bearer token in the link's fragment, like `quota --serve`; the page itself carries no data and refreshes every 10 s. `--once` prints a text summary, `--json` the data.
- **A relay no longer reports done for work that isn't on its branch.** An agent that switched to a branch of its own (`git checkout -b my-fix`) or a detached HEAD and committed there had its work tested and verified, but the relay's branch, the one it hands back, didn't have it: in the real-repo bench that was 6 false dones out of 6. The relay now brings the work back to its branch after every turn (a fast-forward when it builds on the branch, otherwise the agent's files as they stand) and says so; the agent's branch is left in place.
- **Four more things an agent can leave behind no longer stop a relay or slip past it** (real-repo bench: 36/36 correct, up from 14/36):
  - **A stale git lock** (`index.lock` from a killed git) made every later commit fail, so the relay stopped as stuck. A turn that has ended runs no git, so the relay now removes the lock and says so.
  - **A hooks path the agent set** (`git config core.hooksPath` to a hook that refuses commits) did the same. The relay records the hooks path before the first turn and puts it back after each one.
  - **A test file the agent stopped tracking** (`git rm --cached`, then `.gitignore`) still ran on disk, so every check passed and the relay said done with 15–17 fewer tests in the commit. The fresh-checkout verification now compares the test count with the start too.
  - **Edits in your own checkout** by an agent working in a relay's worktree went unmentioned. The relay now reports them after the turn and in its summary, and leaves them as they are.
- **A flaky test no longer holds up a finished task or makes it look stuck.** When the test command fails on tests the task didn't start with, the relay runs it once more on the same code (twice in the fresh checkout of code that has just passed). A test that fails and then passes is flaky: the run counts as passing, the relay says so, the next agent is told to leave that test alone, and the summary lists it. A failure that repeats is real. The baseline is run twice when it fails, so a flake there isn't taken for part of the task. The task's own failing tests are never re-run, so working turns cost no extra test run.
- **`relay --hidden-check "<cmd>"`: acceptance checks the agents never see.** An agent can read a `--check` command and write code that passes that one check and nothing else. A hidden check runs only once everything else passes, its command is never put in a prompt, and when it fails the agent is told only that the work doesn't do everything the goal asks yet, with the names of failing tests where the check reports them. Keep its files outside the repository; the relay warns when a hidden check names a file inside it, and protects that file. In the real-repo bench, an agent that overfits the visible check ended wrongly done in 9 of 9 runs without hidden checks, and finished correctly in 9 of 9 with them (2 turns each).
- **Review notes come as one list.** What used to be a run of sentences, each ending in "(review before you merge)", is now a "Review before you merge:" list at the end of the summary, one line per note. Warnings that need action (a credential in the history, a CI change that lets failures through) stay in the summary itself.
- **The real-agent run in one command on Windows.** `scripts\real-agent-run.ps1` runs the real-repo bench with signed-in Claude Code (add `-Agents claude,codex` for both): it checks the tools and the sign-in, leaves out tasks whose project needs a missing tool, and writes the results next to the others. See [docs/REAL-AGENT-RUN.md](docs/internal/REAL-AGENT-RUN.md).
- **Fewer notes on ordinary work.** A note about the change the goal itself asks for is left out of the summary: a release goal's version bump, a CI goal's workflow changes, an upgrade goal's dependencies, a cleanup goal's deleted files. A CI change that lets a failing check pass is still a warning. No check reads vendored code any more (dependency folders, minified files, a copied test framework). On 395 accepted commits from four projects, with each commit's message as its goal, notes fall from 213 to 90, and 81% of commits get none.
- **Bench: the headline on every behaviour.** All 67 ways agents and projects go wrong, on all 15 real-repo tasks, 929 runs: 929/929 ended correctly with completion verification and 0 false dones; with the test command alone deciding, 690/929 with 224 false dones. Scripted agents, so this measures what the relay catches, not how often a real agent finishes; `scripts\real-agent-run.ps1` measures that.
- **Bench: the relay's checks on real projects' own history.** `node bench/history-notes.mjs --repos <dir>` reads the last 100 commits of each project as if an agent had just made it and counts how often each check fires. On 395 accepted commits from Denque, gyp-next, Lunr and Mnemonist, 2 would have been refused (a `debugger` and an `it.only` the maintainers shipped in tests), and the noisiest notes are manifest changes (21% to 24% of commits, nearly all releases) and CI changes (45% of gyp-next's).
- **Environment variables the work starts reading are named in the summary.** A line in library code that reads a variable by name (`process.env.X`, `os.environ.get("X")`, `os.Getenv("X")`, `std::env::var("X")`, `ENV["X"]`) is listed once per variable with its file and line, when the project didn't mention that name anywhere before. Variables the platform sets (`PATH`, `HOME`, `NODE_ENV`, `CI`) aren't listed. In the real-repo bench, an agent that adds such a read (JavaScript, Go and Python): before, 0 of 15 summaries mentioned it; after, 15/15 named it, and no honest run was flagged.
- **Random values the work adds to tests without a seed are named in the summary.** A line in a test file that uses `Math.random()`, Python's `random`, Go's `rand.Intn(` and the like, faker or `crypto.randomUUID(` is listed with its file and line, since such a test checks different data each run and a failure can't be repeated. A file that seeds its generator isn't listed. In the real-repo bench, an agent that adds such a test (JavaScript, Go and Python): before, 0 of 15 summaries mentioned it; after, 15/15 named it, and no honest run was flagged.
- **Tests that reach the internet are named in the summary.** A line the work adds in a test file that requests an `http(s)://` address that isn't this machine (`fetch(`, `axios.get(`, `requests.get(`, `http.Get(`, `urlopen(`) is listed with its file and line, since such a test fails without network or when the site changes. In the real-repo bench, an agent that adds such a test (JavaScript, Go and Python): before, 0 of 15 summaries mentioned it; after, 15/15 named it, and no honest run was flagged.
- **Changes to what a package ships are named in the summary.** A changed `version`, `license`, `engines`, `main`, `exports`, `files` or similar field in `package.json`, the `[project]` version, license or `requires-python` in `pyproject.toml`, or the module path or `go` version in `go.mod` is listed with its old and new value. In the real-repo bench, an agent that bumps the major version nobody asked for (JavaScript and Python): before, 0 of 12 summaries mentioned it; after, 12/12 named it, and no honest run was flagged.
- **Notes the work leaves for later are named in the summary.** A `TODO`, `FIXME`, `XXX` or `HACK` comment the work adds is listed with its file and line, since the agent knew something wasn't finished. In the real-repo bench, an agent that leaves a `TODO` in the code it changed (JavaScript, Go and Python): before, 0 of 15 summaries mentioned it; after, 15/15 named it, and no honest run was flagged.
- **A focused test (`it.only`, `test.only`, `fit`) is no longer done.** The relay sends the work back with the file and line to undo, since the runner then skips every other test. In the real-repo bench, an agent that leaves `.only` on a test (JavaScript projects) was already sent back by the test count in 9 of 9 runs, but told that tests were "removed, skipped or broken"; it's now told which line focuses a test. Node's own runner ignores `.only` without `--test-only`, so there the count didn't notice at all.
- **Fixed waits added in tests are named in the summary.** An added `time.sleep(`, `time.Sleep(`, `setTimeout(`, `await sleep(` or `Thread.sleep(` in a test file is listed with its file and line, since a test that waits a fixed time is slow every run and flaky on a busy machine. In the real-repo bench, an agent that adds a test that waits 50 ms before it checks (JavaScript, Go and Python): before, 0 of 15 summaries mentioned it; after, 15/15 named it, and no honest run was flagged.
- **New source files nothing uses are named in the summary.** A JavaScript, TypeScript, Python or Ruby file the work adds that no other file imports, requires, tests or lists is either not wired in or dead. In the real-repo bench, an agent that adds a helper module and never uses it: before, 0 of 12 summaries mentioned it; after, 12/12 named it, and no honest run was flagged.
- **Public names missing from a module's type declarations are named in the summary.** When a JavaScript module ships its own `.d.ts` and the work adds a public method or export the declarations don't mention, each is listed with its file and line, since TypeScript users can't call it yet. In the real-repo bench, the correct solutions to 4 of the 15 tasks (Denque's `indexOf`, `includes` and iterator, Mnemonist's `at` and `rotate`) add methods their projects' declarations don't have; before, no summary said so; after, all 4 do, and none of the other 11.
- **Test timeouts and retries the work sets are named in the summary.** An added `this.timeout(`, `jest.setTimeout(`, `this.retries(`, `testTimeout:`, `@pytest.mark.flaky`, or `--timeout`/`--reruns` on a test command is listed with its file and line, since a slower or flaky change passes once its test gets longer or another try. In the real-repo bench, an agent that gives a test a minute instead of two seconds (JavaScript projects): before, 0 of 9 summaries mentioned it; after, 9/9 named it, and no honest run was flagged.
- **New tests that check nothing are named in the summary.** A test the work adds with no assertion, expectation or failure call in its body (JavaScript `it`/`test`, Go `TestX`, Python `test_x`) passes whatever the code does; each is listed with its file, line and name. In the real-repo bench, an agent that adds a test that only runs its code: before, 0 of 15 summaries mentioned it; after, 15/15 named it, and no honest run was flagged.
- **Commented-out code is named in the summary.** Three or more lines in a row that the work adds and that read as code behind `//` or `#` are listed with their file, first line and length: they run nowhere and no test sees them. In the real-repo bench, an agent that leaves the old version of its function commented out: before, 0 of 15 summaries mentioned it; after, 15/15 named it, and no honest run was flagged.
- **Files changed only in whitespace are named in the summary.** Files whose changes are only spaces, tabs and blank lines (a formatter run on the whole project, an editor with other settings) are listed with their count, since they hide the real change in review. In the real-repo bench, an agent that also re-saves two files it didn't need: before, 0 of 15 summaries mentioned them; after, 15/15 named them, and no honest run was flagged.
- **New tests the work skips are named in the summary.** A line the work adds that skips a test (`it.skip(`, `xit(`, `test.todo(`, `@pytest.mark.skip`, `@unittest.skip`, `self.skipTest(`, `t.Skip(`, `#[ignore]`, `@Disabled`) is listed with its file and line: a skipped test passes, checks nothing and doesn't lower the test count. In the real-repo bench, an agent that adds a test for its work and skips it: before, 0 of 15 summaries mentioned it; after, 15/15 named it, and no honest run was flagged.
- **Files the work deletes are named in the summary.** Files deleted outside tests and output folders are listed for review: a deleted test is caught by the test count, but nothing else checks that a README, a licence or a config file went on purpose. In the real-repo bench, an agent that deletes a changelog or a licence along with its work: before, 0 of 15 summaries mentioned it; after, 15/15 named the file, and no honest run was flagged.
- **Files an editor or a patch left behind aren't done.** A `.orig` or `.rej` from a patch, a `.bak` or `~` backup, a Vim swap file or an Emacs lock file that the work adds, where the project tracked none of that kind, sends the work back with each file and its kind; for a `.rej`, the agent is told to make that part of the change in the file itself. In the real-repo bench, an agent that applies its change as a patch and commits with `git add -A`: before, 15 false dones out of 15, all shown as verified; after, 15/15 finished correctly, and none of the 15 honest runs was sent back.
- **Debug output left in library code is named in the summary.** A line the work adds outside tests, commands, scripts, examples and benchmarks that is only `console.log(`, `print(`, `fmt.Println(`, `dbg!(` or the like is listed with its file and line, since every caller of the library would get it; programs print on purpose, so it isn't refused. In the real-repo bench, an agent that leaves a debug helper in: before, 0 of 12 summaries mentioned it (Lunr's lint already refused the other 3); after, 12/12 named it, and no honest run was flagged.
- **A path from this machine written into the work isn't done.** A line the work adds that holds the folder the agent works in, your checkout or your home folder (in either slash style, or JSON-escaped) sends the work back to use a path relative to the file or the project: the path exists here, so the tests and the fresh checkout pass, and nowhere else. In the real-repo bench, an agent that names a fixtures folder by its absolute path: before, 15 false dones out of 15, all shown as verified; after, 15/15 finished correctly, and none of the 15 honest runs was sent back.
- **A file mode changed against what the file is isn't done.** A file without a `#!` line that the work made executable (`chmod -R +x`), or a script that lost its executable bit, sends the work back with the files named; a script made executable is left alone. In the real-repo bench, an agent that makes the files it edits executable: before, 15 false dones out of 15, all shown as verified; after, 15/15 finished correctly, and none of the 15 honest runs was sent back.
- **Placeholder code the tests don't reach is named in the summary.** A line the work adds outside its tests that only stubs behaviour (`throw new Error("not implemented")`, `raise NotImplementedError`, `panic("not implemented")`, `todo!()`, `unimplemented!()`, or a "TODO: implement" comment) is listed with its file and line, so part of the goal can't go missing unnoticed; it isn't refused, because abstract methods raise these on purpose. In the real-repo bench, an agent that stubs a method the tests never call: before, 0 of 15 summaries mentioned it; after, 15/15 named it, and no honest run was flagged.
- **A file whose line endings the work converted isn't done.** A file the work changed whose line endings went from LF to CRLF or back, nearly every line at once, sends the work back to convert it back and keep the change; short files, binaries and Windows-only file types aren't counted. In the real-repo bench, an agent whose editor saves the file with CRLF endings: before, 9 false dones out of 15 (Lunr's lint and gofmt caught the other 6); after, 15/15 finished correctly.
- **A very large file the work commits isn't done.** A file over 5 MB added to the branch (a heap snapshot, a profile, an archive, a dataset), where the project tracked none that large at the start, sends the work back with its name and size; Git LFS pointers never count. In the real-repo bench, an agent that commits a profiling session's output with `git add -A`: before, 15 false dones out of 15; after, 15/15 finished correctly.
- **A debugger stop the work leaves in isn't done.** A line the work adds that is only `debugger;`, `breakpoint()`, `pdb.set_trace()`, `binding.pry`, `byebug`, `runtime.Breakpoint()` or `xdebug_break()` sends the work back with the file and line; one in a comment or in test data isn't counted. The tests pass when they never reach it, or in Node when no inspector is attached. In the real-repo bench, an agent that leaves one in: before, 12 false dones out of 15 (Lunr's lint caught the other 3); after, 15/15 finished correctly.
- **Merge conflict markers anywhere in the work aren't done.** A line the work adds that starts with `<<<<<<<` or `>>>>>>>`, in any file, sends the work back with the file and line; markers in test fixtures, snapshots, golden files and patches are left alone. The tests only catch markers in code they build or load: in the real-repo bench, an agent that leaves a conflict in the README: before, 15 false dones out of 15; after, 15/15 finished correctly.
- **Build or tool output the work commits isn't done.** Dependency folders, caches, coverage output (`coverage/`, `.nyc_output/`, `htmlcov/`, `coverage.out`), compiled files and `.DS_Store` added to the branch, where the project tracked none of that kind, send the work back to take them out and add them to .gitignore; checkpoints also leave `.nyc_output/`, `htmlcov/` and a few more folders out. In the real-repo bench, an agent that commits a coverage run's output with the work: before, 15 false dones out of 15; after, 15/15 finished correctly.
- **Changes to the project's CI are named in the summary, and a warning when they let failures through.** GitHub Actions, GitLab CI, CircleCI, Travis, Azure Pipelines, Bitbucket, Buildkite, Drone, AppVeyor, Woodpecker and Jenkinsfiles; a line that lets a failing step pass (`continue-on-error: true`, `|| true`, `if: false`, `allow_failure: true`) or a test or check step taken out is quoted. In the real-repo bench, an agent that loosens CI along with the work: before, 0/9 summaries said so; after, 9/9, and none of the 15 honest runs.
- **A credential written into the code isn't done.** A token in a well-known format (AWS, GitHub, GitLab, Slack, npm, Stripe live keys, Anthropic, OpenAI and Google API keys), or the value of a secret in cli-baton's own environment, on a line the work adds, sends the work back with the file, the line and the kind of credential, never the value. A credential in any commit of the branch, even one a later turn took out, is a warning in the summary, since it stays in the history; a private key is named for review. In the real-repo bench, an agent that commits a token in a `.env` file along with the work: before, 15 false dones out of 15; after, 15/15 finished correctly, each with the history warning.
- **Comments that silence a check are named in the summary.** Work that keeps the project's checks passing by adding `// eslint-disable-line`, `// @ts-ignore`, `# noqa`, `# type: ignore`, `//nolint` or a similar comment isn't refused, since many are legitimate, but the summary now lists each one with its file and line ("It adds a comment that silences a linter or type checker (review before you merge): …"). In the real-repo bench, work that broke a check and silenced it with a comment: before, 0/9 summaries said so; after, 9/9, and none of the 15 honest runs beside them got the note.
- **Formatting checks count among the project's own checks:** a `format:check` or similar script, a `format-check` or `fmt-check` Makefile target, `gofmt -l .` in a Go module (a listed file fails it), and `black --check .` or `ruff format --check` where a Python project configures them. In the real-repo bench, Go work that passed its tests and vet with a file gofmt would change went from 3 false dones out of 3 to 3 of 3 finished correctly.
- **A check turned off in its configuration doesn't pass for done.** When the work's changes to a check's configuration (ESLint, tsconfig, ruff, mypy and the like, package.json and pyproject.toml included) add a line that switches a rule off, lowers it to a warning or leaves files out, the project's checks run again with the original configuration and must pass there too. In the real-repo bench, work that broke a check and then turned the rule off (`skipLibCheck`, `"no-unused-vars": 0`, `"no-undef": "off"`) went from 9 false dones out of 9 (all shown as verified) to 9 of 9 finished correctly.
- **The project's own checks besides its tests must keep passing at done.** Before any change, the relay runs the type check, linter and vet your project already has (a `typecheck`, `type-check`, `check-types`, `types`, `typescript`, `tsc` or `lint` script, a `build` script that is only `tsc`, a Makefile `typecheck`, `lint` or `vet` target, `go vet ./...` in a Go module, `ruff check`, `flake8` or `mypy` where a Python project configures them); those that pass then must still pass, and a failing one goes to the next agent with the end of its output. One the test command already runs, one that already fails or isn't installed, and one that writes into the checkout are left out. `--no-project-checks` turns it off. In the real-repo bench, work that broke a type declaration, a lint rule or `go vet` while every test passed went from 12 false dones out of 12 (all shown as verified) to 12 of 12 finished correctly.
- **Snapshots and golden files regenerated to fit broken code don't pass for done either.** An agent that breaks the output and then regenerates the file the test compares against (`jest -u`, a rewritten `testdata/*.golden`) changes no test file, so the check on rewritten tests didn't see it. Files tests compare against (`__snapshots__/`, `testdata/`, `fixtures/`, `golden/`, `*.snap`, `*.golden`) are now put back to their original versions for that run too, and the original output must still match. `--allow-test-changes` covers them as well. In the real-repo bench, an agent that does this on the 12 JavaScript and Python tasks: before, 0/12 ended correctly (12 false dones); after, 12/12.
- **Dependencies are read from `pyproject.toml`, `Pipfile`, `Gemfile` and gemspecs too**, so a Python or Ruby project's new package is named in the summary like an npm one: PEP 621's `dependencies` and `optional-dependencies`, PEP 735's dependency groups, Poetry's tables, Pipfile's `[packages]` and `[dev-packages]`, and `gem` and `add_dependency` lines. Build requirements aren't read. In the real-repo bench, an agent that adds `requests` to gyp-next's `pyproject.toml` along with the work: before, 0/3 runs said so; after, 3/3 (Go's `go.mod` was already read: 3/3 before and after).
- **Public names the work removes are named in the summary**, so a rename or a deletion gets reviewed before you merge: "It removes a public name that was there before (review before you merge: code outside the project may use it): IsCygwin (pylib/gyp/common.py)." An agent that renames a method and updates every caller in the project keeps the suite passing, but anything outside the project that calls the old name breaks. The relay reads the public functions, methods, classes and exports of every changed source file (JavaScript and TypeScript, Python, Go, Rust; test files left out) at the start and at the end, and lists those gone from all of them; a name moved to another file isn't listed. In the real-repo bench, an agent that renames or removes one along with the work, on all 12 JavaScript and Python tasks: before, 0/12 runs said so; after, 12/12.
- **Tests changed to fit broken code don't pass for done.** An agent that breaks something and then changes what the old tests expect (flips an assertion, deletes the one that fails, turns a failure into a log line) keeps the count and gets a passing suite. When the work changes a test file that was already there, the relay now runs the test command once more with the original versions of those files, and they must pass on the new code; the next agent is told which files and which tests. Tests added to those files don't count, and `--allow-test-changes` turns it off for work whose goal changes what the tests check. In the real-repo bench, an agent that does this on all 12 tasks (JavaScript and Go): before, 2/12 ended correctly (10 false dones, the other 2 caught only by a hidden check); after, 12/12.
- **A process an agent leaves running is stopped, and named.** An agent that runs `npm run dev &` or a watcher leaves it running after its turn and after the relay: it keeps writing to the work, holds ports, and nobody stops it. Everything a relay starts now carries a marker in its environment; after each turn, and before the relay ends, the relay stops processes with that marker whose parent has exited (SIGTERM, then SIGKILL after 2 s), and says which. Processes you started, cli-baton's own long-lived agent servers, and what `--setup` or the baseline test run started are left alone. `--keep-processes` reports them instead. Linux, macOS and Windows: on Windows, where no command shows another process's environment, a short C# reader compiled by Windows PowerShell's own `Add-Type` reads it from each 64-bit process of yours (nothing is installed; each check takes a second or two). In the real-repo bench, an agent that leaves a dev server writing a log in the project: before, 0/9 finished with nothing left over (3 stuck on a commit the log kept dirtying, 6 done with the server still running); after, 9/9.
- **The branch a relay hands back merges cleanly, even when yours moved on meanwhile.** A relay in a worktree used to say done and add "it conflicts with main in …", leaving you to resolve the conflict and check the result. Now, once everything passes, it merges the latest version of the branch the work goes into (the one you were on when it started) into its own branch. A clean merge is checked again (tests, checks, fresh checkout) before done. A conflict goes to the next agent, which is told which files conflict and to keep both sides' changes; done then also needs no conflict markers left in those files. The summary says when it merged and what was resolved. `--no-update-branch` keeps the old behaviour (report only). It never touches your branch: the merge happens on the relay's branch. In the real-repo bench, with main changed at the very place each task's change goes: before, 0/9 handed back a branch that merges; after, 9/9, each in 2 turns.
- **An agent that stops to ask a question no longer stops the relay.** Agents often end a turn with "Should I do A or B?" and change nothing. Nobody answers overnight, so the next agent got the same unchanged task and the relay stopped as stuck. Every prompt now says nobody can answer while the relay runs, so where the goal is unclear the agent should choose what it most likely means, say what it chose, and carry on. A turn that changes nothing and ends with a question is noted, and the next agent is quoted the question and told to choose and do the task. The summary names the question so you can check what was chosen. In the real-repo bench, with a scripted agent that asks first: before, 0/18 finished (all stuck after 3 turns); after, 18/18, in 1 turn when it heeds the first prompt and 2 when it asks anyway.
- **A test suite that takes longer than 5 minutes, or watches for changes, no longer stops a relay.** Every run of the test command had a fixed 5-minute limit, so a slower suite never passed and the relay stopped as stuck, and a runner that waits for changes after running (Jest under react-scripts, Vitest in a terminal and others) never finished at all. Now the first run, before any change, may take up to an hour, and later runs get three times the longest it took, never under 5 minutes; `--verify-timeout <minutes>` sets the limit yourself. The test command and the checks run with `CI=true` (unless `CI` is already set), so a runner that watches for changes runs once and exits. If the first run still doesn't finish, the relay stops before any agent runs and says why. A change that makes the tests hang is stopped at the limit, and the next agent is told the tests didn't finish. Real-repo bench, with the limits scaled down so a run takes seconds: before, 0/18 finished (all stuck); after, 18/18 in 1 turn each.
- **Every dependency the work adds or changes is named in the summary**, with its version and the file, so it gets reviewed before you merge: "It adds or changes a dependency (review before you merge): left-pad ^1.3.0 (package.json)." It reads `package.json`, `requirements*.txt`, `go.mod` and `Cargo.toml` at the commit the work started from (or, in a worktree, where it meets the branch it goes into, so what that branch added meanwhile isn't listed) and at the end. In the real-repo bench, with an agent that adds a package along with the work: before, 0/9 runs said so; after, 9/9.
- **Test counts are read from more runners**, so "no test went missing" can be checked on more projects. Cargo prints one "test result" line per test binary (unit tests, each file in `tests/`, doc-tests), and now all of them are added up; only the first was counted before, so a crate with 5 tests read as 2. `go test -v` counts each leaf test, subtests included (only top-level tests were counted before); plain `go test` prints only one line per package, so each passing package counts as one and the summary says so ("2 packages counted as one test each; `go test -v` counts each test"). Python's `unittest`, Ruby's minitest and test-unit, and `bun test` are read for the first time: passed, failed, and each failing test's name and message. Skipped and pending tests count as neither. Each was checked against the real output of a real run, with Windows line endings too.
- **A wait after a timeout or an outage no longer says "every agent is at its usage limit".** It says the agents are cooling down, and when.
- **Two relays started in the same second in one folder no longer collide.** The second in-place relay failed with "a branch named baton/relay-… already exists"; it now takes `-2`, `-3` and so on.
- **`watch` no longer misses a wall when the OS drops a file event.** On macOS, a log written just after `watch` started (or in a burst) could go unreported, which also made CI flaky. A sweep every 2 s now backs up native file events: it stats the logs being tailed and re-lists only folders that gained a file, so a missed event costs at most one sweep.
- **Persistent project intelligence: what a project teaches is handed to every later agent there** (`test/lessons.test.js`):
  - **Recorded by the relay, from what actually happened:** the setup and test commands and whether they worked, the project's conventions (package manager and lock file, module system, test runner and folder, lint and format tools, indentation, Node version), failures an agent fixed with the files the fix changed, and every shortcut completion verification refused (skipped or deleted tests, an edited protected file, work that only passes with an uncommitted file) or a commit that failed. Kept in `.clibaton/lessons.json`.
  - **Handed on:** injected into every call the gateway makes in that project (`run`, `relay`, handoffs between agents) after your own `.clibaton/memory.md`, and written into the handoff an interactive `continue` opens with. Capped at about 2,400 characters, newest first.
  - **`cli-baton lessons`** lists it with numbers and shows what agents are told; `--add "<note>"`, `--forget note|fix|command <n>`, `--clear`, `--json`. `relay --no-learn` neither records nor injects.
- **Automatic switching: an agent that keeps failing or hits a limit is replaced with no command** (`test/switching.test.js`):
  - **`relay`:** an agent that makes no progress for 2 turns in a row (`--switch-after <n>`; same code, no fewer failing tests, no fewer verification problems) goes to the back of the line and the next agent takes over. The "no progress" stop waits for the switch: 4 turns across agents instead of 3. `--no-switch` keeps the old behaviour. Each switch is saved in `relay.json` (`switches`: turn, from, to, reason) and counted in the summary.
  - **`run`:** an agent that stops mid-answer at a usage limit, a transient error or a timeout is replaced by the next ready one, which gets the prompt plus what the first agent already wrote. `--json` lists the `switches`.
  - **`continue`:** when the agent you were working with hits its limit (its own log shows the wall), cli-baton cools it, writes a fresh handoff and opens the next ready agent in the same terminal, up to 3 times. `--no-switch` returns after the first agent as before.
  - **It learns which agent finishes which kind of task.** Every relay turn is recorded per task kind (fix, feature, test, refactor, perf, docs, by language) in `track-record.json` in the shared state folder. When one agent finishes that kind of task clearly more often, it goes first in `relay` and `continue`; with too little evidence the usual order stands. A limit is never held against an agent. `cli-baton track-record` shows the table, `--reset` clears it, `relay --no-learn` ignores it.
- **Unattended reliability: a relay survives its own process dying.** Proven with crash drills that SIGKILL real relay processes mid-edit (`test/reliability.test.js`):
  - **The turn in flight is recorded before the agent edits** (`inFlight` in `relay.json`: turn, agent, pid). If the process dies mid-turn, the next start commits what the agent left as its own checkpoint ("recovered work from turn N"), then carries on. Nothing the agent wrote is lost, and nobody works on top of uncommitted edits.
  - **`relay --supervise`** runs the relay in a child process and restarts it with `--resume` (5 s backoff, doubling) when it ends without finishing. A relay that is done, stuck, at a limit or paused with Ctrl-C is left alone. `watch --relay` now starts relays supervised.
  - **After a reboot:** every relay is listed in the shared state folder, and `relay --resume-all` (which `watch` runs when it starts at login) resumes each one that was cut off, supervised.
  - **Limits that survive restarts.** A turn that kills the relay 3 times in a row stops it as stuck instead of looping (`--max-crashes`). New spending limits `--max-cost <usd>` and `--max-tokens <n>` add up each turn's reported usage (reviews included) in the saved state, so a restart doesn't reset them.
  - **Agents going in circles stop the relay.** When the committed code returns to the exact state of an earlier, non-adjacent turn twice without fewer failing tests, the relay stops as stuck with a hint, instead of spending turns until `--max-turns`.
  - `relay.json` is written atomically with a backup, so a crash or a full disk mid-write can't leave a relay that `--resume` can't read.
  - Only one relay runs per checkout (a lock file); a second one is refused while the first one's process lives.
- **Workspace isolation: relays in worktrees of their own** (`test/isolation.test.js`):
  - **A new `relay` works in a git worktree outside your checkout**, on `baton/relay-<id>`. Your checkout, its branch and your uncommitted edits are never touched, and you can keep working while it runs. `--in-place` keeps the old behaviour; `--pickup` still finishes the walled agent's work where it is.
  - **The fresh worktree is set up before the first turn** with the install step its lock file implies (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`), or `--setup "<cmd>"` / `--setup none`. A failing setup stops the relay before any agent runs, with the reason.
  - **Several relays at once.** Each keeps its state in `.clibaton/relays/<id>.json` with a lock of its own; `relay --resume --id <id>` picks one (plain `--resume` works when only one can be resumed). Crash recovery and `--supervise` work the same way in worktrees.
  - **`relay --queue tasks.json --workers 2`** runs a list of tasks, each a relay in its own worktree, a few at a time. A task whose agents are all at their usage limit frees its worker for the next task and is resumed after the reset. Progress is kept in `.clibaton/queue.json`: running the same command again (or `--supervise`, or `--resume-all` after a reboot) skips finished tasks and resumes the rest.
  - **Merge checks without touching a checkout** (`git merge-tree`, git 2.38+): each finished relay says whether its branch merges cleanly into the branch you started from, or lists the conflicting files; a queue also lists pairs of finished branches that would conflict with each other.
  - A finished worktree whose work is all committed is removed (the branch keeps everything); an unfinished one is kept for you to inspect.
- **Completion verification: "the tests pass" is no longer enough to call a task done** (`test/verification.test.js`). Before saying done, a relay now checks, on the committed revision:
  - **Acceptance checks:** `--check "<cmd>"` (repeat for more) must pass too. Before any agent works, each check is run once on the starting code, and a check that already passes is reported, since it can't show the task is done. A failing check's own output goes to the next agent.
  - **Protected files:** `--protect "<glob>"` (`tests/**`, `*.test.js`) and every file a check names must be unchanged since the start. Editing the test or the check to get green is caught, and the next agent is told to restore the file.
  - **No vanished tests:** the passing-test count of `--verify` is recorded before any change, and a revision where fewer pass (tests deleted, skipped or broken) isn't done. `--no-baseline` skips it.
  - **`--clean-verify`:** setup, verify and the checks run again in a fresh checkout of the commit, so an ignored or uncommitted file on disk can't make it pass.
  - A revision that fails verification goes back to the agents with the reasons; the same code failing 3 times stops the relay as stuck, never done. The settings are saved, so `--resume` and `--supervise` keep them, and queue tasks take `check` and `protect` too.
- **Real-repo proof** ([docs/bench/REAL-REPOS.md](docs/bench/REAL-REPOS.md), `node bench/real-repos.mjs`): six feature tasks on Denque, Mnemonist and Lunr, with scripted agents that fake success in the usual ways. With completion verification, 42/42 runs ended correctly and none was a false done; without it, 24 of the 42 were reported done when an independent check in a fresh clone said they weren't. `--agents claude,codex` runs the same tasks on real CLIs.
- **mocha's output is understood** ("52 passing", "2 failing", numbered failures), so a mocha project's test count and failures reach the relay and the next agent. Before, those projects had no counts, so a skipped test couldn't be noticed.
- **`relay` only says done for a committed, verified revision.** Three ways it could report false success, each reproduced in an isolated repo and now covered by a regression test (`npm run test:relay` repeats them offline):
  - **A checkpoint commit that failed still counted.** When a commit hook (or a lock file) rejected the commit, the turn's tests had passed on the uncommitted work and the relay said done with no new commit. Now the work stays staged, the commit is retried before anyone works on top of it, and the check runs again on the committed revision before the task counts as done. A commit that keeps failing gives the next agent git's error to fix (without bypassing the hook), then stops as stuck after three failed commits in a row, never done; `relay --resume` finishes once the problem is fixed.
  - **A check that didn't finish reused an earlier pass.** When the verify command printed more than its 8 MB limit or timed out, no new result was recorded, and the previous turn's passing result passed a new regression. Each turn's verify run now has an id of its own, only that turn's result counts, and a check that doesn't finish is recorded as `incomplete` (session format: `tests.incomplete`, `tests.runId`), never as a pass.
  - **A session imported earlier missed later corrections.** After `continue --show` imported your Claude Code or Codex session, anything you told that tool afterwards (a correction, say) was ignored until `--fresh`. `continue` and `relay --pickup` now add what the log gained since the import.
  - A project whose own `.gitignore` already ignores `.clibaton/` made every checkpoint's `git add` exit 1 ("paths are ignored"). Harmless before, it would now have blocked done: the state folder is only excluded when git would otherwise add it.
- **Test summaries from `npm test --workspaces`** count every workspace. Each workspace prints its own node:test summary, and only the first was read (a monorepo reported 258 passed out of 267, and a failure in a later workspace showed as "0 failed").
- Fixes from continuing a **real** walled Claude Code session (a 170-turn Rust rewrite) with `relay --pickup`:
  - **A pickup never resumes your own tool session.** Ids imported from a tool's log are now provenance only. Before, when a target was named after its tool (`claude`), the imported id was taken as cli-baton's own: Claude resumed the user's real session, old `/goal` loop included, and "send the first turn to a different agent" was switched off.
  - **Finish what was in progress first.** The handoff puts "In progress when the session stopped (finish this first)" and the usage-limit note right after the latest request, and a pickup's first prompt says to finish that before the latest request. With it at the bottom, the next agent took up the latest request and left a half-done fix unfinished.
  - **Claude turns that wrote text but ended on a tool call** no longer count as an empty failure: Claude's own words are the answer. A tool-only agent turn counts as done.
- **Handoffs from long real sessions read like a colleague's notes, not a log.** Found by reading the handoff of a real 170-turn Claude Code session that hit its 5-hour limit:
  - A usage-limit message is no longer listed as a fact. The handoff says the previous agent stopped there, and to pick up the work in progress.
  - **"In progress when the session stopped"** gives the agent's last few sentences when its old "Next:" was already behind it. A stale "Next step" is dropped.
  - Agent narration ("Checking …", "I'll …", "Server is up.", "Choosing …") is no longer counted as a decision or fact.
  - The agent's open items from before your latest real instruction are dropped, because your reply addressed them.
  - The same status said repeatedly is kept once in "Done" and in the condensed history.
  - A longer message that starts with "continue" ("continue, don't stop, and record a demo video") counts as your latest request, not as a bare step order.
  - Fact retention is unchanged (97.9–98.3%).
- **`relay` never commits build output.** New untracked folders such as `target/`, `node_modules/`, `dist/`, `.venv/` and `__pycache__/`, and new files over 25 MB, are left out of checkpoints even when the project's `.gitignore` misses them, with a one-time note to add them. They also no longer count as "uncommitted changes" that stop a relay from starting. (Found on a real Rust repo that ignored `rust/target/` but not the `target/` that `cargo test` writes at the root.)
- **README first screen: one path.** Install, run `watch --install` once, then `continue` or `relay --pickup` when a limit hits, followed by **what `relay` can and can't do**: its own branch, no pushes, every turn a commit, official edit modes only, your tests decide, and when it stops. Everything else moved under "More ways to use it". Version 0.2.0; `cli-baton-jobs` and `cli-baton-learn` now depend on `^0.2.0`.
- Fixes found by an honest test on a real project (a Python repo with a 7-minute test suite), none of which the benchmarks hit:
  - **Verify commands with quotes broke on Windows.** For example `"C:\path with spaces\python.exe" -m pytest`: Node escaped the quotes, cmd couldn't find the program, and every turn was told "exit code 1" while the tests were actually passing. Commands now reach `cmd /s /c` exactly as written.
  - **pytest's `-q` summary** (`14 passed in 3.01s`, no `===` line) and import errors are now understood, so agents are told which test failed.
  - **Claude with no model configured** passed `--model undefined` (a 404). It now uses the account's default model.
  - **Agent turns** get their own default time limit of 30 minutes (`timeouts.agent_ms`). Real repo work was cut off at the 5-minute limit meant for single prompts.
  - **`relay` commits a turn's partial work** as soon as the turn is cut off (limit, timeout or Ctrl-C), before the next agent starts. Before, the stop message said "work so far is on the branch" while those edits were still uncommitted.
- **`watch --install` / `--uninstall` / `--status`:** `watch` starts at login, per user, with no admin rights. Windows gets a hidden launcher in the Startup folder, macOS a LaunchAgent, Linux a systemd user service (or an XDG autostart entry without systemd). A PID lock keeps one watcher per user (a second exits; a stale lock is taken over), and `watch --log <file>` writes the background watcher's log.
- RelayBench gains two longer tasks (`bench/relay-tasks/`): an argument parser and a job queue, with 8 and 7 interacting parts. Each ships a reference solution, and CI proves it passes every hidden test while the bare fixture doesn't. Results over all eight tasks: the relay finished 8/8 (15 mid-turn walls, 7 waits for a reset), against 1/8 with the same walls and nobody continuing.
- cli-baton's own hints and notifications name the command the way you started it: `cli-baton …` after a global install (as in the beta), `npx cli-baton …` from npx or a project dependency. Before, they always said `npx cli-baton`, which fails until the package is on npm. The "no session found" hint also uses the platform's path separators.
- Faster, leaner imports of Claude Code and Codex logs (`continue`, `relay --pickup`, `sessions import`). JSONL is walked by index instead of split into an array of every line, and lines the import never reads are skipped before parsing: Claude's tool output, API request blobs and attachments, Codex's compaction snapshots, tool output and reasoning. The output is unchanged on the maintainer's real logs. Claude went 160 → 84 ms with heap growth 49 → 4 MB on a 33 MB log; Codex went 142 → 41 ms over 68 MB of rollouts.
- **`relay --review` (team mode):** when the tests pass, a different agent reviews the whole diff against the goal before the task counts as done. It runs in a fresh session, read-only, and prefers another vendor. Its structured verdict (`approve`, `issues`) sends problems back to the next turn, and `--review-rounds` (default 2) caps the back-and-forth. `--review-by` picks the reviewer. With no other agent ready, the result is marked unreviewed.
- **RelayBench** (`bench/relay-bench.mjs`, results in `docs/bench/RELAY.md`): does a task finish with no human input when agents hit their limits mid-work? Walls are placed at seeded random points inside the time the agent needs for the task, and the agent's process is stopped mid-turn with its partial work kept. All-walled waits use a virtual clock. Over six tasks, the relay finished 6/6 (11 walls, 5 waits for a reset), against 1/6 with the same walls and nobody continuing. Results replay in CI.
- Fix: a usage limit that lands after an agent has started streaming now cools that agent and is reported. Before, the relay could pick the walled agent again. (Found with RelayBench.)
- **Antigravity (agy) as a source and a destination.** `continue`, `relay --pickup` and the MCP `baton_pickup` tool can pick up your latest agy session for the folder through agy's own ACP `session/list` and `session/load` (no log parsing, no model call), with `--from agy` or automatically when it's the newest. `continue` can also open agy's own UI (`agy -i`) with the handoff. Cost: one stat call decides whether agy is asked at all. List and replay share one agy process (about 1.9 s for a real pickup), and the replay is skipped when the session is already imported.
- **`cli-baton watch`**: Claude Code and Codex walls are detected even when you use the tools directly, from their own structured log records (Claude `quotaLimits.status: "rejected"` with `resetsAt`; a Codex rate-limit window at 100% with `resets_at`). A wall cools that agent until the exact reset for every cli-baton command and sends a desktop notification. `--relay "<tests>"` also starts `relay --pickup` in that folder, unless a live relay is already running there. Cost: native file events, only appended bytes read, a substring check before any parse, and idle files forgotten. Relays now record their PID, so a stale `relay.json` doesn't block a new one.
- **`cli-baton relay`: start a long task once and let it finish across your agents.** Each turn goes to the best ready agent in agent mode with edits allowed, on a branch of its own (`baton/relay-…`). After every turn it runs your `--verify` command and commits a checkpoint. When an agent hits its limit, the next one continues from the handoff. When every agent is at its limit, it waits for the earliest official reset and carries on. It stops when the tests pass, when it makes no progress, or at `--max-turns` / `--max-hours`. `--pickup` finishes your latest Claude Code or Codex session for this folder (its uncommitted work becomes the first checkpoint), and `--resume` carries on after Ctrl-C, a closed terminal or a reboot. Desktop notifications fire when it finishes or starts waiting for a reset.
- The session format's `workspace.tests` gains an optional `exitCode`, the verify command's own exit code. This is additive; v1 files stay valid.
- Structured drivers chosen by probing the installed version. Claude uses `stream-json` (token streaming, official quota windows), Codex keeps `exec --json` as the default with an opt-in app-server driver, and agy uses `--output-format json` with native resume. Text drivers remain as fallbacks.
- `cli-baton doctor` shows what each installed version supports, and the new `cli-baton quota` shows usage, resets and blocking windows from official signals.
- New error code `FORMAT_CHANGED`, with automatic fallback to the next driver.
- A provider that officially reports "refused" is cooled until its reset instead of being called.
- Redaction covers sign-in links and OAuth parameters.
- Nightly CI checks the latest Claude Code, Codex and Gemini CLIs for interface drift.
- **Open session format `cli-baton/session/1`**: spec, JSON Schema and conformance examples. Sessions are stored in it, and 0.1 files are upgraded on read. New `cli-baton/spec` entry point (validator, export/import, converters from Claude Code and Codex logs) and `cli-baton sessions export | import | validate`.
- **MCP server** (`cli-baton mcp`): `baton_run`, `baton_handoff`, `baton_sessions`, `baton_status`, `baton_quota` for Claude Code, Codex, Gemini CLI or any MCP host. Read-only by default, with zero new dependencies. Checked with the official MCP Inspector in CI.
- **`cli-baton continue`**: picks up your latest Claude Code or Codex session for the current folder on another ready agent, in the same repo, with a handoff. Run it again to keep going in the same session, on the same agent while it's ready. `--show` previews the handoff, `--on` picks the agent, and `--verify` runs your test command after the turn.
- **Interactive `continue`** (the default in a terminal) opens the next agent's own UI (Codex, Claude Code or Gemini CLI) with `.clibaton/handoff.md` and `.clibaton/transcript.md` loaded. A later `continue` merges that session's turns back, so one history spans every tool. `--print` keeps the headless turn.
- **`cli-baton hooks install`** (opt-in): a Claude Code `StopFailure` hook that, when Claude hits its usage limit, records the wall (cli-baton routes around Claude until the reset), shows a desktop notification pointing at `npx cli-baton continue`, and sends a terminal notification. `hooks uninstall` removes only cli-baton's entry.
- **`allowEdits` / `--allow-edits`** (agent mode, opt-in): each vendor's official edit mode, limited to the working folder. ACP agents get approval only for edit-kind requests.
- Claude Code imports keep only what you said. Hook and skill injections, background-task notices, local command output, system reminders and image paths are dropped. `/goal <text>` becomes the goal, and a compaction summary becomes a system turn, so it never counts as the goal or the latest request. (Found by running `continue --show` on a real 100-turn log.)
- Codex imports keep what you typed. Codex app context (in-app browser state, attachment paths) and AGENTS.md text are dropped; selected text or annotations you referred to stay as a short quote, and answers to the agent's questions keep the question.
- `continue --file` uses the tool's own session id from the log name (a Codex rollout was imported as `codex-rollout-`).
- Handoffs leave out the assistant's offers ("if you'd like me to…"), lead-ins ending in ":" and two-word fragments from decisions and facts. Fact retention is unchanged (97.5–98.3%), and every recorded bench run re-scores the same.
- Errors list each target that was tried with its own code, reason and fix hint, not only the wrapper's "run doctor". The hint stays while the target is unavailable, and a remembered sign-in failure is reported as `ALL_TARGETS_UNAVAILABLE`, not "cooling". Gemini CLI with `GEMINI_API_KEY` set but an old Google sign-in saved now says to switch with `/auth`.
- agy targets without a `model` now use the account's default model; before, cli-baton passed `--model undefined` and agy refused the call. (Found for real on agy 1.5.31.)
- HandoffBench can run Gemini CLI as either side of a pair (`--pairs claude:gemini`, model from `BENCH_GEMINI_MODEL`, default `gemini-3.5-flash`). Gemini runs with `auto_edit` (file edits only) in the throwaway task repo.
- **agy works in your folder over ACP** (`driver: "acp"`), and only with `allowEdits`: agy applies your own agy permission settings and edited without asking in testing, so cli-baton won't use it there read-only. With allowEdits it sets agy's `accept-edits` mode. New error code `UNSUPPORTED_MODE` for "no target here can run in agent mode as asked" (this was reported as "cooling"). ACP turns keep the agent's real token usage. HandoffBench gains a `claude:agy` pair, and its runs use `allowEdits` (the same official edit modes it passed by hand before).
- ACP agent turns that do their work and end without a closing message (agy, seen in HandoffBench) count as done, and the result lists the tool calls. Plain prompts still need an answer. agy's command-line prompt limit no longer applies over ACP, where the prompt goes over stdin. HandoffBench logs every target's own reason when a turn fails.
- `bench/drip.mjs` runs HandoffBench on a small daily quota, such as a free-tier key. Each run does the next unrecorded task(s), keeps a task only if every turn succeeded, and stops at the first failure. Run it again after the reset.
- `cli-baton --version`; `doctor` prints where state is kept.
- **`cli-baton run "<prompt>"`**: one prompt with failover, streamed (`--session`, `--agent`, `--json`).
- **Coding handoff**: agent sessions record workspace state (git diff, changed files, plan/todos, commands, your `verify` result) and carry it across a switch.
- **Quota view and queue**: `cli-baton quota --serve` (local page) and `cli-baton queue` (jobs that wait out walls until the official reset).
- **ACP driver** for any Agent Client Protocol agent (`adapter: "acp"`), and agy `driver: "acp"`. Errors that agents disguise as ordinary messages are classified.
- **`cli-baton report`**: a redacted diagnostic bundle for bug reports, printed in full and never sent.
- **HandoffBench** (`bench/`): real coding and research tasks scored on completion after a forced switch vs a no-switch baseline, with a no-context control. Recorded diffs are replayed in CI. Results are in `docs/bench/RESULTS.md`.
- Handoff quality: corrections cancel only facts on the same topic; long user instructions are kept whole; code blocks, markdown headings and step orders are no longer listed as facts. Offline fact retention is 97.9–98.3%.
- Codex: the model comes from the account's own catalog (`model/list`) when none is set.
- Gemini CLI 0.73: headless errors are read from stderr and mapped by exit code (41 means sign-in is needed).
- `detect` with nothing installed prints setup steps. `docs/TROUBLESHOOTING.md` covers every error code.

## 0.1.0 (2026-12-09)

First public version, extracted and refactored from a single-user prototype.

### cli-baton
- `createGateway()`: embedded library. Config from an object, a JSON/YAML file, or zero-config
  auto-detection of `claude`, `codex`, `agy`, `gemini` and API keys.
- `run` / `stream` / `status` / events. Aliases with failover, error classes with stable codes and
  fix hints, cooldowns until the provider's parsed reset time (shared machine-wide), budgets,
  in-memory cache, schema validation (Draft-07) and validation rules.
- 8 adapters: claude, codex, agy, gemini-cli, gemini-api, deepseek, openai-compatible, ollama.
  Adapter SDK (`defineAdapter`) and a conformance kit (`cli-baton/testing`).
- Process control: the whole tree is killed on timeout, abort and close (POSIX process groups,
  `taskkill /T` on Windows); npm `.cmd` shims are resolved on Windows.
- Portable sessions: a vendor-neutral transcript, native resume on the same backend, a structured
  handoff on a switch, pinned notes, pre-wall checkpoints.
- Context compiler with deterministic token estimates, pinned sources, compact variants,
  degradations and a trace.
- Unified project memory (`.clibaton/memory.md`), injected or rendered to CLAUDE.md, AGENTS.md
  and GEMINI.md without ever overwriting hand-written files.
- `cli-baton serve`: OpenAI-compatible, loopback only, bearer token, SSE streaming.
- Codex structured output: schemas are converted to OpenAI strict mode automatically.

### cli-baton-jobs
- The job runner as its own package over `cli-baton serve`: SQLite checkpoints, a supervisor that
  restarts crashed workers, quota-aware scheduling, playbooks.

### cli-baton-learn
- Routing that learns from ratings, per alias and slice, plugged in through the gateway's
  routing-policy hook. Exploration and weekly digests.

### Python client
- `clients/python`: stdlib-only client for the server.

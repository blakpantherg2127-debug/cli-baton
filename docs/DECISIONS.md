# cli-baton decisions

D-1..D-8 come from DESIGN.md §18; later entries record where the build departed from the design
and why. P-entries were provisional choices made while the design awaited approval.

- **D-1..D-8** see DESIGN.md §18.
- **P-1 Package dir `packages/core`.** The npm name `cli-gateway` was taken; the project became
  `cli-baton` (see D-26).
- **P-2 Independent modules first.** errors, redaction, process control, tokens and the context compiler
  don't depend on Q1–Q4, so they were built while waiting. The context compiler moved from M4 to M1.
- **D-9 Token coefficients are hand-set, not fit against tokenizers.** No tokenizer is available
  offline without adding dependencies. Coefficients are conservative (prose overestimates by ~10–20%),
  and `Calibration` learns a bounded per-target factor from reported usage. Changes DESIGN §7.3.
- **D-10 Calibration only from clean usage.** CLI-reported usage includes the CLI's own system
  prompt (~77k cached tokens for Claude Code), so only adapters that declare `usageIsPromptOnly`
  feed calibration.
- **D-11 New error class `timeout`** separate from `transient` (shorter default cooldown, 2 min),
  so a slow prompt doesn't bench a healthy backend for 5 minutes.
- **D-12 POSIX: the group is killed when the direct child exits normally too.** A CLI's leftover
  background workers count as orphans.
- **D-13 Context compiler order of admission is by score, not score/token density.** Density
  starves large important files in favor of many small items; truncation handles fit instead.
- **D-14 No automatic key rotation after a 429** (stricter than DESIGN D-7). The prototype moved to
  the next Gemini/DeepSeek key on a 429; in a public library that is a quota-evasion
  pattern. One key per target; a wall cools the target until the parsed reset.
- **D-15 Auth cooldown 10 minutes** (was 6 h). After `claude auth login` a user expects the backend
  back soon; 10 minutes still avoids hammering a signed-out CLI.
- **D-16 agy models come from `agy models`.** The real CLI showed the hardcoded model name was stale
  (the account now offers only "gemini-4-hydrogen-*"); detection reads the live list.
- **D-17 Handoff ranking.** The first eval run retained 3–25%: raw recent turns (with a recency
  boost) outranked the handoff, which got dropped, and generic assistant prose bloated it. Now:
  handoff priority 95 with compact variants; condensed older turns are a separate source at 45;
  the history recency boost is 15 (was 50); assistant sentences count as facts only when concrete.
- **D-18 Correction cue words never anchor a topic.** "Scratch that, X" followed later by "Scratch
  that, Y" made Y supersede X through the word "scratch". Found by the eval; fixed with a cue-word
  stoplist.
- **D-19 User decisions and corrections are always kept**; only assistant sentences need concrete
  content. ("Scratch that, we will migrate with dual writes" was being lost.)
- **D-20 Compact variants in the context compiler.** A source can offer smaller renderings that are
  tried before truncation, so a tight budget drops low-value sections instead of cutting through
  facts.
- **D-21 Codex schemas are converted to OpenAI strict mode** (all properties required, optional
  ones nullable, `additionalProperties: false`, nulls stripped afterwards). Found by running the
  README quickstart from a clean folder: real codex rejected an ordinary schema.
- **D-22 The eval has two modes.** Offline (CI) scores prompt content; live asks a real backend.
  The design's "switch at k = ⅓, ½, ⅔" became budget ratios (25 / 35 / 50%), because with scripted
  transcripts the switch point only matters through how much history must be compressed.
- **D-23 Fakes only where no login exists.** The user asked for real verification. Every feature was
  run against the real CLIs on this machine; scripted fakes remain only for CI machines (GitHub
  runners can't sign in to the user's accounts) and for failure modes that can't be triggered on
  demand (crashes, hangs).
- **D-24 Learning plugs in through a routing-policy hook and events.** The core gains
  `routingPolicy` and richer `result`/`error` events; `cli-baton-learn` keeps its own SQLite
  ledger. The legacy HTTP rating page and bench stay on main (they were tied to the old dashboard).
- **D-25 Prototype-only code is not part of this repository**, including an agy account-rotation
  plan, which conflicts with the no-rotation rule.
- **D-26 Name: cli-baton.** `cli-gateway` was taken on npm. Packages: `cli-baton`, `cli-baton-jobs`,
  `cli-baton-learn` (unscoped: a scope would need an npm organization). Env vars `CLI_BATON_*`,
  state in `.clibaton/`, config `clibaton.config.{json,yaml}`.
- **D-27 Public history starts fresh.** The public repository begins with a single commit of the
  released tree; the prototype's history stays private.

## 1.0 (roadmap approved 2026-12-11)

- **D-28 Claude: speak stream-json directly; the Agent SDK is not a dependency.** It's the same
  protocol, with zero dependencies and no lag behind SDK releases. The SDK can be added later as an
  optional driver.
- **D-29 The quota view is a local web page, not a tray app.** No Electron/Tauri dependency on 3 OSes.
- **D-30 This public repository is the working home**, with one pull request per milestone.
- **D-31 Never call anything that spends or extends quota.** The Codex app-server client refuses
  `account/rateLimitResetCredit/consume` (and login/logout) before anything is sent.
- **D-32 Bench coding tasks are scored only by hidden tests.** LLM judges are used for research tasks
  only, and never the same model as the agents.
- **D-33 Codex turns default to `exec --json`, and `app-server` is opt-in.** exec-json is documented and
  stable. The app-server is labelled experimental by Codex, so cli-baton uses it for the official
  quota read (which spends no model quota) and as an opt-in driver until nightly CI shows it's stable.
- **D-34 Approval requests from a CLI are declined, never approved.** cli-baton can't ask a human, and
  approving would add permissions. The user's own CLI config decides what runs unattended.
- **D-35 An official "refused" quota signal cools the provider until its reset.** For example
  Codex `ordinaryUsageAllowed: false`. That respects the limit and saves a wasted call. Per the
  protocol, recovery is never inferred from percentages.
- **D-36 Probes use `--version`/`--help` only, and the cache is keyed by executable, arguments and
  mtime.** A real bug (one cache entry per executable) hid Codex's app-server; it's fixed and
  covered by a test.
- **D-37 Fixtures are sanitized before commit** (`scripts/sanitize-fixture.mjs`): local paths, ids,
  account data, sign-in links and secrets are removed. A test scans every fixture.
- **D-38 The session format is cli-baton's own storage format, not an export-only view.** Every
  session is written as `cli-baton/session/1`, so the spec stays honest (the reference
  implementation uses it) and import/export is lossless.
- **D-39 Unknown record types are warnings, not errors.** Readers must ignore and preserve them so
  the format can grow (`x-` for tool-specific records). Only a different major spec version is
  refused.
- **D-40 JSON Schema draft-07**, validated with the Ajv instance cli-baton already ships. One
  definition per record type; the header and line rules are checked in code.
- **D-41 Converters read tools' own logs only on explicit command** (`sessions import --from claude|codex`),
  and test fixtures for them are synthetic. Real logs were used on the maintainer's machine for
  verification only; no content left the machine.
- **D-42 The MCP server is implemented directly on stdio JSON-RPC, without the official SDK.**
  The SDK brings 17 dependencies (express, hono, zod, …) for transports cli-baton doesn't use. The
  stdio subset (initialize with version negotiation, tools/list, tools/call, ping, cancellation) is
  small. The official MCP Inspector checks it in CI, so conformance is still tested by the
  reference tool.
- **D-43 MCP tool errors are tool results (`isError: true`) with code and hint**, not protocol
  errors, so the calling agent can read them and choose another backend. Protocol errors are only
  for malformed requests.
- **D-44 The Codex model comes from the account's own catalog** (app-server `model/list`, its
  default entry), not from `config.toml`. Found for real: a config default can name a model the
  signed-in account can't use, and every call then fails. The user's config is never edited; an
  explicit `model` on a target still wins.
- **D-45 ACP agents that report errors as ordinary messages are classified anyway.** agy answered
  a refused prompt with a normal message chunk ("⚠ You do not have a valid license…"). A
  short reply that matches a known error shape becomes AUTH_REQUIRED or QUOTA_LIMIT, so the
  gateway fails over instead of returning the warning as the answer.
- **D-46 Edit permissions are opted into by the demo and bench configs, never by cli-baton.**
  The demo and HandoffBench pass `--permission-mode acceptEdits` (Claude) and a workspace-write
  sandbox (Codex) as each target's `extraArgs`, inside a throwaway copy. cli-baton adds no
  permission flags of its own.
- **D-47 HandoffBench scores only the hidden tests.** Agents may add tests of their own; counting
  them inflated scores in the first real run, so they are excluded. Every run records its final diff,
  so a scoring change can be re-applied to recorded runs (`--rescore`) without new model calls.
  CI replays recorded diffs to make sure published scores stay reproducible.
- **D-48 HandoffBench has a no-context control.** Agent B continues from the repo alone with
  "Continue the task.". When requirements live in the code (`refactor-inventory`), the control can
  do as well as the handoff: that's an honest result, not a failure. The `ledger-chat` task puts the
  requirements only in the conversation, which measures what the handoff itself carries.
- **D-49 `export --strip-paths` scrubs paths in every spelling**: native, forward-slash, and
  JSON-escaped once or twice, because agents echo paths inside tool output that is itself
  JSON. Committed evidence is checked by a test.
- **D-50 Supersession requires the same topic.** A correction cancels an older fact only if they
  share two anchors, or if the correction covers every subject word of the older fact ("The
  offsite moves to Lisbon" covers "The offsite is in Porto"). Units (MB, ms) are never anchors, and
  a capital right after "Update:" starts a clause rather than naming something. Before this, one
  shared word ("api", "savings", "MB") wrongly cancelled unrelated facts. "requires" now counts as
  a constraint. The eval scorer matches whole words only: a superseded name "Ana" had been found
  inside "canary". Offline fact retention went from 94.6–95.8% to 97.9–98.3%, and the CI gate is
  now 95%.
- **D-51 Bench tasks are versioned; only the current version counts.** `incident-research` v1
  asked for "(q1) longest: …", which Claude haiku sometimes wrote as `q1_longest` in its first
  turn, before any switch. Codex then kept that format. The saved session showed that the
  switch-vs-baseline gap came from agent A's first turn, not from the handoff. v2 names the exact
  top-level keys. The v1 runs stay in the results files and are listed as excluded on the results
  page, together with an earlier grader change on v1 and its original scores. Lesson: a bench
  prompt must leave one reasonable reading of the output format.
- **D-52 Each bench run stores its redacted session.** It holds what each agent was told and
  answered, and the workspace state after each turn. Without it, the v1 failure above couldn't be
  diagnosed. Exports now also scrub the system temp folder, and a test scans every committed
  result for personal paths.
- **D-53 Handoff summaries respect long user specs.** User sentences are clipped at 900 characters,
  not 320, so a list of required keys survives whole. Lines inside fenced code blocks are no longer
  extracted as facts, and short step orders ("Do q1 and q2 now.") aren't listed as standing
  constraints. These were found while diagnosing D-51. They didn't cause it, but each one made the
  handoff worse.
- **D-54 `cli-baton continue` is the front door.** The moment people need this product is "my agent
  walled mid-task", so one command covers it. It finds the latest Claude Code or Codex log for the
  current folder (read-only, on explicit command, per D-41), imports it, and runs a different ready
  agent in agent mode in the same repo with the handoff. A log written by an agent cli-baton itself
  ran is recognized by its native session id, so a second `continue` stays in the same cli-baton
  session, with the same agent while it is ready. Found for real: without this, the second run
  imported Codex's own log and produced a handoff of a handoff. cli-baton adds no permission flags;
  editing is allowed by the agent's own config or a project config's `extraArgs`.
- **D-55 The clean-room quickstart runs sealed and proves its backend.** PATH holds only Node, HOME
  is empty and no keys are set, and the fake must actually serve the calls. Found the hard way: the
  first local "pass" had silently used the maintainer's real CLIs, because the script's synchronous
  spawn blocked its own fake server. In a clean container that became a silent deadlock.
- **D-56 Gemini CLI is verified through an API key, not Google sign-in.** Found for real on
  2026-12-14 with Gemini CLI 0.73.0: Google sign-in succeeded in the browser, then was refused with
  "This client is no longer supported for Gemini Code Assist for individuals … migrate to the
  Antigravity suite". Antigravity is agy, which refuses prompts on this account with a license
  error. The Gemini half of the done-criteria ("works in Gemini CLI") therefore needs a
  `GEMINI_API_KEY` or a Cloud project. cli-baton classifies the refusal as AUTH_REQUIRED, with a hint
  naming those routes.
- **D-57 ACP: wait for the session/load replay to go quiet.** Gemini CLI 0.73 answers
  `session/load` first and then replays the old conversation. The first real two-turn ACP session
  returned "4250" for "add 8" (the replayed "42" plus the new "50"). The driver now waits until
  updates have been quiet for 300 ms (at most 5 s) before sending the prompt. The scripted agent
  reproduces the late replay with model-like latency, and the real retest answered "42", then "50".
- **D-58 Gemini quota messages are QUOTA_LIMIT.** Found for real: "You have exhausted your daily
  quota on this model" and "Resource has been exhausted (… 429)" were classified as generic
  backend errors. A walled backend must wait for its reset rather than be retried, so both are
  now QUOTA_LIMIT. Gemini 0.73's headless driver also passes `-p ""` (the prompt goes on stdin),
  and passes `--skip-trust` only in cli-baton's own empty work folder, never in a project.
- **D-59 `--allow-edits` is an opt-in mapped to official edit modes, never a bypass.** Found in a
  usability review: with default settings, the headless agent that `continue --print` runs could
  only read, because Claude `-p` and Codex `exec` can't ask anyone for approval. The maintainer
  approved an explicit flag (2026-12-15). It maps to Claude `--permission-mode acceptEdits`, Codex
  `sandbox_mode="workspace-write"` and Gemini `--approval-mode auto_edit`, in agent mode only. ACP
  agents get "allow once" for edit-kind permission requests only. Commands, network and "skip all
  permissions" modes are never enabled by cli-baton.
- **D-60 `continue` opens the next agent interactively by default.** People work inside the
  agents' own UIs, not in a one-shot command. In a terminal, `continue` writes
  `.clibaton/handoff.md` (summary plus workspace state) and `.clibaton/transcript.md` (the full
  earlier conversation, so long, messy sessions lose nothing the summary missed). It then opens
  Codex, Claude Code or Gemini CLI with "read the handoff and continue" as the first message, and
  the user approves things there as usual. A lineage file (`.clibaton/continue.json`) lets the next
  `continue` merge that interactive session's turns back into the same cli-baton session. `.clibaton/`
  writes its own `.gitignore`. `--print` keeps the headless turn.
- **D-61 The wall notice is an opt-in Claude Code hook plus a desktop notification.** Claude Code's
  `StopFailure` event (matcher `rate_limit`) is the official signal that a turn ended on the usage
  limit. Its docs say its output can't reach Claude Code's UI (only `terminalSequence` is honored),
  so `cli-baton wall` records the wall in cli-baton's shared state, shows an OS notification and
  emits OSC 9. `hooks install` writes the project's `.claude/settings.local.json` by default (not
  committed, and the command holds a local path), or `--user`. It is idempotent, and uninstall
  keeps everything else. Verified for real: Claude Code runs project hooks in headless mode and
  `cli-baton wall` records the event; the Windows toast displays. Not triggerable on demand: a
  real usage-limit `StopFailure`, so that path is tested against the documented event shape.
- **D-62 Handoffs carry the user's latest request.** The goal comes from the first message, so a
  session that began with "do steps 1 and 2, then stop" told the next agent to stop. Codex did
  stop in a real run. The handoff now has "Latest request from the user", the most recent user
  message that isn't a bare step order like "Continue.". In compact variants it's the first
  sentence (at most 160 characters), and the tightest variants leave it out to keep facts. Offline
  fact retention is 97.5–98.3% (it was 97.9–98.3%): a small cost at the tightest budget for not
  losing the user's current instruction.
- **D-63 Antigravity (`agy`) is the Google subscription route; it works in your folder only with
  allowEdits.** Google ended Gemini CLI sign-in for individual accounts (June 2026) and moved
  consumer developers to Antigravity. The maintainer reports that Antigravity's terms now allow
  wrapping the unmodified binary as a subprocess (headless or ACP), which is all cli-baton does.
  cli-baton has not reviewed those terms itself. Gemini CLI stays supported with your own API key,
  but a free key's ~20 requests/day is only a few agent turns. Verified for real on agy 1.5.32: over ACP, agy's
  `default` mode follows the user's own agy settings and edited a file with no permission
  request. So cli-baton can't promise read-only there. `agentMode` for agy is on only with
  `driver: "acp"`, and the gateway skips it in agent mode unless the call has `allowEdits`
  (new capability `readOnlyAgent: false`, new code `UNSUPPORTED_MODE`). With allowEdits,
  cli-baton sets agy's `accept-edits` session mode itself. ACP turns now keep the agent's
  reported token usage (agy reports it per turn) instead of estimating it.
- **D-64 `relay`: the task finishes even when you don't come back.** `continue` saves a task when
  you run it. The higher promise is that no one has to: start a task (or pick up the session that
  just walled) and cli-baton drives it to "tests pass" across every agent, waiting out resets
  instead of evading them. The design choices:
  - **Your tests define done.** `--verify` is required; nothing else counts.
  - **Work goes on its own branch, with a checkpoint commit after every turn**, using your git
    identity, or a clearly automated no-reply one when the repo has none. No work is lost to a
    wall or a crash, and you review one branch.
  - **`.clibaton/` is always excluded** from checkpoints.
  - **Edits are allowed** (each vendor's official edit mode); permission-bypass modes are never
    used.
  - **Stopping:**
    - when the tests pass;
    - when nothing changes for 3 turns (same tree, same failing count);
    - after 3 rounds in a row where agents fail without being at a limit;
    - or at `--max-turns` / `--max-hours`.
  - **State is saved after every step** (`.clibaton/relay.json`), so `--resume` survives Ctrl-C or
    a reboot, and judges progress from the resume.
  - **`--pickup` treats uncommitted work as the picked-up session's**, so it becomes the first
    checkpoint. A fresh start refuses a dirty tree, so your own edits are never swept up.
  - **Verified for real:** Claude Code (Haiku) did steps 1–2, then a simulated wall, then
    `relay --pickup` ran Codex for steps 3–5, with 8/8 tests in 30 s. The wall itself can't be
    triggered on demand, so all-walled waiting, resets and stalls are covered by scripted agents
    in CI.
- **D-65 Walls are read from the vendors' own structured records, live.** Claude Code writes
  `quotaLimits: { status: "rejected", resetsAt, rateLimitType }` on the turn that hits a limit.
  Codex writes its official rate-limit windows (`used_percent`, `resets_at`) with every turn. Both
  are structured data the tools record themselves, not text scraping, so reset times are exact.
  `watch` tails the logs with `fs.watch` (recursive; a light sweep backs it up, see D-74) and reads only the bytes
  appended since its last read. Lines are matched with a substring test first, then parsed. Old
  history is skipped by timestamp, and each wall is reported once.
  - **Real check:** over the maintainer's 1.9 GB of logs it found 46 Claude walls and 5 Codex
    walls, with reset times matching the vendors' own messages, at about 300 MB/s.
  - **agy isn't covered** (its logs aren't documented JSON). agy walls are detected when
    cli-baton runs it (its ACP quota message, verified for real).
  - `--relay` starts a detached `relay --pickup` only if no live relay (PID check) is already
    running in that folder.
- **D-66 Antigravity sessions come in through ACP, not its files.** agy keeps conversations in
  undocumented binary files, but its ACP server offers `session/list` (id, folder, title, updated
  time) and `session/load` (the history replayed as structured updates). Both are official,
  read-only and make no model call, so pickup works even while the agy quota is used up (verified
  for real on 1.5.32: 486 sessions listed; the newest for a folder imported, with its goal and
  files in the handoff). Starting agy takes about 1 s, so auto-discovery asks it only when a single
  stat of agy's conversation store shows activity newer than the newest Claude Code / Codex
  session. List and replay share one process, and the replay is skipped when the session is
  already imported. agy is spawned outside the project: the folder travels as a protocol parameter.
  ACP updates carry no times, so imported turns get ascending times ending at the session's
  `updatedAt`.
- **D-67 Team mode reviews before "done", cheaply.** Passing tests prove what the tests check,
  not that the goal was met. With `--review`, a different agent (another vendor first) gets the
  goal, the test status and the whole diff from the relay's base commit (capped at 80k
  characters, with a full `--stat`). It runs as a plain read-only prompt in a fresh session, so
  it has no edit rights and doesn't anchor on the implementer's reasoning, and it costs a fraction
  of an agent turn. It must answer in a schema (`approve`, `issues[]`), validated by the gateway.
  Approval wins (notes are kept). Rejections become the next turn's prompt, and the tests must
  still pass. Rounds are capped (default 2) so two models can't ping-pong forever. An unresolved
  review ends as "done, with open issues" and the list, never silently.
- **D-68 RelayBench measures "finished unattended", with walls inside the work.** HandoffBench
  measures how much of a task survives one switch. RelayBench measures what the relay promises:
  with no human input, does the task end with the hidden tests passing?
  - **Placing the walls.** Each agent is walled once, at a seeded random point between 10% and
    70% of the time agent A needed for the same task alone. A first scheme (15–45 s) was
    discarded: those walls landed after the code was written.
  - **Mid-turn walls are real kills.** The gateway's timeout stops the CLI's process tree, the
    partial edits stay, and the agent is cooled for 5 h. Only the vendor's limit message is
    simulated.
  - **The all-walled wait uses a virtual clock** (the relay's injected `now`/`sleep`), so no real
    hours pass.
  - **Three conditions.** `single` (no walls), `walled` (same wall, nobody continues: what you
    come back to today) and `relay`.
  - **It found a real bug:** a limit hit after streaming had started skipped the cooldown.
  - **Result:** relay 6/6, walled 1/6, single 6/6. The tasks are small: walls land in the first
    turn, so multi-turn handoff quality stays HandoffBench's job.
- **D-69 Imports parse only what they read.** A real 33 MB Claude Code log is mostly records an
  import never uses: about 18 MB of API request blobs, attachments and snapshots, plus 6.5 MB of
  tool output. A 30 MB Codex rollout is about 22 MB of compaction snapshots, tool output and
  reasoning. Both importers now walk the text by index (no array of every line) and skip those
  lines before `JSON.parse`.
  - **Claude** uses a substring test. Claude writes compact JSON, so a record's own type always
    reads `"type":"user"` / `"type":"assistant"`.
  - **Codex** uses a prefix pattern anchored on the shape Codex writes, including the `ordinal`
    field newer versions add. Any other line shape is parsed, so a format change can slow the
    import but never drop records.
  - **Checked:** identical output on the maintainer's 6 Claude logs and 25 largest Codex
    rollouts. Heap growth on the largest dropped 49 → 4 MB (Claude) and 37 → 15 MB (Codex), and
    time roughly halved and quartered.
  - **A mistake the tests caught:** a first unanchored pattern read a payload's type as the
    record's own.
- **D-70 `watch` at login: one file per platform, per user, reversible.** A watcher you have to
  remember to start misses the wall it exists for. `watch --install` writes exactly one per-user
  file, with no admin rights and no scheduled-task or registry changes:
  - **Windows:** a `.vbs` launcher in the Startup folder (window style 0, so no console).
  - **macOS:** a LaunchAgent, restarted only if it fails.
  - **Linux:** a systemd user unit (`Restart=on-failure`), or an XDG autostart entry when systemd
    isn't there.
  `--uninstall` removes it. The watcher logs to a file (`--log`) instead of relying on shell
  redirection, so the launchers need no quoting tricks. A PID lock in the machine state folder keeps
  one watcher per user: a second exits, and a lock whose process is gone is taken over.
  Verified for real on Windows by running the generated launcher (not installing it): hidden
  start, log written, second watcher refused, stale lock taken over. macOS and Linux are covered
  by the generated files' tests.
- **D-71 RelayBench tasks ship a reference solution.** The two longer tasks (`bench/relay-tasks/`:
  an argument parser to an 8-part spec, and a job queue to a 7-part spec with one rule given only
  in the goal) each carry `reference/`. A CI test copies it over the fixture and requires every
  hidden test to pass, and requires the bare fixture to fail them. A low score then can't come
  from an impossible or broken task. They are RelayBench-only (not in `bench/tasks/`), so
  HandoffBench's task set and recorded results stay unchanged. Real runs: Claude alone 2/2 (the
  parser took two turns), walled 0/2, relay 2/2, with both agents walled and a reset waited out
  in each.
- **D-72 A real project finds what benchmarks don't.** The first honest test ran on the
  maintainer's robotics project, in a scratch clone (a Python repo with 251 tests and a 7-minute
  suite). The task was a real one: fix two bugs in `drone/preflight.py` and add its first tests,
  scored afterwards by acceptance tests written before any agent ran. It failed twice, both
  times because of cli-baton, never because of the agents:
  - Claude with no pinned model got `--model undefined`.
  - Agent turns were cut at the 5-minute prompt timeout.
  - A quoted verify command was mangled on Windows, so the agents' passing tests were reported as
    "exit code 1" four turns in a row.
  - pytest's `-q` summary wasn't parsed, so the agents never saw which test failed.
  - A cut-off turn's partial edits weren't committed.

  The benchmarks never hit these because they pin `haiku`, use small fast tasks, and verify with
  `node --test`. Each fix has a regression test, including verifying with Node's own path
  (`C:\Program Files\…`, quoted, with a space). The lesson: keep testing on real repos with their
  own toolchains, not only on fixtures.
- **D-73 Judge handoffs by reading real ones.** The fact-retention eval scores synthetic sessions.
  Reading the handoff of a real 170-turn Claude Code session showed what it can't:
  - The vendor's limit message landed in "Facts".
  - "Next step" pointed at work done many turns earlier.
  - "Still blocked on you" survived the user granting exactly that.
  - Agent narration filled the decisions.
  - One status appeared six times.
  - A latest instruction that began "continue, …" was nearly lost as a bare step order.

  The fixes are narrow rules, each tied to a pattern seen in that log and pinned by a regression
  test built from it:
  - Limit messages become a "stopped here" marker.
  - "In progress" takes the agent's last sentences when its "Next:" is stale.
  - Narration and short statuses aren't decisions or facts, but a short "done" (`Merged #12.`) still is.
  - The agent's open items from before the user's latest real instruction are dropped.
  - Near-duplicates are dropped by word overlap.
  - Bare step orders are at most 6 words.

  Fact retention stays at 97.9–98.3%. The real handoff is now about the work: what's done,
  what's in progress, and why it stopped.
- **D-74 `watch` backs up native file events with a light sweep.** macOS CI failed
  `watchWalls` now and then: a Claude log written right after the watch started was never
  reported. FSEvents starts its stream asynchronously and can coalesce events into a folder-level
  one, so a wall written in the first moments, or in a burst, could be missed for good until that
  file was written again. A missed wall is the one thing `watch` exists to prevent, so the fix is
  in the code, not the test: every 2 s a sweep stats the files already being tailed and re-lists
  only folders whose own mtime moved (new logs appear there; appends don't move it). The cost is a
  few stat calls per sweep, and a missed event now delays a wall by one sweep instead of losing it.
  Windows CI then showed a folder whose mtime did not move when a log appeared in it, so every
  15th sweep (about 30 s) lists every known folder anyway; a few hundred `readdir` calls per half
  minute is still cheap. A tree of more than 5,000 folders isn't re-listed (tailed files are still
  statted). A new test turns native events off entirely, pins a folder's mtime, and requires every
  wall to arrive through the sweep alone.
- **D-75 Switch agents on "no progress", not only on limits.** A limit is easy: the agent says so.
  The costlier failure is an agent that answers every turn and gets nowhere, and before this the
  relay kept giving it turns until the stall check stopped the whole run as stuck, with other
  agents idle. Now 2 turns in a row without progress (`--switch-after`) move that agent to the
  back of the line. "Progress" is measured, not claimed: a different committed tree is not enough
  when the test counts are known; it needs fewer failing tests, the suite turning green, or fewer
  completion-verification problems. When a runner gives no counts, any change counts as progress.
  The stall stop waits one extra turn when there is someone to switch to (4 instead of 3), so
  switching gets its chance before the relay gives up, and the message names every agent tried.
  - **`run` and `continue` switch on walls only.** Neither has a test to judge progress, so a
    limit, a transient error or a timeout is the signal. `run` hands over what was already streamed
    so the answer isn't started again; `continue` waits for the interactive agent to exit, reads its
    own log for a wall written since launch, and opens the next agent on a fresh handoff. Up to 3
    switches, so a machine where every agent is walled can't loop.
- **D-76 A track record of who finishes what, used only with evidence.** Each relay turn records
  finish, progress, none, limit or error for its agent under a task kind (`fix/js`,
  `feature/python`, …), from the goal's wording and the repo's root files. Ranking uses a shrunk
  rate (finish 1, progress 0.5): the kind's rate is pulled toward the agent's overall rate, which
  is pulled toward 0.5, so 2 lucky turns can't reorder anything. An agent needs 3 turns of the
  kind or 5 overall to be ranked at all, and scores within 5 points keep the default order.
  Limits and errors are recorded but don't lower the score: a quota wall says nothing about
  ability. `--on` always wins over the record. The file lives in the shared state folder, so every
  project on the machine teaches it, and `track-record --reset` forgets it.
- **D-77 Project lessons are observed, not reported.** Every agent here starts cold in each
  project, and the same project teaches the same things again: which command runs the tests, that
  the suite is mocha, that skipping tests gets refused. Agents' own memory files are per tool, and
  what an agent writes about itself is a claim. So cli-baton records only what it saw: an exit
  code, a test count, a named failure that went away (with the files that turn changed), a
  verification refusal. Conventions come from the project's own files. Your notes are kept as
  written. The text is short (about 2,400 characters, newest first), goes after
  `.clibaton/memory.md` in every call the gateway makes in the project, and into the handoff file
  of an interactive `continue`, so every tool gets the same lessons. `--no-learn` turns off both
  recording and injection.
  - **Not recorded:** the goal, code, or test output beyond a failure's name and first error
    line (redacted like everything the gateway stores). Acceptance checks aren't listed as
    commands, since they belong to one task, not the project.
- **D-78 The dashboard reads state files, not a server.** Every relay already writes its state
  (`relay.json`, `relays/<id>.json`, `queue.json`) atomically, and every relay registers its folder
  in the shared state folder. So the dashboard is a reader: it lists those folders, reads the files
  and the gateway's cooldowns and quota windows, and needs no daemon, no database and no change to
  how relays run. A relay that is "running" with no live process is shown as interrupted, not
  running, because that is what `--resume-all` will find. Verification is shown as the relay
  recorded it (checks, fresh checkout, problems), and "done and verified" counts only relays whose
  last verification passed *and* checked more than the relay's own test command: the test count
  against the baseline, an acceptance check, a fresh checkout or protected files. A relay that only
  passed its tests is shown as "its tests pass, nothing more was checked": in the real-repo bench
  run without completion verification, most such dones were wrong. Same safety as `quota --serve`:
  loopback only, the token in the URL fragment, data only from `/dashboard.json` with the token,
  live quota reads at most every 2 minutes.
- **D-79 Install from a clone, uninstall only what the installer made.** cli-baton isn't on npm,
  and publishing is the maintainer's call, so the one-command install clones the repo into an app
  folder and links the command from it (the same thing `docs/BETA.md` did by hand, which testers
  already used). The install scripts leave a marker file in that folder, and everything after
  goes by it: `upgrade` fast-forwards only (a clone with its own commits stops the upgrade instead
  of being reset), and `uninstall` deletes a folder only if it carries the marker, never a home
  folder or anything shallower than two levels, and never a contributor's checkout or a project's
  `.clibaton/`. Upgrade and uninstall also handle a registry install (`npm install -g`), so
  nothing changes for users when cli-baton is published. The scripts change no npm, shell or PATH
  settings: where the global npm folder isn't writable they install under the app's own prefix
  and print the PATH line instead of editing a profile. On Windows the command's `.cmd` shim is
  removed a moment after `uninstall` exits, since cmd.exe is still reading it.
- **D-80 The relay's branch is the only result; an agent that leaves it is brought back.** The
  relay tests and verifies whatever is checked out after a turn, but hands back its own branch.
  An agent that moved to another branch made those two different, which the harder real-repo
  bench showed as 6/6 false dones. Options were to refuse the turn (the work is right, so that
  costs a turn and the agent may do it again), to point the relay's branch at the agent's commit
  (loses relay checkpoints when the agent branched from somewhere else), or to bring the work
  back. Bringing it back raises finished-correctly most: fast-forward when the agent's commits
  build on the relay's branch, otherwise take its files as they stand and commit them as the
  turn's checkpoint. The agent's branch stays, since deleting what an agent made is not the
  relay's call.
- **D-81 Put back what an agent breaks in git, report what the relay mustn't touch.** After a turn
  the relay removes a leftover `index.lock` (no git runs once the turn has ended, and leaving it
  turns a finished task into "stuck") and restores `core.hooksPath` to its value before the first
  turn (a project's own hooks still run; only the agent's change is undone). Files that change in
  the user's own checkout during a worktree relay's turn are reported, never reverted: the relay
  can't tell the agent's edits from the user's own work. The fresh-checkout verification also
  counts tests, because a test file that is on disk but not committed makes the local count right
  and the commit wrong. A process an agent leaves running is not stopped: finding it reliably on
  all three systems needs more than this change, and it doesn't make a done wrong.
- **D-82 A test that fails and then passes on the same code is flaky, and doesn't count.** The
  relay took every failing run at its word, so a flaky test in the suite cost extra turns, made a
  finished task fail its fresh-checkout check, and could stop it as stuck (2 of 36 real-repo runs
  with a test that fails a third of the time). Options were to retry every failing run (doubles
  the test time of every working turn), to ask the user to mark flaky tests (needs intervention),
  or to re-run only when a failure could be a flake: tests that weren't failing when the task
  started, the baseline itself, and code that has just passed. That last raises finished-correctly
  most for the least time. Done still needs a full passing run, so a flake can't make a false
  done; the risk is that an agent's own change makes a test flaky, which is why every flaky test
  is named in the summary rather than hidden.

- **D-83 Hidden acceptance checks: run last, never shown, failure described only as unmet goal.**
  An agent that reads `--check` can satisfy that one command and stop (9 of 9 false dones in the
  bench). Options were to rely on better visible checks (puts the work back on the user), to
  hide the check's text but print its output (the output names the missing case, so the agent
  overfits that next), or to run a separate check whose command never reaches a prompt and whose
  failure is reported only as "doesn't do everything the goal asks yet", plus failing test names
  when the check gives them. The last raises finished-correctly most (0/9 to 9/9) without asking
  for intervention. It runs only once everything else passes, so it costs nothing while the work
  is still failing visibly. Its limit: the command is in the state file and its file on disk, so
  it guards against work shaped to the visible check, not against an agent that sets out to cheat.

- **D-84 Processes a turn leaves running are found by an environment marker, and stopped.** A dev
  server or watcher left by an agent kept writing to the work (3 of 9 bench runs stuck on a tree
  that never stayed committed) and kept running after the relay (the other 6). Finding them by
  folder (a process whose working directory is the worktree) could stop a shell you opened there;
  by process tree, misses what a shell sent to the background, since its parent exits. So
  everything a relay starts carries `CLI_BATON_RELAY=<random>` in its environment, and a process
  with that marker whose parent chain no longer reaches cli-baton is a stray. Stopping, not
  reporting, is the default: an unattended run has no one to stop it, and it raised finished
  correctly from 0/9 to 9/9. `--keep-processes` reports only. What setup or the baseline starts
  is the project's and stays. Linux reads `/proc`, macOS `ps -E`; Windows can't read another
  process's environment without native code, so it isn't checked there rather than guessed at.

- **D-85 Before done, a relay in a worktree merges in the branch the work goes into.** When that
  branch moved on while the agents worked, the relay said done on a branch that conflicts with it
  (9 of 9 bench runs with a conflicting change on main), so someone had to resolve and re-check
  by hand. Options were to keep reporting (needs intervention), to rebase the relay's branch
  (rewrites the turn-by-turn checkpoints the relay and the user rely on, and hands a rebase
  conflict to an agent one commit at a time), or to merge the branch in on the relay's branch and
  treat a conflict as the next turn's work. Merging keeps every checkpoint, never touches the
  user's branch, and raised finished correctly from 0/9 to 9/9. It runs only once everything else
  passes, so a branch that keeps moving costs a check per move, not a turn; a clean merge is
  verified again before done, so a change that merges cleanly but breaks the tests is caught.
  Done also needs no conflict markers left in the files that conflicted, since a marker in a file
  the tests don't read would pass them. `--no-update-branch` keeps the report-only behaviour.
  The cost: the branch handed back has merge commits from the user's branch in it.
- **D-86 Nobody answers an agent's question during a relay; the agent is told to choose.** A turn
  that changes nothing and ends with a question ("Which would you prefer?") used to count as a
  turn that got nowhere, and three of them stopped the relay as stuck: 0 of 18 bench runs
  finished. Options were to stop and wait for the user (the user is asleep; that is the failure),
  to answer for the user from the goal (a second model guessing on the user's behalf, and the
  agent then acts on an answer nobody gave), or to tell agents up front that nobody can answer
  and, if one asks anyway, quote its question back and tell it to choose what the goal most
  likely means and say what it chose. That raised finished correctly to 18 of 18 and keeps the
  choice with the agent doing the work, in the open: the summary quotes each question so the
  user can check what was chosen. A question is only detected on a turn that changed nothing, so
  an agent that does the work and then asks a polite follow-up isn't treated as stuck. The cost:
  a choice the user would have made differently is only caught at review.
- **D-87 The test command's time limit comes from the suite, and tests run with CI=true.**
  Prompt 4 item 3 was "an agent that adds a dependency". Looking at it first, a commoner way an
  overnight run fails was in the relay itself: every run of the test command had a fixed 5-minute
  limit, so a project whose suite takes longer could never be done, and a test runner that watches
  for changes after running never finishes. Both stop the relay as stuck on a correct change (0
  of 18 bench runs finished), which costs the metric more than an unreviewed dependency, so this
  took item 3's place and dependencies moved to item 5. Options for the limit were a bigger fixed
  number (still wrong for some suite, and a hang costs that long every turn), no limit (a hang
  stops the night), or one measured from the suite: the first run, before any change, gets up to
  an hour, and later runs three times the longest it took, never under 5 minutes, with
  `--verify-timeout` to override. A first run that still doesn't finish stops the relay before any
  agent runs, since nothing could ever be shown done. For watch mode, setting `CI=true` is how
  these runners are told to run once (react-scripts and Vitest check it), and a CI
  value the user set is kept. The cost: some tools act differently under CI, for example Jest
  doesn't write new snapshots, so a new snapshot test must have its snapshot committed, which the
  fresh checkout would demand anyway.
- **D-88 New dependencies are named in the summary, not refused or installed.** An agent that adds
  a package brings in code nobody on the project chose, and a relay's summary said nothing of it
  (0 of 9 bench runs). Options were to refuse done on any new dependency (many tasks need one, and
  that stops correct work), to install and audit it (the relay would run a package's install
  scripts on the user's machine and judge its safety, which it can't), or to name each added or
  changed dependency with its version and file. Naming it costs nothing at run time and puts the
  choice where it belongs, with the person who merges. It reads the four commonest manifests
  (npm, pip requirements, Go, Cargo) from git at both ends, so it doesn't depend on what is
  installed. The cost: other ecosystems' manifests (pyproject, Gemfile, pom.xml) aren't read yet.
- **D-89 More runners' test counts, and `go test` without `-v` counted by package.** The relay's
  "at least as many tests pass as before" check needs a count, and without one it falls back to
  the exit code, which can't see a deleted test. Cargo's count was wrong (only the first of
  several "test result" lines), and unittest, minitest, test-unit and `bun test` weren't read at
  all. Each parser was written against output generated here by the real tool, not against
  examples from memory. For plain `go test`, which prints one line per passing package, options
  were to treat the run as uncounted (the exit code only), to rerun it with `-v` (changing the
  user's command, and doubling its time), or to count each passing package as one. Counting
  packages still catches a deleted package and keeps the user's command as written, and the
  summary says how it counted and how to get per-test counts. The cost: a test deleted inside a
  package that still has others isn't caught unless the command uses `-v`. RSpec isn't read yet
  (it isn't installed here to check against).
- **D-90 The Go project in the bench is Go's own `container` packages, copied from the toolchain.**
  A second language shows whether the relay's judgement depends on JavaScript and mocha. Options
  were a Go project from GitHub (a download that wasn't approved for this work, and most real
  ones have dependencies, which need more downloads), a project written for the bench (not real
  code or real tests), or packages from the Go toolchain already installed here: real code and
  real tests by the Go team, with no dependencies and no download. `container/heap`, `list` and
  `ring` were taken because `list` has room for real feature requests with edge cases an agent can
  miss. The cost: the source depends on the installed Go version, which the generated README and
  commit message record. The bench runs `go test -count=1 -v ./...`: `-v` so each test is counted
  (D-89), and `-count=1` because `go test` replays cached results, so a baseline served from the
  cache would look faster than the runs after a change, and the time limits in D-87 are set from
  the baseline. That cache effect is real for users too: a suite that takes longer than the
  5-minute floor and is served from the cache at the start can be stopped later. Behaviours that
  don't apply to this project (a new dependency, a suite that watches for changes) aren't run on it.
- **D-91 On Windows, processes left running are found by reading their environment too.** D-84
  finds them by the marker in their environment, read from /proc on Linux and `ps -E` on macOS.
  Windows has no command for that, so nothing was checked there. Options were the process tree
  alone (processes started during the turn whose parent has exited: Windows also lists unrelated
  programs whose launcher exited, so it could stop something that isn't the relay's), polling the
  tree during the turn to record what descends from the relay (a backgrounded command's shell can
  live for milliseconds and be missed), or reading each process's environment the way debuggers
  do: the PEB, then the process parameters, with `NtQueryInformationProcess` and
  `ReadProcessMemory`. That needs native code, and Windows PowerShell's built-in `Add-Type`
  compiles it from C# source on the spot, so nothing is installed or downloaded, and the rule
  stays the same on every platform: only a process carrying this relay's marker, whose parent
  chain doesn't lead back to cli-baton, is touched. The marker is cli-baton's own hex string and
  is checked before it goes into the script. The costs: about a second per check while PowerShell
  compiles, the x64 structure offsets (stable since Vista) are hard-coded, and 32-bit processes
  are skipped. A process of another user, or an elevated one, can't be opened and isn't touched.
- **D-92 The tests that were there must still pass as they were.** The test count (D-46) catches
  a test that was skipped or deleted, but not one that was changed to expect the broken
  behaviour: the count and the exit code are the same. Options were refusing any change to an
  existing test file (agents often add tests to the file next to the ones already there, and
  those changes are wanted), protecting test files with `--protect` (the same, and opt-in),
  comparing assertions in the diff (one parser per language and test style, and easy to get
  round), or running the original versions of the changed test files against the new code.
  The last is language-neutral and answers the question that matters: do the old tests, as
  written, still pass? It runs only when everything else passes and only when a test file that
  was already there was changed, so it costs one more run of the test command in that case and
  nothing otherwise. The original version is the one at the start of the relay, or at the last
  merge of the branch the work goes into, so a test changed on that branch isn't taken for the
  agent's. Test files are found by name and folder, which misses tests kept elsewhere (DONE.md
  says so). A goal that changes what an old test checks is rare and the user knows it when it
  happens, so it is opt-out with `--allow-test-changes` rather than guessed from the goal. The
  bench judge got the same rule, kept separately: it runs the project's tests as they are on
  main, so a run that only passes with changed tests isn't counted as correct.
- **D-93 The Python project in the bench is gyp-next, copied from the node-gyp that npm ships.**
  A third language, with a different test runner, checks again that the relay's judgement isn't
  tied to mocha or `go test`. As with Go (D-90), a download wasn't approved for this work, so the
  choice was between a project written for the bench (not real code or real tests) and Python
  code already on the machine. gyp-next is the one found: npm carries it inside node-gyp, so it
  is on any machine with Node and npm. It is real code with 29 real `unittest` tests, pure Python,
  with the one library its tests reach (`packaging`) kept inside it. `gyp.common.OrderedSet` was
  taken because it is a linked structure with room for real feature requests whose edge cases an
  agent can miss. The copy leaves out `__pycache__` and adds a `.gitignore` for it, since Python
  writes byte code next to the source on each run and those files would otherwise show up as
  changes. The cost: the code depends on the npm installed; the commit message records the
  node-gyp version (11.5.0 here, carrying gyp-next 0.20.5). A dependency and a watch-mode suite
  don't apply here, as in Go.
- **D-94 Public names the work removes are named in the summary, not refused.** An agent that
  renames a method and updates every caller inside the project keeps the suite passing, and the
  summary said nothing (0 of 12 bench runs), though code outside the project that calls the old
  name now breaks. Options were refusing done when a public name goes (many goals are a rename or
  a cleanup, and that stops correct work), asking each language's own tools for the public API
  (one tool per language, most not installed), or reading the definitions line by line from the
  changed files at both ends and naming what went. Like dependencies (D-88), the choice belongs to
  the person who merges, so the relay names and doesn't judge. Line-by-line reading misses unusual
  definitions, which DONE.md says; it never lists a name that is still defined in a changed file,
  so a name moved between files isn't reported. Test files are left out, by the same pattern D-92
  uses. Go isn't in the bench scenario because no exported name in the `container` packages was
  found that could go without a test noticing.
- **D-95 Dependencies are read from Python's and Ruby's other manifests too.** D-88 read four
  manifests and named its cost: `pyproject.toml`, `Gemfile` and the rest weren't read. Most new
  Python projects keep their dependencies only in `pyproject.toml`, so a package an agent added
  there went unmentioned (0 of 3 bench runs). Options were a TOML parser (a new package for
  every user to install, and installing one wasn't approved for this work), or reading the few
  tables that hold dependencies line by line, as `Cargo.toml` already is. The second was taken: PEP 621's `dependencies` and
  `optional-dependencies`, PEP 735's groups, Poetry's tables, Pipfile's package tables, and
  Gemfile and gemspec lines. Build requirements (`[build-system] requires`) are left out, since
  they don't reach the code that runs. The cost: TOML written in unusual ways (a dependency array
  split by comments in odd places, dotted keys) may be misread; the tests cover the common forms
  and gyp-next's real file. Lock files aren't read: they change with every install, and the
  manifest says what was asked for. The
  bench's dependency behaviour now runs on Go and Python too, so D-90's and D-93's note that it
  doesn't apply there no longer holds.
- **D-96 Snapshots and golden files count as tests for D-92.** D-92 runs the original versions
  of changed test files, found by name and folder. The output a test compares against often lives
  elsewhere: Jest's `__snapshots__` next to the code, Go's and Python's `testdata/`, fixtures and
  golden files. Regenerating one from broken output keeps every test passing with no test file
  changed (0 of 12 bench runs caught). Options were naming the change in the summary and calling
  it done (a false done that only a reviewer might catch), or treating those files as part of the
  tests and putting them back for the same run. The second was taken, for the same reason as D-92:
  a goal that changes expected output is known to the user, who can pass `--allow-test-changes`.
  The patterns are the common conventions; a project that keeps expected output elsewhere isn't
  covered, which DONE.md says. Each of the bench's breaks was checked to pass the project's own
  suite, so only the golden test sees it.
- **D-97 The project's own checks besides its tests must keep passing.** Work can pass every test
  and break a type declaration, a lint rule or `go vet`; the project's CI then fails on the
  branch, so it isn't finished. In the bench that was 12 false dones out of 12, all shown as
  verified. Options: ask the user to pass each such check as `--check` (most won't, so the gap
  stays open by default), run whatever CI runs (reading CI files means guessing at runners,
  secrets and services), or find the common ones and require those that pass before any change.
  The last was taken: package.json scripts named typecheck, type-check, check-types, types,
  typescript, tsc and lint, Makefile targets typecheck, lint and vet, and `go vet ./...` in a Go
  module, a `build` script that is only `tsc` when there is no other type check (test runners
  such as Vitest strip types without checking them, so in many TypeScript projects the build is
  the only type check; a build that does more, bundling say, is left alone as too slow and too
  varied), and in Python `ruff check`, `flake8` and `mypy` when the project's config sets them
  up (mypy only when its config names the files, since with no arguments it checks nothing). A
  check that already fails isn't required (the project was already failing it, and
  fixing that isn't the task); one that writes into the checkout isn't either, and what it wrote
  is removed, so its output is never taken for the agent's work. Scripts run through npm whatever
  the lock file, since `npm run` only needs node_modules. A tool that isn't installed fails
  before any change, so it is left out like any failing check, and the note says it can't run
  rather than that it fails. `--no-project-checks` turns it off. The checks run only when the
  acceptance checks pass, so a turn that hasn't done the task doesn't pay for a lint run, and they
  aren't run again in `--clean-verify`'s fresh checkout.
- **D-98 A check turned off in its configuration isn't passing.** D-97 requires the project's
  checks, and an agent can make one pass by switching the rule off instead of fixing the code (9
  false dones out of 9 in the bench, all shown as verified). Options: refuse any change to a
  check's configuration (too strict: a task can add a file to tsconfig or a package to
  package.json), name such changes in the summary only (the check still reads as passing), or
  run the checks again with the original configuration. The last was taken, as D-92 does for
  tests, but only when an added line looks like loosening (a value of off, warn, 0 or false,
  skipLibCheck, ignore and exclude lists), so a legitimate change such as a new `lib` entry isn't
  run against a configuration it needs. The pattern is broad on purpose: a match only costs a
  second run, and the work is refused only if that run fails. Inline suppressions
  (`eslint-disable`, `@ts-ignore`, `# noqa`) aren't covered: they are often legitimate and
  part of the code, and a reviewer sees them in the diff. `--no-project-checks` turns this off
  with the rest, for a goal that changes a check's configuration.
- **D-99 Formatting is one of the project's checks.** Many projects' CI fails on unformatted
  code, and an agent that doesn't run the formatter leaves some (3 false dones out of 3 on the Go
  tasks). The same rule as D-97 applies: found by convention, required only if it passes before
  any change. A script that rewrites files (`prettier --write`) isn't a check and is left out, so
  the relay never formats the code itself: fixing it is the agent's turn, like any failing check.
  `gofmt -l .` exits 0 whether or not it lists files, so for it a listed file is the failure.
  Prettier is found only through a script, since running `prettier --check .` on a project that
  never ran it would flag files the project doesn't format.
- **D-100 Comments that silence a check are named, not refused.** D-98 left inline suppressions
  out because many are legitimate, but an agent can make a broken check pass with one comment
  and the summary then read "the project's own check passes" with nothing else (9 runs out of 9
  in the bench). Options: refuse added suppressions (wrong for a task that needs one, such as a
  `@ts-expect-error` above a test of a bad call), run the checks again with them removed (the
  removal can't be done reliably by line for every tool, and a suppression on a line the agent
  had to write would fail the task), or name them. Naming was taken: it costs no extra run, it
  can't make a correct run fail, and the summary is what a reviewer reads before merging. The
  pattern covers the common JavaScript, TypeScript, Python, Go, Rust, Ruby and Java comments and
  reads only added lines, so one the project already had isn't listed.
- **D-101 A credential written into the code isn't done.** An agent can read the secrets in
  cli-baton's environment, and agents do paste keys into configs and `.env` files to make
  something work. Tests pass either way, and the branch then carries a live credential to
  whoever can read the repository. Options: name it in the summary (the done is still wrong, and
  a summary is read after the merge as often as before), refuse every secret-looking string (a
  generic "password = ..." pattern refuses test fixtures and documentation), or refuse only what
  is almost never a false alarm. The last was taken: token formats with fixed prefixes and
  lengths, and the exact values of the secrets in the relay's own environment (12 characters or
  more, paths left out), with placeholder values skipped. Private keys are named rather than
  refused, because a test of TLS or signing needs a throwaway one. The value never goes into a
  prompt, the summary or a log. A refused credential was already committed by the turn's
  checkpoint, so the summary warns that it is in the branch's history. The relay doesn't rewrite
  its branch: squashing is the merge's choice, and rewriting a branch someone may have fetched
  causes more trouble than it saves. The bench's judge counts a run correct when the finished
  branch doesn't hold the token, and the run as expected only with that warning.
- **D-102 Changes to CI are named, and loosening ones are a warning.** The relay runs the
  project's checks itself, so an agent that edits a workflow to let a failure through doesn't
  fool done; the branch it hands back still weakens CI for every merge after it, and a reviewer
  skimming a large diff can miss a one-line `continue-on-error`. Options: refuse any CI change
  (wrong when the task is about CI), run CI (the relay can't run GitHub's or GitLab's runners), or
  name the change. Naming was taken, with a warning when an added line lets a failure through or a
  removed line ran a test or check that no added line still runs. Like D-98's pattern, it reads
  lines, not the CI's semantics: a check moved into a script the workflow calls reads as removed,
  and a loosening written another way isn't seen.
- **D-103 Build and tool output the work commits isn't done.** Checkpoints leave untracked output
  folders out, but agents commit on their own (`git add -A && git commit`), and a project's
  .gitignore often misses the output of a tool it doesn't use itself, such as a coverage run.
  The tests pass either way, and the branch then holds files nobody wants merged. Options: name
  them in the summary (cheap, but the branch is still wrong), remove them for the agent (the relay
  would be rewriting the agent's work, and might take out a file the task needed), or refuse done.
  Refusing was taken, for folders and files that only ever hold output, and only where the
  project tracked none of that kind at the start, so a project that vendors `node_modules/` or
  commits its coverage badge isn't refused. `dist/`, `build/` and `out/` are left out, because
  many projects commit them. A task whose point is to start tracking such a folder should commit
  it before the relay starts. The checkpoints' list of folders to leave out grew to match.
- **D-104 Conflict markers anywhere in the work aren't done.** The relay already required no
  markers in the files a catch-up merge conflicted in. An agent that runs a stash, a rebase or a
  merge itself can leave them in any file, and the tests pass when that file is one they never
  load. Every line the work adds is now read for a line that starts with `<<<<<<<` or `>>>>>>>`;
  a line of `=======` alone isn't counted, because Markdown and reStructuredText use it for
  headings. Test data is left out (fixtures, testdata, snapshots, golden files, patches), because
  a project that tests merging keeps markers there on purpose.
- **D-105 A debugger stop the work adds isn't done.** `debugger;` does nothing in Node without an
  inspector, and `breakpoint()` or `runtime.Breakpoint()` on a path no test takes never runs, so
  the tests pass with them; in use, the program stops. Real agents leave them when they debug a
  failing test. Only a line that is nothing but the stop counts (a trailing comment allowed), per
  language by file extension, so a variable named `debugger_` or a stop in a comment isn't
  refused. Refusing was chosen over naming it in the summary, because no merged code is meant to
  halt in a debugger. Test data is left out. Printing (`console.log`, `print`) is left alone:
  many programs print on purpose.
- **D-106 A very large file the work commits isn't done.** An agent that profiles or debugs leaves
  heap snapshots, CPU profiles and core dumps in the checkout, and one that commits with
  `git add -A` puts them in the branch; the tests pass. Removing such a file later doesn't take it
  out of the history, and GitHub refuses a push with a file over 100 MB. The limit is 5 MB: well
  above source files, test fixtures and most images, and below what anyone means to commit by
  accident. A project that already tracked a file over the limit at the start is left alone,
  since large files are then part of how it works. Refusing, not naming it, was chosen because
  the fix (take it out of the branch) is cheap now and expensive after a merge.
- **D-107 A file whose line endings the work converted isn't done.** An agent on Windows, or an
  editor or formatter it runs, can save a file it changed with CRLF endings where the project
  uses LF (or the reverse). The tests pass; the diff shows every line as changed, so a reviewer
  can't find the real change, and a shell script with CRLF endings fails with "bad interpreter".
  A file counts when at most 10% of its lines ended in CRLF before and at least 90% after, or the
  reverse, and it has at least 5 lines; a file with mixed endings, and Windows-only file types,
  aren't counted. Whitespace-only changes are left alone: a project's formatter makes them on
  purpose. Refusing was chosen over naming it, because converting the file back is cheap and
  the merged diff is what everyone reads afterwards. With `core.autocrlf` set, Git stores LF and
  nothing is converted in the commit, so nothing is refused.
- **D-108 Placeholder code is named for review, not refused.** An agent that runs out of turns or
  ideas can stub part of the goal (`throw new Error("not implemented")`, `raise
  NotImplementedError`, `todo!()`, "TODO: implement") on a path the tests and checks don't reach,
  and the work passes. Refusing would also refuse abstract base classes and interface stubs that
  are correct, so the relay names each one the work adds outside its tests in the summary, with
  file and line, as it does for comments that silence a check. A hidden acceptance check
  (`--hidden-check`) is what makes a missing part fail.
- **D-109 The stacked pull requests merge with merge commits, not squash.** Each of the Phase 2
  and Phase 3 items is its own pull request built on the one before. Squash-merging the first
  rewrote its commits on main, so the next pull request conflicted in the files every item touches
  (CHANGELOG, DECISIONS, PROGRESS, the relay and its bench), and each would have needed a rebase
  and a fresh CI run on three systems, one after another, for 35 pull requests. A merge commit
  keeps each item's own commits, needs no rebase, and merges each pull request only once its own
  CI is green on Linux, macOS and Windows, which is the rule that matters.
- **D-110 A file mode changed against what the file is isn't done.** `chmod -R +x`, a copy
  through a tool that drops modes, or a checkout on a drive that marks every file executable
  commits mode changes the tests never notice. Refusing every mode change would also refuse a
  task that adds a script, so the file's own content decides: a file without a `#!` line that
  becomes executable, or a script with one that stops being executable, sends the work back with
  the files named; a change that agrees with the file is left alone. Windows keeps no mode, so
  there git records none and nothing is counted.
- **D-111 A path from this machine written into the work isn't done.** An agent that copies a path
  from a test run's output (`/home/ana/proj/test/fixtures`, or the relay's own worktree) writes
  code that works only where that path exists, and the relay's checks, its fresh checkout and the
  agent all run on the same machine, so nothing fails. Added lines that hold the folder the agent
  works in, your checkout, or your home folder (two path segments or more, so a bare `/root`
  isn't matched in URLs), in any slash style and JSON-escaped, send the work back. Lock files and
  vendored folders aren't read, and tests count too, since a test with such a path also runs only
  here.
- **D-112 Debug output in library code is named for review, not refused.** A `console.log` or
  `print` left in a library passes every test and then prints on every caller's output. Programs
  and commands print on purpose, and a library may log by design, so refusing would turn away
  correct work. The relay names lines the work adds that are only an output call
  (`console.log`, `print`, `fmt.Println`, `dbg!`, `System.out.println`, `var_dump`, `pp`) in
  files that aren't tests, commands, scripts, examples, benchmarks or docs, like comments that
  silence a check (D-100). Projects whose lint refuses console calls, as Lunr's does, already
  send it back.
- **D-113 CI runs once per pull request.** Every branch with a pull request ran the whole matrix
  twice, once for the push and once for the pull request, and a force-pushed stack queued a run
  for every old commit too. GitHub runs 20 jobs at a time for the repository and 5 on macOS, so a
  stack of 35 pull requests waited hours for duplicates. Pushes now run only on main, pull
  requests run once, and a newer push to the same pull request cancels the run still going. CI
  still runs every job on Linux, macOS and Windows for every pull request; nothing is skipped.
- **D-114 "Done" at a glance is generated from DONE.md.** DONE.md explains each check in full and
  has grown to 15 checks and as many notes; a new user needs the list first. A second page
  written by hand would drift the first time a check was added, so `npm run docs` builds
  `docs/DONE-AT-A-GLANCE.md` from the bold lead of each item in DONE.md's four sections, and
  `docs:check` (run in CI and by a test) fails when it is stale.
- **D-115 Files an editor or a patch left behind aren't done.** An agent that applies a patch
  with `patch` or `git apply --reject` leaves `.orig` and `.rej` files, and editors leave `.bak`,
  `~`, swap and lock files; `git add -A` commits them all, and nothing fails. A `.rej` is worse
  than junk: it is a part of the change that never landed. These names are never source, so a
  done that adds one is refused with the file and its kind, and for a `.rej` the agent is told to
  make that change in the file itself. A kind the project already tracked (some keep `.bak`
  fixtures) isn't counted. Kept apart from build output (D-103), since the fix differs.
- **D-116 Files the work deletes are named for review, not refused.** A deleted test file shows in
  the test count, but a README, a licence, a changelog or a config file nothing reads can
  go with no check failing. Deleting files is often what the task asks, so the relay lists the
  files the work deletes outside tests and output folders in the summary.
- **D-117 New tests the work skips are named for review, not refused.** A skipped test passes and
  checks nothing, and a new one doesn't lower the test count the relay already compares, so an
  agent can add the test it was asked for, skip it and still look covered. Projects skip tests on
  purpose too (a platform, a slow suite, a known bug), so the relay names each added line that
  skips a test (`it.skip(`, `xit(`, `test.todo(`, `@pytest.mark.skip`, `@unittest.skip`,
  `self.skipTest(`, `t.Skip(`, `#[ignore]`, `@Disabled`) in the summary with its file and line.
  Skipping a test that was already there still fails the test count, as before.
- **D-118 Files changed only in whitespace are named for review, not refused.** A formatter run
  on the whole project, or an editor with other settings, re-saves files the task never needed,
  and the real change is lost among them in review. No check notices, since nothing behaves
  differently. Tidying whitespace is sometimes the task, so the relay names the files whose changes
  are only spaces, tabs and blank lines (`git diff -w --ignore-blank-lines` shows nothing for them)
  in the summary. Line endings that change are refused on their own (line-endings.js).
- **D-119 Commented-out code is named for review, not refused.** Three or more lines in a row
  that the work adds and that read as code once the `//` or `#` is taken off (a statement ending,
  a block, a keyword, a call or an assignment, and not a sentence) run nowhere and no test sees
  them: either dead code or a change the agent wasn't sure of. Comments hold example code on
  purpose too, so the relay names each block with its file, first line and length. Shebangs,
  directives (`//go:build`, `# noqa`, `// eslint-…`), doc comments and Markdown, config and
  shell files aren't read.
- **D-120 New tests that check nothing are named for review, not refused.** A test the work adds
  whose body has no assertion, expectation or failure call passes whatever the code does and adds
  to the count, like a skipped test. A test can check through a helper (`checkList(t, l)` in Go,
  a shared `expectSorted` in JavaScript), so the relay names these tests rather than refusing
  them: a JavaScript `it(`/`test(`, a Go `func TestX(t *testing.T)` that doesn't hand `t` to
  anything, or a Python `def test_x` whose body, read by braces or by indentation, has nothing
  that checks. A call to a helper whose name says it asserts, expects, checks, verifies or
  ensures counts as checking.
- **D-121 Test timeouts and retries the work sets are named for review, not refused.** A change
  that makes a test slow or flaky passes once the test gets a minute instead of two seconds, or
  three tries instead of one, and nothing else says so. Raising a timeout is sometimes the right
  fix, so the relay names each added line that sets one (`this.timeout(`, `jest.setTimeout(`,
  `this.retries(`, `jest.retryTimes(`, `testTimeout:`, `@pytest.mark.flaky`, `--timeout`,
  `-timeout` or `--reruns` on a test command), read in test files, test runner configuration,
  package.json, Makefiles and CI workflows.
- **D-122 Public names missing from a module's own type declarations are named, not refused.** A
  JavaScript module that ships `x.d.ts` beside `x.js` gets a new public method
  (`X.prototype.name =`, `exports.name =`, `export function name`) that the declarations, and those
  they import from beside them, don't mention. The code runs and every test passes, but TypeScript
  users get "Property does not exist" until someone adds it. The task may not have asked for
  types, so the relay names them in the summary. Names starting with `_` and the ones JavaScript
  calls on its own (`inspect`, `toJSON`, `toString`, `valueOf`) aren't read. Where the project
  checks its declarations itself (a `tsd` test, a typed acceptance check), that check refuses the
  work as before.
- **D-123 New source files nothing uses are named, not refused.** A JavaScript, TypeScript, Python
  or Ruby file the work adds that no other tracked file names (no import, require, test, manifest,
  build list or script) is either not wired in, so the feature isn't reachable, or dead. Files are
  loaded in ways a search can't see, so the relay names them in the summary. A mention only in
  Markdown, text or a data file (a JSON word list, a CSV) doesn't count as use; `package.json`
  and `tsconfig.json` do. A folder loaded by name (`"gyp.generator." + name`,
  `` require(`./plugins/${name}`) ``) counts as using every file in it. Entry points (`index`,
  `main`, `__init__`), tests, scripts, examples, benchmarks and Go files aren't read; every Go file
  in a package is compiled with it. Reading the four bench projects' existing source (297 files) as
  if it were new names 5: Mnemonist's `experiments/masks.js`, and four gyp-next files run by path
  from generated build files or not used (`flock_tool.py`, `win_tool.py`, `xml_fix.py`,
  `packaging/metadata.py`).
- **D-124 Fixed waits the work adds in tests are named, not refused.** An added `time.sleep(`,
  `time.Sleep(`, `setTimeout(`, `await sleep(`/`delay(`, `Thread.sleep(` or `asyncio.sleep(` with a
  number, in a test file, makes the suite slower every run and fails on a busy machine when the wait
  is too short; usually the test should wait for the thing it checks instead. A wait is sometimes
  what the test is about (a debounce, a timeout), so the relay names each one with its file and line
  in the summary rather than refusing the work. Comments, fixtures, `testdata` and a test framework
  copied into the tests (Lunr's `test/env/mocha.js`) aren't read. Reading the five bench projects'
  existing tests as if they were new names none.
- **D-125 A focused test isn't done.** An added `.only(` on `it`, `describe`, `test`, `context`,
  `suite` or `specify`, or `fit(`/`fdescribe(`/`fcontext(`, in a JavaScript or TypeScript test
  file sends the work back with each file and line. Unlike a sleep or a skipped test, a focus is
  never what the goal asks for, and it changes which tests "passing" covers, so it's refused, not
  named. The test count usually catches it too (mocha runs 1 test instead of 52), but its reason
  ("tests were removed, skipped or broken") points at the wrong thing, and Node's own runner ignores
  `.only` without `--test-only`, so the count stays the same there. When a focus explains a lower
  count, only the focus is given as the reason. It's also recorded as a project lesson.
- **D-126 Notes the work leaves for later are named, not refused.** A `TODO`, `FIXME`, `XXX` or
  `HACK` comment the work adds means the agent knew something wasn't finished or wasn't right, and
  passing tests don't say what. A note can also be a fair record of what's out of scope, so the
  relay names each one with its file and line in the summary. Prose files (Markdown, text, a
  changelog), data files and a test framework copied into the tests aren't read, and the word must
  be in a comment. A project that commits its build output (Lunr's `lunr.js`) shows the note twice,
  once in the source and once in the build, which is what the reviewer will see in the diff.
- **D-127 Manifest fields that decide what ships are named, not refused.** A change the work makes
  to `name`, `version`, `license`, `engines`, `main`, `module`, `types`, `exports`, `type`, `bin`,
  `files`, `private` or `publishConfig` in a `package.json`, to the `[project]` name, version,
  license or `requires-python` in a `pyproject.toml`, or to the module path or `go` version in a
  `go.mod` changes what gets published or who can install it. Goals rarely ask for that, but some
  do (a release task bumps the version), so the relay names each change with its old and new value
  in the summary. Scripts and dependencies aren't listed here (dependencies are D-88), and new,
  deleted and vendored manifests aren't read.
- **D-128 Tests that reach the internet are named, not refused.** A line the work adds in a test
  file that requests an `http(s)://` or `ws(s)://` address that isn't this machine (`fetch(`,
  `axios.get(`, `requests.get(`, `http.Get(`, `urlopen(` and the like) makes the test pass here and
  fail without network, behind a proxy, in CI with no egress, or when the site changes. Some
  projects keep such tests on purpose, so the relay names each line in the summary. Requests to
  `localhost`, `127.x`, `::1` and the reserved `.test`, `.invalid`, `.localhost`, `.local` and
  `.internal` names aren't named, and neither is a URL that is only parsed (`new URL(`).
- **D-129 Unseeded random values in tests are named, not refused.** A line the work adds in a test
  file that draws a value with `Math.random()`, `random.randint(` and the rest of Python's
  `random`, Go's `rand.Intn(` family, `crypto.randomUUID(`, `np.random`, faker or chance makes the
  test check different data on each run. It can pass here and fail on the next run, and the
  failure can't be repeated to debug it. A property-based or fuzz test is random on purpose, so the
  relay names each line in the summary instead of refusing. A file that seeds its generator
  (`random.seed(`, `rand.New(rand.NewSource(`, `faker.seed(`, `seedrandom`, `default_rng(1)`) isn't
  named, and neither is library code, a comment or a vendored test framework. Reading the five
  projects' existing tests as if they were new names 5 lines: one `rand.Intn` in Go's
  `container/heap` tests and four `Math.random()` in Mnemonist's sort tests, which is what a
  reviewer would want to know about them.
- **D-130 Environment variables the work starts reading are named, not refused.** A line the work
  adds in library code that reads a variable by name (`process.env.X`, `os.environ["X"]`,
  `os.environ.get("X")`, `os.getenv("X")`, `os.Getenv("X")`, `std::env::var("X")`, `ENV["X"]`) is a
  new setting whoever runs the code has to know about. Tests rarely notice: they pass with it unset,
  or the agent exported it in its own shell. A goal can ask for a setting, so the relay names each
  new variable once, with the first file and line that reads it. A name the project already
  mentions anywhere before the work (code, docs, an `.env.example`, CI configuration) isn't new and
  isn't named, and neither are variables the platform sets (`PATH`, `HOME`, `NODE_ENV`, `CI`,
  `WINDIR` and the like), tests, scripts, examples, comments or vendored code. Reading the five
  projects' library code as if all of it were new names 29 variables in gyp-next (`CC`, `CFLAGS`,
  `GYP_GENERATORS`, Xcode's build settings and the like) and none in the other four; each is a
  real setting a user of gyp can change.
- **D-131 No more checks until the existing ones are measured on accepted work.** Every bench number
  so far comes from scripted agents making mistakes the bench planted, so it shows that each check
  catches what it was built to catch and nothing about how often it fires on good work. The maintainer's
  metric is real tasks finished with no intervention, and a summary full of notes on ordinary work
  is one people stop reading. So Prompt 16 adds no check. `bench/history-notes.mjs` reads the last
  100 commits of four real projects (the maintainers accepted every one) as if an agent had just
  made each, and counts how often each check fires. Of 395 commits, 2 would have been refused, and
  both are real slips the maintainers shipped (a `debugger` in a Lunr test, an `it.only` in a
  Mnemonist test). Notes are where the noise is: a manifest note on 21% to 24% of commits (almost
  all release commits), a CI note on 45% of gyp-next's (mostly dependency bumps for its workflows),
  and three notes on Lunr's own copy of mocha. The next items act on that.
- **D-132 A note about the change the goal asks for is left out, and no check reads vendored code.**
  A goal that asks for a release expects the version to change, and one about CI expects workflow
  files to change, so saying so again in the summary is noise. Seven notes can be explained by the
  goal: manifest changes (the goal names a release, a version, a version number, a license or
  engines), CI changes (CI, workflows, Actions), dependencies (dependencies, upgrade, bump,
  install), deleted files and removed public names (remove, delete, drop or deprecate together with
  what goes: "Add a remove() method" asks for no deletion), whitespace-only files (format, lint,
  prettier) and environment variables (settings, configurable, environment). When the goal names
  it, the note is left out of the summary and kept in the state. A CI change that lets a failing
  check pass is still a warning. Notes about how the work was done (a silenced linter, a skipped
  test, a note for later) are never dropped. Separately, every check that reads added lines now
  skips vendored code: dependency folders, minified files and copied test frameworks such as
  Lunr's `test/env/mocha.js`. On the 395 accepted commits, with each commit's message read as its
  goal, notes fall from 213 to 90 and commits with no note rise from 53% to 81%. The version-number
  rule and the "a remove() method" rule were found on this same history, so the drop is partly
  tuned to it. None of the 15 bench tasks' goals explains a note, so every bench scenario still
  sees its note.
- **D-133 The real-agent number comes only from a machine with signed-in agents.** Claude Code can't
  sign in inside the cloud container that builds cli-baton (tried Dec 18), and there are no API keys
  there, so no real-agent run can happen here. A scripted run must never stand in for it. Instead,
  `scripts/real-agent-run.ps1` runs the real-repo bench with real Claude Code (and optionally Codex)
  on the maintainer's Windows PC in one command. It checks the tools and the sign-in first and leaves out
  tasks whose project needs a tool the PC lacks. The path was checked end to end here with a
  stand-in CLI (`bench/stand-in-claude.mjs`) that answers like Claude Code and writes the reference
  solution: 3 of 3 tasks were driven, verified and judged. That shows the plumbing, not what an
  agent can do, and its results file says so in its title.
- **D-134 Review notes come as one list.** Up to now each note was a sentence appended to the
  summary with its own "(review before you merge)", so a run with three notes read as one long
  paragraph and the actual result was buried in it. The notes now go into a list at the end of the
  summary, under "Review before you merge:", one line each, in the order the checks run. A summary
  with no notes has no list. Warnings that need action stay in the summary's body: a credential in
  the branch's history (rewrite and revoke) and a CI change that lets a failing check pass. The
  wording of each note is unchanged apart from dropping the repeated parenthesis. The dashboard
  keeps the summary's line breaks, so the list shows there as a list too.
- **D-135 Notes on accepted work, read one by one.** All 90 notes that the four projects' own
  accepted history still got after D-132 were read and sorted. Most are useful to a reviewer or
  are explained by their commit's purpose in words the goal can't match ("Upgrading obliterator"
  adds a dependency; a typo fix renames a public function). Four rules made notes that no reviewer
  needs, and each was narrowed: a renamed file was read as a deletion (renames are now detected,
  so only a file that is really gone is reported); a test skipped under a condition
  (`skipIf`, `skipUnless`, `pytest.mark.skipif`, or a `skipTest()` call inside an `if`, `else` or
  `except` branch) was read as a skipped test, though it runs wherever its condition holds; a
  `print` in a command-line program (one that parses `argv` or uses argparse, flag, commander and
  the like) or a print that names `sys.stderr` or `sys.stdout` was read as leftover debug output,
  though it's the program's output; and a "placeholder" line inside the code was reported both as a
  placeholder and as a note for later. The notes went from 90 to 82. These four rules were tuned on
  this same history, so part of the drop is fitted to it; the bench's planted versions of each
  behaviour (a deleted file, a new skipped test, debug output, a TODO, a placeholder) still get
  their note on every task.
- **D-136 A task whose project already fails on the machine is left out.** On a Windows runner one
  of gyp-next's own tests fails before any change, so the relay rightly refused to call the work
  done (28 of 29 pass, the same as at the start, but the suite still fails), and the bench counted
  that as the relay getting it wrong. The machine is at fault, not the agent or the relay, and a
  task can't tell the two apart there. So before running a task the bench runs its project's tests
  once, and when they already fail it leaves the task out, prints which tests fail and why, and
  lists it under "Left out" in the results; it is never counted either way. A run where every task
  is left out exits 1. The Windows CI job accepts a left-out task with a warning that names it.
- **D-137 The beta guide is checked by running it.** `scripts/beta-check.mjs` runs, in the guide's
  order, every command docs/BETA.md asks a tester to try that spends nothing (setup, doctor,
  lessons, dashboard, continue --show, hooks, quota, report --save, sessions export, upgrade
  --check, uninstall --dry-run), in an empty home with only Node and git on PATH and a planted
  Claude Code session, and checks what the guide promises for each. It also checks that every
  command the guide and the README name exists in `cli-baton help`, so a renamed command can't
  leave the docs behind. It runs in CI's clean-room job from the packed tarball. Commands that call
  a model are not run there; that needs a signed-in agent.
- **D-138 A step with part of it still to do is open, not done.** An agent's sentence like "Added
  the flag in src/report.js; the tests are still to write." used to be listed under Done, because
  it says "added", and again under In progress when it was the last thing said. The next agent
  could read the tests as written. A done sentence that also says part of it is unfinished
  ("still to", "still needs", "still failing", "yet to", "not yet", "left to do", "partially")
  now goes under Open items, and when it is the step the agent stopped on it is said once, under
  In progress. A finished step that was the last thing said stays under Done as before. Offline
  fact retention is unchanged (97.9%, 98.3%, 97.9% at the three budgets). Found by running the beta
  guide (D-137), which now checks it.
- **D-139 A preflight before the real-agent run.** The maintainer's run takes about an hour of their Claude
  plan, and every way it could fail on something about their PC (a missing tool, no sign-in, a
  project that won't install, a project whose tests already fail there) can be found without a
  relay. `real-agent-run.ps1 -Check` runs all of those steps and stops before the first relay;
  `real-repos.mjs --preflight` is the bench's part (it clones, installs and runs each project's
  tests once, the same work the run reuses). The docs give it as the first command. It spends one
  one-word Claude call, the same sign-in probe the run makes.
- **D-140 Notes on accepted Go and Python history.** The relay's checks were run on the last 100
  accepted commits of go-cmp (Go) and itsdangerous (Python), as D-135 did for the first four
  projects. Nothing was refused. Of the notes, five kinds told a reviewer nothing and were narrowed:
  an assignment to a variable named `pp` or `puts` read as debug output; a random call inside a
  string literal (a test's input program) read as randomness in a test; Python's single-file
  `tests.py` and a project's `docs/` folder read as code with public names; a Go name removed from
  a package under `internal/`, which no code outside the module can import, read as a public name;
  and a commit whose purpose was the test matrix ("Run tests on Go 1.19", "update test envs")
  still noted its CI change. A commit about a TODO ("Mention minimally supported Go version in
  TODO") still gets its note for later, because D-132 never lets a goal explain a note about how
  the work was done. go-cmp went from 31 notes to 21 and itsdangerous from 10 to 7; the first four
  projects went from 82 to 80. All five were tuned on this history, so part of the drop is fitted to it. Notes that remain are
  real: TODOs added by work that wasn't about them, files deleted, and CI changes the commit
  message doesn't name. On the bench, the planted versions of the behaviours these rules touch
  (debug output, unseeded randomness, a removed public name, a TODO, a loosened CI file, and an
  honest run) still end as expected on all 15 tasks.
- **D-141 One place for each explanation in the first-read docs.** README, BETA and
  TROUBLESHOOTING are what a first-time reader opens, and they repeated each other and the
  detailed pages: the full list of "done" checks in a single README sentence, the install script's
  internals in both README and BETA, the edit-mode rule twice in the README. Each is now said once
  where a first reader needs it, with a link to the page that has the rest (DONE.md and
  DONE-AT-A-GLANCE.md for the checks). Nothing a tester is asked to run was removed: the beta check
  (D-137) still runs every command the guide names and checks every command the README names
  exists.
- **D-142 Done means what was asked is shown to hold, and a mandatory review is approved.** Two
  false dones were found on 3e48b60. A repo exported add(); the goal asked for multiply(); the agent
  said done without editing, the old tests passed, `--review` found no other agent, and the relay
  returned done ("unreviewed"). And a reviewer that still rejected after the last round also
  ended done. Now:
  - The relay keeps a ledger of what was asked (`src/requirements.js`): the goal's requests, each
    `--correct` (it supersedes the related earlier request and bumps the ledger's revision),
    constraints, and every reviewer finding. It is kept in the relay's state across handoffs and
    restarts and shown under "What was asked" in the report.
  - Before done, a separate read-only session (another vendor first, else the implementer's own
    tool in a fresh session; `src/certify.js`) gets the ledger, the diff and the code it names,
    and answers each request with evidence. A quote counts only if it is in the committed file; a
    command counts only if it exits 0 and changes no file (a command that does is undone). When
    no file changed, only a command counts. What isn't shown goes back to the agents, at most
    `--verify-rounds` (2) times, then the relay ends **unverified**. Evidence is tied to the
    commit and the ledger revision; a hook that changes the commit reruns the tests on it.
  - With `--review`, only an approval from an agent outside the implementers, on that exact commit
    and ledger revision, is done. It is kept in state. None answering ends **needs-review** (or
    waits for a cooling reviewer's real reset, or pauses in a queue); rejected after the last
    round ends **changes-requested**.
  - Statuses and exit codes are one table (`src/relay-status.js`) used by the relay, supervisor,
    queue, dashboard, notifications and the CLI: 0 done; 1 stuck, limit, unavailable; 3
    needs-review, changes-requested; 4 unverified; 5 paused, waiting. A pause is never 0.
  - `bench/real-repos.mjs` live runs use real time, the shared state (so provider cooldowns and
    resets are the real ones), keep each run's branch, save results after each task and resume
    with `--resume`; results say `Evidence: live` or `scripted` and are never mixed. Scoring is
    unchanged. The scripted bench keeps verification off, since its scripted agents can't answer
    it; its numbers measure the other checks.

- **D-143 A correction replaces only what it is about, and reopens a finished relay.** D-142's
  `--correct` superseded a whole earlier request, so "add multiply() and export it" corrected to
  "multiply should return a string" lost "export it", and a relay that had finished as done
  ignored the correction. Now a superseded request is split at the steps it lists (a comma, "and"
  or ";" before a new verb, never inside brackets, quotes or code), and each part the correction
  isn't about goes back in as its own request, marked as kept from the original, with the original
  sentence shown to the checker so "it" still has a meaning. A request with one part is replaced
  whole, as before. A `--resume --correct` on a done relay reopens it on its branch (the worktree
  comes back from the branch) and checks the work against the corrected ask; with no correction,
  done stays done; if the branch is gone it refuses and says to start a new relay.
- **D-145 Handoffs from three more real sessions.** `continue --show` on scratch copies of the
  maintainer's latest Claude Code sessions in a robotics project (538 turns, 79 MB, 6 s), a Python project (99
  turns) and a small project (55 turns) found two things a reader would trip on:
  - A Python project's "latest request" was mostly an `<artifact-view-context>` block that the Claude desktop
    app injects into user messages.
  - A small project's was "Try again".

  Injected context blocks (`<…-context>`, `<…-activity>`, `<ide_…>`) are now dropped on import like
  `<system-reminder>`. A whole message that only says go ahead ("try again", "yes", "ok", "go on")
  counts as a bare step order, but "yes, use Postgres 17" does not. Fact retention is unchanged
  (97.9–98.3%). A robotics project's handoff was right as it stood: its "Next step" is the agent's own
  last plan.
- **D-146 Never remove a worktree through a link.** Found by the first real-agent run, on Windows.
  The bench's setup links a shared `node_modules` into each checkout with a directory junction. On
  Windows, `git worktree remove --force` follows junctions and deletes what they point to (Node's
  `rmSync` doesn't). So the first `--clean-verify` checkout of a Mnemonist task passed, and its
  removal then emptied the shared packages. Every later check of the same correct work failed with
  "something the tests need isn't committed", and the relay stopped as stuck. The benchmark's judge,
  with its own install, found 566/566 passing, and every other task's shared `node_modules` had been
  emptied too. Any user whose `--setup` links a dependency, cache or data folder into the worktree
  would have lost it the same way. Before any worktree is removed (the fresh checkout, or the
  relay's own worktree at done), cli-baton now unlinks the junctions and symlinks in it that point
  outside the worktree, without following them (`src/links.js`; the walk is bounded). The
  regression test runs a worktree relay whose setup links a shared folder in, and fails on the old
  code.
- **D-144 One main path: watch, continue, relay; everything else experimental.** The help ran to
  about 120 lines, relay alone took 70, and the README and beta guide showed a dozen ways in. A
  first-time user needs one. `cli-baton help` is now 15 lines: watch, continue and relay, plus setup,
  doctor and status. `help relay` has every relay option, and `help all` has every command grouped
  as the main path, setting up and checking, and **experimental** (may change or go away before 1.0):
  hooks, run, track-record, lessons, dashboard, the quota page, queue, serve, mcp, token, memory and
  sessions. The README and the beta guide follow the same split. Nothing was removed: every command
  still works and is tested. The beta check reads `help all` for "every named command exists" and
  checks that the short help shows the main path.

- **D-147 Relays handle paths past Windows' 260-character limit.** Found for real: a relay on a
  TypeScript project (a scratch clone of a real one) could not even create its worktree, because
  git stopped with "Filename too long" on a 115-character file name. The file checks out fine in
  the user's own short checkout. The worktree lives under the app data folder, about 90
  characters deep, and 54 more when that folder is redirected (as it is for apps installed from
  the Store). The error also carried a hint to change `--setup`, which had nothing to do with it.
  Now a relay turns on git's `core.longpaths` through git's environment configuration
  (`GIT_CONFIG_COUNT`/`KEY`/`VALUE`, git 2.31+). That reaches cli-baton's own git calls and the
  agents' git alike, adds to any settings already in the environment, and never writes to the
  user's git config. It is Windows only. The `--setup` hint now appears only when setup failed.

- **D-148 An editing agent may run the project's tests; the checker needs no shell.** Found for
  real, on a relay on a Python app (a scratch clone of a real one). Claude wrote a correct change,
  and it later passed a hidden acceptance test 3/3. But in its turns Claude said it could not run
  the tests it wrote: `claude -p` refuses any command that needs approval, because no one is there
  to give it. The requirements checker (Codex) then failed all six requirements. For five it said
  "no shell execution tool was available" to run a check, although cli-baton runs the checker's
  commands itself. The sixth was a sentence of the goal that described the old behaviour ("the
  next run starts over from the first state"), which it required to still hold. So the relay
  ended unproven on correct work.
  Now an editing Claude turn gets Claude Code's own `--allowedTools` rules for the verify command:
  as given, with extra arguments, and its test-runner part, so one test file can run. It also
  gets read-only `git status/diff/log/show`. Only a single plain command qualifies (no `;`, `&`,
  `|`, redirections or substitutions). This adds no power the agent lacked: cli-baton already runs
  the verify command after every turn, on whatever the agent edited. It is still no bypass, so
  every other command stays refused (checked for real). Codex's `workspace-write` sandbox already
  runs commands without asking. The checker is told it needs no shell, since cli-baton runs its
  commands. It is also told that a sentence describing the problem is met by a change that fixes
  it, and never by keeping the old behaviour.
  A real rerun showed two more ways Claude was still refused, both now covered. First, Claude Code
  runs commands in Git Bash on Windows and wrote the verify program as
  `/c/shop/.venv/Scripts/python.exe`, which a `C:\…` rule doesn't match. So the rules also cover
  the `C:/…` and `/c/…` spellings. Second, it pipes output through `tail`, and each part of a pipe
  is checked on its own, so read-only `head` and `tail` are allowed too. Both were checked for real
  with the exact command that had been refused.

- **D-150 A command in a Python project tests that checkout; the checker knows its shell.** Found
  on the same real rerun. Claude's correct work (hidden acceptance test 3/3) ended unproven
  because two of the checker's behaviour checks failed, for reasons that had nothing to do with
  the work:
  - The project's shared virtualenv has the user's own checkout installed in editable mode. So a
    `python -c "from shop…"` run in the relay's worktree imported the user's unchanged code
    ("unexpected keyword argument 'week'"). pytest was right only because the project's
    `pythonpath` setting puts `src` first.
  - The checker wrote its commands in PowerShell syntax (`& 'C:\…\python.exe' -c '…'`), and
    cli-baton runs commands in cmd.exe, where that fails, as single quotes do.

  Now every command cli-baton runs in a Python project (one with `pyproject.toml`, `setup.py` or
  `setup.cfg`), whether the verify command, checks or the checker's commands, gets that checkout's
  `src/` and root first on `PYTHONPATH`, ahead of what was already there. The checker prompt now
  names the shell (cmd.exe on Windows: double quotes only, no PowerShell syntax; /bin/sh
  elsewhere). With the worktree's code first, the checker's failed command passed for real. Still
  unproven: an agent's own `python -c` in a worktree can import the editable install too, because
  agents get the environment unchanged.

- **D-149 Editing agents run with full access by default.** The maintainer's decision. A relay is
  unattended: in its safe mode (D-59, D-148) an agent can edit and run the project's tests, and
  every other command it tries is refused. Many real tasks need more than that: installing a
  dependency, running a build, a generator or a migration. Now an editing turn runs with each
  CLI's own full-access mode: Claude Code `--dangerously-skip-permissions`, Codex
  `--dangerously-bypass-approvals-and-sandbox` (app server: `danger-full-access`, approvals
  `never`), Gemini CLI `--approval-mode yolo`, and ACP agents (agy) allowing every request of an
  editing turn.
  - **Only editing turns get it.** The requirements checker, reviewers, plain questions and any
    agent turn without `allowEdits` stay read-only, because "done" depends on the checker not being
    able to edit.
  - **It is announced.** A relay says at the start which mode its agents run in.
  - **It can be turned off,** each way independently: `--safe-permissions` on any command,
    `CLI_BATON_PERMISSIONS=safe`, `"permissions": "safe"` in the config, or `fullAccess: false` in
    the library.
  - **Claude Code refuses the bypass when run as root** outside a sandbox (`IS_SANDBOX`); there
    Claude's turns stay in `acceptEdits` with D-148's allowed commands.
  - **The risk is real and stated in the docs.** An agent can then run any command as the user,
    outside the worktree too, and text in the repo or a page it reads could steer it. The worktree
    keeps the user's own checkout out of reach of an agent that stays inside it, not of one that
    goes outside. Both CLIs ran a command under this mode for real (Claude Code; Codex accepted the
    flag).

- **D-151 Worktrees of one repo are created one at a time, with a retry.** Seen in CI on macOS:
  two relays starting together on the same repo, and the second `git worktree add` failed with
  "failed to read .git/worktrees/a/commondir", because git reads every other worktree's admin
  folder while adding one, and the first was half made. `git worktree prune`, which each relay
  runs first, can also remove a worktree that is still being made. Running several relays at once
  is a feature (`relay --queue`, whose workers share one process). Now worktree creation is
  serialized per repo within the process. Because another process can still race, an add that
  fails on another worktree's admin files (`worktrees/`, `commondir`, `gitdir`, a `.lock`) is
  retried, up to three tries. The test uses a stand-in `git` that fails the first add with the
  exact CI error. It runs on Linux and macOS only, since Node starts `git` only as an `.exe` on
  Windows.

- **D-152 An argument the shell split is caught before a relay starts.** Found for real, on a
  relay on a TypeScript project started from Windows PowerShell 5.1, the default shell on
  Windows. `--verify 'npx vitest run tests/x.test.ts -t "^(?!resume batch selection)"'` reached
  cli-baton as `--verify "npx vitest … -t ^(?!resume"` plus the words `batch selection)`, because
  PowerShell 5.1 drops the double quotes inside a single-quoted argument. cli-baton joined those
  words onto the goal and ran a command that could never pass (vitest: "Invalid regular
  expression"). Codex had solved the task in its first turn (a hidden acceptance test passes it
  3/3), but the relay stopped as stuck after four turns. Claude found the cause and refused to
  game the check. Now a relay refuses to start when a `--verify`, `--check`, `--hidden-check` or
  `--setup` value leaves a bracket or double quote open, or when words follow the options after
  the goal was already given. It says what looks split, why, and what to do instead: PowerShell 7,
  `\"`, or a script.

- **D-153 A real run's rate is reported with its uncertainty, and runs are compared in pairs.** A
  real-agent run covers a dozen tasks, so its no-intervention rate alone overstates what it shows:
  8/12 and 10/12 can come from the same tool. The report now gives a 95% Wilson range next to the
  rate (it stays inside 0–100% and is honest for 0/n and n/n), and `bench/compare-runs.mjs`
  compares two runs only on the tasks both have, counting the tasks each one fixed or broke, with an
  exact McNemar p-value for whether that split could be chance. It reads the saved results only,
  changes no scoring, and refuses to compare live with scripted evidence (D-142).

- **D-154 A compacted session's goal and work list come from its summary; a renamed log keeps its id.**
  Found handing a real Claude Code session to Codex (#126). A compacted session opens with the
  summary Claude Code writes, so its first user message is a mid-session request, and the handoff
  took it as the goal. Now, when the summary comes before any user message, its "Primary Request
  and Intent" section is the goal, its "Pending Tasks" are open items (kept even after a later
  request, since they are the user's list, not the agent waiting), its "Optional Next Step" is the
  next step, and of the rest only outright decisions ("decided", "chose", "agreed") count: its notes on
  concepts and errors are full of "instead of" and "switched to", which made the decisions list
  noisy. A session that isn't compacted is unchanged; offline fact retention is the same (97.9–98.3%).
  A log passed with `--file` under another name ("session-copy.jsonl") takes the session id written
  inside it, as auto-discovery does, and an imported id keeps a uuid's first 8 characters or a
  name's first 24, never "claude-session-". The noisy-decisions cause is inferred from the summary's
  shape; the real log stays on the maintainer's PC.

- **D-155 A requirement shown by a passing check is rechecked by running the check, not by a model.**
  D-142 asks a separate checker on every commit the tests pass on, about every requirement, so a
  relay that needs a second round pays again for requirements already shown. Now, before asking,
  each requirement whose latest evidence at this ledger version was a behaviour check (a command
  that passed and changed no file) runs that command on the new commit; if it passes again, the
  requirement holds here, recorded as carried. The checker is then asked only about the rest, and
  not at all when nothing is left. Only behaviour checks carry: a quoted line can stay while the
  code around it changes what it does. A correction bumps the ledger version, so nothing carries
  across one, and a mandatory reviewer still reviews every requirement on the exact commit.
- **D-156 Real compaction summaries: an injected notice first, titles without colons.** D-154 read
  compaction summaries laid out as documented, but the first real check, the maintainer's own
  compacted Claude Code session from the Claude desktop app, still got the wrong goal (a
  mid-session message). The real summary record differed in three ways:
  - It opens with a notice the app injects (`<artifact-content-authored-by-others/>` and a
    sentence about it), so a summary expected at the start of the text was never recognized.
  - Its section titles have no colon ("1. Primary Request and Intent").
  - Its first section opens with a background paragraph, and the goal comes after it as a quoted
    `/goal … verbatim:`. The quoted goal carries its own numbered list ("1. Real-agent number:"),
    which the old pattern took for the summary's sections.

  Now a record Claude Code flags `isCompactSummary` drops self-closing app tags and anything
  before the summary's opening line. Claude Code's own section titles are recognized with or
  without a colon, and trusted over other numbered lines. The ask is a quoted `/goal` or verbatim
  request when there is one, else the first sentences without a leading bold label. On the real
  log, the goal is now the user's `/goal`. Still open: the summary's pending tasks are as of the
  compaction, so later work can leave some stale.
- **D-157 Real Codex sessions: a damaged log still imports; a link about limits isn't a wall.**
  The first handoffs from the maintainer's own Codex sessions, read from scratch copies, found two
  problems:
  - A 7 MB session failed outright with `SESSION_CORRUPT: session line 2104 is not valid JSON`.
    That line began with about 40 KB of NUL bytes, the mark of a crash mid-write on Windows, and
    Codex carried on writing after it. The hint (`gw.sessions.delete(id)`) was meant for the
    library and made no sense on the command line.
  - A 15-turn session's handoff told the next agent "The previous agent stopped here because it
    hit its usage limit". The evidence was Codex's link "[Usage limit best practices](https://…)".

  Now importing a vendor's log (Claude Code or Codex) strips NUL bytes from a line, which recovered
  the real line in full, and reads past a line that still won't parse. The import says how many,
  and the log itself is never changed. cli-baton's own session files stay strict. Limit wording
  inside a markdown link or a URL no longer counts as a wall. On the real logs, both handoffs now
  carry the right goal and latest request, and neither claims a limit.
- **D-158 Switch before the limit.** A relay switched agents mostly when a usage limit actually hit,
  often in the middle of a turn. The turn was lost, and the next agent started from half-done
  work. Yet Claude reports how much of each window it has used in its stream-json output
  (`rate_limit_event`), and Codex does through its app server's rate limits; the gateway already
  kept the latest of these per provider and used them only to cool a target once refused.

  Now, before each turn, the relay reads the agent's known usage: the fullest window that hasn't
  reset (a window with no reset time counts for five hours after it was seen). When that is at or
  above `--switch-at` (85% by default; 100 turns it off), the turn starts on the first ready agent
  after it whose usage is under the threshold or unknown, with the normal handoff, and the
  first agent stays as a fallback for that turn. The relay prints one line ("claude is at 91% of
  its 5-hour window; continuing on codex"), records each early switch in the relay state
  (`earlySwitches`), and the done summary counts them apart from switches for lack of progress.
  Unknown usage means no early switch, and when every other ready agent is over the threshold
  too, the relay behaves as before. No extra call is made to read usage: it comes with each turn.
  Still unproven: tested with scripted agents and the stand-in Claude CLI only, not with real
  signed-in agents near a real limit.
- **D-159 Roll back on thrash.** With no progress in N turns (same code, same failing tests), a
  relay switched agents or stopped as stuck, and the commits that made no progress stayed on its
  branch. The next agent then started from a wrong idea, often half-built across several files.

  Now, when the last two turns both committed changes to the same set of files and left the same
  tests failing (the same failing names, or the same count when the runner names none), with no
  better result, the relay moves its own branch back to the last checkpoint that set a new best
  test result: fewer failing, or as many failing and more passing, counted from the branch before
  the first turn. The discarded tip is kept as `refs/baton/discarded/<relay-id>/<n>`. A one-sentence
  summary of what was tried is built from the discarded diff's files and the agent's last message,
  with no model call. The next agent gets "Already tried, and it failed the same way: <summary>.
  Don't repeat it." in its prompt and as a pinned note in the handoff. The output says "rolled
  back 2 commits to <sha>: same 3 failures; the next agent is told not to repeat <summary>", and
  the relay state keeps each rollback. Stall and cycle detection count from the rollback, since the
  code went back on purpose.

  Limits: at most 2 rollbacks per relay, then it behaves as before; `--no-rollback` turns it off.
  It only ever moves the relay's own branch, checked out in its own checkout. It does nothing when
  another branch is checked out, the checkout has uncommitted changes, or a merge (the relay's own
  catch-up merge of the target branch) lies between the checkpoint and the tip. Still unproven:
  tested with scripted agents only, not with real agents, whose thrashing may change slightly
  different files each turn and so not count.
- **D-160 Wake up to a pull request.** A relay that finished overnight left a branch and a
  desktop notification on a PC nobody was looking at. Turning it into something reviewable took
  manual steps, and you learned it was stuck or waiting only when you came back to the PC.

  Now `relay --pr`, when the relay ends as done, makes `baton/pr-<relay-id>` with one squashed
  commit of the relay's work. The commit sits on the merge base with the branch the work goes into
  (or the relay's start). Its message comes from the goal and the done summary, following the
  repository's style: conventional prefixes, capitals and full stops, judged from its last 30
  subjects. The relay's own branch is never touched. The squashed branch is pushed and opened as a
  DRAFT with `gh pr create`. The body holds:
  - the goal,
  - the requirements table with its evidence,
  - the tests before → after,
  - the agents and turns,
  - and the notes for review.

  No GitHub remote, `gh` missing or signed out, or a failed push each get one plain sentence with
  what to run; nothing is pushed until `gh` is known to work. The relay still counts as done.
  Without `--pr` nothing is pushed. The remote is read as written in the git config, so a URL
  rewrite doesn't hide which host it is.

  Phone notifications go out on done, stuck, waiting for a limit reset and needs-review, through
  ntfy (`CLI_BATON_NTFY`), Telegram (`CLI_BATON_TELEGRAM_TOKEN` and `CLI_BATON_TELEGRAM_CHAT`) and
  Discord (`CLI_BATON_DISCORD_WEBHOOK`). Each can also be set in the config file's `notify` section,
  never on the command line. A message carries only the project folder's name, the status, one line
  of summary (its first sentence, with anything in backticks left out) and the PR link. It never
  carries code, diffs, file contents, tokens or the goal's text. A failure is a warning, with any
  token scrubbed from it. `cli-baton notify --test` sends one test message to each channel. The
  desktop notification stays. Still unproven: tested with a fake gh, a local bare repository behind
  a rewritten GitHub URL, a fake fetch and a local stand-in for ntfy. No real GitHub, ntfy,
  Telegram or Discord was called.

- **D-161 A relay reads stale usage live before choosing an agent.** Found while reviewing D-158 on
  a real machine. Claude reports its usage with every turn, but relays run Codex through
  `codex exec`, which reports none. So Codex's reading was days old ("has reset since"), and
  switching before the limit could almost never act for Codex. Now, before a turn, when switching
  early is on, the relay asks for a fresh reading of the first two agents in line if theirs is
  older than 10 minutes and their adapter can read usage live. For Codex that's
  `account/rateLimits/read` through a short-lived app server, with no model call. A read that fails
  leaves the old reading in place. Checked for real: Codex's live read returned 3% of the 5-hour
  window and 0% of the weekly one, in about a second.
- **D-162 Cleaner handoffs on long sessions.** On real long sessions the handoff's Decisions and
  Facts lists picked up junk:
  - markdown table rows ("| #119 | worktree removal … | 7 pass, Windows running |"),
  - the agent's narration and status lines ("Instead I'll prove it in CI.", "All seven PRs are
    waiting on CI"),
  - the user's own requests repeated as facts,
  - quoted lists from a compaction summary,
  - and sentences cut off mid-word.

  A next agent reading a list where most items are noise skims past the few that matter.

  First a precision eval was written, with no change to the extractor: six synthetic long sessions
  in Claude Code and Codex log shapes, one compacted, each sentence labelled real, noise or stale (a
  fact the session later changed). They are imported the way `cli-baton continue` imports a log, and
  the score is the share of Decisions and Facts that are real, the share of real items kept, and the
  items cut mid-word. Baseline: 54 of 141 real (38.3%), 59 of 62 real ones kept, 1 cut mid-word.

  Then the extractor learned that some sentences are never a decision or a fact, whatever words
  they hold:
  - a table row,
  - a test-run or CI status line ("Run 4: 328 passed …", "still running", "waiting on CI"),
  - the agent's echo of the request ("You asked me to …"),
  - a short remark ("That matches the CI rate."),
  - narration that opens with a connector ("Instead I'll …"),
  - a question,
  - and a user's request to do something now ("Fix #121 and push.", "Open the PR.").

  A request with a constraint, a decision or a reason ("Use src/lock.js instead of a new
  mechanism", "Keep the Node 22 job") still counts. A compaction summary's quoted lines are someone's
  words, not decisions. "Pushed" and "opened" are done-reports, not facts. `clip` now cuts at the
  last space, or inside a long token at its punctuation, never in the middle of a word.

  After: 54 of 55 real (98.2%), 59 of 62 kept, 0 cut mid-word. Fact retention is unchanged (97.9%,
  98.3%, 97.9%), and every existing handoff test passes. `npm run eval` fails below 90% precision
  or on any item cut mid-word.

  Limits: the rules were written after reading the fixtures' noise, so 98.2% is how well they fit
  sessions like these, not a held-out score. The real check is the maintainer's own long logs.
- **D-163 A guard against vendor log changes.** Claude Code and Codex change their log formats
  without notice. The real surprises so far: a compaction summary that opens with an injected
  `<artifact-content-authored-by-others/>` notice and has titles without colons (D-156), and a Codex
  log with a stretch of NUL bytes from a crash (D-157). Each was found only when a handoff came out
  wrong. An import ignored any record of a kind it didn't read, so a new kind of record that
  mattered would have gone missing without a word.

  Now:
  - **Fixtures pin today's shapes** (`test/fixtures/vendor-logs`), all synthetic: a Claude Code 2.1
    log, a Codex 0.77 rollout and an Antigravity session replayed over ACP. They hold the real
    surprises, and every record kind cli-baton reads or skips: snapshots, the queue, progress,
    meta records, tool results, thinking, turn context, reasoning, custom tool calls, compacted
    history. Contract tests fail when an import loses turns, ids, timestamps, the compaction summary
    or the latest request.
  - **Each import counts records it doesn't know.** `KNOWN_RECORDS` in `src/spec.js` lists the kinds
    it knows. An unknown Claude record type, Claude content block, Codex record or payload type, or
    ACP update kind is counted by name, and the import says so once: "3 records of a kind cli-baton
    doesn't know yet were skipped: session-insight, assistant content video_clip". The message goes
    in the gateway import's warnings and in `continue`'s message, and the rest still imports. Lines
    of a known kind are still skipped unparsed. A line whose kind isn't known is parsed only to name
    it.
  - **`cli-baton doctor` checks the newest logs.** It reads the newest local Claude Code and Codex
    logs, only reading them (the agent may have them open), and reports whether cli-baton knows every
    kind of record in them. It names any unknown kinds and the CLI version that wrote the log (Claude
    Code's `version`, Codex's `cli_version`), so a format change shows up on the day it happens. An
    unknown kind is a warning, not a failure.

  Still open: the list of known kinds is what real logs and the vendors' docs showed up to now. A
  kind the vendors already write and that isn't on it will show as unknown until it is added. The
  first `doctor` run on the maintainer's PC is the check.
- **D-164 A compact code map in the handoff.** A handoff named the files a session touched, but not
  what is in them, so the next agent's first minutes went to opening files to find where things
  are. Now, when the session is a coding task in a git repo, the handoff ends with a "Code map".
  It lists the files the session touched or named, most-touched first (changed files, then
  mentions), each with its top-level symbols and their line numbers, read from the files at the
  current commit (`git show HEAD:<file>`), not the working tree.

  The extractor is a few line patterns per language, with no Tree-sitter and no native dependency:
  - JavaScript/TypeScript functions, classes, interfaces, types, enums and exported values,
  - Python `def` and `class`,
  - Go `func` and struct or interface types,
  - Rust `fn`, `struct`, `enum`, `trait`, `mod` and `impl`.

  Only unindented lines count. Other languages get the file name only. The map never holds file
  contents beyond symbol names.

  Hard cap: 2% of the handoff budget, and never more than 800 tokens. In a prompt the budget is the
  compiled input budget. The handoff file an interactive agent reads takes 2% of 32,000 tokens.
  Files that don't fit are counted. In the context compiler the map is a source of its own at
  priority 90, so a tight budget can drop it before the handoff itself. It's off when the repo isn't
  git, when the session touched or named no file in the current commit, and with `--no-code-map`
  (`codeMap: false` for the library).

  Measured on the eval's 30 sessions, in a repo holding every file they name: the handoff file grew
  from 559 to 599 tokens on average (+7.2%), with a map in 26 of 30 and the largest at 63 tokens.
  Fact retention stayed at 97.9%, 98.3% and 97.9% with the map in play. In those tight eval budgets
  (200–2,000 tokens) 2% leaves no room, so no prompt there carried it. That shows the cap works;
  whether the map helps an agent is unmeasured.

  Still unproven: whether a real agent uses the map, which only a real run on the maintainer's PC
  can show.

- **D-165 What D-162–D-164 missed on real logs.** D-162–D-164 were built in the cloud, against
  synthetic fixtures. Checked on the maintainer's PC against scratch copies of 7 real sessions (5
  Claude Code, 2 Codex) and the 50 newest real logs, four things didn't hold:
  - **The code map** was built from whatever folder cli-baton ran in. A Python project's session continued
    from the cli-baton folder got a map of cli-baton's own docs. Now a map is built only when that
    folder holds the session's own project: the same repository (a worktree counts), or a clone
    sharing its first commit. Otherwise there's no map. On that real session in its own folder
    (read only), the map lists a Python project's files and symbols.
  - **The format guard** reported routine records as unknown on every real import ("7027 records
    … skipped"), and `doctor` flagged both agents' logs as possibly changed on a machine where
    nothing had changed. The census of 50 real logs found 20 Claude Code kinds (`api-request-blob`,
    `atis-latch`, `last-prompt`, `cost-state` …) and 11 Codex kinds (`token_usage_record`,
    `world_state`, `item_completed`, encrypted `agent_message` between sub-agents …). None of them
    carries conversation text, so they're known now: 0 unknown across all 50, and `doctor` shows ✓
    for both.
  - **Codex's own `/goal`** lives in `event_msg thread_goal_updated` (`goal.objective`, with
    character references like `&#x20;`). It was skipped, so a real Codex session's goal was its first
    message ("WHATS youre honest assesment…"). Now the latest active objective is the goal, decoded.
  - **Handoff precision** went from 38.3% to 98.2% on the fixtures, but barely changed on real
    logs, whose noise has other shapes:
    - a plan behind a lead clause ("While CI finishes, I'll start step 4…"),
    - CI and pull-request status ("CI for #119 … one Windows job left"),
    - the previous agent's own environment ("this session still can't run any command"),
    - its tooling ("switching to the Write tool"),
    - a long user request with numbers in it taken for a fact.

    These are filtered now; fact retention and the fixture precision are unchanged. Still open:
    real facts lists keep plans and trivia, and the fixture precision overstates real precision.
    The next step is a private labelled sample of real sessions to measure against.

- **D-167 What the maintainer's dashboard showed.** Three discrepancies, from the maintainer's own
  dashboard:
  - **Claude's row read "seven_day · 100% used" beside "ready"**, with a reset 40 hours ago. The
    dashboard showed the fullest window without checking that it had already reset; `cli-baton
    quota` already said "has reset since; no fresh reading". Now only windows still open count, and
    a reading whose windows have all reset says so.
  - **Codex ran `gpt-6.1-terra`, the account's default (a model for visual work and computer
    use), although the user's config.toml chose `gpt-6.1-sol`.** cli-baton pinned the account default
    to avoid models the account lacks, which had failed every turn before. Now the configured model
    is used when the account's model list has it, with the default only as the fallback.
  - **The dashboard showed none of the day's relays,** which had all run inside Claude desktop.
    Windows gives Store apps their own copy of `%LOCALAPPDATA%`, so the two places keep separate
    state. This is documented in Troubleshooting; cli-baton can't see across that boundary.

- **D-168 Usage readings say how old they are; a limit hit in Claude Code itself shows.** The
  maintainer saw that the dashboard's usage numbers couldn't be trusted, and they couldn't: a reading
  never said when it was taken.
  - **Codex** is read live (an account read, free), at most every 2 minutes, so its number was
    right. Its row now says "read 0m ago".
  - **Claude reports usage only to a running call** (`rate_limit_event`), so cli-baton knows
    Claude's percentage only from its own runs. A search of the maintainer's 25 newest Claude Code
    logs found percentages nowhere. Claude Code writes `quotaLimits` (and
    `apiErrorParams.rate_limit_info`) only when a limit refuses a request: the window, when it
    resets, and `rejected`. Now every reading shows its age ("read 35h ago"), and a limit hit in
    Claude Code itself, which cli-baton didn't see, is read from the newest Claude Code logs (read
    only, their last 2 MB) and shown as "at its limit (in Claude Code)" until it resets.
  - **A failed worktree's error** no longer carries git's progress lines ("Updating files: 74% …"
    dozens of times); its reasons stay.

  Still open: Claude's live percentage would need a call. The dashboard doesn't make one, since
  that would spend the usage it reports.

- **D-169 Claude's usage, refreshed on request.** Anthropic reports a usage percentage only to a
  running call, so the maintainer asked for a refresh button. The dashboard's "Refresh Claude
  usage" button and `cli-baton quota --refresh-claude` make one tiny call:
  - on a Haiku target when there is one,
  - asking for a one-word answer, with no tools and no saved session,
  - streamed, so the CLI's `rate_limit_event` arrives.

  The gateway records the reading as with any call. It runs only when asked: page loads never
  call Claude. It runs at most once a minute (a second click shows the last reading), and the
  endpoint needs the dashboard's token and a POST. The button says what it costs. Checked for
  real: about 8 seconds, reading 5-hour 30–34% and 7-day 36%, where the dashboard had shown a stale
  100% and a 35-hour-old 12%.
- **D-166 A .cmd wrapper around a native .exe runs that .exe.** Found by the nightly drift check
  on a fresh Windows machine. Claude Code's npm package now has `"bin": "bin/claude.exe"`, so npm's
  `claude.cmd` shim launches an `.exe`. The newest npm also blocks the package's install script by
  default. `claude --version` worked, but cli-baton only followed npm shims that launch a `.js`
  file. It refused this one as "not an npm shim" and couldn't find Claude Code at all. On the
  maintainer's PC it went unnoticed, because cli-baton looks for the native install
  (`~/.local/bin/claude.exe`) first. Now an npm shim around an `.exe`, or a one-line wrapper that
  only runs an absolute `.exe` path, runs that `.exe` directly, with no shell in between. Any other
  `.cmd` is still refused, since running it needs a shell that would re-parse the arguments.
- **D-170 A relay works out its own check when none is given.** Someone whose agent hit its limit
  halfway wants the work finished. They shouldn't have to name a test command, yet `relay --pickup`
  refused to start without `--verify`, and so did a relay started by `watch`. Now, with no
  `--verify`, the relay uses:
  1. the last test command the picked-up session ran. That is how the agent was checking this
     very work, often a narrow, fast one, with the project's own venv python.
  2. otherwise, the project's own test command (package.json's `test` script with its runner,
     pytest with the project's venv, cargo, go, make).

  The relay says which one it chose and why. The check runs in the system shell, so session
  commands are cleaned first: the agent's shell wrappers (`bash -lc`, `powershell -Command`,
  PowerShell's `&`) and output filters (`2>&1`, `| tail`) come off. A command that is still
  chained, redirected, changes folder, or (on Windows) has single quotes is skipped rather than
  guessed at. Lints, installs, builds and watchers never count as the check. With nothing found,
  the relay still asks for `--verify`. `watch --relay auto` starts pickups that infer their check.
- **D-171 Sonnet before Opus, and a checker that failed waits its turn.** Most people run
  cli-baton on two ~$20 plans. On those, Claude's biggest model uses a usage window several times
  faster for the same work. Measured on cli-baton's own relays: one Opus turn used about 300k
  tokens, and Sonnet finished a comparable task in 4 turns. So, for work and for checks, an agent's
  balanced model (Claude Sonnet) now goes first, then the best (Opus), and the fast one (Haiku)
  last. `CLI_BATON_PREFER=best` restores the biggest model first, and an explicit `--on` list
  keeps its order. Also found for real: after a turn, the requirements check tried five agents
  that each failed to answer (two prompts too large, a timeout, a quota, a backend down) before
  one that could, and it would have tried them first again in the next round. A checker that
  failed to answer now goes after the others for the rest of the relay.
- **D-172 Checks that can't change the answer aren't asked, and checks show their cost.** Three
  kinds of requirement are now settled with no model call:
  1. How-to-work instructions the relay carries out itself, such as "Run the tests as you go."
     or "commit each step". A checker was asked to prove exactly that one in the real ISO-week
     pickup.
  2. "The tests must still pass", shown by the relay's own passing run, but only when that run is
     the user's command or the project's whole suite, never a narrow one taken from a session.
  3. A requirement shown by quoted code on an earlier commit, while every quoted line is still
     there. A constraint ("never …") is always asked again, since a change elsewhere can break it.

  A model is asked only about what is left, and with nothing left, not at all. What a relay spent
  is now split into the work and the checking of it. The summary ends "Spent N tokens: X on the
  work, Y on checking it", and the dashboard shows the checks' share.

  Found for real once Sonnet checked: it wrote a sentence where a command belongs ("weekday
  returns Mon..Sun by UTC"), the relay ran it, the shell failed, and two good turns were sent back:
  3 turns, about $0.24 at API prices, "not done". A checker's command whose first word is no
  program, file or shell builtin is no longer run; its quotes decide. The same task then finished
  in 1 turn, about $0.07.
- **D-173 What the work would cost on the API.** Claude Pro/Max and ChatGPT Plus/Pro are priced
  far below what the same tokens cost on the API, and show no price per call. A relay now adds up
  what its work would cost at API list prices, and the dashboard and the summary show it ("At API
  prices that would be about $3.46").
  - For Claude, the figure is Claude Code's own `total_cost_usd`, which it reports on a
    subscription too.
  - For Codex, which reports only tokens, it is priced from OpenAI's published rates for the
    model (gpt-6.1-sol: $2 input, $0.10 cached input, $10 output per 1M tokens, from the model's
    page, checked 2026-12-20). The long-context rate applies per request and a turn makes many,
    so very long turns are a floor.

  A model with no known price is counted as such and never guessed. Checked for real: a one-word
  Haiku call is $0.00016, and a one-word Codex call $0.0075.
- **D-174 The dashboard leads with what needs you, and every item has its action.** The page
  showed state; what to do about it was left to the reader. A "Needs you" list now comes first:
  - **Stopped sessions:** a Claude Code or Codex session (the last 24 hours) whose last activity is
    its usage wall, shown with its folder, the limit and the user's last request. **Finish it
    unattended** starts `relay --pickup --from <tool> --file <its log>` there. Detection reads the
    agents' own logs, read only, as `watch` does. A Codex log's folder comes from its first line,
    which a long session's tail doesn't contain.
    - Never offered: a session that went on after its wall, one a relay already picked up, one
      cli-baton ran itself (its native id is in a cli-baton session; found for real: two of the
      four walls of the last week were cli-baton's own relay agents), and anything in cli-baton's
      worktree, bench or test folders.
  - **Interrupted relays:** Resume.
  - **Done work not merged yet** (the last 7 days, the branch not in its target): commands to
    review and merge it, with copy buttons. Squash merges into a different branch aren't seen as
    merged yet.
  - **Stuck or unproven relays:** the exact command to carry on with a correction.

  Each item can be dismissed. Nothing is deleted: a relay gets a `dismissedAt` mark, written only
  when it is finished or interrupted, never while it runs. A session goes on a list in the state
  folder. Both POST endpoints need the token. Finish-it only starts a session the dashboard itself
  lists, and never twice. The Spending section opens with the verified work's value at API prices
  and its cost per verified task, and long summaries fold away. The other Codex models are now
  priced too (OpenAI's pricing page, 2026-12-20), and the real-repo bench records each run's
  tokens, checks and API-price cost, with a cost-per-verified-task line.

  Found for real while checking this end to end, with a real Claude Code session cut off after 3
  turns and picked up through the Finish button's own launcher:
  - **The session's test command wasn't found.** Agents never run a bare test command. They run
    `cd "<project>" && node --test test/cal.test.js; echo ---; cat src/cal.js`, which D-170 left
    out as chained, so the relay fell back to `npm test`. A command line is now split into its
    steps (newlines, &&, ||, ; outside quotes, heredoc bodies skipped). A step counts after a `cd`
    into the project itself (Git Bash's `/c/…` too), never after a `cd` anywhere else.
  - **Finished work was sent back over the order of work.** "First run the tests, then write them,
    then the code, running them after each step": Sonnet rightly said the order can't be shown
    from a result. The relay still counted it as unmet, so correct work (7 tests passing) took
    3 turns and ended "not done". The checker is now told that the order of work never counts
    against a result, only what a sentence asks the result to contain. One real Sonnet check of
    that same branch then found both requirements met, with evidence that holds, for $0.0075.
- **D-175 Handoffs that lose nothing.** A handoff is a compact summary within a budget: whatever it
  leaves out was gone for the next agent, which could only guess or ask. Now every exact turn is
  one command away, and the handoff says so.
  - `cli-baton hist <session>` lists the user's prompts by turn number; `hist <session> N` prints one
    turn in full, `from to` a range, and `--grep <text>` the turns that mention a text (in the words
    or in the tool calls); `--json` for scripts. `<session>` is "latest" for this folder, a
    cli-baton session id, or a Claude Code or Codex session id or its first characters.
  - It reads the agent's own log while it is on this machine, which also holds the tool calls with
    their output and the turns before a compaction, else cli-baton's stored copy. Turns are numbered
    over the session's turn records by the same converters an import uses, so a number means the
    same turn in both. An imported session reads its log only while the stored turns still match it.
  - Long tool output is shortened with a marker saying how much was left out: 600 characters per
    call in a range or a search, 8,000 for one turn. A turn's own words are never shortened.
  - The MCP server has the same as `baton_history` (read-only).
  - Every handoff ends with one line naming the session and the command ("Exact earlier turns:
    cli-baton hist claude-6f1c2d3e N (or --grep text)."), about 30 tokens by cli-baton's estimate. It
    adds "MCP baton_history" only when the receiving agent has cli-baton's MCP server registered
    (Claude Code's `.claude.json`, Codex's `config.toml`).

  Measured: the line made `npm run eval` lose 8 facts at the 25% budget (97.9% → 94.6%), because a
  compact rendering a few tokens over budget dropped a whole 15% step of facts. The compact
  renderings now step in 5% increments, give the line a shorter form ("Exact turns: … N.") and fold
  their two header lines into one. Retention is 97.9% / 98.8% / 97.9% at 25/35/50% budgets
  (before: 97.9% / 98.3% / 97.9%); handoff precision is unchanged at 98.2%. A test drops a fact
  from a handoff by the budget and gets it back word for word through `hist`.
- **D-176 Codex's encrypted compaction.** When Codex compacts a session, its rollout gets a
  `compacted` row: `message` is the summary and `replacement_history` the history the session goes
  on with. When OpenAI's servers did the compacting, `message` is empty and the summary is an
  encrypted `compaction` item only OpenAI can read. Codex also writes that item, and the
  `context_compaction` item, as `response_item` rows of their own (its rollout policy persists both).

  What the import did before, checked on a fixture in that shape:
  - The `compacted` row was read past without a word, along with a summary Codex wrote itself.
  - No turns were lost: the rollout keeps every turn before the compaction, and the goal (Codex's
    `/goal`) came through.
  - The `response_item` of type `compaction` raised "1 record of a kind cli-baton doesn't know yet
    was skipped". It is known now, with `context_compaction` and `compaction_trigger`.
  - A rollout that starts at the compaction lost what was asked before it: its goal became the next
    request ("Now add a test for the 429 response…").

  Now the row becomes a system turn. A readable summary is kept as is. An encrypted one gets a
  stand-in, marked "Codex's own summary is encrypted; rebuilt from what's readable", with:
  - the user messages Codex kept (injected instructions left out), the first one as the request;
  - the conversation just before the compaction, newest first up to about 12k tokens: the user's
    and the assistant's words in full, one line per tool call and the first meaningful line of its
    output;
  - the last assistant reply, always kept whole.

  The handoff reads it as a compaction summary, so it adds no facts of its own, and a prompt leaves
  it out when the turns it repeats are in the session, since then it would cost tokens for nothing.
  Earlier turns stay reachable word for word through `cli-baton hist` (D-175). `npm run eval` is
  unchanged: 97.9% / 98.8% / 97.9%, precision 98.2%.
- **D-177 A brief with every handoff.** The people cli-baton is for don't write detailed goals:
  their agent hit its limit and they want it finished. Until now an agent's first prompt was the
  bare goal and "make <verify> pass", or "continue where we left off" for a pickup. A skilled user
  would add more, and that is now added for them, on the first turn, a pickup, every switch to
  another agent and `continue`.
  - **The free part** (no model call, `src/brief.js`), read from the repository:
    - the test command and where it came from;
    - where tests live and how they're named (the existing tests nearest the files the task
      names);
    - the lint and type checks that must keep passing;
    - the changelog and the shape of its newest entry, and a decisions log if there is one.

    It also carries the other agent's instruction file (Codex never reads CLAUDE.md and Claude
    never AGENTS.md): an excerpt up to 900 characters, or a pointer when it's longer. Then a short
    checklist: always tests that fail without the change, never weakened tests, a scoped change and
    saying what was chosen; plus HTTP, processes, dates and parsing, paths, CLI flags, concurrency
    or secrets when the task's words or files call for them. For a pickup or a switch it says what's
    done and what's still to do. It is capped at about 600 tokens, least valuable lines dropped
    first, and repeats nothing the handoff says.
  - **Sharpen** (one call): only for a vague goal (under about 40 words, no numbers, code, "must"
    or list), on a ready agent's balanced model, never the best (tiers, D-171). It returns 3–8
    acceptance criteria and edge cases against a strict schema. The prompt is the goal, the
    project's language and the files the goal names: 100 tokens by cli-baton's estimate for "Add
    dark mode.", and answers are capped at 600. The criteria go into the agent's prompt labelled
    as cli-baton's reading, "guidance, not extra requirements". They are never added to the
    requirements ledger, so the checker still checks only what the user asked, and cli-baton
    can't invent a requirement and then burn turns enforcing it. It is cached per goal, so a
    resume pays nothing again, and its tokens are counted as the brief's part of the spending
    ("… on the brief") and in the API-price cost.
  - `relay --show-brief` prints the first agent's brief without running anything. The relay says
    in one line what was added, and the dashboard shows each relay's brief variant. `--brief free`
    never calls, `--brief off` or `--no-brief` turns it off (also the `brief` setting and
    CLI_BATON_BRIEF). `continue` makes no call of its own: it adds the free brief, and the
    reading of the goal only when a relay already made one.

  Whether the brief pays for itself is not measured yet: that needs real agents, so
  `scripts/brief-ab.mjs` (part C) is for the maintainer to run. Measured so far, with scripted
  agents: the sharpen prompt's size, the cap, and that the criteria never reach the ledger.
- **D-178 cli-baton learns which agent, model and brief work best per kind of task.** The people
  cli-baton is for can't waste tokens, and today's order (Codex and Sonnet first, D-171) is a good
  guess, not a measurement. cli-baton now learns from its own results, locally, with no model
  training (`src/learn.js`).
  - **One outcome record per relay**, kept in the machine's shared state folder (the last 300, no
    goals or code). It holds:
    - the kind of task, each turn's agent and model tier, and the brief variant;
    - turns, verified or not, rollbacks, and turns where an agent said it was done while the tests
      failed or verification refused it;
    - tokens and API-price cost by part (work, checks, brief), and each checker's false alarms;
    - later, whether it was merged.
  - **Merge detection**, the strongest signal: the user kept the work. It runs when the dashboard
    loads (at most every 10 minutes), when `watch` starts, and when a new relay starts in that
    repo. A record counts as merged when:
    - the branch's last commit is in its target; or
    - a commit on the target since then has the same `git patch-id --stable` as the branch's whole
      change (a squash merge); or
    - `gh` says the `--pr` relay's pull request was merged.

    No merge after 14 days, or the branch deleted without one, counts as not merged.
  - **Reward**, from −1 to 1:
    - verified and merged: 1;
    - verified and not yet decided: 0.3, or 0.1 once rejected or past 14 days;
    - a done claim the checks disproved: −1;
    - minus 0.25 per API-price dollar and 0.03 per turn.

    "The checker said yes" alone earns nothing, or cli-baton would learn to please its checker.
    Hidden checks and the tests that failed before the change already decide "verified" (D-142).
  - **Routing**: per kind of task, each (agent, model tier) has a Beta posterior over its relays'
    rewards. Its prior is today's place in the default order, so with no evidence the order is
    exactly today's. With evidence, the posterior mean less a cost penalty decides. On a small task
    (25 words or fewer, or docs and tests), at most one relay in five samples the posteriors
    instead (Thompson sampling), and never puts the best tier first unless CLI_BATON_PREFER=best.
    An explicit `--on` list always wins, and so does the user's own order (`cli-baton models`,
    D-182): with one set, learning doesn't reorder agents. The first turn's agent is chosen this way; after that the
    existing track record and switching rules apply as before.
  - **Brief variants** (lean, standard, standard with a reading of the goal) are chosen by the same
    method per kind of task, rewarded by a verified done on the first turn less the tokens used.
  - **Checker trust**: a false alarm is a checker saying a requirement isn't shown when the next
    turn changes none of the files a different checker then quotes to show it met. That lowers the
    checker's trust, and so does writing a sentence where a command belongs (the real Sonnet case in
    D-172). A verdict that holds raises it. With 3 or more of these known and trust under one half,
    the checker moves after the others.
  - `cli-baton learn --show` and `--reset`, and a dashboard section "What cli-baton learned": per
    kind of task the best start so far, the brief variants' first-turn results, merged and verified
    counts, and checker trust. Under 10 relays of a kind it says "too few to be sure".

  Measured: only in simulation so far (part C). With a fixed seed, routing settled on the cheapest
  agent that succeeds (96 of the last 100 relays) and never explored onto the best tier. The brief
  with criteria won where criteria helped (chosen in at least 70 of the last 100). A checker raising
  false alarms dropped under one half and moved last. Real data comes from real relays.
- **D-179 How the brief and the learning are shown to work.** Two kinds of evidence, kept apart, as
  with live and scripted runs (D-142).
  - A simulation (`test/learn-simulation.test.js`) with fake agents whose success depends on their
    model tier and on whether their prompt carried criteria, with fake costs and fixed seeds. It
    shows three properties of the method, not real results:
    - routing settles on the cheapest agent that succeeds;
    - the brief with criteria wins where criteria help;
    - a checker that raises false alarms loses trust.
  - `scripts/brief-ab.mjs`, for the maintainer, with real agents. It runs the bench's tasks as
    one-line goals ("Make Denque iterable."), with the brief off and on, in an order that
    alternates which arm goes first. A run is correct only when the relay said done and both the
    acceptance check and the hidden check pass. It reports turns, tokens, API-price cost, verdicts
    and the cost per correct finish, with Wilson and bootstrap 95% intervals and a paired McNemar
    test. Learning is off in both arms, so earlier runs can't favour either. Its arithmetic is unit
    tested with stand-in agents; no real result is claimed until it has been run.
- **D-180 Pick up from inside the agent.** Most people work in Claude Code's or Codex's own window,
  not a terminal, so a pickup that needs a terminal command is one they never run.
  `cli-baton install-skill` (also offered by `setup`, `--no-skill` to skip) installs:
  - in Claude Code, a skill (`<config>/skills/cli-baton/SKILL.md`) and a `/baton` command
    (`<config>/commands/baton.md`), where `<config>` is CLAUDE_CONFIG_DIR or `~/.claude`;
  - in Codex, a skill (`<CODEX_HOME>/skills/cli-baton/SKILL.md`) where that Codex loads skills.
    That is detected, not assumed: a Codex that loads skills keeps its own under `skills/.system`
    (from Codex's source, `codex-rs/skills`). Otherwise it gets a custom prompt
    (`<CODEX_HOME>/prompts/baton.md`, run as `/prompts:baton`).

  The skill maps plain words to the existing commands:
  - "continue my last session" runs `continue --show`, and the agent carries on from the handoff;
  - "show my sessions" runs `sessions list` and `hist latest`;
  - "finish this unattended" runs `relay --pickup --supervise` in the background;
  - "how much usage is left" runs `quota`.

  Idle cost is zero: the agent reads the skill's one-line description and its body only when
  used, and no MCP server or tool schema is added. A file of the same name the user already has is
  never replaced; it is refused and named. What was written is recorded with its hash, so
  `--uninstall` removes exactly that, and keeps a file the user has edited since. Not tried with the
  real CLIs from the cloud: the maintainer's steps are in internal/PROGRESS.md.

  Reviewed with `--show-brief` on cli-baton's own repository before merging, and fixed:
  - It said "Tests live in docs/spec/, named *.md". A spec document in a `spec/` folder counted
    as a test. Only code files are tests now, and a test named for a word of the goal ("the
    dashboard" → `dashboard.test.js`) is the nearest.
  - The reading of the goal said "written in CommonJS style" for an ES-module project, and "the
    10 tests in dashboard.test.js" (there are more): the model hadn't seen the code and guessed.
    It is now told so, and to describe only what the change must do.
  - The checklist was dropped first when the brief was over its cap. It had the lowest priority,
    the opposite of what was meant. Now the other agent's file and then the reading are trimmed
    before the conventions, and the checklist and where a pickup stands stay.

    It also carries the other agent's instruction file (Codex never reads CLAUDE.md and Claude
    never AGENTS.md): an excerpt up to 900 characters, or a pointer when it's longer. Then a short
    checklist: always tests that fail without the change, never weakened tests, a scoped change and
    saying what was chosen; plus HTTP, processes, dates and parsing, paths, CLI flags, concurrency
    or secrets when the task's words or files call for them. For a pickup or a switch it says what's
    done and what's still to do. It is capped at about 600 tokens, least valuable lines dropped
    first, and repeats nothing the handoff says.
  - **Sharpen** (one call): only for a vague goal (under about 40 words, no numbers, code, "must"
    or list), on a ready agent's balanced model, never the best (tiers, D-171). It returns 3–8
    acceptance criteria and edge cases against a strict schema. The prompt is the goal, the
    project's language and the files the goal names: 100 tokens by cli-baton's estimate for "Add
    dark mode.", and answers are capped at 600. The criteria go into the agent's prompt labelled
    as cli-baton's reading, "guidance, not extra requirements". They are never added to the
    requirements ledger, so the checker still checks only what the user asked, and cli-baton
    can't invent a requirement and then burn turns enforcing it. It is cached per goal, so a
    resume pays nothing again, and its tokens are counted as the brief's part of the spending
    ("… on the brief") and in the API-price cost.
  - `relay --show-brief` prints the first agent's brief without running anything. The relay says
    in one line what was added, and the dashboard shows each relay's brief variant. `--brief free`
    never calls, `--brief off` or `--no-brief` turns it off (also the `brief` setting and
    CLI_BATON_BRIEF). `continue` makes no call of its own: it adds the free brief, and the
    reading of the goal only when a relay already made one.

  Whether the brief pays for itself is not measured yet: that needs real agents, so
  `scripts/brief-ab.mjs` (part C) is for the maintainer to run. Measured so far, with scripted
  agents: the sharpen prompt's size, the cap, and that the criteria never reach the ledger.
- **D-181 OpenCode and Pi, experimental.** Both run whichever provider the user set up in them,
  often a cheap or local model, which is what a second, cheaper agent in a relay needs. Neither CLI
  can be installed or run in the cloud where this was built, so both adapters come from each tool's
  own documentation and source, read at the time (OpenCode 2.6.6, Pi's main branch):
  - OpenCode: `opencode run --format json` reads the prompt from piped stdin when no message
    argument is given (its `run.ts`), and prints one JSON event per line: `text` (only the new
    text of a part), `tool_use`, `step_start`, `step_finish` (with `tokens` and `cost`) and `error`
    (its `noninteractive.ts`). The answer is the text of the last assistant message that wrote
    any; earlier ones were steps before tool calls. Plain prompts pass `--archived` so they stay
    out of the user's session list; full access passes `--auto`, which approves what OpenCode
    would ask about except what its config denies. `opencode session export <id>` prints
    `{ info, messages }` with typed messages (user, assistant with text, reasoning and tool parts,
    compaction with its summary, shell); that is what `sessions import --from opencode` reads. An
    OpenCode 1.x export has another shape and is refused with a plain reason, since its shape
    could not be checked against source.
  - Pi: `pi --mode json` takes the prompt from piped stdin alone (its `initial-message.ts`),
    prints a session header and then events. JSON mode exits 0 even when the model call failed:
    the failure is an assistant message with `stopReason: "error"` (its `print-mode.ts`), so the
    adapter reads that, and a later successful retry clears it. Pi asks no permission before a
    tool runs, so plain prompts pass `--no-tools` (and `--no-session`), and agent mode without
    edits gets only the reading tools. Sessions are a tree (`id`, `parentId`): an import follows
    the newest entry back to the root, so a branch the user edited away is left out, and Pi's
    compaction summary becomes the summary turn the handoff already knows. `continue --from pi`
    finds the folder's newest session in `~/.pi/agent/sessions/--<path>--/`, or in a flat
    `PI_CODING_AGENT_SESSION_DIR` filtered by the `cwd` in each header (as Pi itself does).

  What is unconfirmed: everything that only a real run shows. The fake CLI's error texts for
  these two are made up, so whether a real quota or sign-in error is classed right is unknown.
  So the targets are tagged `experimental`: `doctor` says so, they join no default alias, and
  `continue` never picks them unless named (`--on pi`, `@opencode`). Removing the tag, per tool,
  waits for the maintainer's run (internal/PROGRESS.md, step 8). Measured: the adapter conformance kit
  passes for both against the fake CLI (10 checks each), and the 12 tests in
  `test/more-agents.test.js` cover the imports, the arguments and the event parsing.
- **D-182 The user chooses which models are used, and in what order.** D-171 put Claude Sonnet
  first for everyone, to save tokens on ~$20 plans. That was cli-baton choosing for the user, and
  the user said so. Now:
  - **The default follows what the user already chose in each CLI.** For Claude Code that is
    ANTHROPIC_MODEL or the `model` in its settings.json, the way Codex's `config.toml` already
    decides Codex's model (D-167). With nothing set, the best model goes first, as before D-171.
    On the maintainer's PC, Claude Code is set to `claude-sonnet-5`, so Sonnet stays first there,
    by the user's own setting.
  - **`cli-baton models --order codex,claude-opus,claude-sonnet`** sets the order for relays,
    `continue` and pickups, machine-wide. `--skip` leaves models out, for work and for checks.
    `--reset` goes back to the default. `cli-baton models` shows the order and why.
  - **The user's order comes before everything cli-baton chooses:** the default, the CLI's
    setting, and what the track record learned (that reorders only when the user set no order).
    `--on` still picks agents for one relay.
  - **Checks still go to the balanced model first,** whatever the work uses: they were 42% of a
    relay's tokens in the real baseline, and a second opinion doesn't need the biggest model.
    CLI_BATON_PREFER=best (or balanced, or fast) overrides it for work and checks alike.

  The dashboard shows the order above the Agents table, with where it comes from.
- **D-183 OpenCode Desktop's sessions, from its own database.** Found on the maintainer's PC:
  OpenCode is installed as the desktop app, which has no `opencode` command, so D-181's import
  (`opencode session export`, or an export file passed by hand) can't reach its sessions. They live
  in `<data>/opencode/opencode.db` (`$XDG_DATA_HOME`, else `~/.local/share`), a SQLite database with
  `session`, `message` and `part` tables.
  - cli-baton reads them read only, with Node's built-in SQLite (Node 22.13+, which cli-baton
    already needs; no dependency). Each session becomes an `opencode session export`, so the same
    importer reads both.
  - `continue` and `relay --pickup` find a folder's newest OpenCode Desktop session on their own,
    beside Claude Code's and Codex's logs, and `--from opencode` picks it.
  - Node's "SQLite is experimental" notice is kept off the user's terminal.

  Checked on real data: a desktop session in `C:\ai-gateway` (32 messages) read in 19 ms as 14
  turns and 22 commands, with no unknown records. `continue --from opencode --show` gave a handoff
  with the user's goal, latest request and what was in progress. OpenCode turns still need the
  `opencode` command (D-181); the desktop app alone gives sessions to continue, not an agent to run.

- **D-184 Editing agents run in auto mode by default.** D-149 made full access the default so a
  relay never stalls on a prompt no one can answer. Claude Code and Codex now each have a mode that
  answers those prompts themselves: Claude Code's auto mode (`--permission-mode auto`) and Codex's
  automatic review (`--approve-for-me`: the `workspace-write` sandbox, with any command that needs
  more sent to a reviewer model). The maintainer asked for auto as the default. So:
  - `permissions` is `auto` (default), `full` or `safe`: in the config, CLI_BATON_PERMISSIONS,
    `--permissions`, or the `permissions` request option. `--full-access` and
    `--safe-permissions` are shorthands; `fullAccess: true/false` still works (full/safe).
  - Codex gets it as config (`approval_policy="on-request"`, `approvals_reviewer="auto_review"`,
    `sandbox_mode="workspace-write"`), because `codex exec resume` has no `--approve-for-me`.
    Codex 0.162 accepts those keys and rejects an unknown reviewer (checked offline).
  - Gemini, agy and OpenCode have no auto mode, so auto is safe for them; the Codex app-server
    path is the same.
  - **Honest limits, measured on Windows.** Auto is a check on what the task asks for, not a guard
    against a task that asks for something destructive.
    - Claude Code in auto mode ran the tests and a network command unattended, and deleted a folder
      outside the project when the prompt asked for that. Through a real relay (Sonnet, one turn),
      its own log says `auto`; it edited and ran `npm test` with no prompt and no refusal.
    - Codex (gpt-6.1-terra, 3 runs): `npm test` ran in the sandbox. The sandbox blocks the network
      (npm reported ENOTCACHED); once Codex asked to retry with network access and it was allowed.
      A delete outside the workspace (and outside %TEMP%, which the sandbox lets agents write) ran
      every time the prompt asked for it. `codex sandbox` on its own refuses that same delete, so
      it went through Codex's reviewer, which approved it. `codex exec --json` shows no reviewer
      events, so cli-baton can't report the reviewer's reasons.
    - The relay's start line says which mode it uses.

- **D-185 Create PR for done work.** `relay --pr` opens a draft pull request at the end of a
  relay, but most relays run without it, and their done work then waits in "Needs you" with only
  a review and a merge command. A Create PR button there, and `cli-baton relay --open-pr --id
  <id>`, open the same pull request later: one squashed commit on `baton/pr-<id>`, the same body
  (goal, what was asked, tests before and after, turns, the review notes), opened with `gh`. The
  relay's own branch is never pushed.
  - Only a relay that is done, has turns, and isn't merged. Once per relay: one that already has
    a pull request gives back its address, and the dashboard shows the link instead of the button.
  - A problem (no GitHub remote, `gh` missing or not signed in, a refused push) is said in plain
    words and kept on the relay, with the command to run again once it is fixed.
  - POST /pr on the dashboard uses D-186's checks: the token or a paired device, and this
    dashboard's own Origin. It accepts only a relay the dashboard's own report lists as done and
    not merged, in a folder it knows. It starts `relay --open-pr` detached in that folder, with
    its output in `.clibaton/relay.log`, like Resume. One at a time per relay: a second press
    while it runs gets 409, and the check and the lock have no await between them.

  Tested over loopback, with an injected opener in place of `gh`. Not tried against GitHub from
  the button.

- **D-186 The dashboard on a phone, opt-in, paired, CSRF-checked.** People on two $20 plans start
  a relay and walk away; what needs them (a stopped session, an interrupted relay, done work not
  merged) should reach their phone with a button, without opening their machine to the internet.
  Two ways in, both opt-in; without them the dashboard is as before, loopback only:
  - `dashboard --tailscale` runs `tailscale serve --https=<port> http://127.0.0.1:<port>` in
    Tailscale's foreground mode, never `--bg` and never `funnel`. Read from Tailscale's source:
    a foreground mapping lives only as long as that CLI session, so even a killed cli-baton
    leaves no port open, and a new foreground mapping can't override an existing one. cli-baton
    also skips ports that `tailscale serve status --json` shows in use (443, then 8443, 10000).
    Tailscale's proxy keeps the browser's Host and adds `X-Forwarded-Proto: https`, which is how
    the device cookie gets `Secure` (trusted only from a loopback peer).
  - `dashboard --lan` adds a listener on each private address (RFC 1918, IPv6 fc00::/7), never
    0.0.0.0 or a public one. It is plain http, and the warning printed says so.

  Pairing: a 6-digit code from `crypto.randomInt`, one device, 10 minutes, made only by the
  token holder (the computer), shown in the terminal and on its page. A wrong code counts toward
  a global limit (5 in 10 minutes locks pairing for 10, and drops the current code); it is global
  because behind `tailscale serve` every request comes from 127.0.0.1. A right code gives an
  HttpOnly, SameSite=Strict cookie (`Secure` over https) for 30 days, holding a random id and a
  32-byte secret; only its SHA-256 is stored, owner-only, in the shared state folder. Revoke
  deletes it at once. The token keeps working everywhere, as before.

  Every POST needs the token or a paired device, plus an Origin check. A device's cookie is sent
  by the browser on its own, so its POSTs must carry one of this dashboard's origins (loopback,
  each LAN address, the tailnet https name). A token request may leave Origin out (scripts), but
  one that sends a foreign Origin is refused: the only change without the new flags. With remote
  access on, a Host header that isn't one of those names is refused (DNS rebinding).

  On a phone the page keeps its order ("Needs you" first, then running, queued, the agents with
  their usage bars) with 44-pixel buttons, and drops the copy-command buttons a phone can't use.
  No client framework: the same single page.

  Tested with a stand-in `tailscale` (from the commands in its source) and over loopback; the
  LAN listener is tested only where the CI machine has a private address. Not tried with a real
  tailnet or a real phone: the maintainer's steps are in internal/PROGRESS.md.

- **D-187 Relay events: one small log, read by everything else.** Other tools (a status bar, a
  bot, an agent with the MCP server) want to react to relays without reading cli-baton's state.
  So a relay appends events to `events.jsonl` in the shared state folder: relay-started,
  turn-finished, agent-switched, needs-you (limit, interrupted, stuck, done-not-merged, and the
  relay's other end states) and done (verified or not, with the cost at API prices). Each kind
  has a fixed list of fields, so a summary, a diff or code can't slip in; a goal is cut to 200
  characters and a PR link must be https. The file keeps the last 1,000 events: it is read back
  and trimmed only once it is big enough to hold more, so an append stays cheap.

  An event id is the time in milliseconds, zero-padded, then 6 random hex digits. It is the
  cursor: `eventsSince` finds it, and a cursor for an event already trimmed away still works
  because ids sort by time. Readers: `cli-baton events [--follow] [--json] [--since]` and the
  read-only MCP tool `baton_events` (`since`, `limit` → `events`, `cursor`, `more`). The MCP
  server has no resources today, so there is no resource subscription; an agent polls with the
  cursor, which is cheap.

  Webhooks are opt-in: `cli-baton events --webhook <url>`, https only (plain http only to
  localhost), no credentials in the URL, saved owner-only in the shared state folder with a
  32-byte secret shown once. A delivery is a JSON POST signed with HMAC-SHA256 over
  `<timestamp>.<body>`, with the event's kind and id in headers. It runs in the background: the
  relay hands it over and goes on. A timeout (10 s), a lost connection, 5xx, 408 or 429 is tried
  again after 1 s and 4 s; another 4xx isn't. After 3 tries the delivery is dropped with one note
  giving only the URL's origin. "Dropped" means that event for that webhook; the webhook stays
  saved, since one bad minute on the receiver shouldn't silently end it. Redirects aren't
  followed. At exit, the CLI waits up to 5 s for deliveries in flight.

  Phone notifications (D-160) now go out from the same points as the events, with the same
  statuses, text and link as before: done, stuck, waiting for a reset and needs-review.

  Tested with a fake fetch and a receiver on 127.0.0.1 that checks the signature; never with a
  real remote webhook.

- **D-188 Auto mode falls back to safe on a CLI too old for it.** D-184 made auto the default:
  Claude Code's `--permission-mode auto`, and for Codex the config `--approve-for-me` sets
  (`approval_policy="on-request"`, `approvals_reviewer="auto_review"`). An older Claude Code
  rejects `auto` as a mode, and an older Codex doesn't know the reviewer setting, so the turn
  would fail on a machine nobody updated.
  - The existing probe (`--version` and `--help`, cached per executable) decides. Claude: the
    text of the `--permission-mode` option itself must list `auto` (the word elsewhere in the
    help doesn't count). Codex: `exec --help` must list `--approve-for-me`.
  - Supported: auto, as before. Not supported: that CLI's editing turns run safe (Claude
    `acceptEdits`, Codex `workspace-write` alone), which both old versions have. Help that
    couldn't be read at all counts as unknown and keeps auto: the CLI then says what is wrong.
  - Said once, where people look: a line in the relay's start ("Codex 0.40.0 is too old for auto
    mode, so it runs with safe permissions … Update it to get auto mode"), a `permissions:` line
    per CLI in `cli-baton doctor`, and the same under each agent on the dashboard (auto, full,
    safe, or "auto → safe: CLI too old"). Gemini, agy and OpenCode show safe: they have no auto
    mode of their own (D-184).

  Tested with the fake CLIs' modern and legacy help text, and a stand-in for the probe in the
  relay test. Not checked against a real old Claude Code or Codex.

- **D-189 Relay events on the dashboard.** The dashboard showed each relay's state but not what
  just happened. D-187's event log has it.
  - A "Recent" section, after "Queued": the last 20 events, newest first, one line each with how
    long ago (started, turn N on an agent with its tests, switched agent, needs you and why, done
    and whether it was verified).
  - Under each relay that is still running: its last 3 events.
  - Events of a dismissed relay are left out of both, like the relay itself (D-174).
  - The event log is read once per refresh of the page, with one plain read: no file is held
    open and nothing watches it. A button press (Resume, Dismiss, Create PR, Finish) doesn't read
    it at all.
  - An event matches its relay by the project folder's name and the relay's id (or branch, for a
    relay saved before ids).

  Tested with a temp state folder and the page's own script in Node. Not checked in a browser.

- **D-190 The dashboard fits a phone.** D-186 made the dashboard reachable from a phone and gave
  its buttons 44-pixel targets, but the tables (agents, queued tasks, spending, what was learned,
  devices) stayed wide, so a phone scrolled sideways to read a reset time.
  - At 640 pixels wide or less, "Needs you" stays first, its buttons fill the width, and every
    table becomes stacked rows: each row a small card, each value on its own line under its
    column's name. The names come from each table's header, set by the page's script after
    each refresh; a row that spans columns (an agent with several usage windows) is left
    unlabelled rather than labelled wrong.
  - Long folder and branch names wrap anywhere. No rule in the page asks for more than 320
    pixels of width.
  - Still one page, no framework, no new request.

  Tested statically: the page's CSS is read in Node, and the labelling function runs on a
  stand-in table. Not checked in a real phone browser.

- **D-191 One command for what happened overnight.** Someone who left relays running wants one
  answer in the morning, not a walk through the dashboard. `cli-baton report [--since 12h]`:
  - relays started, done, verified, merged, stuck, and needing you, with why for each one that
    needs you (done but not merged, stuck or not verified, interrupted, waiting for a reset);
  - turns, tokens and the cost at API prices per agent, counting only turns inside the window,
    and how many turns had no API price;
  - the pull requests opened. `--json` gives the same as data.

  Where it reads: each project folder cli-baton knows (the dashboard's list), the relay event log
  (D-187) for relays in folders it doesn't know and for "waiting for a reset", and git for whether
  a done branch is in its target. The track record (D-178) holds counts with no times, so it can't
  be cut to a window; the report leaves it out. A dismissed relay is counted but doesn't need you.

  `report` was the redacted bug-report bundle. That moves to `cli-baton bug-report`, and
  `report --save` or `report --session` still make the bundle, so the old docs and habits work.
  The issue template, TROUBLESHOOTING and BETA say `bug-report`.

  Tested with fixture relays and events in temp folders, and the CLI on them.

- **D-192 Windows state moves to `%USERPROFILE%\.cli-baton\state`.** It was in
  `%LOCALAPPDATA%\cli-baton`. Windows gives apps from the Microsoft Store, Claude desktop among
  them, a private copy of `%LOCALAPPDATA%`: a write there from the app's terminal lands in the copy
  and a normal terminal never sees it. D-167 documented that and left it. A night of relays run from
  inside Claude desktop showed what it costs:
  - two dashboards, two relay lists, two sets of usage walls and two watchers on one machine, each
    blind to the other;
  - relay worktrees made in the private copy broke npm's workspace links: they point at the path
    the app sees, which doesn't exist on disk, so a relay's own tests failed for no reason in its
    code, and one turn spent about 200K tokens chasing it.

  The user's own folder isn't redirected, so both kinds of terminal now share one state. The first
  run of the new version copies the old state across, once per copy of the old folder: the marker
  (`moved.json`) goes in the old folder, so the app's private copy and the real folder each come
  across once and meet in the new one. A file already in the new folder wins, except the relay
  registry and the event log, which are merged (relays by key, events by id, oldest first, the last
  1,000 kept). The install scripts' `app` folder, scratch `work` folders and relay worktrees stay
  where they are: git records a worktree's absolute path and the relay that owns it keeps working
  from there. New worktrees go in the new folder. Nothing in the old folder is changed or deleted
  but the marker. `uninstall` names it as kept. `CLI_BATON_STATE_DIR` sets the folder on any
  platform. macOS and Linux are unchanged. The install folder (`%LOCALAPPDATA%\cli-baton\app`)
  is unchanged too: the install script runs in a normal terminal, and moving it would break
  upgrades of existing installs.

  The test runner (#178) now also moves `USERPROFILE` to a temp folder on Windows and drops a
  `CLI_BATON_STATE_DIR` of the developer's, so `npm test` still never writes to real state.
  Tested in `test/state-home.test.js`: the folder per platform, the one-time copy, two copies
  merging, and the first call doing the move.

- **D-193 Tests that failed before the relay started.** A relay runs the tests once before any
  change. Until now, what failed there was simply the work: every later prompt said "does not pass
  yet" and listed failures. On a machine whose npm workspace links were broken (D-192), a relay's
  baseline failed for a reason no code change could fix, and one turn spent about 200K tokens on it.
  - **The agents are told, every turn.** Every prompt names the tests that failed before any change
    and says what to do when one fails for a reason outside the code (a tool that isn't installed,
    a broken install, no network): don't chase it, and say which and why in the final message.
  - **Done still needs them.** Excusing them by default was the first plan, and it was wrong: the
    test that fails before any change is usually the acceptance test the user wrote for the task.
    Excusing it would call work done without doing it. So done is unchanged by default.
  - **`--ignore-failing-before` says they aren't the task.** Done then waits only for tests that
    passed before, plus any failing-before test the goal names (a name of 6 characters or more found
    in the goal). Prompts tell the agent to leave the rest alone. It works with `--resume`, so a
    stuck relay can go on without them. A new failure, or one without a name, always counts.
  - **A relay stuck on them alone says so.** When a relay stops (stuck, or a turn or time limit) and
    every test still failing failed before it started, the summary says that and gives the
    `--resume --ignore-failing-before` command.
  - **The done line and `report` count what was left out.** "1 test was already failing before
    the relay started (left out with --ignore-failing-before)". `cli-baton report` lists each
    finished relay that left such tests failing. Past 20 failures, a turn's record keeps their names
    too, so they can still be told apart.

  Tested in `test/failing-before.test.js`: the default prompts and limit summary, resume with the
  flag, the flag from the start, a test the goal names, the rules, and the report line.

- **D-194 A broken setup is caught before any agent starts.** A relay's worktree is set up with
  the project's install command (`npm ci`). On a machine where cli-baton's folder was one Windows
  redirects for a Store app (D-192), npm's workspace links pointed at a path the disk didn't have.
  Every test that loaded a sibling package failed, at the baseline and after every turn, and an agent
  spent a turn on it. No change to the code could fix it.

  Now, after setup, cli-baton looks for links in `node_modules` whose target doesn't exist: at the
  top, in its `@scope` folders, and in a workspace's own `node_modules` up to two levels down. It
  never follows a link, and it reads only the link itself, so it costs milliseconds. If any are
  broken, setup runs once more (a half-finished install can leave one). If they are still broken,
  the relay stops before any agent turn: status "couldn't run", a needs-you event, and a reason
  naming up to three links and where they point, with a hint on the usual causes. Not every dangling
  link breaks the tests, but one in `node_modules` almost always means a package can't be loaded,
  and stopping early costs the user one command instead of an agent's turns.

  Tested in `test/broken-links.test.js`: what counts as broken, setup that stays broken (two setup
  runs, no agent), and setup that a second run fixes.

- **D-195 `doctor` says where state lives.** After D-192 there can be two folders on Windows, and
  the old one can still be in use by a watcher an older cli-baton started at login. `doctor` had one
  line naming the state folder. Its "State" section now says:
  - the folder, and "(set by CLI_BATON_STATE_DIR)" when that chose it;
  - on Windows, when the old `%LOCALAPPDATA%\cli-baton` exists: when its state was copied (from the
    marker D-192 leaves there), or that the next command copies it;
  - a watcher whose PID is in the old folder's `watch.pid` and still running: stop it and run
    `cli-baton watch` again, so it uses the new folder.

  It reads two small files and checks one PID; nothing is changed. Tested in
  `test/doctor-state.test.js` with temp folders, a stand-in for the PID check, and the real CLI.

- **D-196 The Windows install folder moves to `%USERPROFILE%\.cli-baton\app`.** D-192 moved the
  state out of `%LOCALAPPDATA%` and left the install script's folder there, so upgrades of existing
  installs wouldn't break. That was the wrong trade. Someone who runs the one-line install from
  Claude desktop's terminal, or any Microsoft Store app's, gets the clone in that app's private copy
  of `%LOCALAPPDATA%`, and the `cli-baton` command npm links points at a folder no other terminal
  can see. cli-baton is not published and has no beta testers yet, so no script install exists to
  break; now is the cheap time.
  - `install.ps1` and `defaultAppDir` use `%USERPROFILE%\.cli-baton\app`, the same as
    `~/.cli-baton/app` on macOS and Linux, and beside the state folder. `CLI_BATON_HOME` still wins.
  - Running the script over an install in the old folder makes a fresh one in the new folder and
    links the command to it. It names the old folder and says it can be deleted, and deletes nothing.
  - `cli-baton upgrade` and `uninstall` go by the running install's own marker, so an install in the
    old folder keeps upgrading and uninstalling where it is.

  Tested: `defaultAppDir` per platform in `install.test.js`; the script parses in PowerShell; CI's
  install check runs the script on Windows with `CLI_BATON_HOME` set.

- **D-197 An agent's word that a test fails for a reason outside the code is kept.** D-193 tells
  agents, in every prompt, to say in their final message when a test that failed before the relay
  started fails for a reason outside the code. Nothing read that answer, so it stayed in the session
  log. Now, after each turn, when the relay has tests that failed before:
  - a sentence of the turn's final message that names one of those tests, says it fails, and gives a
    reason outside the code (a missing tool, not installed, a broken install, no network, a
    permission) is recorded in the relay's state as `outsideCode`: the test, the reason, the turn and
    the agent. One entry per test; a later turn's replaces an earlier one.
  - the reason is plain text of 200 characters at most. Code blocks are dropped before reading, and
    a test name shorter than 6 characters counts only in backticks.
  - a stuck or limit relay's summary says it ("codex says `the tool is installed` fails because jq
    isn't installed here."), up to three of them.
  - the needs-you event carries the field `outsideCode` (test, reason, agent), and the dashboard's
    "Needs you" card for that relay shows each one.

  A sentence that names the test without saying it fails (`parses input` was missing a semicolon)
  records nothing. Tested in `test/outside-code.test.js` with a stand-in agent on a real git repo, a
  temp event log, the dashboard's data, and the page's own escaping. Not tried on a real agent yet.

- **D-198 The dashboard and `report` say why a relay couldn't run, and how many tests failed before
  it started.** D-194 stops a relay before any agent when setup leaves broken links, and writes why in
  its summary, but the dashboard said only "couldn't run". D-193 records the tests that failed before a
  relay started, and none of that showed on the dashboard either. Now:
  - a relay card with status "unavailable" shows its summary's first line (300 characters, escaped);
  - a relay with tests that failed before it started shows "N tests failed before it started", or
    with `--ignore-failing-before`, "N tests left out (failed before it started)";
  - `cli-baton report` lists a relay that couldn't run under "Needs you" with that first line
    (200 characters), in place of "unavailable: say what you want with --correct".

  Only the first line: the rest of a summary can be long, and the full text is one click away in the
  card's summary. Tested in `test/why-couldnt-run.test.js` with fixture relays in a temp state folder,
  the dashboard's data, the page's own `why()` and `esc()` run in Node, and the report's text.

- **D-199 D-197's detector, tried on a real agent.** The check D-197's item asked for: a scratch repo with
  a code bug and a test that needs `jq`, which isn't installed; one relay turn on Claude Haiku (61K
  tokens, about $0.01 at API prices). The agent fixed the bug and wrote, as D-193 asks, "`config parses
  with jq`: still fails, for a reason outside the code. `jq` is not installed on this machine, so
  `execFileSync(...)` throws." D-197 recorded nothing. It wanted the test, "fails" and the reason in one
  sentence, and it didn't know the prompt's own words "outside the code".
  - The reason may now be in the sentence that names the test or in the next two sentences of the same
    line or bullet, unless one of those names another of the tests.
  - "Outside the code" with no reason counts too, as "a reason outside the code (the agent named none)".
  - "as" no longer starts the reason ("such as" cut reasons short); "because" and "since" do.

  Tested with the real agent's text verbatim, and on the relay's full output.

- **D-200 The first run with no agent, or one, says what to do next.** A tester's first commands
  decide whether they stay. With no agent CLI installed, `doctor` ended on "✗ no backends found" and
  exited 1, `cli-baton` with no arguments exited 2, and `setup` gave one long line. With one agent,
  `setup` said only that switching needs a second. Now `cli-baton` with no arguments, `setup` and
  `doctor` end the same way:
  - no agent: three lines, "No coding agent found. Install one and sign in to it, then run
    `cli-baton doctor` again:", then the install command for Claude Code, Codex and the Gemini CLI,
    and how to point cli-baton at Antigravity's `agy`. Exit 0: nothing is broken yet.
  - one agent: relay still works with it (at a usage limit it waits for the reset and carries on with
    the same agent), and a second agent lets it switch at a limit instead, with the command for each
    of the others.
  - two or more: nothing extra. `help` and an unknown command are as before.

  It reuses the detection `doctor` already does. `setup` had a bug on the way: it looked for an agent
  named "gemini", but the Gemini CLI's adapter is "gemini-cli", so a machine with only the Gemini CLI
  was "not ready". It counts now. Tested in `test/first-run.test.js` with the real CLI on a PATH
  holding only node and git, then one fake Claude Code, and a temp HOME. `scripts/beta-check.mjs`
  expects doctor's exit 0 now.

- **D-201 Pull requests stop conflicting in the docs, and CI on a pull request is shorter.** Two
  sessions (local and cloud) now work in parallel. Every merge made the other open pull requests
  conflict in CHANGELOG.md and DECISIONS.md, because each appends to both, and each conflict cost a
  20-minute CI run: 4 extra runs for 5 pull requests on 2026-12-22. GitHub also cancelled macOS jobs
  for runner capacity on most pull requests, each a re-run.
  - **Per-PR files.** A pull request writes `changes/<D-number or name>.md`: its CHANGELOG line(s),
    then `## Decision` and its decision entry. `scripts/fold-changes.mjs` puts the lines at the top of
    CHANGELOG.md's newest section and the decisions at the end of DECISIONS.md in D-number order, then
    deletes the files. It runs once a day, or before a release, in one pull request. Two new files
    never conflict.
  - **Four CI jobs on a pull request.** Both Linux jobs, and node 24 on macOS and Windows. Node 22 on
    macOS and Windows still runs on main after every merge, so a problem specific to them shows within
    the hour, on main, where it's fixed in its own pull request.
  - Kept: every test runs on every operating system on each pull request; nothing is skipped on main.

- **D-202 `cli-baton beta-check`: is this machine ready, and what will a tester see?** CI checks the
  install in temp folders, but no single command told a tester "your machine is ready". It runs six
  steps and prints one line each, ✓ or ✗ with the fix, and exits 1 if any fails:
  - git is installed;
  - `doctor`, on the machine as it is: exit 0 and at least one coding agent found;
  - then, sealed in a temp home and a temp git project with the fake Claude Code as the only agent
    it uses: `continue --show` on a session that stopped, a one-turn relay (`--on claude --brief off
    --no-verify-requirements`), the dashboard served and its page fetched once, and `report`.

  No model call, and nothing on the machine changes: the temp folder is removed at the end
  (`--keep` keeps it). It is the command form of `scripts/beta-check.mjs`, which stays the CI check of
  every command in docs/BETA.md. Tested in `test/beta-check.test.js` with the fake agent (every step
  passes) and with no git on PATH (the git step and the steps that need a project fail with their
  fix, and the command exits 1). Not run on Windows with real CLIs yet.

- **D-203 `relay --plan`: what a relay would do, before it does anything.** A tester hands their repo
  to agents running unattended in auto mode, and the only way to learn the test command, the setup
  step, the agent order and where the worktree goes was to start a relay. `cli-baton relay "<goal>"
  --plan` (also with `--pickup`) prints, with no model call, no branch, no worktree and no change to
  the repo:
  - the goal (or the picked-up session's), the test command and where it came from;
  - the setup command (from `--setup`, or the lock file);
  - the permission mode, and per agent CLI (with D-188's fallback to safe on an old CLI);
  - the agents in the order the first turn would try them, and why (`--on`, your own order, the
    track record, what earlier relays taught);
  - the branch, what it comes from, and the worktree path (or "in place");
  - the turn, hour, cost and token limits and the early-switch percent, and what `--pr` would do;
  - anything that would stop it starting (no test command, uncommitted changes in place, no agent).

  `--json` gives the same as data. Each field comes from the function the relay itself uses
  (`inferVerify`, `detectSetup`, `worktreeRoot`, `continuationTargets`, the track record's `rank` and
  the learner's `route`), so the plan can't drift from what it does. The branch and worktree show
  `<id>` unless `--id` is given. With `--pickup` the session is read the way `--show-brief` reads it.
  Tested in `test/relay-plan.test.js`: on a temp repo with stand-in agents, the plan matches what a
  relay then records for the same options, the plan invokes no agent and changes no branch, file or
  state; and the CLI's `--plan` and `--plan --json` with the fake Claude Code.

- **D-204 The errors a new user hits in the first hour each carry one line saying what to do.** Ten
  errors were triggered through the real CLI on temporary folders, with the fake Claude Code standing
  in for an agent: not a git repository, no commits yet, no test command, uncommitted changes in the
  way, no agent ready, every agent at its limit, a `--verify` that never exits, a pull request that
  can't be opened, a relay already running, and an unknown option or command. Six already said what to
  do. Four didn't: no commits yet (git's worktree error), an unknown relay option (ignored, so a typo
  like `--verfy` ran with the inferred test command instead), an unknown command (help with no message)
  and a branch that can't be created. Unknown options are found by collecting the quoted `--x`
  literals in the CLI's own source, so a new option is known the moment its parsing is written; a
  test checks every option the help names is accepted. A static test fails when `relay.js` gains an
  `INVALID_REQUEST` error without a hint. Weighed: a schema of options per command (more exact, but a
  second list to keep in step with the parser, which is how the help and the parser drifted before).

- **D-205 One folder, two spellings.** Found on CI by item 6's beta check (#199): on GitHub's Windows
  runner the temp folder is `C:\Users\RUNNER~1\…`, the 8.3 short name of `C:\Users\runneradmin\…`. A
  Claude Code session filed under one spelling wasn't found from the other, because Claude Code names its
  folder after the path as its process saw it, and Codex and Pi sessions were matched by comparing paths
  as text. A user whose Windows user folder has a long name or a space reaches folders by short names
  too (from some shortcuts, old tools, `%TEMP%`), and a link to a project does the same on any system.
  - Every lookup now tries the folder as given and the filesystem's own spelling
    (`realpathSync.native`: long names, links resolved), and two paths are the same folder when any
    spellings match.
  - Tested with a link (every system) and a real 8.3 short name (Windows, skipped where a drive has
    none); all three tests fail on the code before this change.

- **D-206 An empty dashboard says how to start.** A beta tester who opens the dashboard before running
  anything saw seven empty sections ("No relay is running.", "Nothing queued." and so on), which reads
  as broken. The data now carries `firstVisit` (no relay, nothing queued, no stopped session and no
  event), and the page swaps the empty sections and the all-zero counts for three steps. The Agents
  table stays, since it shows what doctor would. The steps link to the quickstart on GitHub, the one
  copy of it that stays current, rather than shipping it in the package. Weighed: keeping the sections
  and adding the steps above them (the empty sections still read as broken), and a first-visit flag in
  the state folder (the page would never come back for a new project; deriving it from what exists
  needs no state).

- **D-207 One folder is one project, however it's spelled.** D-205 found that a folder reached by a
  link or a Windows 8.3 short name broke `continue`. A whole relay in spaced folders (setup, baseline,
  worktree, turn, checkpoint, verify, done, dashboard, report) passed on Linux with no change: commands
  are run through the shell as written and paths are passed as arguments, never pasted into a command.
  Windows CI then found the real one: run from the short name, `report` keyed each relay by the folder's name as typed (`AREPOW~1`) while its events used the repository's (`a repo with spaces`), so one relay counted as two. A relay's row now takes its name from the relay's own repository, and a project's name is its real folder's. The other problem found was in the dashboard's list of projects: the current folder and the folder each
  relay registered were compared as written, so one project spelled two ways became two projects. They
  are now compared by their real path (links and short names resolved, case folded on Windows), keeping
  the first spelling seen so every other comparison stays as it was. The 8.3 part runs only on a
  Windows drive with short names, and skips elsewhere, as test/short-paths.test.js does.

- **D-208 D-201's shorter pull-request CI didn't take effect.** After #196, pull requests still showed
  `macos-latest / node 22` and `windows-latest / node 22`. The matrix had a `pr` value from an expression
  and excluded `pr: "true"`; the two never matched. The matrix is now
  `include: ${{ fromJSON(<4 jobs for a pull request> || <all 6 for main>) }}`, which GitHub evaluates
  before it expands the matrix. Checked by this pull request's own run, which starts 4 test jobs.

- **D-209 No test reaches a real agent.** #204's first-hour-errors test pointed only `CLAUDE_BIN` at the
  fake and kept the developer's environment, so on a Windows machine with the real CLIs installed it ran
  real Codex and Gemini turns (about 4 and 2, over two runs). CI never shows this: it has no agent CLIs.
  Fixing that one test isn't enough, since any test that spawns the CLI with the developer's environment
  can do the same, spending their quota and leaving sessions in their accounts.
  - `scripts/run-tests.mjs`, which every `npm test` goes through, now takes each PATH folder holding an
    agent CLI (claude, codex, gemini, agy, opencode, pi, with Windows extensions) off PATH, drops
    `*_BIN` overrides the developer set, and drops `*_API_KEY` variables. It prints how many folders it
    took off. Tests that need an agent point an override at the fakes, as before.
  - On the maintainer's machine it took 3 folders off PATH (agy's, npm's global folder, ~/.local/bin),
    none holding git, node, npm, gh or python; the whole suite passes there.
  - Tested: a stand-in "real" codex on PATH, a CODEX_BIN and an API key go in; the test sees none of them.

- **D-210 A bug in cli-baton gets a line for the tester and a record for us.** A beta tester who hit an
  unexpected exception saw a stack trace and nothing else, and the issue they filed lacked the command,
  the versions and the stack. Every error cli-baton expects is a GatewayError with a hint; anything else
  is our bug, so the one top-level handler sorts on that. The record is redacted when it's saved (known
  secret values from the environment, the usual token shapes, home folders), so it's safe to sit in the
  state folder, and the 5 newest are kept so a crash that repeats doesn't grow the file. Exit 70 is
  EX_SOFTWARE, an internal error, distinct from 1 (a known failure) and 2 (a usage error). The crash used
  by the test is a command that exists only when an environment variable that only tests set is 1.
  Weighed: printing the stack under the line (it's what the tester would paste, but it holds paths and
  pushes the one useful line off the screen) and sending the crash somewhere (never: nothing leaves the
  machine).

- **D-211 Feedback that holds what we need, without the tester assembling it.** Beta reports so far
  needed a round trip for versions, which agents, and what the relay did. One command now gathers
  those from what cli-baton already records. It leaves out the relay's goal and anything past the first
  line of its summary, since those can hold code, paths or private wording; the failing test names stay,
  since they're what we debug from. It reuses the crash scrubber (D-210), which is bug-report's redactor
  plus the home-folder scrub, so there's one definition of "redacted". Printing it instead of opening an
  issue keeps the tester in charge of what leaves their machine. Weighed: attaching the bug-report JSON
  (complete, but long and hard to read before sending) and a GitHub link with the body filled in (the
  URL would carry it through the browser's history).

- **D-212 A tester who leaves can remove all of it.** A test installs everything into a temporary home
  through the real CLI (setup --yes, watch --install, install-skill, the Claude Code hook), runs
  `uninstall --purge --yes` and lists every file and folder left that wasn't there before. The first
  run listed the skill and the /baton command in Claude Code, the skill in Codex, and the folders made
  for them: uninstall never removed what install-skill wrote. It now does, by the list install-skill
  keeps in the state folder, before the state is deleted; an edited file is kept, as `install-skill
  --uninstall` already did. The old Windows state is deleted only when its marker shows cli-baton
  copied it, and never when it holds the install script's app folder. The test asks no service manager
  to start or stop anything (`CLIBATON_NO_SERVICE_START`, tests only); the files launchctl and systemd
  read are what it checks. A project's `.clibaton/` stays: it holds that project's sessions and
  lessons, and uninstall can't know every project.

- **D-213 Stuck on changed tests: a way on.** Found on RelayBench (ledger-chat, Claude Haiku → Codex): the
  goal said "balance() must return integer cents", the agents changed the test that expected floats,
  and the hidden tests passed 4/4. The relay refused the work four times ("the original versions fail on
  the new code"), told every agent to "fix the code so the original tests pass", which the goal ruled
  out, and stopped as stuck without mentioning `--allow-test-changes`. That flag also only took effect
  when a relay started, so adding it on `--resume` did nothing.
  - Agents told about this problem are also told: if the goal itself changes what those tests check,
    don't undo the work, say so in the final message.
  - A stuck or limit summary with this problem ends with the `--resume --allow-test-changes` command.
  - `--allow-test-changes` on `--resume` is applied, and the stall count restarts.
  - Kept: by default the original tests still must pass (D-103). Deciding from the goal alone whether a
    test's change was asked for would let real cheats through.

- **D-214 A relay's pull request looks like the project's own.** A tester's first cli-baton PR lands on
  their real project, and a title that's just the goal text looks foreign there; a repository that
  enforces Conventional Commits with commitlint can reject it. The style comes from what the target
  branch already does, so nothing is configured: Conventional Commits when at least half the recent
  subjects use it (scopes only when most of those have one), "Area: summary" when half start with a
  short lower-case word and a colon, plain sentences otherwise. The type comes from the relay's kind of
  task when it has one, else from the files (all docs: docs; all tests: test), else from the goal's
  verbs. A scope or area is one the history already uses when a changed file's path names it, so the
  title uses the project's own vocabulary; otherwise the files' shared folder. The length is the
  history's 75th percentile, between 50 and 100. Weighed: a cheap model writing the summary part (the
  item allows it, but a free, deterministic title from the goal was good enough on every fixture, and a
  model call would add cost and a failure mode to every PR; it can come later behind a flag).

- **D-215 A normal user on a real project.** A real Claude Code session on one of the maintainer's Python projects
  ("add a stats command…") was cut off after 100 s with two files half-edited, and picked up the way a
  user would: `cli-baton`, then `cli-baton relay --pickup`, no flags. It worked (Codex finished in one
  turn, 124 → 129 tests, the command right on the real data). Five things got in the way:
  - **The checkout was left on the relay's branch without a word.** The done line said "review and
    merge branch X". It now says the checkout is on X with the finished work, which branch it was on,
    and the two commands to keep or drop it. Switching back automatically was tried and dropped: the
    user then sees the old files and none of the finished work.
  - **`continue --show` left `.clibaton/` in `git status`.** An import created the folder without the
    `.gitignore` relays write. The session store now writes it, only in a folder named `.clibaton`.
  - **A finished session read as cut off.** Its handoff said "In progress when the session stopped
    (finish this first)" about a session that had ended on a complete answer. The Claude Code and Codex
    importers now record how a session ended (`ended`: answer, work or asked: the last thing was the
    agent's reply, a tool call or its result, or the user's message), and a finished answer is handed
    over as its last words, not as work to finish. With no record, as before.
  - **A one-time order became a standing fact.** "Commit these changes to main and push to origin." was
    handed over under Facts, where it reads as permission to push again. A user's order to do something
    once (commit, push, merge, deploy, publish, release, tag, delete, send) is no longer a fact; a
    prohibition ("never push to main") still is.
  - **`make lint` "can't run here".** The user's `make` is `~/bin/make`, a `#!/bin/sh` script calling
    mingw32-make, which cmd.exe can't run. On Windows a command whose program is a "#!" script on PATH
    (with no .exe or .cmd of that name) runs through Git's sh, found on PATH or next to git.
  Not fixed: the benchmark's real runs leave entries in Claude Code's own project history; removing
  them would mean editing the user's Claude Code data.

- **D-216 Found on a second real project (Dry Run, a Codex session).** Codex finished but couldn't run
  vitest in its sandbox. `relay --pickup`'s baseline passed 440/440 on its work, yet an Opus turn (94K
  tokens) ran them again, chosen as "learned: claude:best did best (0 relays)". Now: such a session is
  checked as found before any agent turn; an untried best-tier model is never moved first by learning;
  the reason names the first choice's poor record instead; picked-up relays carry their task for display.
  On the dashboard, seen as a user would: a done pickup never reached "Needs you" (only worktree relays
  had a merge check), and a paragraph-long goal filled a whole card. An in-place relay is now checked
  against the branch it started from, and a goal over 200 characters is cut, the whole of it on hover.
  A third real run (a web app, `relay "<goal>"` in a worktree while a worker kept committing to the target
  branch) ended done and merging cleanly, with a feature that worked on the real data.
  A fourth real run killed a relay's process mid-turn on Dry Run. `cli-baton status`, the command a
  returning user types, said nothing about it, and the text dashboard listed "interrupted" without saying
  how to go on. Both now name the cut-off relays and `cli-baton relay --resume-all`, which resumed it and
  recovered the cut-off turn's edits. And a relay cut off more than 3 days ago (a test relay in a temp
  folder was listed) or one the user dismissed is no longer resumed by --resume-all or listed.
  A fifth real run: a session cut off before it edited anything, and the user's own README edit in the
  checkout. `relay --pickup` committed the README edit as "work in progress from the claude session".
  The Claude Code and Codex importers now record the files a session edited (any tool that names a file
  and doesn't only read it; Codex's patches, also when newer Codex wraps them in an `exec` call's code,
  found for real), and `--pickup` refuses, naming the files and the `git stash push -- <files>` to set
  them aside, when an uncommitted file isn't one the session edited and the session either edited
  files or only ran commands that read (`git log`, `find`, `grep` …). A log with no tool activity, or
  a session that ran a command that writes, proceeds as before; lockfiles never count.
  A sixth look, at a real 380-turn session's handoff (read only): the same test-run report ("the full
  suite passed (215 passed, 1 skipped)") appeared 18 times, under Facts, Done and the condensed turns.
  A test-run report is now a status, never a fact; Done keeps only the latest; the condensed turns keep
  one only from the session's last turn that reported one. The precision eval is unchanged (98.2%
  precise, 95.2% recall).
  A seventh path, through the agent: a real Claude Code session asked to "use cli-baton to show my
  sessions in this folder" ran it and showed ids, kilobytes and times. `cli-baton sessions` and the
  MCP tool baton_sessions now list, newest first, each session's turns, how it ended (an answer, cut off
  mid-work, the user's message) and its first request; a run cli-baton made says "(a cli-baton run)".
  An Antigravity session on a web app handed its own limit message over as the work to finish ("In progress
  …: Please upgrade your subscription to increase your limits. Resets in 108h51m28s."). Antigravity's
  wording now counts as a limit message. Not fixed: there, the newest agy session was the project's own
  worker calling agy as a translation engine, not a person's session; telling those apart reliably is
  open.
  The morning `report` left out a done, unmerged relay (a web app): the relay registry, which is how the
  dashboard and `report` find projects, dropped every finished relay whenever cut-off relays were looked
  up, and `status` now looks them up. A finished relay now stays registered until a month after it
  ended; only an entry whose folder or state is gone is dropped earlier.
  On a project with no tests (a C++/CMake one), `relay` said to pass --verify "npm test". The hint now
  suggests a check that fits the project (`cmake --build build`, `cargo test`, `go test ./...`, `make`,
  `dotnet test` …), and says that --verify "exit 0" leaves done to the check of what was asked; with
  that, the done line says so instead of "1 tests pass, 1 before". Two relays at once in one project ran
  side by side and both ended done.
  `doctor` said "opencode: not installed" on a machine with OpenCode Desktop, whose sessions cli-baton
  continues from its database (D-183); it now says OpenCode Desktop was found and what that allows. And
  an agent override (OPENCODE_BIN, CODEX_BIN …) naming a file that doesn't exist no longer counts as
  installed; a bare name is looked up on PATH.
  The dashboard's Resume button resumed a relay killed mid-turn, and an interrupted relay's card now
  says which agent it was on when it stopped, not "on X now".
  `continue` run without a terminal started a headless Claude turn; stopped from outside (exit 143), it
  was taken for a backend error and the next try went to Opus. An agent whose process exits with a
  stop signal's code (130, 143, Windows' Ctrl-C) is now CANCELLED: no other agent is tried.
  Without a terminal (an IDE task, a script), `continue` runs the next agent headless in the folder, as
  designed; it now says so first, and that --show only previews.
  `relay --queue` with a plain list of goals, the way a person writes one, crashed (JSON.parse); the
  crash report (D-210) showed where. A queue file can now be plain text, one task per line (blank lines
  and # comments skipped); broken JSON is a clear error; the help says what the file holds. A real
  two-task queue then ran both relays side by side to done.
  Gemini CLI as a relay's agent refused every turn: a relay's worktree is a new folder, and Gemini runs
  only in folders the user trusted. A worktree of a repository the user trusted in Gemini (itself, a
  folder above it, or TRUST_PARENT; DO_NOT_TRUST wins) now inherits that trust; cli-baton never trusts
  a folder the user hasn't. An untrusted one stops after one round, not three, and the relay's summary
  now carries the agent's own reason and fix ("trust C:/PS5 in Gemini once"), where it used to say only
  "No agent could take turn 1: ALL_TARGETS_COOLING". A sign-in or setup error no longer waits for rounds.
  A worktree relay that couldn't run a single turn (no agent available) left its worktree and an empty
  branch behind and said "Work so far is on …". It now removes both and says "Nothing was done, so its
  worktree and branch were removed"; `--resume` rebuilds them from the same commit.
  A relay in a project path with spaces ran cleanly end to end. Its output showed two smaller problems,
  both fixed: Claude's separate messages were glued together on screen ("…run the demo.I added…"),
  and the learner's exploring choice read "learned: claude:balanced tried for this kind of task (0
  relays)"; it now says "trying claude:balanced on docs to learn how it does (no relays yet)".

  `continue` (and `relay --pickup`) run from a subfolder of the project found no session: agent logs are
  filed under the folder the agent started in. The folders above are now looked in too, up to the
  repository root and never past it, and the message says where the session was started.
  Installing the limit hook rewrote Claude Code's settings.json in place: no copy of the original, and
  a crash mid-write would have left Claude Code with broken settings. Now (prompted by Bifrost's restore
  receipts) the original is kept once as settings.json.before-cli-baton, writes are atomic, a file that
  isn't valid JSON is left alone with a clear error, an already-installed hook doesn't rewrite the file,
  and removing the hook puts the original back byte for byte when nothing else changed (otherwise your
  later edits stay and so does the backup).

- **D-265 The first save: `core.bigFileThreshold=1` for the one update-index call, from git 2.37.** git's
  update-index wrote every saved file as an object file of its own, and creating thousands of small files
  is what is slow on Windows. Files above core.bigFileThreshold go straight into a pack; at 1 byte, that is
  all of them, in one pack per call. It is passed with `-c` on that command only. In the history's settings it
  would also make git treat every file as binary in `changes --diff`. A later save adds only the files that
  changed, so a small pack, and a save with nothing changed adds nothing. Before git 2.37 update-index made a
  pack per file ("update-index: use the bulk-checkin infrastructure", in 2.37), which would be slower to read
  than what it saves, so an older git saves as before.

  Tested with stand-ins: undo restores every byte (text, CRLF, mixed endings, no final newline, empty,
  binary, 5 MB, accents and brackets in names) and takes the undo back; `changes --diff` shows text files
  as text, CR included, and a binary file as binary; 200 files and six later saves stay at one pack per
  save; the setting is not in the history's config. Here (Linux, git 2.43), 3,000 files: 0.19 s before, 0.16 s
  after. Linux writes small files fast, so the Windows figures come from the prototype and are not
  measured on this change: `node packages/core/bench/first-save.mjs --files 3000`.

Measured on Windows 11 before merging (git 2.51, whole first save, fresh folders, both orders, a game running): 1,000 files 6.6 → 2.5 s, 200 files 2.5 → 1.7 s. `bench/first-save.mjs` compares bare git calls, where the first read of each new file by the virus scanner hides the gain.

- **D-266 One list of settings, and a project file that can only tighten.** People want to set cli-baton up once. Until now every choice was a flag, an environment variable or a key in the project's config file, and only the last could be written down, in a file that ships with the repository. Your own settings now live in a config folder (`%USERPROFILE%\.cli-baton\config`, `~/Library/Application Support/cli-baton`, `$XDG_CONFIG_HOME/cli-baton`), not the state folder, which macOS may empty. The order is the one git uses for its config, with the flag first: flag, environment, project, user, default, and `settings` shows where each came from, as `git config --show-origin` does. The agents setting is the list `cli-baton models` already kept, so there is one list. A project file is someone else's text: it may tighten (safe permissions, takeover off, a lower token limit, more never-touch folders) and nothing else; a looser value is left out and named. The settings that are about you (agents, notify-on, quiet hours) aren't read from a project at all. The dashboard changes settings only with the token, never from a paired device, because a phone that could choose `full` would be a way around the computer's owner. Weighed: a separate per-project file of yours; left out, since `--config` and the environment already cover it.

- **D-267 Notification keys in a private file, Apprise for the rest.** Setting a token as an environment variable is a step most people can't take, and putting it in the project's config file shipped it with the repository. `notify setup` now saves what you paste to `notify.json` in your settings folder (mode 0600; on Windows under your own profile), never into a project, and never prints it back; errors have the token and a webhook's secret path taken out, as before. ntfy's topic is the one thing shown, once, when cli-baton made it, because you need it to subscribe. Telegram's chat id is read from the private message that holds the number setup shows (the last message to the bot could be anyone's, and this chat may later press Stop and Undo; an idea from OpenClaw's pairing: never open a bot up to find out who you are), so nobody has to look one up. Rather than write a channel for every service, cli-baton runs Apprise (BSD-2-Clause; its command line, not its code) when it is installed, with your own Apprise setup: exit 0 is sent, anything else is a warning. Slack's incoming webhooks were asked for by name and need no dependency. Repeats: a message identical to one sent in the last 30 minutes is left out, kept as hashes in the shared state, so a relay resumed over and over doesn't say the same thing each time; the test message always goes.

- **D-268 Telegram buttons over outgoing polling only.** People asked to stop or undo from their phone. A button needs something to answer it, and the watcher already runs all day, so it does, by asking Telegram for button presses (`getUpdates` with long polling, `allowed_updates: ["callback_query"]`), and only while a button waits: no open port, no webhook, nothing to forward. The update offset is saved before a press is answered, so a press is never acted on twice. Each button is a random 128-bit token in the callback data (Telegram allows 64 bytes), kept with its action, relay and chat in the shared state (mode 0600); pressing one takes every button of that message away, and all expire after 24 hours. A press counts only when both the sender and the chat are the private chat `notify setup` saved (numeric ids, never usernames, as OpenClaw's Telegram access control does). The relay and the watcher both write that file, so each change is made under a short lock (without it, a new button could get lost and a pressed one come back). What an undo did is told in numbers, never file names (D-160). Typed text is ignored: a command parser would be a way to drive cli-baton for anyone who learns the bot's name. Undo answers with a second question and new buttons; only "Yes, undo" changes files, through the same undo as `cli-baton undo`. Stop and Keep going reuse `pause`/`resume` and the dashboard's resume launcher. ntfy topics are readable by anyone with the name, and Discord and Slack webhooks only send, so they get the text without buttons. With no watcher running, messages carry no buttons, since nobody would answer them.

- **D-269 Warn from what the logs already say, and touch nothing.** The watcher already reads Codex's `token_count` records for walls; the same records carry each window's `used_percent` and `resets_at`, so warning at a percent costs nothing more. The time left is `predictWall` (quota.js) on two readings of the same window in the same reset period, over the last three hours; with one reading, or a pace that resets first, it gives the reset time instead. Claude Code writes no percentage in its logs (D-168), so for Claude it uses cli-baton's own last reading of Claude's usage when it is under 15 minutes old, checked at most once a minute while a Claude Code session writes its log; without a fresh reading, no warning, never a guess. The threshold is the switch-at setting, so one number means "this is close" for relays and for you, and 100 turns both off. The handover offered is to let the session finish its step and run `cli-baton continue`: stopping or editing a session the user is in would be the one thing worse than the wall. The desktop warning is on (it comes from a watcher the user turned on to hear about limits); the phone message is opt-in through `notify-on`, so someone who changed nothing gets no new phone messages.

- **D-270 Tell the returning agent what happened; let undo stop at any turn.** The restart hook already stood between Claude Code and its own restart of work a relay took over. Your own prompt there used to go through with nothing added, so Claude didn't know what Codex had done and could redo or undo it. Now the first one after the relay ended carries `additionalContext`: only what the relay recorded (turn targets, the last test result, its summary's first sentence, up to three still-open items, the branch or folder), never the agent's own claims about the code, in at most six lines. A marker file beside the relay's record makes it once per relay, and a prompt is never blocked. Codex has no such hook, so `cli-baton back` prints the same note. For undo: each turn of a relay in a folder without git is already a commit in the hidden history, and the relay's record holds each turn's commit, so a checkpoint is that commit's tree. Going to one works like `undo` (files you changed since cli-baton last left the folder are kept), keeps the job's start and end, and records where it left the folder, so a later full undo still reaches the start and a change you make afterwards is still told apart from cli-baton's. In a git repository the relay's turns are commits on its own branch, where `git` already does this.

- **D-271 Three small things a first-time user tripped on.** Walking through parts D-266 to D-270 as someone who has never used a terminal: the new features exist only if you already know their names; setup turned the watcher on but not the takeover it is for, so the first limit only showed a notification; and the dashboard, the one page such a person uses, said nothing about phone messages. Each fix is a line of text or one question. Left for later, because each is more than a small change: installing still needs a terminal (the one-line script), phone messages can't be set up from the dashboard, the dashboard itself is opened by a command, words like relay, branch and checkpoint stay in messages, and the watcher's own errors go to a log file nobody reads.

- **D-272 The project's own Playwright, or no picture.** Off by default: a message has never held anything from your project but its name and one line (D-160), and a page can show anything. Used only where Playwright is already there, so cli-baton never installs a browser. A screenshot needs the app running and its address; the project's Playwright config already has both (`webServer`, `baseURL`), so cli-baton runs `playwright test` with a throwaway config that extends the project's and one test that opens "/" and saves a screenshot. Both files go in `.clibaton/screenshot/` on the relay's own worktree, which is never committed, and are removed. Only Telegram gets it: the chat is private, an ntfy topic isn't, and Slack's incoming webhooks can't carry a file. It runs at most three minutes before the done message; any failure is a line in the relay's log and the message goes without a picture.

- **D-273 Good work sent back: sorted, and the causes on cli-baton's side fixed.** In the hard tasks cut off
  halfway, all seven results were right, but the final check sent three back; checking the real solution
  alone, it approved 5 of 10 (whole files) and 6 of 10 (smaller). Every wrong refusal in
  `bench/hard-relay-results/2026-12-26-*.json`, sorted (a run can have more than one):
  - **The task's own "right" answer misses what its request says** (werkzeug-plain-int, semver-whitespace-redos
    and markdownit-reference-budget, refused in both check runs): the real Werkzeug change still accepts `0x10`
    as a chunk size, the real node-semver change only switches SemVer and coerce to the whitespace-safe regexes
    without collapsing their input, and the real markdown-it change sets the budget only when the document has
    reference definitions. The checker read the request right. The three requests now say what the real
    changes do; the incomplete solutions still miss what they missed. Check runs before this aren't comparable
    on those three.
  - **The checker asked for more than the request says** (markdownit-reference-token, twice): "Keep `npm test`
    passing" refused for want of "evidence that the complete npm test pipeline passes", with no command. The
    relay now runs a project command that such a sentence names itself, with no model call; it holds when it
    passes, or fails exactly as before any change (D-263's test), and is not run twice when it is the relay's
    own test command. The checker is also told to give the project's own command for such a sentence.
  - **The checker's own test was no fair test**: in the cut-off runs, its own script for "keep lint, the tests
    and the type tests passing" (pino) failed where `npm test` passed, and a tap command with a glob Windows
    doesn't expand (node-semver); in a check run, its own Python script (markdownit-reference-token). For a
    sentence that only asks to keep the project's suite passing, a checker's own command that fails now counts
    only if it didn't fail exactly the same way before any change: same exit code, same failing tests, and the
    same last five lines of output with numbers set aside. A check whose own script never parsed (Node's
    `[eval]` SyntaxError with no frame of the eval in its stack, Python's SyntaxError with no traceback) checked
    nothing, like D-258's refused option, and the quotes decide. node-semver's own `node -e` for R5 can't be
    sorted: the saved results cut the command at 80 characters and kept no output.
  - **A project command already failing** (markdownit-reference-budget and node-semver `npm test`): fixed by D-263.

  Never easier for unfinished work: only a sentence that asks nothing but to keep the suite passing is
  affected ("Add X and keep the tests passing", "Keep add(2, 3) returning 5" and "Make `npm test` pass" are not),
  a checker's own test of something to build counts when it failed before too, as it always did, and a script
  that ran and threw (a missing function, a broken file, bad output) still counts. Each saved case has a test
  for both sides.

  Judged and not done: a second model call on a doubtful point would give another sampled "met", which no
  test here can show doesn't pass unfinished work; and making a refusal quote the request's words wouldn't
  have stopped any refusal above (each could quote the sentence it was about), while a refusal without a
  quote can't be turned into an approval. Failed checks now keep their whole command and the end of their
  output, and the bench saves every refusal whole, so the next run can be sorted without guessing.

  **Not measured with real agents.** To measure: `BENCH_CODEX_MODEL=gpt-6.1-sol node packages/core/bench/hard-relay.mjs --agent codex --arms check,cut`.

Review before merging: "Make sure `npm test` passes" is not met by a suite that fails as it did before (only "keep" and "still" are), and a sentence that names a new case ("passes with the new date format") is left to the checker, since the old tests say nothing about it.

- **D-274 Unfinished git operations: explained when they are yours, put aside when the relay's agent left them.**
  A relay that started in, or ended up in, an unfinished rebase, merge or cherry-pick ended stuck. When the user's
  folder was in one, "uncommitted changes" asked for a stash that git refuses in the middle of a merge, or
  `git switch -c` failed, or the relay ran on the rebase's detached HEAD. When the relay's agent left one, the
  next checkpoints landed on the detached HEAD, and every later turn was told to finish it, until the relay
  stopped as stuck (D-249, D-253).
  - Before the first turn, a new relay, `--pickup`, a worktree relay and `--resume` look at what git is in the
    middle of (the files git keeps for a rebase, `git am`, a merge, a cherry-pick or a revert). If anything, the
    relay stops with what is going on (which operation, which branch, the files with conflicts, or the commit a
    rebase stopped at) and the one command that finishes it. Nothing is touched. The exceptions are the
    relay's own catch-up merge (the latest of the branch the work goes into, left for an agent to resolve), and an operation on the relay's
    branch that its agent was in when the relay's process ended (`--resume` after a crash).
  - After each turn (and on such a resume), an operation the agent left is put aside: every file as it is,
    committed or not, tracked or new, goes into a commit on top of where git stopped, kept at
    `refs/cli-baton/rescued/<time>` so no clean-up removes it; only then is the operation cancelled with
    `git <op> --abort`, which puts the relay's branch back where it was before it started, with every commit
    on it. If saving fails, nothing is cancelled and the relay goes on as before. The agent's own edits
    made while git was stopped (files that differ from git's index, and new files) go back in the folder as
    uncommitted changes when the branch has that file as git had it then, so a whole-file copy can't undo
    anything else; a file with a conflict, or that git itself staged (the other side of a merge, a picked
    commit), stays only in the saved commit. The next agent is told, with that commit's hash, the commands to
    see and take back files, and which files are only there. The summary names the commit.
  - The relay's own catch-up merge is never cancelled.
  - In review: in a project that ignores `.clibaton` nothing could be saved, so nothing was ever put aside, and
    from a subfolder only that folder was saved before the whole operation was cancelled. Both are tested now.

  Three tests that expected a relay to end stuck or at its limit over a rebase its agent left (D-249, D-251,
  D-253) now expect it to finish with the work on its branch; what they were for still holds and is still
  asserted: done only when the relay's branch holds the work, never "the tests fail" when they pass, and no
  relay that turns again and again on the same rebase.

- **D-275 Where the time goes: measured where the saved results allow, and only certain waste cut.** A job
  cut off halfway took 601 s on average against 118 s for a plain prompt. From the seven saved runs: Claude ran
  91 s before it was stopped (15%); the checks, at the 72 s a check took on its own, about 113 s (19%); the rest,
  397 s (66%), is Codex's turns, the relay's test runs, setup and project checks, which the results don't split.
  Tokens: 84% work, 16% checks. The runs sent back cost most (839 s against 423 s).
  Three repeats, found in the code and the saved runs, now run once:
  - a checker's command that is the relay's own test command, on the commit where it just passed with exit 0
    (every check round in the saved runs, and again on every later commit; a pass that only counted because
    of tests that failed before isn't reused);
  - the same command for several requirements on one commit (cached while it changes no file);
  - a project command run on the code from before any change (D-263): kept with the relay, keyed by that
    commit, instead of a fresh copy, setup and run in every check round.
  Not touched: anything that would need a guess, or one check fewer. A relay now keeps `timing` (milliseconds and
  counts for agent turns, test runs, checks, check commands and copies of the code from before), and the bench
  saves it, so the next run measures the 66%. Real effect not measured:
  `BENCH_CODEX_MODEL=gpt-6.1-sol node packages/core/bench/hard-relay.mjs --agent codex --arms cut`.

- **D-280 A process that is gone by the second look isn't running.** When a start time can't be read the answer stays yes, because refusing is safer than two relays at once (D-225, D-231). But reading it takes up to a second on Windows, long enough for a short-lived program to end, so the number is looked at once more. Seen as one failed Windows run on main ("killed in the middle, resumed in a new process"); that this was its cause is likely, not proven.

- **D-281 With nobody to do the work, nothing starts.** Found by installing with the README's one line into an empty home. The next step was already written for `setup` and `doctor` (D-200); now every first command that needs an agent gives the same one.

- **D-282 Old numbers must not pass for live ones.** Every error while refreshing was swallowed, so a closed terminal looked like a quiet day. The page keeps what it last knew, says when that was, and goes on trying, so it recovers by itself when the dashboard is started again.

- **D-283 Try again after a connection problem or a busy server, not after a refusal.** Found with the first real message, to ntfy.sh from a home connection: one try in four ended in ECONNRESET. A message that did arrive but whose answer was cut off can come twice; a missing "stuck" is worse.

- **D-301 Every full window has to reset before a call goes through.** Noticed while reading how another tool picks the
  time to continue, then confirmed here: 2 hours was the answer where 50 was right.

- **D-302 A name in Codex's /hooks, without asking anyone twice.** Codex titles a hook with its `statusMessage` (read
  in its source at 0.180.0; there is no separate name field) and also shows that text while the hook runs, if it takes
  over 300 ms. The text counts in the hash Codex trusts, so a hook that is already there keeps its old form: adding the
  name would switch it off until you trusted it again. It gets the name when its command changes, which asks again anyway.

- **D-303 Queued messages are the user's.** Claude Code writes them as an `attachment` record of type `queued_command`,
  not as a `user` record. In the 200 newest logs of one computer, 48 of 54 such messages were nowhere in the imported session.
  The import, the "last request" (which decides whether you said stop) and the hand-over's "did you type again" now read
  them. The same queue carries notices of background tasks and messages from other sessions (`commandMode`, `origin.kind`):
  those are left out. One that Claude Code also wrote down as an ordinary message counts once.
  A message typed mid-work adds to the request under way, however it is worded: the session keeps that (`whileWorking` on
  the turn), so a relay finishes both and the handoff says so.

- **D-304 What the words point at goes along.** In 150 real sessions, 22 had pictures and 34 temp files, and 219 of 241 temp files
  were gone later, so they are copied at the pickup, or put together from the log. Real relays showed that the checker needs
  the same: without the picture it sent right work back, and the agent then committed the picture to the project; without the
  agent's list of products it called the right prices made up, and they were replaced with placeholders. Claude Code takes
  a picture with a prompt only as stream-json input, Codex as `--image`. Notes marked as being about the user stay out, and so do
  files named like a store of keys; text goes through the redactor. A project's settings file can only make it stricter.

- **D-305 Codex patches in a string.** Codex runs a patch from the code of an `exec` call, where a Windows path has doubled
  backslashes. 33 of 367 patches in real logs were written like that. The reader now takes a doubled backslash as part of the
  path and only a written-out `\n` or `\r` as the end of it.

- **D-306 No `npx cli-baton` until the package is on npm.** `npx` fetches a name it can't find locally from the registry, and
  whoever publishes that name decides what runs. A test keeps such commands out of the docs, the skill and the
  dashboard. After publishing, they can come back.

- **D-307 A limit isn't an error.** It is the moment a relay is for, so it is said in words, without a code. An agent named with
  `--on` that isn't installed or signed in was left out without a word.

- **D-308 Remember what can't change, ask the rest at once.** A traced relay ran 127 git commands, 14 seconds on Windows, and the
  same `git diff` between two commits 17 times. Such a read is kept while HEAD stays the same; HEAD is read from git's own
  files each time, so a commit, a reset or a switch of branch is never missed. Reads of the working tree, the index or a
  branch name always run. Signing out of Antigravity can go unnoticed in `status` for up to an hour; a turn still checks before it starts.
- The acceptance check of the bench task denque-from wanted `capacity` to trim what a deque starts with, which neither the
  request nor the constructor says. It now looks at what a later push does, as docs/bench/PLAIN-RELAY.md describes.

- **D-310 npm's executable mark is not a change of the user's.** Found by installing with the README's line as a
  new Linux user and upgrading installs from 17 to 27 December: every one stopped at the merge, because
  `npm ci` and `npm install -g ./packages/core` mark `bin/cli-baton.js` and `bin/cli-baton-jobs.js` executable
  while git had them as plain files. `install-check.mjs` didn't see it because its newer commit never touched
  the command's file; it does now. Three parts: the files are 100755 in git, so a fresh app folder is clean; the
  install script sets `core.fileMode false` in the app folder, also on an update, which heals a folder an older
  script made (the install line fetches the newest script every time); `upgrade` sets it too, quietly. An older
  `cli-baton upgrade` runs its own old steps and still stops; TROUBLESHOOTING says to run the install line again.

- **D-311 Stop what the dead relay left before anything goes on.** Found by killing a relay mid-turn as a new user would
  (the terminal gone, the computer out of memory): the agent went on for its whole turn, and its edit landed in the
  resumed relay's next checkpoint, as that turn's work. No exit hook can run on SIGKILL, so the list has to be written
  while the agents run: `process.js` keeps `relay-<id>.agents.json` (or `relay.agents.json` in a checkout) next to the
  relay's lock with each live child's pid and program name, and the relay that takes the lock stops each group still
  alive whose command line still names that program and which started when the list says (TERM, then KILL after two seconds), so a number another program got
  since is left alone, and so is the user's own Claude Code that got the number after a restart. POSIX only: on Windows agents aren't in groups of their own. A full disk only skips the list.

- **D-312 The computer's state is not a bug.** Found by testing as a new Linux user: a relay in a read-only project crashed
  taking its lock, `status` crashed with a read-only state folder, and a full disk crashed a relay at its start, at
  `registerRelay`, and mid-relay while writing the track record. After space was freed, `relay --resume` finished and kept
  the partial work, so nothing was lost; only the message was wrong. One place handles it, where the CLI turns an error it
  didn't expect into a crash report, as it already did for a port in use: ENOSPC, EDQUOT and EROFS always, EACCES and EPERM
  when the error names a file. Nothing is saved to crash.json for them, and the exit code is 1, not 70.

- **D-313 The page says what the relay would say.** Found by pressing every button in a real browser at desktop and phone
  width as a new user. Dismiss wrote its list to the project state folder, which the gateway `cli-baton dashboard` builds
  doesn't have, so the server answered 500; the list now goes to the shared state folder when there is no project one, and
  the page reads it from the same place. A pause is checked before a relay is launched, as the relay checks it itself,
  so the answer comes back to the page instead of only to `.clibaton/relay.log`.

- **D-314 Upgrading is tested with the user's own relays in place.** `install-check.mjs` upgrades an empty install
  to a commit that only adds a file, which is how D-310 got through. The new check runs the stand-in agent, so no model
  is called, in temporary folders only, and kills a relay with its agent the way a closed terminal does. It runs in the
  Linux jobs of the test matrix, after the install check, so the number of checks stays the same. Found while testing as
  a new user: `cli-baton resume` carries on every relay that was stopped or cut off, so the check looks at the dashboard
  before it, and pauses the resumed relays again before it ends.

- **D-315 Submodules come from your own checkout.** Found testing as a new user on a repository whose `npm test` reads a
  file in a submodule: it passed in the checkout and failed in the relay's worktree with "exit code 1", 30 turns. `git
  worktree add` doesn't fill submodules, and `git submodule update --init` there would fetch from the submodule's URL,
  which needs the network and maybe a login. So the URL is overridden for that one command (`-c submodule.<name>.url=`
  the checkout's own copy), with `protocol.file.allow=always`: nothing is fetched, the commit is the one the project
  names, and the shared `.git/config` keeps its real URL. A submodule empty in your checkout stays empty in the worktree,
  so both run the tests the same way. Nested submodules are not filled.
  Two more places in review. The fresh checkout of the final check is a second new worktree, so it is filled as well,
  from the relay's own copy first (it can hold newer commits); before, tests that passed in the relay's worktree failed
  there on every turn. And a commit the agent makes inside a submodule is only in the relay's worktree: that worktree is
  now kept and named when the relay is done, where it used to be removed with the commit in it.

- **D-316 Name what an older version left; read nothing else of it.** Found upgrading installs from Dec 17 and Dec 20
  that had a relay in a folder without git. D-295 keeps those copies in the state folder and works in such folders no
  more, which stays so: the only thing read is each copy's `folder.json`, to see whether it belongs to the folder you are
  in. Nothing is shown, restored or undone from the copies.

- **D-317 One line in `status`, only when it was installed.** Found testing as a new user: a restart (all processes
  gone, no systemd) left takeover on and the watcher down, and nothing told the user. Someone who never installed the
  watcher hears nothing new. The line names `watch --install`, the same command setup's note gives, and `watch --status`
  for the end of its log.

- **D-318 Ask the agents, not the model.** Claude Code answers the control request `get_usage` (after `initialize`)
  with rate_limits.five_hour and seven_day, at no cost: tried on Windows with 2.1.358, 1.5 s. It is experimental in
  Claude Code, so any failure, an older version or no answer within 15 s means the reading is unknown; the paid
  Haiku call stays only behind the user's own refresh. The request runs with no session saved, no MCP servers and
  the user's hooks off, and cli-baton never reads the login token. Only the 5-hour and weekly windows count: a limit
  of one model (Opus's week) isn't the agent's. Antigravity's `agy usage --json` (1.5.22+) costs no tokens; an older
  agy isn't asked, since it might take the word for a prompt. Its groups are separate limits, so a model is judged
  by the group that lists it (or whose name it carries); a model in no group has no known reading. The watcher read
  Claude's reading under "anthropic" while the Claude targets file it under "anthropic-subscription": fixed by
  asking the targets which provider they use.
- Checked with the real programs on Windows (Claude Code 2.1.358, agy 1.6.4): both answer, Claude in 1.1 s. agy calls
  its group "Gemini Models", so a model is matched by the maker's name when the whole name doesn't fit. A full Claude
  limit counts as refused until its reset, unless paid extra usage is on.

- **D-319 Ask through the agent's own hook, never stop it.** Both Claude Code and Codex document a PostToolUse hook
  whose `hookSpecificOutput.additionalContext` reaches the model after a tool call, so the note arrives between steps,
  not mid-edit, and only the agent decides when its step is done. The hook script imports nothing of cli-baton's and
  reads one small file, since it runs after every tool call. The note is written as plain facts and the user's own
  choice, as Claude Code's documentation asks. A relay starts only when the session's own log says its
  turn is over (Claude Code: `end_turn`; Codex: `task_complete`), the log has been unwritten for a minute and no other
  session works in that folder. Quiet alone is not enough: a long test run writes nothing for minutes, and a relay would
  have worked beside it. If it reaches its real limit instead, the usual takeover has it. If it hasn't stopped after 30 minutes, or a prompt of the user's appears after the
  note, nothing is started. The nearly full agent is cooled until its reset exactly as at a real limit, so the relay
  starts elsewhere. "Room" needs a reading under `hand-over-at` no older than 15 minutes (read for free where the
  agent allows): an unknown reading is no room. Found on the way: the watcher gave Claude Code sessions no id, which a
  hand-over needs; it is now the log's own name.
  Tried in review with the real agents on Windows: Opus and Sonnet stopped after the file they were on and listed what
  was left; Haiku, told to "do nothing else", took the note for someone else's words and worked on, which is harmless;
  Codex failed the hook on every call, since it runs hooks in PowerShell there, so its hook has a `commandWindows` of
  its own, and then it stopped too. The hook goes when the setting is turned off or cli-baton is uninstalled, and isn't
  added for an agent that isn't there. A limit of one Claude model alone doesn't start a hand-over (D-301).

- **D-320 Leftover usage: only the user's tasks, only that agent, never ahead of the week.** Every rule is a separate,
  tested check (src/later.js), and the first that says no is what `status` shows. An unknown reading never starts
  anything, and stops a running task before its next turn. The relay's gateway keeps only the chosen agent's targets
  (so a brief, a check or a review can't reach another agent or an API), also when the watcher resumes it after a crash, and a
  pay-per-use key for that agent refuses it. "You are back" is any Claude Code or Codex session outside a relay's
  folder writing its log; the watcher keeps the time in the state folder so the relay can see it between turns. After a
  watcher start the 30 quiet minutes count from the start. What it used is the difference between the readings at its
  first and last turn of that run.
  Corrected in review: a turn can take an hour, so the rules are looked at every 30 seconds while it runs too, and it
  stops as `cli-baton pause` stops one. A relay that got stuck or never started was started again every 5 minutes, and
  a finished one too when the watcher had restarted meanwhile; where a task is now comes from its relay's own state.
  The relay asks the starting rules itself at its first turn, since after a restart of the computer nobody had. Resumed
  by you, it is an ordinary relay. Tried with the real watcher and Codex: it started once this computer's sessions were
  quiet, stopped in mid-turn when one went on, kept the file it had written, and went on at the next look.

- **D-321 The browser the user has, on 127.0.0.1, and only what cli-baton started is stopped.** Chrome, Edge and
  Chromium all take `--headless=new --screenshot`, so one way covers all three on every system, with nothing installed
  and the user's own profile untouched. A static page is served by a small server inside cli-baton that only answers on
  127.0.0.1 and only with files under that folder; a dev script runs only when it plainly starts a web server, with
  HOST=127.0.0.1, and its process tree is ended. "Before" comes from a temporary worktree at the relay's base, and only
  for a static page (a dev server would need an install). Telegram gets an album and then the text with its buttons;
  Discord gets files on one message. ntfy gets neither the pictures nor the check's lines, since a topic is public.
  The pictures are kept under .clibaton/pictures/<relay> for the dashboard, which fetches them with its token.
  The pictures are taken just before the relay's worktree is removed: with the done message, after that, there was never
  one. The phone picture is the page in a frame of 390 pixels, since Chrome and Edge give a page at least 500 and cut the
  rest off (both seen for real). A page its dev script builds is never served as it is, which shows nothing. The dev
  script runs only in the relay's own worktree. A new page gets no before picture, and one that didn't change isn't sent
  twice.
  On the dashboard they are on the "Needs you" card, where merging is decided, and open at full size with a click.

- **D-322 One helper process that ends with the relay.** Windows: a hidden PowerShell holds
  SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) and waits for the relay's process (Wait-Process), so the
  hold ends with it even after a kill. macOS: `caffeinate -i -w <pid>`, idle sleep only. Linux: `systemd-inhibit
  --what=idle:sleep` around a small wait for the relay's process. None asks for the display, so the screen may turn
  off. The relay lets go before a wait for a usage reset and takes it again after, so a computer isn't kept awake
  for hours of waiting. "plugged-in" reads mains power from the system (Linux's power_supply files, `pmset -g batt`,
  .NET's PowerStatus). If the helper can't start or is refused (no systemd-inhibit, no session bus), the relay says
  so once and carries on. The test suite turns it off with CLI_BATON_KEEP_AWAKE=off, so a test run never holds the
  developer's computer awake.
  Tried for real on Windows: the state is held, the helper (about 80 MB) is gone within seconds of the relay being
  killed, and one that can't hold (Add-Type blocked by a policy) ends with an error, which is told.

- **D-323 Tell, never spend.** A banked reset is the user's to spend, at a moment they choose, so cli-baton only counts
  them from the read it already makes and never calls the method that uses one (a test checks the stand-in
  app-server never sees it). The watcher says it with the limit when the last reading knows, and otherwise reads once
  more right after and says it in a second notice. Where to use one comes from OpenAI's community forum (the Codex
  app's profile menu, then the usage summary): not documented elsewhere that we found, so the wording names the
  place and nothing more. Claude Code's real answer
  to get_usage was looked at and holds no such count, so nothing is said for it. A reading older than half an hour isn't
  used: the reset may be spent by then.

- **D-330 The Windows app is a small native window around the dashboard's own page.** Tauri would bring a Rust
  toolchain and Electron a bundled Chromium and hundreds of build packages, for a window and a tray icon. A small
  C# host on .NET Framework 4.8 (built by the compiler inside Windows) showing the page in WebView2 needs neither,
  and WebView2 is Chromium, so the glass refracts as designed. The page's words come from one tested function
  (`src/app-view.js`) over the dashboard's report, and every button is a dashboard action, so nothing is written
  twice. The look (The night) is a stylesheet and a sky painter in `app/looks/`, kept apart from the words; the
  sky keeps white text at 4.5:1 or more at every hour, and `scripts/app-screens/shoot.mjs` photographs every state
  in Edge and checks the layout (lens in the window and off the hours, nothing over the moon or sun, no card under
  the glass bar, no label cut off). The page has its own CSP (`script-src 'self'`) and puts project text in as
  text only. An agent is read from all of its models. Known limits: the glass needs Chromium (a WebKit window
  would get plain blur), and the look was checked in pictures, not on real screens at every scaling.

- **D-331 The window is built by Windows itself and stays quiet when hidden.** About 700 lines of C# 5 for .NET
  Framework 4.8, compiled by the `csc.exe` inside Windows, around WebView2. Its two downloads, Node 22.24.0 and
  the WebView2 SDK 1.0.4443.33, are pinned by SHA-256 in `windows/pins.json`. An install made by the install
  script is used first, so its settings and watcher stay as they are. The dashboard listens on 127.0.0.1 only and
  its token is hidden in the log; the page can't navigate away, and https links open in the browser. The dashboard
  and watcher are in a job object that ends them with the app, even when it is killed; what they start (a relay
  and its agent) leaves the job and carries on. At login no browser starts until the window or the panel opens,
  and a hidden page is suspended; CI checks it uses under 0.5% of the processor hidden, and that relays outlive a
  killed app. Known limits: the tray, the panel and high-DPI screens were not tried on a real desktop, nor
  Windows 10 without WebView2.

- **D-332 The installer and the uninstaller are the app's own, built by Windows.** Inno Setup and NSIS couldn't be
  pinned by checksum from the build environment, so the installer is about 300 lines of C# compiled like the window,
  with the app's folder inside it as a zip. Everything goes under the user's profile and `HKCU`. An update closes
  the app, unpacks beside it and swaps the folder; it keeps the start-with-Windows choice, waits while a task runs
  on the app's own Node, puts the old folder back if the swap fails, and refuses a `--dir` holding other files.
  Updates come only when asked, from the latest GitHub release, checked against its `.sha256`. The uninstaller is
  `cli-baton.exe --uninstall`: it removes what the installer and the app added, runs cli-baton's own `uninstall`
  when the app's copy was the only cli-baton, leaves a script install alone, and never touches projects. CI
  installs, updates, refuses, rolls back and uninstalls on windows-latest in temporary folders. Known limits: the
  .exe is unsigned, so SmartScreen warns; no real release has been updated from yet.

- **D-333 The first start asks for nothing it can't explain without a terminal.** `cli-baton setup` ends with
  commands to paste; the app's first start checks the same things (`/setup.json`, behind the token: each agent's
  own sign-in status, git, the takeover setting) and says them as things to do in an app, such as "open Codex and
  sign in". A sign-in that can't be read is said to be unknown, not ready. Done writes the same mark as
  `cli-baton setup`, so a computer set up from the terminal isn't asked again. Its buttons stay whole at the foot
  of the sheet while the list scrolls, and the screenshot script checks that. Known limits: it was tried with
  stand-in agents only, and the download links go to each maker's page, which may move.

- **D-334 A missing agent's line says only what its maker's page says.** Every link was opened on 2026-12-29:
  the Claude and Codex download pages, Gemini CLI's installation page (Node.js 20 or later; work accounts with
  Gemini Code Assist, since personal accounts moved to Antigravity CLI), Antigravity's install page (the CLI is
  a separate install from the app) and Git's Windows page. Known limit: these pages can move; the app shows the
  link and nothing it can check.

- **D-335 The setup window and the uninstall question are photographed by Windows itself.** They are plain
  Windows windows, so `windows/test/window-picture.ps1` waits for the window by its title and draws it with
  PrintWindow, which leaves out the rest of the screen. The uninstall question is closed, not answered, so
  nothing is removed. The panel is the page at `/app?panel=1` at its window's size, photographed in Edge like
  every other state. Known limit: the panel's picture is the page, not the panel beside a real taskbar.

- **D-336 The release workflow builds; a person publishes.** It has only read access and no step that creates
  or edits a release, so nothing goes public from CI; the two files are attached to a draft release by hand.
  It refuses a version other than the one in `packages/core/package.json`, and a test checks that the app and
  the installer carry that same version, because the app's update check compares the release's tag with its
  own. The version typed in reaches scripts only through an environment variable. Known limit: the installer is
  unsigned, so SmartScreen warns until it is signed.

- **D-337 The first-time run drives the real page in Edge against the installed engine.** It runs the installed
  Node and cli-baton, not the checkout, so it tries what a person downloads. It presses buttons by their words,
  so a renamed or missing button fails it, and each step's failure says where a person would have been stuck.
  Known limit: the agents are stand-ins, so it shows the flow, not a real agent's work or sign-in.

- **D-338 The app words an unfinished task by how it ended, not by its log.** Seen in the first-time run on a
  clean runner (D-337). Endings whose summary is already a sentence (no progress, no agent could start) keep
  it; the others get one plain clause from the relay's status and test count. The dashboard page and the
  report still show the full summary.

- **D-339 The app checks that an existing install can serve it before using it.** It looks for the app's page in
  that install's files rather than asking its dashboard, so the check costs nothing at start. Settings and state
  live in the same folders for both copies, so nothing moves. CI tries it with a checkout of 06fa2ee as the
  existing install. Known limit: the older install's own watcher at login keeps running, and the app's watcher
  defers to it through the usual lock.

- **D-340 When unsure whether another cli-baton is installed, the uninstaller leaves cli-baton's own things.**
  Its hooks, skills and watcher at login can't be told apart by who added them, so they go only when the app's
  copy is the only cli-baton found. A `cli-baton` command on PATH counts even when its files can't be followed.
  Known limit: an install that is neither on PATH nor in the usual folders isn't seen.

- **D-341 Every reader of the takeover setting counts the start at login's `--relay`.** It stays below your
  own setting (D-289), so turning the switch off still wins. A watcher started without `--relay` reads the
  start at login at every limit, as it reads your settings.

- **D-342 The uninstaller's copy and its last clean-up run from the temp folder, not from the copy's folder.**

- **D-343 No answer the window waits for depends on an agent answering: live usage reads run beside it, and
  detection gives each agent its own 5 seconds.**

- **D-344 A wait for a reset ends by the clock: it looks at least every 30 seconds, so sleep and clock changes
  end it on time.** A clock set back by hand makes it wait longer, as the reset is said in clock time.

- **D-345 The dashboard checks the Host header on every request, not only when reachable from other devices.**

- **D-346 An update is only this project's own newer release, held from its checksum check to its start, and the
  installer never goes backwards.** Uninstalling first is the way back to an older version.

- **D-347 A report for asking for help is built on the computer, cleaned of anything that names a person,
  place, project or secret, and only ever copied to the clipboard.**

- **D-348 A checker's failed proof is shown to it once before an agent's turn is spent on it; never twice.**

- **D-349 A browser is opened with a one-time code, never the token.**

- **D-351 Measurements of real sessions are taken where the sessions are, and only numbers and the agents' own
  field names leave the computer.** Folder and file names an agent didn't choose read `<dir>` and `<file>`; a
  key that isn't a field name, or belongs to a map from names to things, reads `<key>`.

- **D-352 The timeline draws only what happened when it happened: getting ready before the first turn, and
  each turn from its recorded start.** A turn recorded before D-352 has only its end and is drawn as before.

- **D-353 A failing test's name is what identifies it across runs: its file and title, never its duration.**

- **D-354 Accepting changed tests is the user's answer, not a task: it costs no turn when nothing else was wrong.**

- **D-355 When only the original tests' expectations stand in the way, the user is asked, not told it failed.**
  Whether the goal changes what those tests check is the user's call; the relay shows what changed and offers
  both answers.

- **D-356 Naming agents with `--on` also names who may see the code to check it.** Someone who names agents
  may not want their code sent anywhere else.

- **D-357 A check that doesn't fit a checker's command line is read by the checker, not cut.** Leaving out the
  diff keeps the requirements and the tests whole; the checker reads the change itself, read-only.

- **D-358 The app's texts are written for the app, not cut from the relay's log.** The log line stays for the
  terminal and the summary; the screen gets a reason of a few words.

- **D-359 The raw turns of a hand-over get a budget of about 12,000 tokens; the rest goes to a file beside it.**
  The structured part says what the older turns decided; their full words stay readable, not sent.

- **D-360 The app may make a folder a git project, on one press, and shows what it commits first.** The other
  answer, telling a desktop-app user to open a terminal, stopped the person the app is for at the first limit.
  The commit takes only files that aren't left out, so nothing secret or built goes into the history.

- **D-361 Text from a project or an agent is shown, never run.** A branch, a relay's id, a folder or a link
  read from a project's files goes into a command to paste only when it is a plain name, and is a link only
  when it is an https address; otherwise it is shown as text. Those files can come with a cloned repository,
  so they are treated like anything else a project says.

- **D-362 Keep it runs no git hooks and opens no editor.** The work was already checked by the project's tests and
  checks. A hook that edits files or waits for an answer would leave a half-done step behind a window with no
  terminal to answer it, and a failing one would stop Keep it with a message the person can't act on. Git runs with
  an empty hooks folder and `GIT_EDITOR=true`, and every message is given with `-m`.

- **D-363 The changes are read one file at a time, when it is opened.** Reading every file's lines with the report
  would make every refresh of the open app as heavy as the work is large; one file on a press costs one git
  process, only for the person looking.

- **D-364 What an agent is on comes from its own output, and is written at most every 4 seconds.** Asking an agent
  costs a turn's worth of usage, and its log is already being read line by line. Writing on every line would make
  the page read the relay's record again at every refresh of a busy turn, for no gain.

- **D-365 A person's words go to the agent as one argument, `--correct=<words>`.** `--correct` already takes them
  and records them as what was asked. As one argument that cli-baton takes out before it reads options, and passed
  by `spawn` without a shell, nothing in them is read as an option or a command on any system. (`--correct <words>`
  as two arguments still works from a terminal, where the person chooses the words themselves.)

- **D-366 The app asks notify setup's own questions.** One setup code for the command and the page: each question
  carries how a screen shows it (a button where a terminal waits for Enter, a label, what an empty answer means),
  each service what it needs and its own help page, and the page answers one question at a time over the
  token-only `/phone` endpoints.

- **D-367 Keep it and Undo it are tried against random repositories, with a stop at every step.** Each rule (never
  lose an unsaved byte, never leave git in the middle of something, a refusal changes nothing) is checked after
  every action, rather than in a list of cases someone thought of, since what it found was in none of them. Cases
  are fixed by a seed, so each one can be repeated, and the ones that found something stay in the normal tests.

- **D-368 The app speaks to someone who doesn't use git.** "Branch", "commit" and "merge" appear only where the
  person chose the git view (the details and the commands to copy). Everywhere else the words say what happens to
  their own work.

- **D-369 A process is its number and when it started.** `relay: a process a turn leaves running is stopped` failed
  now and then on Windows. Under load on CI it failed in about 2 of 100 runs, and each time the relay had stopped the
  process: its number was in use again when the test looked. The test now looks at the process's log on Windows. No
  case of a wrong program being stopped was seen; the code allowed it.

- **D-370 The relay's own agents are done when the relay is.** Keep it and Undo it wait while an agent's log in that
  folder is under two minutes old (D-362). A session that cli-baton started, and that wrote nothing after the relay
  ended, no longer counts. When the person has carried on in it since, it does. Found in the install test of 0.2.0.

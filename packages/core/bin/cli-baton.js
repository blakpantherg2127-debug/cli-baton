#!/usr/bin/env node
// cli-baton command line: detect, doctor, serve, token, memory, sessions, status.
import { many, limitName } from "../src/words.js";
import { createGateway } from "../src/index.js";
import { describeError } from "../src/errors.js";
import { serve, resolveToken } from "../src/server.js";
import { readFileSync, writeFileSync, existsSync as existsSyncSafe } from "node:fs";
import { SELF } from "../src/self.js";
import { projectStateDir, openRelayLog, olderFolderCopies, olderFolderWords } from "../src/project-folder.js";
import { splitArgumentProblem, unknownOptions, optionsIn, commandOptions, commandHelp, numberProblem, readNamedFile, unknownCommand, takeWords } from "../src/cli-args.js";
const SELF_SOURCE = readFileSync(new URL(import.meta.url), "utf8");

const [cmd = "help", ...given] = process.argv.slice(2);
// A person's own words, as one argument --correct=<words> (D-365): taken out before any option is looked for, so
// words that start with -- ("--help", "--full-access") are never read as one.
const { words: CORRECT_WORDS, rest } = takeWords(given);
const flags = new Set(rest.filter((a) => a.startsWith("--")));
// How much editing agents may do without asking, for this command and any relay it starts:
// auto by default (D-184); --permissions full|auto|safe, --full-access, --safe-permissions.
let FLAG_PERMISSIONS = null; // for `settings`, which says where each value came from (D-266)
{
  const i = rest.indexOf("--permissions");
  const mode = i >= 0 ? String(rest[i + 1] ?? "").toLowerCase() : flags.has("--full-access") ? "full" : flags.has("--safe-permissions") ? "safe" : null;
  if (mode != null && !["auto", "full", "safe"].includes(mode)) { console.error("--permissions takes auto, full or safe"); process.exit(2); }
  if (mode) { process.env.CLI_BATON_PERMISSIONS = mode; FLAG_PERMISSIONS = mode; }
}
const flag = (name, dflt) => { const i = rest.indexOf(name); return i >= 0 && rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[i + 1] : dflt; };
/** Options that take a value. */
const VALUE_FLAGS = ["--to", "--port", "--config", "--tools", "--host", "--out", "--from", "--id", "--model", "--session", "--below", "--on", "--file", "--prompt", "--verify", "--matcher", "--max-turns", "--max-hours", "--relay", "--review-by", "--review-rounds", "--verify-rounds", "--correct", "--log", "--max-cost", "--max-tokens", "--max-crashes", "--max-restarts", "--queue", "--workers", "--setup", "--check", "--hidden-check", "--protect", "--switch-after", "--switch-at", "--brief", "--for", "--verify-timeout", "--add", "--forget", "--record-install", "--ref", "--repo", "--prefix", "--order", "--skip", "--leftover", "--webhook", "--test-webhook", "--since", "--limit", "--permissions"];
const positional = rest.filter((a, i) => !a.startsWith("--") && !(i > 0 && rest[i - 1].startsWith("--") && VALUE_FLAGS.includes(rest[i - 1])));
/** Every value of a flag that may be given more than once (--check a --check b). */
const all = (name) => rest.flatMap((a, i) => (a === name && rest[i + 1] && !rest[i + 1].startsWith("--") ? [rest[i + 1]] : []));
/** Where this folder's sessions and relays are kept. */
const stateHere = () => projectStateDir(process.cwd());
const gwOpts = () => ({ stateDir: stateHere(), ...(flag("--config") ? { config: flag("--config") } : {}), ...(flags.has("--no-code-map") ? { codeMap: false } : {}) });
/** In a folder an older cli-baton worked in without git, what `back`, `undo` and `changes` say (D-316), or null. */
const olderFolderSaid = async () => { const { defaultSharedDir } = await import("../src/state.js"), copies = olderFolderCopies(process.cwd(), defaultSharedDir()); return copies && olderFolderWords(process.cwd(), copies); };
const when = (ms) => (ms ? new Date(ms).toLocaleString() : "");

const HELP = `cli-baton: when your coding agent hits its usage limit, the task keeps going on your other agents.

The main path
  watch --install        once: from now on, notice when one of your agents hits its usage limit
  continue               carry on yourself in the next agent, with the handoff loaded (--show: preview it)
  relay --pickup [--verify "npm test"]
                         finish the session that just stopped, unattended, on a branch of its own
  relay "<goal>" [--verify "npm test"]
                         start a long task once and let it finish across your agents

Setting up
  setup                  first run: checks Node and your agents, offers the watcher and the in-agent skill
  doctor                 what is installed and signed in, and what each CLI version supports
  status                 which agents are ready, and which are waiting for a reset
  back                   back from your limit: what the other agent did here and what is left, in a few lines

  pause / resume         stop everything with its work saved (to play a game, say), and carry on later
  later "<task>"         save a task for usage that would go unused (with use-leftover on); later: the list
  settings               what cli-baton does on its own, and where each choice comes from (guide: a few questions)

More: cli-baton help relay   every relay option
      cli-baton help all     every command, including the experimental ones`;

const NOTIFY_SETUP = `No phone notifications are set up. The easy way: \`cli-baton notify setup\` (pick a service,
paste one thing, get a test message). Or set any of these environment variables (or the "notify"
section of a config file you name with --config), then run \`cli-baton notify --test\`:
  CLI_BATON_NTFY=https://ntfy.sh/<your-topic>
  CLI_BATON_TELEGRAM_TOKEN=<bot token>  and  CLI_BATON_TELEGRAM_CHAT=<chat id>
  CLI_BATON_DISCORD_WEBHOOK=https://discord.com/api/webhooks/<id>/<token>
  CLI_BATON_SLACK_WEBHOOK=https://hooks.slack.com/services/<…>
docs/TROUBLESHOOTING.md has the steps.`;

const HELP_RELAY = `cli-baton relay: start a long task once, or finish a walled session, across your agents

  relay "<goal>" [--verify "npm test"] [--on codex,claude] [--max-turns 30] [--max-hours 24]
  relay --pickup [--verify "npm test"] [--from claude|codex|agy|gemini|opencode|pi]
                         finish your latest session for this folder unattended, whichever agent it was in
                         (the task that was interrupted; --keep-going: then the rest you asked for)
                         start a long task once and let it finish across your agents: each turn goes
                         to the best ready agent (edits allowed) on a new branch, with a checkpoint
                         commit and your tests after every turn. At a usage limit the next agent
                         continues from the handoff; when all are at their limits it waits for the
                         earliest reset. Stops when the tests pass. --resume carries on after Ctrl-C.
           --review [--review-by codex] [--review-rounds 2]   when tests pass, a different agent
                         reviews the whole diff (fresh session, read-only); its issues are fixed first.
                         Done only with its approval of that exact commit; with none it ends
                         needs-review (exit 3), and rejected after the last round changes-requested
           What was asked is checked before done: a separate read-only session confirms each
                         request with a quote or a command, not just the tests (--no-verify-requirements
                         to skip; --verify-rounds <n> repair rounds, default 2; unproven: unverified, exit 4)
           --correct "<text>"    a correction to what was asked; it replaces the parts of an earlier request it is about (a done relay reopens)
           A brief goes with the first turn, a pickup and every switch: the project's conventions, the
                         other agent's instruction file, a checklist for what the task touches; a short,
                         vague goal is also read as concrete criteria by one cheap call (guidance only).
                         --show-brief prints it without running; --brief free (no call) | off, --no-brief
           --plan [--json]       what it would do (tests, setup, permissions, agent order, branch, worktree,
                         limits, --pr), with no model call and no change to the repo
           Exit codes: 0 done, 1 stuck or at a limit, 3 needs-review or changes-requested,
                         4 unverified, 5 paused or waiting for a reset (resume it)
           --supervise           restart the relay with --resume if its process dies before it finishes
           --max-cost <usd> | --max-tokens <n>   stop at a spending limit (kept across restarts)
           A new relay works in a worktree of its own (outside your checkout, on branch
                         baton/relay-<id>): your checkout and uncommitted edits are untouched, and
                         several relays can run at once. --in-place works on your checkout instead.
           --setup "<cmd>"       install step for a fresh worktree (default from the lock file: npm ci …; none to skip)
           --resume [--id <id>]  carry on; --id picks one when several relays can be resumed
           --check "<cmd>"       an acceptance check that must pass too (repeat for more); it should fail
                         before the change, and the files it names may not be changed by the agents
           --protect "<glob>"    files the agents must not change (tests/**, repeat for more)
           --permissions auto|full|safe  what agents may do without asking (default auto: each CLI
                         reviews risky commands itself; full: no prompts, no sandbox; safe: edits and tests)
           --hidden-check "<cmd>"  like --check, but never shown to the agents, and run only once
                         everything else passes, so work can't be shaped to it; keep its files
                         outside the repository (repeat for more)
           Automatic switching: an agent at its limit, or with no progress in 2 turns in a row
                         (--switch-after <n>; --no-switch keeps the same agent), hands the work to the
                         next agent. A turn starts on the next ready agent when the current one has
                         used 85% of a usage window it reports (--switch-at <percent>; 100: off).
                         The first agent is the one with the best track record on this kind of task
                         (fix, feature, refactor … per language). What the project taught
                         earlier agents (cli-baton lessons) goes to every agent. --no-learn: neither.
           Rollback: when two turns in a row change the same files and the same tests keep failing,
                         the relay's branch goes back to its best checkpoint so far (the discarded
                         commits stay under refs/baton/discarded/<relay>/<n>) and the next agent is
                         told what was tried. At most twice per relay; --no-rollback turns it off.
           --pr                  when the relay is done, push its work as one squashed commit on
                         baton/pr-<id> and open a draft pull request with gh (the relay's own branch
                         stays as it is); without --pr nothing is pushed
           A message on your phone when it is done, stuck, waiting for a reset or needs a review:
                         run \`cli-baton notify setup\` once (Telegram, Discord, Slack, ntfy …);
                         \`cli-baton notify --test\` sends a test message
           --clean-verify        before done, run setup, verify and checks again in a fresh checkout
           --allow-test-changes  accept work that changes what existing tests expect (by default
                         the original versions of any test file the work changed must still pass,
                         unless you asked for the change: "update the test for it")
           --ignore-failing-before  tests that already failed before the relay started aren't
                         part of the task: done doesn't wait for them and the agents leave them
                         alone (a test the goal names still counts); works with --resume too
           --no-project-checks   don't require the project's own checks besides its tests (a
                         typecheck or lint script, make lint, go vet) to pass at done; by default
                         those that pass before any change must still pass
           --keep-processes      report processes a turn leaves running (a dev server, a watcher)
                         instead of stopping them (Linux and macOS; not checked on Windows)
           --verify-timeout <min>  how long one run of the tests or a check may take (by default
                         three times the longest the first run took, never under 5 minutes; the
                         first run may take an hour). Tests run with CI=true, so a runner that
                         watches for changes runs once
           --no-update-branch    don't merge in changes made meanwhile to the branch the work goes
                         into; by default they are merged before done, and an agent resolves any
                         conflict, so the branch handed back merges cleanly
           Done means: verify and every check pass on a committed revision, no protected file changed,
                         at least as many tests pass as before any change (--no-baseline to skip), and
                         the original versions of any test file the work changed still pass, and
                         the project's own checks that passed before any change still pass.
  relay --queue tasks.json [--workers 2] [--verify "npm test"]
                         run several tasks, each a relay in its own worktree (the file: one task per
                         line, or a JSON array of {"goal", "verify"}). A task whose agents are
                         all at their limit frees its worker for the next task until the reset. At the
                         end, branches that would conflict (with yours or each other) are listed.
  relay --resume-all     resume every relay on this machine that a crash or reboot cut off
  relay --open-pr --id <id>
                         open the draft pull request for a done relay that ran without --pr

See docs/DONE.md for what "done" means.`;

const HELP_ALL = `cli-baton <command>

The main path: watch, continue, relay
  watch [--relay auto|"npm test"] [--log file]
                         notice when an agent hits its usage limit, even used directly (Claude Code, Codex,
                         Antigravity, Gemini CLI, OpenCode, Pi)
                         (from their own log records): cli-baton routes around it until the reset
                         and notifies you. --relay also starts \`relay --pickup\` in that folder (auto: the check the session
                         or project shows; with none, the work is checked against what you asked).
  watch --install [--relay auto|"npm test"] | --uninstall | --status
                         start watch at login (per user: Startup folder, LaunchAgent or systemd user unit)
  back [--json]          what the other agent did in this folder while you were at your limit, and what is
                         left (Claude Code is told the same on your first prompt in that session)
  pause                  stop every relay and queue, with its work saved, and start none until \`resume\`,
                         also after a restart of the computer
  resume                 lift the pause and carry on with what it stopped
  later ["<task>"] | later remove <n>
                         tasks for this project done on usage that would otherwise go unused (use-leftover
                         setting); with no task, the list and why nothing started
  continue [--on codex|claude|agy|gemini] [--from claude|codex|agy|gemini|opencode|pi] [--prompt "next step"]
                         pick up your latest session for this folder, whichever agent it was in: opens the
                         next agent in this terminal with the handoff loaded; run it again later to
                         carry on elsewhere (the history follows). --show: print the handoff only.
           --keep-going          don't stop after the interrupted task: go on with the rest of what
                         you asked for in that session (also with relay --pickup). Without it, the
                         agent finishes that one task and tells you what is still open.
           --print [--allow-edits] [--verify "npm test"]   one headless agent turn instead
           When the agent you're in stops at its usage limit, the next one opens with the
                         handoff by itself (--no-switch: just tell me).
           --file <export.json> --from opencode, --on pi|opencode: experimental (D-181)
           --no-code-map         (continue and relay) leave out the handoff's code map: the files
                         the session touched or named, with their top-level symbols (on in a git repo)
  relay "<goal>" [--verify "npm test"] [--on codex,claude] [--max-turns 30] [--max-hours 24]
  relay --pickup [--verify "npm test"] [--from claude|codex|agy|gemini|opencode|pi]
                         finish your latest session for this folder unattended, whichever agent it was in
                         (the task that was interrupted; --keep-going: then the rest you asked for)
                         start a long task once and let it finish across your agents: each turn goes
                         to the best ready agent (edits allowed) on a new branch, with a checkpoint
                         commit and your tests after every turn. At a usage limit the next agent
                         continues from the handoff; when all are at their limits it waits for the
                         earliest reset. Stops when the tests pass. --resume carries on after Ctrl-C.
           --review [--review-by codex] [--review-rounds 2]   when tests pass, a different agent
                         reviews the whole diff (fresh session, read-only); its issues are fixed first.
                         Done only with its approval of that exact commit; with none it ends
                         needs-review (exit 3), and rejected after the last round changes-requested
           What was asked is checked before done: a separate read-only session confirms each
                         request with a quote or a command, not just the tests (--no-verify-requirements
                         to skip; --verify-rounds <n> repair rounds, default 2; unproven: unverified, exit 4)
           --correct "<text>"    a correction to what was asked; it replaces the parts of an earlier request it is about (a done relay reopens)
           A brief goes with the first turn, a pickup and every switch: the project's conventions, the
                         other agent's instruction file, a checklist for what the task touches; a short,
                         vague goal is also read as concrete criteria by one cheap call (guidance only).
                         --show-brief prints it without running; --brief free (no call) | off, --no-brief
           --plan [--json]       what it would do (tests, setup, permissions, agent order, branch, worktree,
                         limits, --pr), with no model call and no change to the repo
           Exit codes: 0 done, 1 stuck or at a limit, 3 needs-review or changes-requested,
                         4 unverified, 5 paused or waiting for a reset (resume it)
           --supervise           restart the relay with --resume if its process dies before it finishes
           --max-cost <usd> | --max-tokens <n>   stop at a spending limit (kept across restarts)
           A new relay works in a worktree of its own (outside your checkout, on branch
                         baton/relay-<id>): your checkout and uncommitted edits are untouched, and
                         several relays can run at once. --in-place works on your checkout instead.
           --setup "<cmd>"       install step for a fresh worktree (default from the lock file: npm ci …; none to skip)
           --resume [--id <id>]  carry on; --id picks one when several relays can be resumed
           --check "<cmd>"       an acceptance check that must pass too (repeat for more); it should fail
                         before the change, and the files it names may not be changed by the agents
           --protect "<glob>"    files the agents must not change (tests/**, repeat for more)
           --permissions auto|full|safe  what agents may do without asking (default auto: each CLI
                         reviews risky commands itself; full: no prompts, no sandbox; safe: edits and tests)
           --hidden-check "<cmd>"  like --check, but never shown to the agents, and run only once
                         everything else passes, so work can't be shaped to it; keep its files
                         outside the repository (repeat for more)
           Automatic switching: an agent at its limit, or with no progress in 2 turns in a row
                         (--switch-after <n>; --no-switch keeps the same agent), hands the work to the
                         next agent. A turn starts on the next ready agent when the current one has
                         used 85% of a usage window it reports (--switch-at <percent>; 100: off).
                         The first agent is the one with the best track record on this kind of task
                         (fix, feature, refactor … per language). What the project taught
                         earlier agents (cli-baton lessons) goes to every agent. --no-learn: neither.
           Rollback: when two turns in a row change the same files and the same tests keep failing,
                         the relay's branch goes back to its best checkpoint so far (the discarded
                         commits stay under refs/baton/discarded/<relay>/<n>) and the next agent is
                         told what was tried. At most twice per relay; --no-rollback turns it off.
           --pr                  when the relay is done, push its work as one squashed commit on
                         baton/pr-<id> and open a draft pull request with gh (the relay's own branch
                         stays as it is); without --pr nothing is pushed
           A message on your phone when it is done, stuck, waiting for a reset or needs a review:
                         run \`cli-baton notify setup\` once (Telegram, Discord, Slack, ntfy …);
                         \`cli-baton notify --test\` sends a test message
           --clean-verify        before done, run setup, verify and checks again in a fresh checkout
           --allow-test-changes  accept work that changes what existing tests expect (by default
                         the original versions of any test file the work changed must still pass,
                         unless you asked for the change: "update the test for it")
           --ignore-failing-before  tests that already failed before the relay started aren't
                         part of the task: done doesn't wait for them and the agents leave them
                         alone (a test the goal names still counts); works with --resume too
           --no-project-checks   don't require the project's own checks besides its tests (a
                         typecheck or lint script, make lint, go vet) to pass at done; by default
                         those that pass before any change must still pass
           --keep-processes      report processes a turn leaves running (a dev server, a watcher)
                         instead of stopping them (Linux and macOS; not checked on Windows)
           --verify-timeout <min>  how long one run of the tests or a check may take (by default
                         three times the longest the first run took, never under 5 minutes; the
                         first run may take an hour). Tests run with CI=true, so a runner that
                         watches for changes runs once
           --no-update-branch    don't merge in changes made meanwhile to the branch the work goes
                         into; by default they are merged before done, and an agent resolves any
                         conflict, so the branch handed back merges cleanly
           Done means: verify and every check pass on a committed revision, no protected file changed,
                         at least as many tests pass as before any change (--no-baseline to skip), and
                         the original versions of any test file the work changed still pass, and
                         the project's own checks that passed before any change still pass.
  relay --queue tasks.json [--workers 2] [--verify "npm test"]
                         run several tasks, each a relay in its own worktree (the file: one task per
                         line, or a JSON array of {"goal", "verify"}). A task whose agents are
                         all at their limit frees its worker for the next task until the reset. At the
                         end, branches that would conflict (with yours or each other) are listed.
  relay --resume-all     resume every relay on this machine that a crash or reboot cut off
  relay --open-pr --id <id>
                         open the draft pull request for a done relay that ran without --pr

Setting up and checking
  setup [--yes] [--no-watch] [--no-skill]   first run: checks Node and your agents, offers the watcher and the in-agent skill
  settings [get <name> | set <name> <value> | reset [<name>] | guide] [--json]
                         takeover, agents, permissions, switch-at, token-limit, notify-on, quiet-hours,
                         screenshot, never-touch: each from a flag, the environment, the project's
                         clibaton.config.json, your own settings or the default, and which one it was.
                         A project file can make them stricter, never looser
  beta-check [--keep]    is this machine ready for the beta? git, doctor, then continue --show, a relay,
                         the dashboard and report in a temp folder with a fake agent; no model call
  doctor [--live]        environment checks and what each installed CLI version supports;
                         --live also makes one tiny real call per backend (uses quota); it also
                         reads the newest log of each agent (never changing it) and names
                         any kind of record cli-baton doesn't know yet, with the CLI version
  status                 target states (ready / cooling until … / unavailable) and aliases
  detect                 list the CLIs and API keys found on this machine, and the aliases built from them
  quota (or usage) [--cached] [--refresh-claude]   usage, resets and blocking windows per provider (Codex, Claude Code
                         and Antigravity asked live, no tokens; --refresh-claude: if Claude Code can't say, one tiny Claude call)
  upgrade [--check]      brings this install up to date (git pull for a script install or a
                         checkout, npm for a registry install), says what's new and restarts the watcher;
                         --check shows the steps only
  uninstall [--purge] [--yes] [--dry-run]
                         removes the watcher, the Claude Code hook, the command and the install
                         script's app folder; --purge also deletes the shared state. Projects'
                         .clibaton/ folders and a git checkout of your own are never touched
  help [relay|all]       the short help; \`help relay\` lists every relay option, \`help all\` every command
  report [--since 12h] [--json]   what happened while you were away: relays started, done, verified,
                         merged, stuck and needing you; tokens and API-price cost per agent; PRs opened
  feedback ["what happened"] [--save] [--out file]
                         a ready-to-paste issue body: your words, versions, agents, this folder's last
                         relay and the last crash, redacted; printed (or saved), never sent
  bug-report [--session id] [--last-crash] [--save] [--out file]
                         redacted diagnostic bundle for a bug report; printed first, never sent
  cooldowns clear [<target>]
  events [--follow] [--json] [--since <id>]   what relays did: started, turns, switches, needs you, done
  events --webhook <https url> [--remove] | --webhooks   signed POSTs of every event to a URL
  events --test-webhook <url>   send one signed test event to a saved webhook, to check the receiver
  notify [setup [<service>] | remove <service> | --test]
                         phone messages when a relay is done, stuck, waiting or needs a review: setup
                         picks a service (ntfy, Telegram, Discord, Slack, or Apprise if you have it),
                         takes what you paste and sends a test message, kept in a file only you can
                         read; without setup, which channels are set up; --test sends one to each

Experimental: these work, but may change or go away before 1.0
  hooks install|uninstall|status [--user]
                         opt-in Claude Code hook: when Claude hits its usage limit you get a desktop
                         notification to run \`cli-baton continue\`, and cli-baton routes around Claude
                         until the reset (default: this project's .claude/settings.local.json)
  run "<prompt>" [--model best] [--session id] [--agent [--allow-edits]] [--verify "npm test"] [--json]
                         one prompt with failover across your backends, streamed; an agent that hits
                         its limit mid-answer hands over to the next one (--no-switch to stop instead)
  models [--order a,b,c] [--skip x,y] [--reset]
                         the order your agents and models are used in (relay, continue, pickup),
                         and why; --order sets yours, --skip leaves some out, --reset goes back
  learn [--show | --reset]  what cli-baton learned from its relays: the best agent, model and brief
                         per kind of task (merged branches count most), and each checker's trust
  track-record [--reset] which agent finishes which kind of task on this machine (what relay and
                         continue learn from); counts only, no goals or code
  lessons [--add "<note>"] [--forget note|fix|command <n>] [--clear] [--json]
                         what this project has taught earlier agents (commands that work, conventions,
                         failures and their fixes, refused shortcuts); every later agent here gets it
  app [--port 0] [--no-open]
                         the app's page (what needs you, what is working or waiting, finished work)
                         in your browser, for macOS and Linux; runs until Ctrl-C
  dashboard [--port 4120] [--once|--text] [--json]
                         one local page for everything on this machine: running, waiting and
                         queued relays, each agent's state, limit and reset, spending, and every
                         task's verification result (--once prints it instead of serving it)
           --tailscale  also on your tailnet over HTTPS (tailscale serve, never funnel)
           --lan        also on this machine's private LAN address (plain http)
                         Both need a device to pair once with a code shown here (D-186).
  quota --serve [--port 4110]   local web view of the same, refreshed every minute
  queue add "<prompt>" [--model best] [--session id] [--below 90] | list | run [--wait] | remove <id>
                         run prompts when quota allows; waits out walls until the official reset
  serve [--port 4100] [--allow-agent]
                         OpenAI-compatible server on 127.0.0.1 (bearer token required)
  mcp [--allow-agent]    MCP server on stdio: baton_run, baton_handoff, baton_pickup, baton_history, baton_sessions, baton_status, baton_quota
  token                  print the server token (and where it is stored)
  memory status          state of CLAUDE.md / AGENTS.md / GEMINI.md vs .clibaton/memory.md
  memory render [--block] [--dry-run] [--tools claude,codex,gemini]
                         write the tool files from .clibaton/memory.md (never overwrites hand-written files)
  hist <session> [N | from to | --grep text] [--json]
                         every exact turn of a session: the prompts, one turn in full, a range, or a
                         search; <session> is latest, a cli-baton id, or a Claude Code / Codex id or its start
  install-skill [--for claude,codex] [--uninstall]
                         a skill (and a /baton command) in Claude Code and Codex, so "continue my last
                         session with cli-baton" or "finish this unattended" works inside them
  sessions list | show <id> | handoff <id> | delete <id>
  sessions export <id> [--out file] [--strip-paths]   write a cli-baton/session/1 file
  sessions import <file> [--from claude|codex|gemini|opencode|pi] [--id name]
                         import a session file, or convert a Claude Code / Codex session log
                         (Pi's session file and \`opencode export <id>\` are experimental)
  sessions validate <file>                            check a file against the session format

Common: --config <file>   (default: ./clibaton.config.{json,yaml} or auto-detect)   --version   --help
        --permissions auto|full|safe   what editing agents may do without asking (default auto):
                         auto: Claude Code's auto mode and Codex's automatic review approve routine
                           commands and refuse risky ones (a check, not a sandbox); other CLIs as safe
                         full: no permission prompts, any command, no sandbox (also --full-access)
                         safe: edits, the project's tests and read-only git (also --safe-permissions)
                         (also: CLI_BATON_PERMISSIONS, or \`cli-baton settings set permissions <mode>\`;
                         a project's config file can choose a stricter mode, never a looser one)`;

/** Asks a yes/no question on a terminal; anything but y/yes is no. Without a terminal, the default. */
async function ask(question, dflt = false) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return dflt;
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim()); } finally { rl.close(); }
}

/** Every setting here (D-266): this command's flags, the environment, this folder's project file, yours. */
async function settingsHere(extra = {}) {
  const st = await import("../src/settings.js");
  const proj = await st.readProjectSettings(process.cwd());
  const startup = (await import("../src/autostart.js")).startsRelays();
  return { st, proj, broken: st.settingsBroken(), rows: st.resolveSettings({ startup, flags: { ...(FLAG_PERMISSIONS ? { permissions: FLAG_PERMISSIONS } : {}), ...extra }, ...proj }) };
}

/** After takeover was turned on in settings: the hook that stops Claude Code's own restart, and the watcher. */
async function takeoverTurnedOn() {
  const said = await (await import("../src/settings.js")).takeoverReady(process.env, SELF);
  if (said) console.log(said);
}

/** Paused is said wherever someone looks why nothing happens (D-287). */
async function sayPaused() {
  const { pausedSince } = await import("../src/pause.js"), { defaultSharedDir } = await import("../src/state.js");
  const at = pausedSince(defaultSharedDir());
  if (at) console.log(`! cli-baton is paused since ${when(at)}: it starts nothing until \`${SELF} resume\`.\n`);
}

async function main() {
  // Only the tests set this: a crash on purpose, to check what a tester sees (D-210).
  if (cmd === "__crash" && process.env.CLI_BATON_TEST_CRASH === "1") {
    const code = process.env.CLI_BATON_TEST_CRASH_CODE;
    if (code) throw Object.assign(new Error(`${code}: a deliberate failure for the test, open`), { code, syscall: "open", path: `${process.cwd()}/project/.clibaton` });
    throw new TypeError(`a deliberate crash for the test (${process.env.CLI_BATON_TEST_CRASH_DETAIL ?? ""})`);
  }
  // First run: one line pointing at `setup`, on a terminal only, until setup has run once.
  if (process.stdout.isTTY && !["setup", "help", "--help", "-h", "version", "--version", "-v", "wall", "mcp", "uninstall", "upgrade"].includes(cmd) && !process.env.CLI_BATON_NO_TIP) {
    try { const ins = await import("../src/install.js"); if (!ins.setupDone()) console.error("Tip: run `cli-baton setup` once to check your agents and start the watcher.\n"); } catch { /* never block a command on the tip */ }
  }
  // `<command> --help` shows that command's help and does nothing else (found for real, D-222:
  // `continue --help` ran a real agent turn, and `relay --help` failed with "usage").
  if ((flags.has("--help") || rest.includes("-h")) && !["help", "--help", "-h"].includes(cmd)) {
    const text = cmd === "relay" ? HELP_RELAY : commandHelp(HELP_ALL, cmd);
    console.log(text || `No help for "${cmd}". \`cli-baton help all\` lists every command.`);
    return text ? 0 : 2;
  }
  { const bad = numberProblem(rest); if (bad) { console.error(bad); return 2; } }
  // A misspelled option is an error, not ignored (D-218): `continue --shwo` ran a real agent turn.
  // relay, dashboard and app check their own lists below.
  if (!["relay", "dashboard", "app", "help", "--help", "-h", "version", "--version", "-v", "__crash"].includes(cmd) && /^[a-z][\w-]*$/.test(cmd) && SELF_SOURCE.includes(`case "${cmd}":`)) {
    // Options read outside the command's own block: hist's are parsed in history.js; `report --save`
    // goes on as `bug-report`.
    const extra = { hist: ["--grep", "--json"], report: [...commandOptions(SELF_SOURCE, HELP, "bug-report")] }[cmd] ?? [];
    const bad = unknownOptions(rest, new Set([...commandOptions(SELF_SOURCE, HELP, cmd), ...extra]), cmd);
    if (bad) { console.error(bad); return 2; }
  }
  // A Mac without Apple's command line tools: /usr/bin/git would open Apple's install window at every call (D-393).
  if (process.platform === "darwin") { try { (await import("../src/mac-git.js")).guardAppleGit(); } catch { /* never block a command on it */ } }
  // The Mac app starts dashboard and watch with CLI_BATON_PARENT_PID (D-390): when the app ends, also when it is
  // killed, they end too, as Windows' job object does for its app. It is taken out of the environment at once, so a
  // relay either of them starts carries on after the app, as a task should.
  if (process.env.CLI_BATON_PARENT_PID && ["dashboard", "watch"].includes(cmd)) {
    const parent = Number(process.env.CLI_BATON_PARENT_PID);
    delete process.env.CLI_BATON_PARENT_PID;
    if (parent > 1) setInterval(() => { try { process.kill(parent, 0); } catch (e) { if (e.code !== "EPERM") process.exit(0); } }, 2000).unref();
  }
  switch (cmd) {
    case "setup": {
      const ins = await import("../src/install.js");
      const auto = await import("../src/autostart.js");
      // The install scripts record how they installed this copy; upgrade and uninstall go by it.
      if (flag("--record-install")) { ins.writeMarker(flag("--record-install"), { ref: flag("--ref", null), repo: flag("--repo", null), prefix: flag("--prefix", null) }); return 0; }
      const gw = await createGateway({ ...gwOpts(), stateDir: false });
      const plan = auto.loginItem({});
      const before = auto.loginItemStatus(plan).installed;
      const { signInStatus } = await import("../src/probe.js");
      const detected = await Promise.all(gw.detected.map(async (d) => (d.found ? { ...d, ...(await signInStatus(d.adapter, gw.config.targets[d.targets[0]]?.bin, process.env)) } : d)));
      const order = (await import("../src/model-order.js")).readModelOrder({ sharedDir: (await import("../src/state.js")).defaultSharedDir() });
      const r = ins.setupReport({ detected, watcherInstalled: before, git: ins.hasGit(), order, targets: gw.config.targets });
      await gw.close();
      console.log(`cli-baton ${ins.installInfo().version}\n`);
      for (const l of r.lines) console.log(l);
      let watcher = before;
      if (!before && r.ready && !flags.has("--no-watch")) {
        const yes = flags.has("--yes") || await ask("\nStart the watcher at login, so a usage limit is noticed without you?");
        if (yes) {
          const res = auto.installLoginItem(plan);
          watcher = true;
          console.log(`✓ watcher installed (${res.file}); it starts at every login${res.warning ? `\n! starting it now failed: ${res.warning}` : ""}`);
          const { defaultSharedDir } = await import("../src/state.js");
          const said = auto.describeWatcher(await auto.freshWatcher(plan, defaultSharedDir()));
          if (said) console.log(said);
        }
      }
      // The one choice people make once (D-271): asked on a terminal only, never with --yes, so a scripted
      // setup does what it always did. No is the default.
      if (watcher && !flags.has("--yes") && process.stdin.isTTY && process.stdout.isTTY) {
        const st = await import("../src/settings.js");
        if (st.settingsBroken()) console.log(`\n! ${st.settingsBroken()}`);
        else if (!st.settingValue("takeover", { startup: (await import("../src/autostart.js")).startsRelays() }).value && await ask("\nWhen one of your agents stops at its usage limit, should cli-baton finish the task by itself on your other agents? (you can change it later: cli-baton settings)")) {
          st.setUserSetting("takeover", "on");
          console.log("✓ takeover is on: at a limit, the watcher starts a relay to finish the task.");
          await takeoverTurnedOn();
        }
      }
      // A skill in Claude Code and Codex, so "continue my last session" works inside them (D-180).
      if (!flags.has("--no-skill")) {
        const sk = await import("../src/skill-install.js");
        const { defaultSharedDir } = await import("../src/state.js");
        const pending = sk.plan(process.env, { self: SELF }).filter((it) => !existsSyncSafe(it.file));
        if (pending.length && (flags.has("--yes") || await ask(`\nAdd a cli-baton skill to ${[...new Set(pending.map((p) => (p.agent === "claude" ? "Claude Code" : "Codex")))].join(" and ")}, so you can say "continue my last session" inside them? (it costs nothing until used)`))) {
          console.log(sk.describeInstall(sk.installSkill({ stateDir: defaultSharedDir(), self: SELF })));
        }
      }
      ins.markSetupDone();
      const next = r.next.filter((n) => !(watcher && n.includes("watch --install")));
      console.log(`\n${r.ready ? "Ready." : "Not ready yet."} Next:`);
      for (const n of next) console.log(`  - ${n}`);
      return r.nodeOk ? 0 : 1;
    }
    case "install-skill": {
      // Pick up a session from inside Claude Code or Codex, in plain words (D-180).
      const sk = await import("../src/skill-install.js");
      const { defaultSharedDir } = await import("../src/state.js");
      if (flags.has("--uninstall")) {
        const r = sk.uninstallSkill({ stateDir: defaultSharedDir() });
        for (const f of r.removed) console.log(`removed ${f}`);
        for (const f of r.kept) console.log(`kept ${f}: it was edited since cli-baton installed it`);
        if (!r.removed.length && !r.kept.length) console.log("Nothing to remove: no cli-baton skill is installed.");
        return 0;
      }
      const agents = flag("--for")?.split(",").map((x) => x.trim()).filter(Boolean);
      const r = sk.installSkill({ stateDir: defaultSharedDir(), self: SELF, agents });
      console.log(sk.describeInstall(r));
      return r.refused.length ? 1 : 0;
    }
    case "upgrade": {
      const ins = await import("../src/install.js");
      const info = ins.installInfo();
      const plan = ins.upgradePlan(info, { ref: flag("--ref", null) }), from = ins.commitOf(info.appDir);
      console.log(`cli-baton ${info.version} (${info.method === "script" ? `installed by the install script in ${info.appDir}` : info.method === "git" ? `git checkout in ${info.appDir}` : info.method})`);
      if (plan.note) console.log(plan.note);
      if (!plan.steps.length) return 0;
      if (flags.has("--check") || flags.has("--dry-run")) { for (const s of plan.steps.filter((x) => !x.quiet)) console.log(`  would run: ${s.cmd.join(" ")}${s.cwd ? `   (in ${s.cwd})` : ""}   # ${s.why}`); return 0; }
      for (const s of plan.steps) {
        if (!s.quiet) console.log(`→ ${s.why}: ${s.cmd.join(" ")}`);
        const r = ins.runStep(s);
        if (!r.ok) { console.error(`✗ failed${r.detail ? `:\n${r.detail}` : ""}\nNothing after this step ran. Your installed version still works.`); return 1; }
      }
      if (info.appDir) ins.writeMarker(info.appDir, {}, Date.now());
      const now = ins.installInfo(), to = ins.commitOf(info.appDir), news = ins.whatsNew(info.appDir, from, to);
      // The version number stays the same between releases, so it can't say whether anything changed (D-234).
      if (from && from === to) console.log(`✓ already on the newest cli-baton (${now.version}, ${to.slice(0, 7)})`);
      else console.log(`✓ cli-baton ${info.version === now.version ? now.version : `${info.version} → ${now.version}`}${to ? ` (${to.slice(0, 7)})` : ""}${news.length ? `. New since yours:\n${news.slice(0, 8).map((n) => `  - ${n}`).join("\n")}${news.length > 8 ? `\n  … and ${news.length - 8} more` : ""}` : ""}`);
      // The rest is up to the new code: this process still runs the old one.
      const { spawnSync } = await import("node:child_process");
      const r = spawnSync(process.execPath, [process.argv[1], "watch", "--refresh"], { encoding: "utf8", timeout: 60000, windowsHide: true });
      if (r.status === 0 && r.stdout.trim()) console.log(r.stdout.trimEnd());
      return 0;
    }
    case "uninstall": {
      const ins = await import("../src/install.js");
      const auto = await import("../src/autostart.js");
      const w = await import("../src/wall.js");
      const info = ins.installInfo();
      const plan = auto.loginItem({});
      const hookFile = w.settingsPath({ user: true });
      const sk = await import("../src/skill-install.js");
      const { defaultSharedDir } = await import("../src/state.js");
      const sharedDir = defaultSharedDir();
      const { rmSync } = await import("node:fs");
      const { dirname } = await import("node:path");
      const p = ins.uninstallPlan(info, { purge: flags.has("--purge"), sharedDir, loginItemFile: plan.file, hookFile: w.hookStatus({ file: hookFile }) || w.hookStatus({ file: hookFile, restart: true }) || w.hookStatus({ file: hookFile, handover: true }) ? hookFile : null, codexHookFile: w.hookStatus({ file: w.codexHooksPath(), handover: true }) ? w.codexHooksPath() : null, skillFiles: sk.installedSkillFiles(sharedDir) });
      if (info.method === "npx") { console.log("This is a temporary npx copy: there is nothing installed to remove."); }
      console.log(p.steps.length ? "This removes:" : "Nothing to remove.");
      for (const s of p.steps) console.log(`  - ${s.why}${s.path ? `: ${s.path}` : s.cmd ? `: ${s.cmd.join(" ")}` : ""}`);
      console.log("It keeps:");
      for (const k of p.kept) console.log(`  - ${k}`);
      if (!p.steps.length) return 0;
      if (flags.has("--dry-run")) return 0;
      if (!flags.has("--yes") && !await ask("\nGo ahead?")) { const asked = process.stdin.isTTY && process.stdout.isTTY; console.log(asked ? "Nothing removed." : "Nothing removed: there is no terminal here to ask in. To remove it, run: cli-baton uninstall --yes"); return asked ? 0 : 1; }
      let bad = 0;
      // On Windows the command is removed after cli-baton exits, and the app folder it links to after that.
      const deferred = process.platform === "win32" && p.steps.some((s) => s.afterExit) ? p.steps.find((s) => s.kind === "dir" && s.path === info.appDir) : null;
      for (const s of p.steps) {
        let r;
        if (s === deferred) r = { ok: true, later: true };
        else if (s.afterExit && deferred) r = ins.runStep(s, { thenRemove: [deferred.path] });
        else if (s.kind === "login-item") {
          auto.uninstallLoginItem(plan);
          const said = auto.describeStop(await auto.stopWatcher(sharedDir));
          if (said) console.log(`  ${said}`);
          // The watcher's log, and its folder when that's cli-baton's own and now empty (D-212).
          try { rmSync(plan.log, { force: true }); } catch { /* in use or gone */ }
          if (/[\\/]cli-baton$/.test(dirname(plan.log))) ins.removeIfEmpty(dirname(plan.log));
          r = { ok: !auto.loginItemStatus(plan).installed, detail: "" };
        }
        else if (s.kind === "skills") { const res = sk.uninstallSkill({ stateDir: sharedDir }); r = { ok: true, detail: "" }; for (const f of res.kept) console.log(`  kept ${f}: it was edited since cli-baton installed it`); }
        else if (s.kind === "hook") { w.uninstallHook({ file: s.path }); w.uninstallHook({ file: s.path, restart: true }); w.uninstallHook({ file: s.path, handover: true }); r = { ok: true }; }
        else r = ins.runStep(s);
        console.log(`${r.ok ? "✓" : "✗"} ${s.why}${r.later ? " (a moment after this command exits)" : ""}${r.ok || !r.detail ? "" : `: ${r.detail}`}`);
        if (!r.ok) bad++;
      }
      return bad ? 1 : 0;
    }
    case "hooks": {
      const w = await import("../src/wall.js");
      const file = w.settingsPath({ user: flags.has("--user") });
      const sub = positional[0] ?? "status";
      if (!["install", "uninstall", "status"].includes(sub)) { console.error(`unknown hooks command ${sub}: install, uninstall or status`); return 2; }
      if (sub === "install") {
        const r = w.installHook({ file, command: w.hookCommand(), matcher: flag("--matcher", "rate_limit") });
        console.log(r.added ? `Installed the cli-baton StopFailure hook in ${file}.\nWhen Claude Code hits its usage limit, you'll get a notification to run \`${SELF} continue\`. Remove it with \`cli-baton hooks uninstall${flags.has("--user") ? " --user" : ""}\`.` : `Already installed in ${file}.`);
      } else if (sub === "uninstall") {
        const r = w.uninstallHook({ file });
        console.log(r.removed ? `Removed the cli-baton hook from ${file}.` : `No cli-baton hook in ${file}.`);
      } else console.log(`${w.hookStatus({ file }) ? "installed" : "not installed"}: ${file}`);
      return 0;
    }
    case "wall": {
      // Run by the Claude Code StopFailure hook with the event JSON on stdin.
      const w = await import("../src/wall.js");
      let input = {};
      try { input = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { /* no or bad input: nothing to do */ }
      const gw = await createGateway({ ...gwOpts(), cwd: input.cwd ?? process.cwd(), stateDir: input.cwd ? projectStateDir(input.cwd) : stateHere() });
      try {
        const r = await w.handleWall(gw, input);
        if (r.output) process.stdout.write(r.output);
      } finally { await gw.close(); }
      return 0;
    }
    case "continue": {
      const { continueSession } = await import("../src/continue.js");
      const gw = await createGateway(gwOpts());
      try {
        // Interactive by default in a terminal; --print (or no terminal, e.g. in scripts) runs headless.
        const interactive = !flags.has("--print") && Boolean(process.stdin.isTTY && process.stdout.isTTY);
        // Said when there's no terminal, so it isn't a surprise that an agent works here on its own (D-216).
        if (!interactive && !flags.has("--print") && !flags.has("--show")) console.error("No terminal here, so `continue` runs the next agent headless: one turn, working in this folder. (In a terminal it opens the agent for you; --show only previews the handoff.)");
        await continueSession(gw, { cwd: process.cwd(), from: flag("--from"), file: flag("--file"), on: flag("--on"), prompt: flag("--prompt"), show: flags.has("--show"), keepGoing: flags.has("--keep-going"), brief: flags.has("--no-brief") ? "off" : flag("--brief"), fresh: flags.has("--fresh"), verify: flag("--verify"), allowEdits: flags.has("--allow-edits"), interactive,
          autoSwitch: !flags.has("--no-switch"), notify: async (n) => (await import("../src/wall.js")).desktopNotify(n) });
      } finally { await gw.close(); }
      return 0;
    }
    case "watch": {
      const auto = await import("../src/autostart.js");
      const verify = flag("--relay");
      // `upgrade` runs this with the new code: the hook an older install lacks, and the watcher on this version (D-234).
      if (flags.has("--refresh")) {
        const { defaultSharedDir } = await import("../src/state.js");
        const plan = auto.loginItem({});
        if (!auto.loginItemStatus(plan).installed) return 0;
        const w = await import("../src/wall.js"), command = w.restartHookCommand();
        if (command && readFileSync(plan.file, "utf8").includes("--relay")) {
          try { const h = w.installHook({ file: w.settingsPath({ user: true }), command, restart: true }); if (h.added) console.log(`✓ added a hook in ${h.file}: Claude Code no longer restarts work a relay took over`); } catch (e) { console.log(`! could not add the hook to Claude Code's settings: ${e.message}`); }
        }
        const said = auto.describeWatcher(await auto.freshWatcher(plan, defaultSharedDir()));
        if (said) console.log(said);
        return 0;
      }
      if (flags.has("--install") || flags.has("--uninstall") || flags.has("--status")) {
        const plan = auto.loginItem({ args: verify ? ["--relay", verify] : [] });
        if (flags.has("--install")) {
          const r = auto.installLoginItem(plan);
          console.log(`watch will start at login: ${r.file}\nlog: ${r.log}${r.warning ? `\nnote: ${r.warning}` : ""}\nRemove with: ${SELF} watch --uninstall`);
          // One place says whether it takes over: the setting. It said "off" after this turned it on (D-289).
          const st = await import("../src/settings.js");
          if (verify) try { st.setUserSetting("takeover", "on"); } catch (e) { console.error(`note: ${e.message}`); }
          console.log(st.settingValue("takeover", { startup: Boolean(verify) }).value
            ? `At a limit it finishes the task by itself: takeover is on. Turn that off with: ${SELF} settings set takeover off`
            : `At a limit it tells you. To have it finish the task by itself: ${SELF} settings set takeover on`);
          // Claude Code goes on by itself at the reset, also with work a relay already took over (D-230).
          if (verify) {
            const w = await import("../src/wall.js"), command = w.restartHookCommand();
            if (command) {
              const h = w.installHook({ file: w.settingsPath({ user: true }), command, restart: true });
              console.log(`Claude Code restarts a task by itself when its limit resets. ${h.added ? "Added a hook" : "A hook"} in ${h.file} ${h.added ? "that " : ""}stops that for work a relay took over.`);
            }
          }
          const { defaultSharedDir } = await import("../src/state.js");
          const said = auto.describeWatcher(await auto.freshWatcher(plan, defaultSharedDir()));
          if (said) console.log(said);
        } else if (flags.has("--uninstall")) {
          const r = auto.uninstallLoginItem(plan);
          { const w = await import("../src/wall.js"), file = w.settingsPath({ user: true }); if (w.uninstallHook({ file, restart: true }).removed) console.log(`Removed the restart hook from ${file}.`); }
          { const w = await import("../src/wall.js"); for (const file of [w.settingsPath({ user: true }), w.codexHooksPath()]) { try { if (w.uninstallHook({ file, handover: true }).removed) console.log(`Removed the hand-over hook from ${file}.`); } catch { /* left as it was */ } } }
          console.log(r.removed ? `Removed ${r.file}.` : `Not installed (${r.file}).`);
          const { defaultSharedDir } = await import("../src/state.js");
          const said = auto.describeStop(await auto.stopWatcher(defaultSharedDir()));
          if (said) console.log(said);
        } else {
          const st = auto.loginItemStatus(plan);
          console.log(`${st.installed ? "starts at login" : "not installed"}: ${st.file}${st.installed ? `\nlog: ${st.log}` : ""}`);
          const { defaultSharedDir } = await import("../src/state.js");
          const now = auto.watcherStatus(plan, defaultSharedDir());
          if (st.installed || now.running) console.log(now.line);
          const { pausedSince } = await import("../src/pause.js"), since = pausedSince(defaultSharedDir());
          if (since) console.log(`paused since ${when(since)}: it starts nothing until \`cli-baton resume\``);
        }
        return 0;
      }
      const { watchWalls, actOnWall, relayRefusal, startWhenQuiet, waitingToStart } = await import("../src/watch.js");
      const { readRelay, relayActive } = await import("../src/relay.js");
      const { desktopNotify } = await import("../src/wall.js");
      const { defaultSharedDir } = await import("../src/state.js");
      const { spawn } = await import("node:child_process");
      const { openSync, closeSync, existsSync, statSync, mkdirSync, appendFileSync } = await import("node:fs");
      const { join, dirname } = await import("node:path");
      const logFile = flag("--log");
      if (logFile) {
        mkdirSync(dirname(logFile), { recursive: true });
        const out = (s) => { try { appendFileSync(logFile, `${new Date().toISOString()} ${s}\n`); } catch { /* keep watching */ } };
        console.log = (...a) => out(a.join(" "));
        console.error = (...a) => out(a.join(" "));
      }
      const upSince = Date.now(), relays = new Set(); // the relays this watcher started that still run
      const mine = (child) => { relays.add(child); child.on("exit", () => relays.delete(child)); child.on("error", () => relays.delete(child)); };
      const lock = auto.takeWatchLock(defaultSharedDir());
      if (!lock.ok) { console.log(`watch is already running (pid ${lock.pid}); nothing to do.`); return 0; }
      const gw = await createGateway(gwOpts());
      // Whether finished relays' branches were merged since (D-178): what cli-baton learns from.
      try { const { checkMerges } = await import("../src/learn.js"); await checkMerges(gw); } catch { /* learning never stops the watch */ }
      // Started at login, maybe after a reboot that cut relays off: resume them before watching.
      const { pausedSince } = await import("../src/pause.js");
      const paused = () => pausedSince(defaultSharedDir());
      if (paused()) console.log("cli-baton is paused: watching, but starting nothing until `cli-baton resume`.");
      else try { await resumeCutOffRelays(mine); } catch (e) { console.error(`watch: could not resume cut-off relays: ${e.message}`); }
      const { toldToStop } = await import("../src/stopped-sessions.js");
      // Whether a wall starts a relay (D-266): --relay when the watcher was started with it, else your
      // takeover setting, read at every wall so that a change applies at once. A project's file can turn it
      // off for its folder, never on; never-touch folders get none.
      const settingsLib = await import("../src/settings.js"), { findConfigFile } = await import("../src/config.js"), YAML = (await import("yaml")).default;
      // The startup entry's --relay is a choice made at install, below your settings; typed by hand, it is a
      // flag and wins (D-289). Only the startup entry logs to a file.
      // Started without --relay (as the app starts it), it reads the start at login at every wall, so it does what
      // the first start and Settings show (D-341).
      const atLogin = flag("--log") != null, { startsRelays } = await import("../src/autostart.js");
      const how0 = () => ({ startup: verify ? atLogin : startsRelays(), flags: verify && !atLogin ? { takeover: "on" } : {} });
      const relayFor = (wall) => {
        const proj = wall.cwd ? settingsLib.readProjectSettingsSync(wall.cwd, { yaml: YAML, findConfigFile }) : {};
        const broken = settingsLib.settingsBroken();
        if (broken) { console.log(`  no relay in ${wall.cwd}: ${broken}`); return null; }
        const rows = settingsLib.resolveSettings({ ...how0(), ...proj });
        const value = (n) => rows.find((r) => r.name === n).value;
        const nt = wall.cwd && settingsLib.insideNeverTouch(wall.cwd, settingsLib.neverTouch(value("never-touch")).folders);
        if (nt) { console.log(`  no relay in ${wall.cwd}: it is in ${nt}, which your never-touch setting keeps cli-baton out of`); return null; }
        if (value("takeover")) return verify ?? "auto";
        const from = rows.find((r) => r.name === "takeover").from;
        if (verify) console.log(`  no relay in ${wall.cwd}: takeover is off (${from === "user" ? "your settings" : from === "project" ? "this project's file" : from})`);
        return null;
      };
      const { relayPlace } = await import("../src/continue.js");
      const startRelayWith = (verify) => (wall) => {
        if (paused()) { console.log(`  no relay in ${wall.cwd}: cli-baton is paused. When you want it finished: cli-baton resume, then cli-baton relay --pickup there`); return false; }
        if (wall.file && toldToStop(wall.file, wall.tool)) { console.log(`  no relay in ${wall.cwd}: the last thing you typed in that session was to stop. To finish it anyway: cli-baton relay --pickup`); return false; }
        const place = relayPlace(wall.cwd, { from: wall.tool, file: wall.file ?? null }).cwd ?? wall.cwd; // a project inside the folder it was opened in
        const { fd: log, path: logPath, shown } = openRelayLog(place);
        const from = statSync(logPath).size;
        // The very session that hit the limit, not the folder's newest one (D-227).
        const child = spawn(process.execPath, [process.argv[1], "relay", "--pickup", "--supervise", "--from", wall.tool, ...(wall.file ? ["--file", wall.file] : []), "--verify", verify], { cwd: place, stdio: ["ignore", log, log], detached: true, windowsHide: true });
        closeSync(log);
        mine(child);
        // A relay that can't start says why only in its log, which nobody is reading.
        child.on("error", (e) => console.error(`watch: could not start a relay: ${e.message}`));
        child.on("exit", (code) => {
          if (!code) return;
          let refused = null;
          try { refused = relayRefusal(readFileSync(logPath).subarray(from).toString("utf8")); } catch { /* the log is gone */ }
          if (!refused) return;
          const message = `${refused.why}. Nothing was changed. Carry on yourself with: cli-baton continue (in ${wall.cwd})`;
          desktopNotify({ title: "cli-baton could not take over", message });
          console.log(`  no relay: ${message}${refused.hint ? `\n  hint: ${refused.hint}` : ""}`);
        });
        child.unref();
        console.log(`  started relay (pid ${child.pid}) in ${place}; log: ${shown}`);
        return true;
      };
      // A warning before the limit (D-269): at your switch-at percent, once per window, with the time left
      // when the pace tells. It never stops or changes your session.
      const soonLib = await import("../src/limit-soon.js"), notifyLib = await import("../src/notify.js");
      const quotaLib = await import("../src/quota.js");
      const soon = soonLib.soonWatcher({
        threshold: () => settingsLib.settingValue("switch-at").value,
        // A relay's own agents switch by themselves: in its worktree, or in a folder a relay is working in.
        skip: (u) => Boolean(u.cwd) && (Boolean(settingsLib.insideNeverTouch(u.cwd, [join(defaultSharedDir(), "worktrees")])) || relayActive(readRelay({ stateDir: projectStateDir(u.cwd) }))),
        warn: (x) => {
          const rows = settingsLib.resolveSettings({ ...how0(), ...(x.cwd ? settingsLib.readProjectSettingsSync(x.cwd, { yaml: YAML, findConfigFile }) : {}) }), value = (n) => rows.find((r) => r.name === n).value;
          const m = soonLib.soonMessage(x, { takeover: value("takeover") });
          desktopNotify(m);
          console.log(`${new Date().toLocaleTimeString()}  ${m.message}`);
          if (notifyLib.allowedNow("limit-soon", { notifyOn: new Set(value("notify-on")), quiet: value("quiet-hours") })) {
            notifyLib.sendNotification({ project: x.cwd ? String(x.cwd).split(/[\\/]/).filter(Boolean).at(-1) : "your session", status: "limit-soon", summary: m.message }, { config: gw.notifyConfig, saved: notifyLib.readSavedChannels(), dedupeDir: defaultSharedDir() })
              .then((rs) => { for (const r of rs) if (!r.ok) console.error(`watch: the ${r.channel} message failed (${r.error})`); }, () => {});
          }
        }
      });
      const claudeSeen = new Map(); // file → when its session was last checked against cli-baton's reading of Claude
      // Claude Code's own usage, asked for free every 5 minutes while one of its sessions is at work (D-318).
      // The readings are filed under the Claude targets' provider: looking under "anthropic" found none.
      // Hand over before the limit (D-319): a second watch of the same readings, at your hand-over-at percent.
      const ho = await import("../src/hand-over.js"), hoDir = ho.handOverDir(defaultSharedDir());
      const handSettings = (cwd) => { const rows = settingsLib.resolveSettings({ ...how0(), ...(cwd ? settingsLib.readProjectSettingsSync(cwd, { yaml: YAML, findConfigFile }) : {}) }); return (n) => rows.find((r) => r.name === n).value; };
      const handSaid = new Set();
      // A relay's own agents aren't you: in its worktree, or in a folder a relay is working in.
      const skipOwn = (cwd) => Boolean(settingsLib.insideNeverTouch(cwd, [join(defaultSharedDir(), "worktrees")])) || relayActive(readRelay({ stateDir: projectStateDir(cwd) }));
      const hand = soonLib.soonWatcher({
        threshold: () => { const v = handSettings(null); return v("hand-over") === "off" ? 100 : v("hand-over-at"); },
        skip: (u) => Boolean(u.cwd) && (Boolean(settingsLib.insideNeverTouch(u.cwd, [join(defaultSharedDir(), "worktrees")])) || relayActive(readRelay({ stateDir: projectStateDir(u.cwd) }))),
        warn: (x) => { handOver(x).catch((e) => console.error(`watch: hand-over: ${e.message}`)); }
      });
      // A window of one model (Claude's seven_day_<model>) says nothing about the model this session uses (D-301).
      const feed = (u) => { soon.sweep(); soon.feed(u); hand.sweep(); hand.feed({ ...u, windows: u.windows.filter((x) => !/^seven_day_/.test(x.name)) }); };
      const handOver = async (x) => {
        const value = handSettings(x.cwd), mode = value("hand-over");
        const nt = x.cwd && settingsLib.insideNeverTouch(x.cwd, settingsLib.neverTouch(value("never-touch")).folders);
        const room = mode === "off" || nt ? null : await ho.roomElsewhere(gw, x.tool, { limit: value("hand-over-at") });
        const d = nt ? { act: null, why: `it is in ${nt} (never-touch)` } : ho.handOverDecision({ mode, takeover: value("takeover"), room, sessionId: x.sessionId, hook: await settingsLib.handOverHookReady(x.tool), paused: Boolean(paused()) });
        if (!d.act) { const k = `${x.tool}|${x.cwd}|${d.why}`; if (!handSaid.has(k)) { handSaid.add(k); console.log(`${new Date().toLocaleTimeString()}  no hand-over from ${x.tool}${x.cwd ? ` in ${x.cwd}` : ""}: ${d.why}; the warning stands.`); } return; }
        const rec = ho.offerHandOver(hoDir, x, { mode: d.act, room });
        if (!rec) return;
        const m = ho.handOverMessage(rec, { room });
        desktopNotify(m);
        console.log(`${new Date().toLocaleTimeString()}  ${m.message}`);
        // The button goes with "ask" even outside notify-on: without it the choice can't be made from the phone.
        if (d.act === "ask" || notifyLib.allowedNow("limit-soon", { notifyOn: new Set(value("notify-on")), quiet: value("quiet-hours") })) {
          const pb = await import("../src/phone-buttons.js"), tg = notifyLib.notifyChannels(process.env, gw.notifyConfig, notifyLib.readSavedChannels()).channels.find((c) => c.kind === "telegram");
          const telegramKeyboard = d.act === "ask" && tg ? pb.makeButtons(defaultSharedDir(), ["handover"], { relay: { handover: ho.handOverId(rec) }, chat: tg.chat }) : null;
          notifyLib.sendNotification({ project: x.cwd ? String(x.cwd).split(/[\\/]/).filter(Boolean).at(-1) : "your session", status: "limit-soon", summary: m.message }, { config: gw.notifyConfig, saved: notifyLib.readSavedChannels(), dedupeDir: defaultSharedDir(), telegramKeyboard })
            .then((rs) => { for (const r of rs) if (!r.ok) console.error(`watch: the ${r.channel} message failed (${r.error})`); }, () => {});
        }
      };
      // Each round: a session that was told and has gone quiet is handed to a relay, as at a real limit.
      const handRound = () => {
        const list = ho.listRequests(hoDir), { wait, drop } = ho.dueRequests(list);
        const end = (rec, state, why) => { ho.settleHandOver(hoDir, rec, state, why); console.log(`${new Date().toLocaleTimeString()}  ${state === "started" ? "handed over" : "no hand-over"} from ${rec.tool}${rec.cwd ? ` in ${rec.cwd}` : ""}${why ? `: ${why}` : ""}`); };
        for (const { rec, why } of drop) end(rec, "cancelled", why);
        ho.pruneRequests(hoDir, list);
        for (const rec of wait) {
          const wall = { tool: rec.tool, cwd: rec.cwd, file: rec.file, sessionId: rec.sessionId, until: rec.resetsAt, ts: Date.now(), stopped: true, handover: true, reason: `${rec.tool} handed over at ${rec.usedPercent}% of its ${rec.window} limit` };
          const now = handSettings(rec.cwd)("hand-over") === "off" ? { end: "you turned hand-over off" } : ho.toldNow(rec, { busyElsewhere: () => w.busy(wall) });
          if (now === "wait") continue;
          if (now !== "go") { end(rec, "cancelled", now.end); continue; }
          const cmd = relayFor(wall);
          if (!cmd) { end(rec, "skipped", "takeover or never-touch says no"); continue; }
          const r = actOnWall(gw, wall, { notify: (n) => desktopNotify(n), startRelay: startRelayWith(cmd), refuse: (y) => { const p = relayPlace(y.cwd, { from: y.tool, file: y.file ?? null }); return p.why ? p : null; } });
          console.log(`${new Date().toLocaleTimeString()}  ${r.message}`);
          end(rec, r.relay === "started" ? "started" : "skipped", r.relay === "started" ? null : r.message);
        }
      };
      const handTimer = setInterval(() => { try { handRound(); } catch (e) { console.error(`watch: hand-over: ${e.message}`); } }, 5000);
      handTimer.unref?.();
      const cu = await import("../src/claude-usage.js"), claudeAsk = { last: null, activity: null, cwd: null, sessionId: null, file: null, busy: false };
      const feedClaude = (cwd, sessionId, file) => {
        const r = soonLib.claudeReading(gw.state.quota(cu.claudeProvider(gw)), Date.now());
        if (r) feed({ ...r, cwd, sessionId, file });
      };
      const askClaude = () => {
        if (claudeAsk.busy || !cu.shouldAskClaude({ now: Date.now(), lastAsk: claudeAsk.last, lastActivity: claudeAsk.activity, paused: Boolean(paused()), laterWaiting: laterWaiting() })) return;
        claudeAsk.busy = true; claudeAsk.last = Date.now();
        cu.readClaudeUsageFree(gw).then((r) => {
          if (r.ok) { claudeAsk.said = null; feedClaude(claudeAsk.cwd, claudeAsk.sessionId, claudeAsk.file); }
          else if (!/no Claude target/.test(r.reason) && claudeAsk.said !== r.reason && (claudeAsk.said = r.reason)) console.log(`${new Date().toLocaleTimeString()}  Claude Code's usage is unknown (${r.reason})`);
        }, () => {}).finally(() => { claudeAsk.busy = false; });
      };
      // Leftover usage (D-320): the saved tasks, started only when every rule in src/later.js says yes.
      const lo = await import("../src/later.js"), pics = await import("../src/pictures.js"), sharedDir = defaultSharedDir(), { pidAlive } = await import("../src/supervise.js");
      let lastUser = Math.max(lo.readUserActive(sharedDir) ?? 0, upSince), leftoverAt = 0, leftoverBusy = false, leftoverSaid = null, userSaved = 0;
      const userBack = (u) => { if (u.cwd && skipOwn(u.cwd)) return; lastUser = Date.now(); if (lastUser - userSaved > 5000) { userSaved = lastUser; lo.markUserActive(sharedDir, lastUser); } };
      const laterWaiting = () => { try { return Boolean(handSettings(null)("use-leftover")) && lo.readLater(sharedDir).length > 0; } catch { return false; } };
      const leftoverRound = async () => {
        if (leftoverBusy || Date.now() - leftoverAt < cu.ASK_EVERY_MS) return;
        leftoverBusy = true; leftoverAt = Date.now();
        try {
          const value = handSettings(null), tasks = [], stateOf = (t) => (t.relayId ? readRelay({ stateDir: projectStateDir(t.cwd) }, t.relayId) : null);
          // Where each one is, by its relay's own state: this watcher may not be the one that started it.
          for (const t of lo.readLater(sharedDir)) {
            if (!existsSync(t.cwd)) continue;
            const s = lo.taskState(t, stateOf(t), (st) => Boolean(st.pid) && pidAlive(st.pid, st.writtenAt));
            if (s.state === "done") lo.removeLater(sharedDir, null, t.id);
            else if (s.state === "ended") { if (!t.ended) lo.updateLater(sharedDir, t.id, { ended: s.why }); }
            else if (s.state !== "running") tasks.push({ ...t, again: s.state === "again" });
          }
          const projectSays = (cwd) => { const p = handSettings(cwd); const nt = settingsLib.insideNeverTouch(cwd, settingsLib.neverTouch(p("never-touch")).folders); return nt ?? (p("use-leftover") ? null : "that project's file turns use-leftover off"); };
          const base = { on: value("use-leftover"), inHours: lo.inHours(value("leftover-hours")), paused: Boolean(paused()), relayRunning: relays.size > 0 || (await runningRelays()).length > 0, lastUserActivity: lastUser, tasks, neverTouch: projectSays, paidKey: (a) => (lo.PAID_KEYS[a] ?? []).find((k) => process.env[k]) ?? null };
          let v = lo.leftoverVerdict({ ...base, agents: [] });
          if (/no agent whose usage/.test(v.why ?? "")) {
            const kinds = [...new Set(Object.values(gw.config.targets).map((t) => t.adapter).filter((a) => lo.LEFTOVER_AGENTS[a]))];
            const agents = [];
            for (const agent of kinds) agents.push({ agent, snapshot: await lo.leftoverReading(gw, agent) });
            v = lo.leftoverVerdict({ ...base, agents });
          }
          if (!v.start) {
            if (base.on) lo.writeLeftoverStatus(sharedDir, { at: Date.now(), why: v.why });
            if (base.on && tasks.length && v.why !== leftoverSaid) { leftoverSaid = v.why; console.log(`${new Date().toLocaleTimeString()}  leftover usage: nothing started (${v.why})`); }
            return;
          }
          leftoverSaid = null;
          const t = v.task, ids = Object.keys(gw.config.targets).filter((k) => gw.config.targets[k].adapter === v.agent);
          const again = t.again;
          const id = again ? t.relayId : `${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-")}-${Math.random().toString(16).slice(2, 6)}`;
          const args = again ? ["relay", "--resume", "--id", id, "--leftover", v.agent] : ["relay", t.task, "--id", id, "--leftover", v.agent, "--on", ids.join(",")];
          const { fd: log, shown } = openRelayLog(t.cwd);
          const child = spawn(process.execPath, [process.argv[1], ...args], { cwd: t.cwd, stdio: ["ignore", log, log], detached: true, windowsHide: true });
          closeSync(log);
          mine(child);
          lo.updateLater(sharedDir, t.id, { relayId: id, startedAt: Date.now() });
          lo.writeLeftoverStatus(sharedDir, { at: Date.now(), why: null, started: { task: t.task, agent: v.agent, relay: id } });
          const name = lo.LEFTOVER_AGENTS[v.agent];
          console.log(`${new Date().toLocaleTimeString()}  leftover usage: ${again ? "carrying on with" : "started"} "${t.task}" on ${name} (relay ${id}, pid ${child.pid}) in ${t.cwd}; log: ${shown}`);
          child.on("exit", () => {
            const st = readRelay({ stateDir: projectStateDir(t.cwd) }, id), s = lo.taskState({ relayId: id }, st), done = s.state === "done";
            const used = lo.usageUsed(st?.leftover?.start, st?.leftover?.last);
            const how = done ? "it is done" : s.state === "again" ? `it stopped because ${st.leftoverStop ?? (st.pausedAll ? "cli-baton was paused" : "it was cut off")}, and goes on another time` : `it isn't started again: ${s.why}`;
            const message = `On leftover ${name} usage, "${t.task.length > 80 ? `${t.task.slice(0, 79)}…` : t.task}": ${st?.turns?.length ?? 0} finished turn${st?.turns?.length === 1 ? "" : "s"}, and ${how}; ${used}. Its work is on ${st?.branch ?? "its branch"}, not merged.`;
            if (done) lo.removeLater(sharedDir, null, t.id); else lo.updateLater(sharedDir, t.id, { last: st?.leftoverStop ?? null, ...(s.state === "ended" ? { ended: s.why } : {}) });
            desktopNotify({ title: "cli-baton: leftover usage", message, page: done ? "finished" : "home" });
            console.log(`${new Date().toLocaleTimeString()}  ${message}`);
            if (notifyLib.allowedNow("done", { notifyOn: new Set(value("notify-on")), quiet: value("quiet-hours") })) notifyLib.sendNotification({ project: String(t.cwd).split(/[\\/]/).filter(Boolean).at(-1), status: "done", summary: message }, { config: gw.notifyConfig, saved: notifyLib.readSavedChannels(), dedupeDir: sharedDir, pictures: done && value("screenshot") ? pics.keptPictures(join(projectStateDir(t.cwd), "pictures", id)) : [] }).catch(() => {});
          });
          child.unref();
        } catch (e) { console.error(`watch: leftover usage: ${e.message}`); } finally { leftoverBusy = false; }
      };
      const usageTimer = setInterval(() => { askClaude(); leftoverRound(); }, 60000);
      usageTimer.unref?.();
      const w = watchWalls({
        onUsage: (u) => { userBack(u); feed(u); },
        onAtWork: userBack,
        onActivity: (a) => {
          const at = Date.now();
          Object.assign(claudeAsk, { activity: at, cwd: a.cwd, sessionId: a.sessionId, file: a.file });
          userBack(a);
          askClaude();
          if (at - (claudeSeen.get(a.file) ?? 0) < 60000) return;
          claudeSeen.set(a.file, at);
          feedClaude(a.cwd, a.sessionId, a.file);
        },
        onWall: (wall) => {
          const say = (message) => { desktopNotify({ title: "cli-baton", message }); console.log(`  ${message}`); };
          const cmd = wall.cwd && wall.stopped !== false ? relayFor(wall) : null, startRelay = cmd ? startRelayWith(cmd) : null;
          const later = startRelay ? (x) => startWhenQuiet(x, {
            busy: w.busy, lastStopped: w.lastStopped, start: (y) => !relayActive(readRelay({ stateDir: projectStateDir(y.cwd) })) && startRelay(y),
            onEnd: (why) => {
              if (why === "started") say(`The other session stopped, so the relay is finishing the task in ${x.cwd}.`);
              else if (why === "busy") say(`No relay in ${x.cwd}: another session is still working there. Start it yourself with: cli-baton relay --pickup`);
              else if (why === "reset") console.log(`  no relay in ${x.cwd}: the limit reset while another session was working there`);
            }
          }) : null;
          // Unused limit resets (D-323): said with the limit, from the last reading, else read now; never used.
          const cx = wall.tool === "codex" ? Object.values(gw.config.targets).find((t) => t.adapter === "codex") : null;
          const known = cx ? quotaLib.unusedResets(gw.state.quota(cx.provider)) : null;
          const r = actOnWall(gw, wall, { note: known, notify: (n) => desktopNotify(n), startRelay: later, refuse: (x) => { const p = relayPlace(x.cwd, { from: x.tool, file: x.file ?? null }); return p.why ? p : null; } });
          console.log(`${new Date().toLocaleTimeString()}  ${r.message}`);
          if (cx && !known) gw.freshQuota(cx.id, { maxAgeMs: 0 }).then((snap) => {
            const said = quotaLib.unusedResets(snap);
            if (said) { desktopNotify({ title: "cli-baton: an unused limit reset", message: said }); console.log(`${new Date().toLocaleTimeString()}  ${said}`); }
          }).catch(() => {});
        },
        onError: (e) => console.error(`watch: ${e.message}`)
      });
      // Buttons on the phone (D-268): the watcher answers Telegram button presses, by polling, only while one waits.
      const buttons = await (async () => {
        const n = await import("../src/notify.js"), pb = await import("../src/phone-buttons.js"), { launchResume } = await import("../src/dashboard.js");
        const channel = () => n.notifyChannels(process.env, gw.notifyConfig, n.readSavedChannels()).channels.find((c) => c.kind === "telegram") ?? null;
        return pb.startPolling({ dir: defaultSharedDir(), channel, act: pb.buttonActions({ sharedDir: defaultSharedDir(), resume: async ({ cwd, id }) => { const r = launchResume({ cwd, id: id ?? "" }); if (r?.pid) console.log(`  a phone button resumed the relay in ${cwd} (pid ${r.pid})`); return r; } }), onError: (e) => console.error(`watch: Telegram buttons: ${String(e?.message ?? e).replace(/bot\d+:[\w-]+/g, "bot<token>")}`) });
      })();
      const how = verify && settingsLib.settingValue("takeover", how0()).value ? `; a wall starts "relay --pickup${verify === "auto" ? "" : ` --verify ${JSON.stringify(verify)}`}" in that folder` : settingsLib.settingValue("takeover", how0()).value ? "; a wall starts a relay in that folder (your takeover setting)" : "";
      console.log(`Watching Claude Code, Codex, Antigravity, Gemini CLI, OpenCode and Pi for usage limits${how}. Ctrl-C to stop.`);
      // A computer where none was used yet (found by a new user's first command, D-236): not an error.
      if (!w.watching) console.log("None of them has been used on this computer yet; watching starts with the first session.");
      const alive = setInterval(() => {}, 3600000); // with no folder to watch, nothing else keeps this running
      let answers = null;
      const restart = await new Promise((res) => {
        process.once("SIGINT", () => res(false)); process.once("SIGTERM", () => res(false));
        // Only the one started at login (it has a log file) can be started again the same way.
        if (logFile) answers = auto.answerRestarts(defaultSharedDir(), { since: upSince, idle: () => !relays.size && !waitingToStart(), restart: () => res(true) });
      });
      // Left running, its timer kept a stopped watcher alive on macOS and Linux (D-236).
      answers?.close();
      clearInterval(usageTimer);
      clearInterval(handTimer);
      buttons.close();
      clearInterval(alive);
      w.close();
      lock.release();
      await gw.close();
      if (!restart) return 0;
      const item = auto.loginItem({});
      if (!auto.loginItemStatus(item).installed) { console.log("The watcher was uninstalled: stopping."); return 0; }
      console.log("cli-baton was upgraded: restarting on the new version.");
      // launchd and systemd start a service again when it ends with an error; elsewhere the login item is run.
      return auto.startNow(item) ? 0 : 75;
    }
    case "relay": {
      const { relay, readRelay, writeRelay, exitCodeFor, queueExitCode } = await import("../src/relay.js");
      const { desktopNotify } = await import("../src/wall.js");
      const sup = await import("../src/supervise.js");
      const { defaultSharedDir } = await import("../src/state.js");
      const { resolve } = await import("node:path");
      const num = (n) => (flag(n) != null ? Number(flag(n)) : undefined);
      // Run from a subfolder (found for real, D-217): the relay checkpointed only that subfolder's
      // changes and kept its state there, so `--resume` from the root couldn't find it. A relay
      // always works from the repository's root; paths you gave stay what you meant.
      {
        const { spawnSync } = await import("node:child_process");
        const t = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", windowsHide: true });
        const root = t.status === 0 ? resolve(String(t.stdout).trim()) : null;
        if (root && root.toLowerCase() !== resolve(process.cwd()).toLowerCase()) {
          for (const n of ["--file", "--queue", "--brief"]) {
            const i = rest.indexOf(n);
            if (i >= 0 && rest[i + 1] && !rest[i + 1].startsWith("--") && existsSyncSafe(resolve(rest[i + 1]))) rest[i + 1] = resolve(rest[i + 1]);
          }
          if (!flags.has("--json")) console.error(`(working from the repository's root, ${root})`);
          process.chdir(root);
        }
        // A stopped session opened in a folder without git may have worked on one git project inside it (D-260).
        if (!root && flags.has("--pickup")) {
          const { pickupFolder } = await import("../src/continue.js");
          const to = pickupFolder(process.cwd(), { from: flag("--from"), file: flag("--file") });
          if (to) {
            for (const [n, v] of [["--from", to.tool], ["--file", resolve(to.file)]]) { const i = rest.indexOf(n); if (i >= 0) rest[i + 1] = v; else { rest.push(n, v); flags.add(n); } }
            if (!flags.has("--json")) console.error(`(that session's work is in ${to.cwd}, so the relay works there)`);
            process.chdir(to.cwd);
          }
        }
      }
      const stateGw = { stateDir: projectStateDir(process.cwd()) };
      // An option nothing reads would be ignored, and the relay would start without it (D-204).
      { const bad = unknownOptions(rest, optionsIn(readFileSync(new URL(import.meta.url), "utf8")), "relay"); if (bad) { console.error(bad); return 2; } }
      // Your settings (D-266): a flag wins, then the environment, this project's file (stricter only), yours, the default.
      const { st: settingsLib, rows: settingRows, broken: settingsAreBroken } = await settingsHere({ "switch-at": flag("--switch-at"), "token-limit": flag("--max-tokens") });
      const setting = (n) => settingRows.find((r) => r.name === n).value;
      if (settingsAreBroken) { console.error(settingsAreBroken); return 2; }
      const untouchable = settingsLib.neverTouch(setting("never-touch"), undefined, process.cwd());
      { const nt = settingsLib.insideNeverTouch(process.cwd(), untouchable.folders); if (nt) { console.error(`cli-baton never works in ${nt} (your never-touch setting), so nothing was started. \`cli-baton settings get never-touch\` shows where it comes from.`); return 2; } }
      if (flags.has("--resume-all")) {
        // After a reboot: resume every relay on this machine that was cut off, each supervised and detached.
        const { pausedSince } = await import("../src/pause.js");
        if (pausedSince(defaultSharedDir())) { console.log("cli-baton is paused. `cli-baton resume` lifts that and carries on with them."); return 0; }
        const found = await resumeCutOffRelays();
        if (!found.length) console.log("No relay was cut off; nothing to resume.");
        return 0;
      }
      if (flags.has("--open-pr")) {
        // Create PR for done work (D-185): the draft pull request `relay --pr` would have opened.
        const id = flag("--id");
        if (!id) { console.error("usage: cli-baton relay --open-pr --id <id>   (the ids are in `cli-baton dashboard` and .clibaton/relays/)"); return 2; }
        const { openPrFor } = await import("../src/open-pr.js");
        const r = await openPrFor({ ...stateGw, cwd: process.cwd(), env: process.env }, { id });
        if (r.ok) { console.log(r.already ? `Relay ${id} already has a pull request: ${r.url}` : `Opened a draft pull request: ${r.url}`); return 0; }
        console.error(`No pull request: ${r.reason}`);
        console.error(`When that's fixed, run this again in ${process.cwd()}: cli-baton relay --open-pr --id ${id}`);
        return 1;
      }
      const { pausedSince, onPause } = await import("../src/pause.js");
      // Paused (D-256): what only shows a plan still works.
      if (!flags.has("--plan") && !flags.has("--show-brief") && pausedSince(defaultSharedDir())) {
        console.error(`cli-baton is paused since ${when(pausedSince(defaultSharedDir()))}, so nothing was started. Lift it with: cli-baton resume`);
        return exitCodeFor("paused");
      }
      const queueFile = flag("--queue");
      // A new goal relay works in a worktree of its own unless --in-place; --pickup finishes the
      // walled agent's work where it is.
      const worktree = !flags.has("--in-place") && !flags.has("--pickup") && !flags.has("--resume") && !queueFile;
      const { listRelays } = await import("../src/relay.js");
      const openOne = flags.has("--resume") && !flag("--id") ? listRelays(stateGw).filter((r) => r.status !== "done" && !r.queue) : [];
      // A relay that works in your checkout has no id: it goes by its branch (D-297).
      const byBranch = flags.has("--resume") && /[\\/]/.test(flag("--id") ?? "") ? flag("--id") : null;
      const id = byBranch ? undefined : flag("--id") ?? (openOne.length === 1 && openOne[0].worktree ? openOne[0].id : undefined) ?? (worktree ? `${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-")}-${Math.random().toString(16).slice(2, 6)}` : undefined);
      if (flags.has("--supervise")) {
        // A parent that restarts the relay with --resume if its process dies before it finishes.
        const { readQueue } = await import("../src/relay-queue.js");
        const args = [...rest.filter((a) => a !== "--supervise"), ...(id && !flag("--id") ? ["--id", id] : [])];
        const readState = queueFile
          ? () => { const q = readQueue(stateGw); return q && { ...q, branch: "queue", turns: { length: q.tasks.filter((t) => t.status === "done").length } }; }
          : () => readRelay(stateGw, id);
        const r = await sup.supervise({
          args, resumeArgs: queueFile ? args : sup.resumeArgsFor(args),
          readState, writeState: queueFile ? undefined : (st) => writeRelay(stateGw, st),
          start: sup.startRelayProcess(process.argv[1], process.cwd()), maxRestarts: num("--max-restarts"),
          paused: () => pausedSince(defaultSharedDir()) != null, notify: (n) => desktopNotify(n)
        });
        return r.code;
      }
      sup.registerRelay(defaultSharedDir(), process.cwd(), queueFile ? { queue: resolve(queueFile) } : id ? { id } : {});
      const gw = await createGateway({ ...gwOpts(), stateDir: stateGw.stateDir });
      for (const n of gw.settingNotes) console.error(`  ! ${n}`); // what the project's file asked for and didn't get
      // Leftover usage (D-320): a task the watcher started with --leftover <agent> uses that agent only (no other
      // agent, no pay-per-use one), and before and during each turn it is asked whether its usage allows it.
      let leftover = flag("--leftover") ? { agent: flag("--leftover") } : null;
      // Resumed by you, without it, a leftover task is an ordinary relay.
      let guard = null;
      const ac = new AbortController();
      if (leftover) {
        const lo = await import("../src/later.js");
        if (!lo.LEFTOVER_AGENTS[leftover.agent]) { console.error(`--leftover takes ${Object.keys(lo.LEFTOVER_AGENTS).join(", ")}`); await gw.close(); return 2; }
        for (const k of Object.keys(gw.config.targets)) if (gw.config.targets[k].adapter !== leftover.agent) delete gw.config.targets[k];
        for (const a of Object.values(gw.config.aliases ?? {})) a.targets = (a.targets ?? []).filter((t) => gw.config.targets[t]);
        const paid = (lo.PAID_KEYS[leftover.agent] ?? []).find((k) => process.env[k]);
        if (paid || !Object.keys(gw.config.targets).length) { console.error(paid ? `${paid} is set, so ${leftover.agent} could bill per call: a task on leftover usage doesn't start.` : `${leftover.agent} isn't set up here, so a task on leftover usage can't run.`); await gw.close(); return 2; }
        const { runningWatcher } = await import("../src/autostart.js"), dir = defaultSharedDir();
        guard = lo.leftoverGuard({ agent: leftover.agent, read: () => lo.leftoverReading(gw, leftover.agent), lastUser: () => lo.readUserActive(dir), watching: () => Boolean(runningWatcher(dir)), stop: () => ac.abort() });
      }
      const stop = () => { if (!ac.signal.aborted) { process.stderr.write("\nStopping after cleanup… (the relay can be resumed)\n"); ac.abort(); } };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      let pausedAll = false;
      const pauseWatch = onPause(defaultSharedDir(), () => { pausedAll = true; stop(); });
      // --switch-at <percent>: start a turn on the next agent once the current one has used this much
      // of a usage window (D-158); 100 turns it off.
      const switchAt = flag("--switch-at") != null ? Number(String(flag("--switch-at")).replace(/%$/, "")) : setting("switch-at");
      if (switchAt !== undefined && !(switchAt >= 1 && switchAt <= 100)) { console.error("--switch-at takes a percent from 1 to 100 (100 turns the early switch off), like --switch-at 85"); return 2; }
      const notifyOn = new Set(setting("notify-on")), quiet = setting("quiet-hours");
      // Keep the computer awake while it works (D-322); the helper ends with this process, also if it is killed.
      const awake = (await import("../src/keep-awake.js")).keepAwake({ mode: setting("keep-awake"), say: (m) => console.error(m) });
      process.once("exit", () => awake.close());
      if (!flags.has("--plan") && !flags.has("--show-brief")) await awake.hold();
      let shots = { pictures: [] }; // of the result, once it is done (D-321)
      const common = { awake, ...(guard ? { turnGate: guard.gate, leftoverWhy: () => guard.why } : {}), pausedAll: () => pausedAll, keepGoing: flags.has("--keep-going"), on: flag("--on")?.split(",").map((x) => x.trim()).filter(Boolean), maxTurns: num("--max-turns"), maxHours: num("--max-hours"),
        review: flags.has("--review") || flags.has("--review-by"), reviewBy: flag("--review-by"), reviewRounds: num("--review-rounds"),
        verifyRequirements: !flags.has("--no-verify-requirements"), verifyRounds: num("--verify-rounds"), correct: [...all("--correct"), ...CORRECT_WORDS],
        maxCost: num("--max-cost"), maxTokens: num("--max-tokens") ?? setting("token-limit") ?? undefined, maxCrashes: num("--max-crashes"), setup: flag("--setup"), verifyTimeoutMs: flag("--verify-timeout") != null ? Math.round(Number(flag("--verify-timeout")) * 60000) || undefined : undefined,
        check: all("--check"), hiddenCheck: all("--hidden-check"), protect: [...all("--protect"), ...untouchable.protect], cleanVerify: flags.has("--clean-verify"), allowTestChanges: flags.has("--allow-test-changes"), ignoreFailingBefore: flags.has("--ignore-failing-before"), projectChecks: !flags.has("--no-project-checks"), keepProcesses: flags.has("--keep-processes"), updateBranch: !flags.has("--no-update-branch"), baseline: !flags.has("--no-baseline"),
        switchAfter: flags.has("--no-switch") ? 0 : num("--switch-after"), switchAt: flags.has("--no-switch") ? 100 : switchAt, maxRollbacks: flags.has("--no-rollback") ? 0 : undefined, learn: !flags.has("--no-learn"),
        // For a leftover task the watcher sends one message instead: how it ended and what it used.
        notify: (n) => { if (!guard) desktopNotify(n); }, pr: flags.has("--pr"), brief: flags.has("--no-brief") ? "off" : flag("--brief"),
        // Pictures of the result (D-321), kept for the dashboard and sent with the done message.
        takePictures: setting("screenshot") ? async (r) => {
          const pic = await import("../src/pictures.js"), { spawnSync } = await import("node:child_process"), { mkdirSync, writeFileSync } = await import("node:fs"), { join } = await import("node:path");
          const diff = r.base ? spawnSync("git", ["diff", "--name-only", r.base, "HEAD"], { cwd: r.work, encoding: "utf8", windowsHide: true }) : null;
          shots = await pic.takePictures({ work: r.work, repo: r.repo, base: r.base, own: r.own, changed: diff?.status === 0 ? String(diff.stdout).split(/\r?\n/).filter(Boolean) : [], env: process.env });
          if (shots.pictures.length && r.id) { const dir = join(projectStateDir(r.repo), "pictures", String(r.id)); mkdirSync(dir, { recursive: true }); for (const p of shots.pictures) writeFileSync(join(dir, `${p.name}.png`), p.png); }
          if (!shots.pictures.length && !shots.noPage) console.error(`  (no picture of the result: ${shots.why})`);
        } : null,
        notifyPhone: async (m) => { const n = await import("../src/notify.js");
          // A project with no page gets its final check's last lines instead (D-321).
          const tail = m.status === "done" && shots.noPage ? (await import("../src/pictures.js")).checkTail(m.relay?.tail, gw.redact) : null;
          const pictures = m.status === "done" ? shots.pictures : [], privateNote = tail ? `The final check's last lines:\n${tail}` : null;
          if (guard || !n.allowedNow(m.status, { notifyOn, quiet })) return [];
          const saved = n.readSavedChannels(), tg = n.notifyChannels(process.env, gw.notifyConfig, saved).channels.find((c) => c.kind === "telegram");
          // Buttons only when the watcher is running: it is the one that answers them (D-268).
          let telegramKeyboard = null;
          if (tg) { const { runningWatcher } = await import("../src/autostart.js"); if (runningWatcher(defaultSharedDir())) { const pb = await import("../src/phone-buttons.js"); telegramKeyboard = pb.makeButtons(defaultSharedDir(), pb.actionsFor(m.status), { relay: m.relay, chat: tg.chat }); } }
          return n.sendNotification(m, { config: gw.notifyConfig, saved, dedupeDir: defaultSharedDir(), telegramKeyboard, pictures, privateNote }); } };
      try {
        if (queueFile) {
          const { runQueue, loadTasks } = await import("../src/relay-queue.js");
          const tasks = loadTasks(readNamedFile(queueFile), { verify: flag("--verify") });
          const s = await runQueue(gw, { cwd: process.cwd(), tasks, workers: num("--workers"), common, signal: ac.signal });
          // 0 only when every task is done; a paused queue is not finished (D-142).
          return queueExitCode(s);
        }
        const split = splitArgumentProblem(rest, VALUE_FLAGS);
        if (split) { console.error(split); return 2; }
        if (flags.has("--plan")) {
          // What the relay would do, with no model call and no change to the repo (D-203).
          const { relayPlan, renderPlan } = await import("../src/relay.js");
          const p = await relayPlan(gw, { ...common, cwd: process.cwd(), goal: positional.join(" ") || undefined, verify: flag("--verify"), pickup: flags.has("--pickup"), from: flag("--from"), file: flag("--file"), worktree, id: flag("--id"), signal: ac.signal });
          console.log(flags.has("--json") ? JSON.stringify(p, null, 2) : renderPlan(p));
          return 0;
        }
        if (flags.has("--show-brief")) {
          // The brief the first agent would get (D-177), without running the relay.
          const { showBrief } = await import("../src/relay.js");
          console.log(await showBrief(gw, { ...common, cwd: process.cwd(), goal: positional.join(" ") || undefined, verify: flag("--verify"), pickup: flags.has("--pickup"), from: flag("--from"), file: flag("--file"), signal: ac.signal, info: (m) => console.error(m) }));
          return 0;
        }
        const r = await relay(gw, { ...common, cwd: process.cwd(), goal: positional.join(" ") || undefined, verify: flag("--verify"), resume: flags.has("--resume"), pickup: flags.has("--pickup"), from: flag("--from"), file: flag("--file"),
          worktree, id: byBranch ?? id, signal: ac.signal });
        // Webhook deliveries of the last events (D-187) get a few seconds before the process ends.
        await (await import("../src/webhooks.js")).drainWebhooks(5000);
        return exitCodeFor(r.status);
      } finally { guard?.close(); pauseWatch.close(); process.off("SIGINT", stop); process.off("SIGTERM", stop); await gw.close(); }
    }
    case "run": {
      const { runPrompt } = await import("../src/continue.js");
      const gw = await createGateway(gwOpts());
      try {
        await runPrompt(gw, { prompt: positional.join(" "), model: flag("--model", "best"), sessionId: flag("--session"), agent: flags.has("--agent"), allowEdits: flags.has("--allow-edits"), cwd: process.cwd(), verify: flag("--verify"), json: flags.has("--json"), switchOnLimit: !flags.has("--no-switch") });
      } finally { await gw.close(); }
      return 0;
    }
    case "beta-check": {
      // Is this machine ready for the beta? No model call; nothing on the machine changes (D-202).
      const { betaCheck } = await import("../src/beta-check.js");
      const { fileURLToPath } = await import("node:url");
      const r = await betaCheck({ cli: fileURLToPath(import.meta.url), keep: flags.has("--keep") });
      return r.ok ? 0 : 1;
    }
    case "lessons": {
      const { ProjectLessons } = await import("../src/lessons.js");
      const { join } = await import("node:path");
      const L = new ProjectLessons({ file: join(stateHere(), "lessons.json") });
      if (flags.has("--clear")) { L.clear(); console.log("Lessons for this project cleared."); return 0; }
      if (flag("--add")) { L.note(flag("--add")); console.log("Noted. Every later agent in this project gets it."); return 0; }
      if (flag("--forget")) {
        const kind = flag("--forget"), n = Number(rest[rest.indexOf("--forget") + 2]);
        if (!["note", "fix", "command"].includes(kind) || !Number.isInteger(n) || n < 1) { console.error("usage: cli-baton lessons --forget note|fix|command <n>   (numbers as `cli-baton lessons` lists them)"); return 2; }
        const gone = L.forget(kind, n);
        console.log(gone ? `Forgot: ${gone}` : `No ${kind} ${n}.`);
        return gone ? 0 : 1;
      }
      if (flags.has("--json")) { console.log(JSON.stringify(L.read(), null, 2)); return 0; }
      console.log(L.table());
      const text = L.render();
      if (text) console.log(`\nWhat every agent here is told:\n\n${text}`);
      return 0;
    }
    case "learn": {
      // What cli-baton learned from its own relays (D-178): which agent, model tier and brief work
      // best per kind of task, and how far each checker can be trusted. Local only.
      const { Learner, describeLearned, checkMerges } = await import("../src/learn.js");
      const { defaultSharedDir } = await import("../src/state.js");
      const { join } = await import("node:path");
      const L = new Learner({ file: join(defaultSharedDir(), "learned.json") });
      if (flags.has("--reset")) { L.reset(); console.log("What cli-baton learned is cleared; it starts again from its defaults."); return 0; }
      if (!flags.has("--show") && rest.some((a) => a.startsWith("--"))) { console.error("usage: cli-baton learn [--show | --reset]"); return 2; }
      await checkMerges({ _learner: L, env: process.env });
      console.log(describeLearned(L.summary()));
      return 0;
    }
    case "models": {
      const { readModelOrder, writeModelOrder } = await import("../src/model-order.js");
      const pm = await import("../src/pick-models.js");
      const gw = await createGateway(gwOpts());
      try {
        const ids = (v) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
        const saidOrder = flag("--order") != null, saidSkip = flag("--skip") != null;
        let picked = null;
        if (flags.has("--reset")) { writeModelOrder(gw, {}); console.log("Your order is cleared: the default order applies again."); return 0; }
        if (saidOrder || saidSkip) {
          const c = await pm.choices(gw);
          const known = Object.keys(gw.config.targets).map((id) => ({ id, adapter: gw.config.targets[id].adapter, model: gw.config.targets[id].model ?? null }));
          // A full name can be any agent; part of one only means those that can do the work.
          const resolve = async (names, only) => {
            const out = [];
            for (const n of names) {
              const hits = known.some((e) => e.id === n) ? known.filter((e) => e.id === n) : await pm.find(gw, n, only ?? [...c.order, ...c.more], only ? async () => [] : undefined);
              if (hits.length !== 1) { console.error(hits.length ? `"${n}" can be: ${hits.slice(0, 12).map((h) => h.id ?? h.model).join(", ")}. Type more of the name.` : `Not an agent here: ${n}. The agents: ${known.map((e) => e.id).join(", ")}.`); return null; }
              out.push(hits[0]);
            }
            return out;
          };
          const prev = readModelOrder(gw) ?? { order: [], skip: [] };
          const skip = saidSkip ? await resolve(ids(flag("--skip")), known) : null;
          picked = saidOrder ? await resolve(ids(flag("--order"))) : known.filter((e) => prev.order.includes(e.id)).sort((x, y) => prev.order.indexOf(x.id) - prev.order.indexOf(y.id));
          if (!picked || (saidSkip && !skip)) return 2;
          pm.save(gw, picked, skip ? { skip: skip.map((e) => e.id) } : {});
        } else if (process.stdin.isTTY && process.stdout.isTTY) {
          const { createInterface } = await import("node:readline/promises");
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          try { picked = await pm.pick(gw, { ask: (q) => rl.question(q), say: (t) => console.log(t) }); } finally { rl.close(); }
          if (!picked) { console.log("Kept as it is."); return 0; }
          // A model you never used in OpenCode may have no key, or be no use for coding: one short question tells.
          picked = await pm.keepAnswering(gw, picked, { say: (t) => console.log(t) });
          if (!picked.length) { console.log("Nothing left to use, so it's kept as it was."); return 0; }
          pm.save(gw, picked);
        } else { console.log(pm.listText(await pm.choices(gw))); return 0; }
        // Read back as a relay will: the saved OpenCode models are agents now.
        const after = await createGateway(gwOpts());
        try {
          const { order } = await pm.choices(after);
          const chosen = new Set(readModelOrder(after)?.order ?? []);
          console.log(`Saved. Work goes to: ${order.filter((e) => chosen.has(e.id)).map(pm.describe).join(" → ") || "the default order"}`);
          const rest = order.filter((e) => !chosen.has(e.id));
          if (chosen.size && rest.length) console.log(`Then, if those are all out: ${rest.map(pm.describe).join(" → ")}`);
          const idle = [...chosen].filter((id) => !order.some((e) => e.id === id));
          if (idle.length) console.log(`! ${idle.join(", ")} can't edit code from here, so ${idle.length === 1 ? "it only checks" : "they only check"} work.`);
          for (const w of pm.warnings(picked)) console.log(`! ${w}`);
          console.log("Change it any time with `cli-baton models`; `cli-baton models --reset` goes back to the default.");
        } finally { await after.close(); }
        return 0;
      } finally { await gw.close(); }
    }
    case "track-record": {
      const { TrackRecord } = await import("../src/track-record.js");
      const { defaultSharedDir } = await import("../src/state.js");
      const { join } = await import("node:path");
      const tr = new TrackRecord({ file: join(defaultSharedDir(), "track-record.json") });
      if (flags.has("--reset")) { tr.reset(); console.log("Track record cleared."); return 0; }
      const rows = tr.table();
      if (!rows.length) { console.log("No track record yet: relays record each agent's turns by kind of task as they run."); return 0; }
      console.log("kind            agent        turns  finished  progress  none  limits  errors  score");
      for (const r of rows) console.log(`${r.kind.padEnd(16)}${r.agent.padEnd(13)}${String(r.turns).padStart(5)}${String(r.finishes).padStart(10)}${String(r.progress).padStart(10)}${String(r.none).padStart(6)}${String(r.limits).padStart(8)}${String(r.errors).padStart(8)}  ${r.score == null ? "  (too few turns)" : `${Math.round(r.score * 100)}%`}`);
      console.log(`\nScore: finished = 1, progress = ½, none = 0, shrunk toward the agent's overall rate. Limits and errors never count against an agent.`);
      return 0;
    }
    case "detect": {
      const gw = await createGateway({ ...gwOpts(), stateDir: false });
      for (const d of gw.detected) console.log(`${d.found ? "✓" : "·"} ${d.adapter.padEnd(18)} ${d.found ? d.targets.join(", ") : d.reason}`);
      const aliases = gw.status().aliases;
      if (!aliases.length) {
        console.log(`
No backend found yet. cli-baton uses the AI tools you already have; set up any one of these:

  Claude Code   npm install -g @anthropic-ai/claude-code   then run \`claude\` once to sign in
  Codex         npm install -g @openai/codex               then run \`codex login\`
  Gemini CLI    npm install -g @google/gemini-cli          with your own GEMINI_API_KEY (Google ended personal sign-in)
  An API key    GEMINI_API_KEY, DEEPSEEK_API_KEY, or OPENAI_API_KEY + OPENAI_MODEL
  Local model   Ollama running on this machine

Then run \`${SELF} detect\` again. \`${SELF} doctor\` explains anything that looks wrong.`);
        return 0;
      }
      console.log("\naliases:");
      for (const a of aliases) console.log(`  ${a.alias.padEnd(13)} ${a.targets.join(" → ")}`);
      return 0;
    }
    case "later": {
      // Leftover usage (D-320): the tasks saved for this project. cli-baton never makes one up.
      const lo = await import("../src/later.js"), { defaultSharedDir } = await import("../src/state.js"), { spawnSync } = await import("node:child_process");
      const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", windowsHide: true });
      if (top.status !== 0) { console.error("A task for later is done by a relay, which works in a git project: run this inside one."); return 2; }
      const cwd = (await import("node:path")).resolve(String(top.stdout).trim()), dir = defaultSharedDir();
      const words = positional;
      const on = async () => (await settingsHere()).rows.find((r) => r.name === "use-leftover").value;
      if (words[0] === "remove" || words[0] === "rm") {
        if (!words[1]) { console.error("usage: cli-baton later remove <n>   (the numbers are in: cli-baton later)"); return 2; }
        const t = lo.removeLater(dir, cwd, words[1]);
        if (!t) { console.error(`No task ${words[1]} here. cli-baton later lists them.`); return 1; }
        console.log(`Removed: ${t.task}${t.relayId ? `\n(its relay's work stays on its branch; cli-baton dashboard shows it)` : ""}`);
        return 0;
      }
      if (words.length) {
        const t = lo.addLater(dir, cwd, words.join(" "));
        const n = lo.laterFor(dir, cwd).findIndex((x) => x.id === t.id) + 1;
        console.log(`Saved as ${n}: ${t.task}`);
        const { runningWatcher } = await import("../src/autostart.js");
        console.log(!(await on()) ? "use-leftover is off, so it won't start by itself: cli-baton settings set use-leftover on" : runningWatcher(dir) ? "It starts when an agent has usage that would otherwise go unused, as a relay on a branch of its own." : "use-leftover is on, but the watcher isn't running, and it is what starts it: cli-baton watch --install");
        return 0;
      }
      const mine = lo.laterFor(dir, cwd), all = lo.readLater(dir);
      const { runningWatcher } = await import("../src/autostart.js");
      console.log(lo.renderLater(mine, { others: all.length - mine.length, status: lo.readLeftoverStatus(dir), on: await on(), watching: Boolean(runningWatcher(dir)) }));
      return 0;
    }
    case "back": {
      // Coming back (D-270): what the other agent did here and what is left, in a few lines. Claude Code gets
      // the same on your first prompt in the session a relay took over; for Codex and the rest, this.
      const { listRelays, relayActive } = await import("../src/relay.js"), { backNote } = await import("../src/restart-check.js"), { pidAlive } = await import("../src/supervise.js");
      const st = listRelays({ stateDir: stateHere() }).filter((r) => r.turns?.length).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
      if (!st) { console.log(await olderFolderSaid() ?? "No relay has worked in this folder yet, so there is nothing to catch up on."); return 0; }
      const note = backNote(st, { busy: relayActive(st) || (st.status === "waiting" && Boolean(st.pid) && pidAlive(st.pid, st.writtenAt)) });
      console.log(flags.has("--json") ? JSON.stringify({ note, status: st.status, branch: st.branch, turns: st.turns.length, stillOpen: st.stillOpen ?? [] }, null, 2) : note);
      return 0;
    }
    case "changes":
    case "undo": {
      // Gone with folders without git (D-295); typed all the same, they say where the work is and how to drop it.
      const { listRelays, goBackWords, relayActive } = await import("../src/relay.js");
      const st = listRelays({ stateDir: stateHere() }).filter((r) => r.branch).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
      if (!st) { console.log(await olderFolderSaid() ?? "No relay has worked in this folder, so there is nothing to show or undo."); return 0; }
      const into = st.into ?? st.startBranch;
      console.log(`The last relay's work is on a branch of its own, ${st.branch}${st.worktree ? ", so your files are as you left them" : ""}.`);
      if (into) console.log(`To see what it changed: git diff ${into}...${st.branch}`);
      if (!st.worktree && st.startBranch) console.log(`${relayActive(st) ? "It is still working: stop it first with `cli-baton pause`. " : ""}${goBackWords(st)}`);
      return 0;
    }
    case "pause": {
      const { pause } = await import("../src/pause.js");
      const { defaultSharedDir } = await import("../src/state.js");
      pause(defaultSharedDir());
      // Each stops its agent and saves its state by itself; wait until they have.
      let left = await runningRelays();
      const were = left.length;
      if (were) console.log(`Stopping ${were === 1 ? "a relay" : `${were} relays`} (${left.map((r) => r.cwd).join(", ")})…`);
      for (const until = Date.now() + 45000; left.length && Date.now() < until;) { await new Promise((r) => setTimeout(r, 500)); left = await runningRelays(); }
      if (left.length) { console.error(`! Still stopping in ${left.map((r) => r.cwd).join(", ")}. It ends by itself; \`cli-baton dashboard --text\` shows when.`); }
      console.log(`✓ cli-baton is paused${were && !left.length ? ". What it was doing is saved" : ""}. It starts nothing, also after a restart of the computer.\n  Carry on with: cli-baton resume`);
      return 0;
    }
    case "resume": {
      const { unpause } = await import("../src/pause.js");
      const { defaultSharedDir } = await import("../src/state.js");
      const was = unpause(defaultSharedDir());
      console.log(was ? "✓ cli-baton is no longer paused." : "cli-baton wasn't paused.");
      // Only what the pause stopped, and what was cut off before it: without a pause, --resume-all does that.
      if (was) await resumeCutOffRelays(undefined, { paused: true });
      return 0;
    }
    case "status": {
      await sayPaused();
      const gw = await createGateway({ ...gwOpts(), stateDir: false });
      // An agent that was never signed in isn't ready, whatever its limits say (found by a new user).
      const out = await signedOut(gw);
      // Nothing to list was printed as an empty line (D-281).
      if (!gw.status().targets.length) for (const l of (await import("../src/first-run.js")).firstRunLines([])) console.log(l);
      for (const t of gw.status().targets) { const no = out.has(t.target); console.log(`${t.state === "ready" && !no ? "✓" : "✗"} ${t.target.padEnd(18)} ${String(t.model ?? "(default)").padEnd(26)} ${no ? "not signed in" : `${t.state}${t.until ? ` until ${when(t.until)}` : ""}${t.code ? ` [${t.code}]` : ""}`}`); }
      console.log("");
      // A signed-out agent is never "ready", and its retry time is no time it becomes ready (found following the README).
      for (const a of gw.status().aliases) {
        const ready = (a.ready ?? []).filter((x) => !out.has(x)), waiting = (a.targets ?? []).filter((x) => !out.has(x));
        const allOut = (a.targets ?? []).length > 0 && !waiting.length;
        console.log(`  ${a.alias.padEnd(13)} ${ready.length ? `ready: ${ready.join(", ")}` : allOut ? "none ready: sign in to an agent first (cli-baton doctor says how)" : `none ready; next at ${when(a.nextReadyAt)}`}`);
      }
      // Codex at its limit, with an unused limit reset (D-323): said, with where to use it; cli-baton never uses one.
      const cx = gw.status().targets.filter((t) => t.adapter === "codex");
      if (cx.length && cx.every((t) => t.state === "cooling" && t.cls === "quota")) {
        const said = (await import("../src/quota.js")).unusedResets(await gw.freshQuota(cx[0].target, { maxAgeMs: 10 * 60000 }).catch(() => null));
        if (said) console.log(`\n${said}`);
      }
      // Relays whose process stopped before they finished (D-216, found for real: a user who came back
      // after a crash and typed `status` wasn't told).
      const cut = await cutOffRelays().catch(() => []);
      if (cut.length) {
        console.log(`\n! ${cut.length === 1 ? "A relay was" : `${cut.length} relays were`} cut off before ${cut.length === 1 ? "it" : "they"} finished (a crash, a reboot or a kill):`);
        for (const r of cut.slice(0, 5)) console.log(`  ${r.cwd}${r.goal ? `: ${String(r.goal).slice(0, 100)}` : ""}`);
        console.log("  `cli-baton relay --resume-all` carries on where each was.");
      }
      // Relays that are ready, with a question (D-355): the same words as the app, the phone and `back`.
      {
        const { readRegistry } = await import("../src/supervise.js"), { defaultSharedDir } = await import("../src/state.js"), { questionWords } = await import("../src/question.js");
        const read = await relayStates(), asked = [];
        for (const e of Object.values(readRegistry(defaultSharedDir()).relays ?? {})) {
          if (e.queue || !existsSyncSafe(e.cwd)) continue;
          let st = null; try { st = read(e.cwd, e); } catch {}
          if (st?.question && st.status === "stuck") asked.push({ cwd: e.cwd, id: e.id, st });
        }
        for (const { cwd, id, st } of asked.slice(0, 5)) {
          console.log(`\n? "${String(st.goal ?? "The relay").slice(0, 100)}" is ready, with a question: ${questionWords(st.question)}. (${cwd})`);
          console.log(`  If the goal changes what they check: \`${SELF} relay --resume${id ? ` --id ${id}` : ""} --allow-test-changes\`. If not: \`${SELF} relay --resume${id ? ` --id ${id}` : ""} --correct "keep what the existing tests expect"\`.`);
        }
      }
      // Installed to start at login, and not running: after a restart where nothing starts it (no systemd, no
      // desktop session), `status` said nothing of it (D-317, found by a new user).
      {
        const auto = await import("../src/autostart.js"), { defaultSharedDir } = await import("../src/state.js");
        if (auto.loginItemStatus(auto.loginItem({})).installed && !auto.runningWatcher(defaultSharedDir()))
          console.log(`\n! The watcher isn't running, so a usage limit isn't noticed and nothing is finished by itself. Start it with \`${SELF} watch --install\`; \`${SELF} watch --status\` shows the end of its log.`);
      }
      // Leftover usage (D-320): why no saved task started, as the watcher last saw it.
      {
        const lo = await import("../src/later.js"), { defaultSharedDir } = await import("../src/state.js"), dir = defaultSharedDir(), saved = lo.readLater(dir);
        const on = (await settingsHere()).rows.find((r) => r.name === "use-leftover").value, st = lo.readLeftoverStatus(dir);
        if (saved.length) console.log(`\n${saved.length} task${saved.length === 1 ? "" : "s"} saved for leftover usage (cli-baton later). ${!on ? "use-leftover is off, so none starts by itself." : st?.started ? `Last started: "${String(st.started.task).slice(0, 80)}" (${when(st.at)}).` : st?.why ? `Nothing started (${when(st.at)}): ${st.why}.` : "The watcher hasn't looked yet."}`);
      }
      return 0;
    }
    case "doctor": {
      await sayPaused();
      const [major, minor] = process.versions.node.split(".").map(Number);
      let bad = 0;
      const line = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? "✓" : "✗"} ${msg}`); };
      line(major > 22 || (major === 22 && minor >= 13), `Node ${process.versions.node} (needs 22.13 or newer)`);
      { const ins = await import("../src/install.js"); if (!ins.hasGit()) line(false, ins.GIT_MISSING); }
      for (const v of ["ANTHROPIC_API_KEY", "CODEX_API_KEY"]) if (process.env[v]) line(false, `${v} is set: the ${v.startsWith("ANTHROPIC") ? "claude" : "codex"} CLI would bill the API instead of your subscription`);
      const gw = await createGateway({ ...gwOpts(), stateDir: false, freshModels: true });
      // OpenCode Desktop keeps its sessions in its own database (D-183): found, it isn't "not installed"
      // (D-216, found for real: doctor said so on a machine with OpenCode Desktop).
      const { openCodeDbPath } = await import("../src/opencode-db.js");
      const ocDesktop = existsSyncSafe(openCodeDbPath(process.env));
      const ocNote = "OpenCode Desktop found: its sessions can be continued (continue, relay --pickup); the opencode command isn't on PATH, so it takes no relay turns (set OPENCODE_BIN to use it)";
      const { signInStatus } = await import("../src/probe.js");
      const { openCodeModelsUsed } = await import("../src/opencode-db.js");
      // The model behind each name, unless the name says it: "opencode" alone told nothing (D-254).
      const named = (id) => { const m = gw.config.targets[id]?.model; return m && (id.includes(m) || m.startsWith(id)) ? id : `${id} (${m ?? "its default model"})`; };
      const listed = (await import("../src/first-run.js")).worthListing(gw.detected, (d) => d.adapter === "opencode" && ocDesktop);
      const probed = gw.doctor(), signIns = listed.rows.map((d) => (d.found ? signInStatus(d.adapter, gw.config.targets[d.targets[0]]?.bin, process.env) : { signedIn: null }));
      for (const [i, d] of listed.rows.entries()) {
        const s = await signIns[i];
        if (s.signedIn === false) { console.log(`! ${d.adapter.padEnd(18)} installed, but not signed in: run \`${s.fix}\`, then \`cli-baton doctor\` again (${d.targets.join(", ")})`); continue; }
        console.log(`${d.found ? "✓" : "·"} ${d.adapter.padEnd(18)} ${d.found ? d.targets.map(named).join(", ") : d.adapter === "opencode" && ocDesktop ? ocNote : d.reason}`);
        if (d.found && d.adapter === "opencode") {
          const have = new Set(d.targets.map((id) => gw.config.targets[id]?.model)), more = (await openCodeModelsUsed(process.env)).map((u) => u.model).filter((m) => !have.has(m));
          if (more.length) console.log(`  ${"".padEnd(18)} also used there: ${more.slice(0, 5).join(", ")} (\`cli-baton models\` adds one)`);
        }
      }
      for (const l of listed.rest) console.log(l);
      // No agent, or one: the next step, not a failure (D-200). Nothing can run yet, but nothing is broken.
      {
        const fr = await import("../src/first-run.js");
        const here = fr.agentsHere(gw.detected, (await import("../src/model-order.js")).readModelOrder(gw), gw.config.targets);
        if (!Object.keys(gw.config.targets).length) console.log("· no backends found: install a CLI (claude, codex, agy, gemini) or set an API key");
        for (const l of fr.firstRunLines(here.agents, { waiting: here.waiting })) console.log(l);
      }
      console.log("\nWhat each installed version supports (probed with --version/--help; no model calls):");
      const { effectivePermissions } = await import("../src/permissions.js");
      const asked = gw.permissionMode();
      for (const p of await probed) {
        if (!p.installed) { console.log(`· ${p.adapter.padEnd(10)} ${p.adapter === "opencode" && ocDesktop ? "OpenCode Desktop found (its sessions can be continued); no opencode command on PATH" : p.reason ?? "not installed"}`); continue; }
        console.log(`✓ ${p.adapter.padEnd(10)} ${p.version ?? "?"}  driver: ${p.selected ?? "none"}`);
        if (p.adapter === "claude") {
          const auto = await import("../src/autostart.js"), w = await import("../src/wall.js"), item = auto.loginItem({}).file;
          let relays = false;
          try { relays = readFileSync(item, "utf8").includes("--relay") && !w.hookStatus({ file: w.settingsPath({ user: true }), restart: true }); } catch { /* no login item, or settings it can't read */ }
          if (relays) console.log(`     ! Claude Code restarts a task by itself when its limit resets, also one a relay finished. Stop that with: ${SELF} watch --install --relay auto`);
        }
        // OpenCode and Pi (D-181) run whatever model you set up in them, often a paid one: used only when named.
        if (p.experimental) console.log(`     ! ${p.experimental}; used only when you name it (--on ${p.adapter}) or add it with \`cli-baton models\``);
        for (const d of p.drivers ?? []) console.log(`     ${d.available ? (d.id === p.selected ? "▶" : "·") : "✗"} ${d.id.padEnd(11)} ${d.reason}`);
        const f = p.features ?? {};
        console.log(`     native resume: ${f.nativeResume ? "yes" : "no"} · structured output: ${f.structuredOutput ? "native" : "prompt"} · streaming: ${f.streaming ? "yes" : "no"} · quota signal: ${f.quotaSignal ?? "none"} · ACP: ${f.acp ? "yes" : "no"}`);
        // What editing turns run with on this version (D-188): auto falls back to safe on a CLI too old for it.
        const perm = effectivePermissions(asked, p.adapter, f.autoMode ?? null);
        console.log(`     permissions: ${perm.label}${perm.fellBack ? ` (update ${{ codex: "Codex", agy: "Antigravity" }[p.adapter] ?? "Claude Code"} for auto mode; until then: edits, the project's tests and read-only git)` : ""}`);
      }
      // The agents' own logs: does cli-baton still understand every kind of record in the newest one? (D-163)
      console.log("\nThe agents' newest logs (read only, never changed):");
      const { logHealth, logHealthLines } = await import("../src/log-health.js");
      for (const l of logHealthLines(logHealth(process.env))) console.log(l);
      // Where state lives, and on Windows the folder it moved from (D-192, D-195).
      console.log("\nState:");
      const { stateLocation, stateLocationLines } = await import("../src/state.js");
      for (const l of stateLocationLines(stateLocation())) console.log(l);
      console.log("");
      for (const t of gw.status().targets) if (t.state !== "ready") console.log(`! ${t.target} is ${t.state}${t.until ? ` until ${when(t.until)}` : ""}: ${t.reason ?? ""}`.slice(0, 300));
      if (flags.has("--live")) {
        const schema = { type: "object", additionalProperties: false, required: ["answer"], properties: { answer: { type: "integer" } } };
        const seen = new Set();
        for (const t of gw.status().targets) {
          if (seen.has(t.adapter) || t.state !== "ready") continue;
          seen.add(t.adapter);
          try {
            const r = await gw.run(`@${t.target}`, "What is 2+3? Reply with the number only.", { schema, timeoutMs: 180000 });
            line(r.data?.answer === 5, `${t.target}: live call answered ${JSON.stringify(r.data)} in ${r.latencyMs} ms`);
          } catch (e) { line(false, `${t.target}: ${e.code} ${e.attempts?.[0]?.reason ?? e.message}`.slice(0, 400)); console.log(`    hint: ${e.attempts?.[0]?.hint ?? e.hint}`); }
        }
      }
      await gw.close();
      return bad ? 1 : 0;
    }
    case "queue": {
      const gw = await createGateway(gwOpts());
      const { Queue, runQueue, readiness } = await import("../src/queue.js");
      const q = new Queue(gw.stateDir ?? ".clibaton");
      const [sub, arg] = positional;
      if (sub === "add") {
        const job = q.add({ model: flag("--model", "best"), prompt: arg ?? "", sessionId: flag("--session"), belowPercent: Number(flag("--below", 90)) });
        console.log(`queued ${job.id}: ${job.model}${job.sessionId ? ` (session ${job.sessionId})` : ""}, runs when a target is ready and below ${job.belowPercent}%`);
      } else if (sub === "remove") console.log(q.remove(arg) ? `removed ${arg}` : `no job ${arg}`);
      else if (sub === "run") {
        const ran = await runQueue(gw, q, { wait: flags.has("--wait"), log: (m) => console.log(m) });
        console.log(`${ran.filter((r) => r.status === "done").length} done, ${q.read().filter((j) => j.status === "queued").length} still queued`);
      } else {
        for (const j of q.read()) {
          const r = j.status === "queued" ? readiness(gw, j) : null;
          console.log(`${j.id}  ${j.status.padEnd(8)} ${j.model.padEnd(14)} ${JSON.stringify(j.prompt.slice(0, 50))}${r ? (r.ready ? `  ready on ${r.target}` : `  waiting: ${r.reason}${r.until ? ` (until ${when(r.until)})` : ""}`) : j.target ? `  on ${j.target}` : ""}${j.error ? `  ${j.error}` : ""}`);
        }
        // An empty list said so (D-221: it printed nothing).
        if (!q.read().length) console.log('No queued prompts. `cli-baton queue add "<prompt>"` queues one to run when an agent is ready; for coding tasks, `cli-baton relay --queue <file>` runs several relays.');
      }
      await gw.close();
      return 0;
    }
    case "app": {
      // The app's page in the browser (D-349), for macOS and Linux, which have no window of their own: the
      // dashboard on a free port, and the browser opened with a one-time code, never the token, since every
      // user of the computer can read a command line.
      { const bad = unknownOptions(rest, new Set(["--port", "--no-open", "--help"]), "app"); if (bad) { console.error(bad); return 2; } }
      const gw = await createGateway({ ...gwOpts(), stateDir: false });
      const { defaultSharedDir } = await import("../src/state.js");
      const dash = await import("../src/dashboard.js");
      const cwds = () => dash.projectFolders({ registryDir: defaultSharedDir(), cwd: process.cwd() });
      const { token } = resolveToken();
      const s = await dash.serveDashboard({ gateway: gw, token, port: Number(flag("--port", 0)), cwds });
      const { spawn } = await import("node:child_process");
      const open = (url) => {
        if (process.env.CLI_BATON_APP_OPEN_TEST) return writeFileSync(process.env.CLI_BATON_APP_OPEN_TEST, url); // tests only
        const [bin, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
        const p = spawn(bin, args, { stdio: "ignore", detached: true, windowsHide: true });
        p.on("error", () => console.log(`Couldn't open a browser here. Open ${s.url}/app and run \`cli-baton dashboard\` for the address with the token.`));
        p.unref();
      };
      console.log(`cli-baton's app is at ${s.url}/app${flags.has("--no-open") ? "" : ", opening it in your browser"}. It runs until you press Ctrl-C.`);
      if (process.platform === "win32") console.log("On Windows, the cli-baton app (its installer is on the releases page) shows the same page in a window of its own, with an icon by the clock.");
      if (!flags.has("--no-open")) open(`${s.url}/app#once=${s.once()}`);
      await new Promise((r) => { process.on("SIGINT", r); process.on("SIGTERM", r); });
      await s.close(); await gw.close();
      return 0;
    }
    case "dashboard": {
      // An option it doesn't have (found for real, D-218: `dashboard --text` started a server instead).
      { const bad = unknownOptions(rest, new Set(["--port", "--once", "--text", "--json", "--cached", "--lan", "--tailscale", "--config", "--no-code-map", "--help"]), "dashboard"); if (bad) { console.error(bad); return 2; } }
      const gw = await createGateway({ ...gwOpts(), stateDir: false });
      const { defaultSharedDir } = await import("../src/state.js");
      const dash = await import("../src/dashboard.js");
      const cwds = () => dash.projectFolders({ registryDir: defaultSharedDir(), cwd: process.cwd() });
      if (flags.has("--once") || flags.has("--text") || flags.has("--json")) {
        const d = await dash.dashboardReport(gw, { cwds: cwds(), refresh: !flags.has("--cached") });
        console.log(flags.has("--json") ? JSON.stringify(d, null, 2) : dash.renderDashboardText(d));
        await gw.close();
        return 0;
      }
      const { token } = resolveToken();
      // From a phone (D-186): opt-in, and only with pairing. Nothing else changes without these flags.
      const wantLan = flags.has("--lan"), wantTs = flags.has("--tailscale");
      let remote = null;
      if (wantLan || wantTs) {
        const { DevicePairing, privateAddresses, pairLink } = await import("../src/remote-access.js");
        const lanHosts = wantLan ? privateAddresses() : [];
        if (wantLan && !lanHosts.length) { console.error("--lan: this machine has no private LAN address (10.x, 172.16-31.x, 192.168.x or fd00::/8); cli-baton never listens on a public one."); await gw.close(); return 1; }
        const { qrText } = await import("../src/qr.js");
        const showCode = (c) => {
          // A picture only where someone can point a camera at it, not in a log (D-300).
          const link = pairLink(remote.urls, c.code), qr = link && process.stdout.isTTY && process.env.TERM !== "dumb" ? qrText(link) : null;
          if (qr) console.log(`\nPoint your phone's camera at this and open the link:\n${qr}\nOr type the address above and this code.`);
          console.log(`pairing code: ${c.code} (one device, until ${new Date(c.expiresAt).toLocaleTimeString()})`);
        };
        remote = { lanHosts, httpsOrigins: [], urls: [], pairing: new DevicePairing({ dir: defaultSharedDir() }), onCode: showCode };
      }
      let s;
      try { s = await dash.serveDashboard({ gateway: gw, token, port: Number(flag("--port", 4120)), cwds, remote }); }
      catch (e) {
        // Started twice (found for real, D-218): it was reported as "a bug it didn't expect".
        if (e?.code !== "EADDRINUSE") throw e;
        const port = Number(flag("--port", 4120));
        console.error(`Port ${port} is already in use, most likely by a cli-baton dashboard you started earlier: open http://127.0.0.1:${port} (\`cli-baton dashboard --once\` prints it here). To run another one, pass --port ${port + 1}.`);
        await gw.close();
        return 1;
      }
      console.log(`dashboard: ${s.url}/#token=${token}`);
      console.log("(the link carries your local token; it never leaves this machine)");
      if (!remote) console.log("To open it on your phone too, on the same Wi-Fi: cli-baton dashboard --lan (it shows a code to point the camera at)");
      let ts = null;
      if (remote) {
        remote.urls.push(...s.lanUrls);
        if (wantTs) {
          const { startTailscaleServe } = await import("../src/tailscale.js");
          try {
            ts = await startTailscaleServe({ port: s.port, onNote: (l) => console.log(`tailscale: ${l}`) });
            s.addOrigin(ts.origin);
            remote.urls.push(ts.url);
          } catch (e) { console.error(`--tailscale: ${e.message}`); await s.close(); await gw.close(); return 1; }
        }
        if (wantLan) console.log(`On your phone, on the same Wi-Fi, open: ${s.lanUrls.join(" or ")}\n  and type the pairing code below.\n  Warning: anyone on this network can reach this page and try a pairing code. It is plain http, so the code and the device cookie cross the network unencrypted; prefer --tailscale on networks you don't control.`);
        if (ts) console.log(`On your tailnet: ${ts.url}\n  Warning: every device signed in to your tailnet can reach this page and try a pairing code (HTTPS; never the public internet).`);
        console.log("A paired device sees this page and can press Resume, Finish it unattended and Dismiss. Revoke devices on the page.");
        remote.onCode(remote.pairing.newCode());
      }
      const stop = async () => { if (ts) await ts.stop(); await s.close(); await gw.close(); process.exit(0); };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return new Promise(() => {});
    }
    // What people call it (found for real, D-218: `cli-baton usage` printed the general help).
    case "usage":
    case "limits":
    case "quota": {
      if (flags.has("--serve")) {
        const gw = await createGateway({ ...gwOpts(), stateDir: false });
        const { serveQuotaView } = await import("../src/quota-view.js");
        const { token } = resolveToken();
        const s = await serveQuotaView({ gateway: gw, token, port: Number(flag("--port", 4110)) });
        console.log(`quota view: ${s.url}/#token=${token}`);
        console.log("(the link carries your local token; it never leaves this machine)");
        const stop = async () => { await s.close(); await gw.close(); process.exit(0); };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        return new Promise(() => {});
      }
      const gw = await createGateway({ ...gwOpts(), stateDir: false });
      if (flags.has("--refresh-claude")) {
        // Free from Claude Code; if that fails, one tiny Claude call, since you asked (D-169, D-318).
        const { refreshClaudeUsage } = await import("../src/claude-usage.js");
        const r = await refreshClaudeUsage(gw);
        console.log(r.ok ? (r.free ? "Claude usage read just now from Claude Code (no tokens used)." : `Claude usage read just now with one small call on ${r.target}.`) : `Claude usage not refreshed: ${r.reason}`);
      } else if (!flags.has("--cached")) {
        // Claude Code says its usage for free (D-318); when it can't, the reading is unknown.
        const { readClaudeUsageFree } = await import("../src/claude-usage.js");
        const r = await readClaudeUsageFree(gw);
        if (!r.ok && !/no Claude target/.test(r.reason)) console.log(`Claude usage unknown: ${r.reason}. \`cli-baton quota --refresh-claude\` asks with one tiny call instead.`);
      }
      const rows = await gw.quota({ refresh: !flags.has("--cached") });
      const { blockingWindow, hasRoom } = await import("../src/quota.js");
      let quiet = false;
      if (!rows.length) { const { agentsFound, firstRunLines } = await import("../src/first-run.js"); console.log((agentsFound(gw.detected).length ? ["None of your agents reports its usage."] : firstRunLines([])).join("\n")); }
      for (const r of rows) {
        const s = r.snapshot;
        const head = s ? (s.allowed === false ? "✗ refused" : s.allowed ? "✓ allowed" : hasRoom(s) ? "✓ has room" : "? unknown") : "· no signal yet";
        console.log(`${r.provider.padEnd(24)} ${head}${s ? `  (${s.source}, ${when(s.at)})` : ""}${r.error ? `  [refresh failed: ${r.error}]` : ""}`);
        for (const w of s?.windows ?? []) {
          // A window whose reset has passed says nothing about now: show it as stale, not current.
          if (w.resetsAt && w.resetsAt <= Date.now()) { console.log(`    ${limitName(w.name).padEnd(14)}   ? (has reset since ${when(w.resetsAt)}; no fresh signal yet)`); continue; }
          console.log(`    ${limitName(w.name).padEnd(14)} ${String(w.usedPercent ?? "?").padStart(3)}% used${w.resetsAt ? `, resets ${when(w.resetsAt)}` : ""}${blockingWindow(s) === w && s.allowed === false ? "  ← blocking" : ""}`);
        }
        for (const c of r.cooldowns) console.log(`    cooldown ${c.target} until ${when(c.until)} [${c.code ?? c.cls}]`);
        if (!s && !r.cooldowns.length) quiet = true;
      }
      // Said once, not under every provider with no signal (found for real, D-218: three times in a row).
      if (quiet) console.log("\n· no signal yet: Claude Code, Codex and Antigravity are asked live; the others say nothing until they hit a limit.");
      await gw.close();
      return 0;
    }
    case "app-report": {
      // For the apps' Copy a report (D-389): their version and the system's, then the last lines of their log with
      // names, folders, quoted words and keys taken out. Printed only; the app puts it on the clipboard.
      const { appReport } = await import("../src/app-report.js");
      const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
      const head = [`cli-baton ${version}, ${flag("--app") ?? "the app"}`, ...(flag("--system") ? [flag("--system")] : [])];
      process.stdout.write(appReport({ head, log: flag("--log"), lines: flag("--lines") ?? process.env.CLI_BATON_REPORT_LINES }));
      return 0;
    }
    case "report": {
      // What happened while you were away (D-191). The bug-report bundle is `bug-report`; `report`
      // with --save or --session still makes that bundle, as it did before.
      if (!flags.has("--save") && !flags.has("--session")) {
        const { overnightReport, renderOvernight, parseSince } = await import("../src/overnight.js");
        const { projectFolders, projectName } = await import("../src/dashboard.js");
        const { defaultSharedDir } = await import("../src/state.js");
        const { join } = await import("node:path");
        let since;
        try { since = parseSince(flag("--since", "12h")); } catch (e) { console.error(e.message); return 2; }
        const shared = defaultSharedDir();
        const projects = projectFolders({ registryDir: shared, cwd: process.cwd() }).map((p) => ({ name: projectName(p), path: p, stateDir: projectStateDir(p) }));
        const { pidAlive } = await import("../src/supervise.js");
        const r = await overnightReport({ projects, eventsDir: shared, since, alive: pidAlive });
        console.log(flags.has("--json") ? JSON.stringify(r, null, 2) : renderOvernight(r));
        return 0;
      }
    }
    // falls through to the bug-report bundle
    case "bug-report": {
      // Opt-in, redacted, printed in full first, saved only with --save, never sent anywhere.
      const gw = await createGateway(gwOpts());
      const { buildReport, suspiciousLines } = await import("../src/report.js");
      let crash;
      if (flags.has("--last-crash")) {
        const { lastCrash } = await import("../src/crash.js");
        const { defaultSharedDir } = await import("../src/state.js");
        crash = lastCrash(defaultSharedDir());
        if (!crash) console.error("No crash has been saved on this machine, so the report has no lastCrash.\n");
      }
      const text = JSON.stringify(await buildReport(gw, { sessionId: flag("--session"), lastCrash: crash }), null, 2);
      process.stdout.write(text + "\n");
      const warn = suspiciousLines(text);
      if (warn.length) console.error(`\n! These lines may still contain personal data; check them before sharing:\n${warn.join("\n")}`);
      if (flags.has("--save")) {
        const file = flag("--out") ?? `cli-baton-report-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
        writeFileSync(file, text + "\n");
        console.error(`\nsaved ${file}. Read it before attaching it to an issue; nothing was sent anywhere.`);
      } else console.error("\nNothing was saved or sent. Add --save to write this to a file you can attach to an issue.");
      await gw.close();
      return 0;
    }
    case "feedback": {
      // A tester's report in one command (D-211): printed, saved with --save, never sent.
      const gw = await createGateway({ ...gwOpts(), stateDir: false });
      const { gatherFeedback } = await import("../src/feedback.js");
      const { defaultSharedDir } = await import("../src/state.js");
      const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
      const body = await gatherFeedback(gw, { words: positional.join(" "), cwd: process.cwd(), sharedDir: defaultSharedDir(), version });
      await gw.close();
      process.stdout.write(body);
      if (flags.has("--save")) {
        const file = flag("--out") ?? `cli-baton-feedback-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
        writeFileSync(file, body);
        console.error(`\nsaved ${file}. Read it, then paste it into a new issue; nothing was sent anywhere.`);
      } else console.error("\nPaste the text above into a new issue (the Beta feedback or Bug report template). Nothing was saved or sent; --save writes it to a file.");
      return 0;
    }
    case "mcp": {
      // MCP server on stdio: stdout carries only protocol messages.
      const { runMcpServer } = await import("../src/mcp.js");
      await runMcpServer({ gatewayOptions: gwOpts(), allowAgent: flags.has("--allow-agent") });
      return 0;
    }
    case "token": {
      const t = resolveToken();
      console.log(t.token);
      console.error(`(from ${t.source})`);
      return 0;
    }
    case "serve": {
      const gw = await createGateway(gwOpts());
      const { token, source, generated } = resolveToken();
      const s = await serve({ gateway: gw, token, port: Number(flag("--port", 4100)), host: flag("--host", "127.0.0.1"), allowAgent: flags.has("--allow-agent") });
      console.log(`cli-baton listening on ${s.url}  (OpenAI base URL: ${s.url}/v1)`);
      console.log(`token: ${generated ? "generated and stored in" : "from"} ${source}  (print it with: ${SELF} token)`);
      console.log(`models: ${gw.status().aliases.map((a) => a.alias).join(", ")}`);
      const stop = async () => { await s.close(); await gw.close(); process.exit(0); };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return new Promise(() => {});
    }
    case "memory": {
      const gw = await createGateway({ ...gwOpts(), detect: false, config: { targets: {} } });
      if (positional[0] === "render") {
        const tools = flag("--tools") ? flag("--tools").split(",") : undefined;
        for (const r of gw.memory.render({ tools, block: flags.has("--block"), dryRun: flags.has("--dry-run") })) console.log(`${r.action.padEnd(16)} ${r.file}${r.reason ? `  (${r.reason})` : ""}`);
      } else {
        console.log(`source: ${gw.memory.path} ${gw.memory.read() == null ? "(missing)" : ""}`);
        for (const s of gw.memory.status()) console.log(`${s.state.padEnd(18)} ${s.file}`);
      }
      return 0;
    }
    case "sessions": {
      const gw = await createGateway({ ...gwOpts(), detect: false, config: { targets: {} } });
      const [sub, id] = positional;
      if (!sub || sub === "list") {
        // What each session was for, not its size (D-216, found for real: a user asking their agent to
        // "show my sessions" got ids and kilobytes). The newest 20; --all for every one.
        const { sessionSummaries } = await import("../src/continue.js");
        const all = gw.sessions.list();
        if (!all.length) console.log(`No sessions here yet. \`${SELF} continue\` in a folder where you used an agent makes the first one.`);
        const ENDED = { answer: "ended on an answer", work: "cut off mid-work", asked: "ended on your message" };
        for (const v of sessionSummaries(gw, { limit: flags.has("--all") ? 0 : 20 })) {
          console.log(`${v.id.padEnd(28)} ${when(v.updatedAt).padEnd(22)} ${String(v.turns).padStart(4)} turn${v.turns === 1 ? " " : "s"}  ${(ENDED[v.ended] ?? "").padEnd(21)} ${v.goal.length > 70 ? `${v.goal.slice(0, 69)}…` : v.goal}`);
        }
        if (!flags.has("--all") && all.length > 20) console.log(`(${all.length - 20} older; --all lists every one)`);
        return 0;
      }
      if (!id) { console.error("session id required"); return 2; }
      if (sub === "show") { const s = gw.sessions.get(id); if (!s) { console.error("no such session"); return 1; } for (const t of s.turns) console.log(`\n[${t.role}${t.target ? ` @${t.target}` : ""}] ${t.text}`); return 0; }
      if (sub === "handoff") { console.log((await gw.sessions.handoff(id)).text); return 0; }
      if (sub === "delete") { console.log(gw.sessions.delete(id) ? "deleted" : "no such session"); return 0; }
      if (sub === "export") {
        const text = gw.sessions.export(id, { stripPaths: flags.has("--strip-paths") });
        if (flag("--out")) { writeFileSync(flag("--out"), text); console.log(`wrote ${flag("--out")} (${text.split(/\r?\n/).filter(Boolean).length} records)`); } else process.stdout.write(text);
        return 0;
      }
      if (sub === "import") {
        const r = gw.sessions.import(readNamedFile(id), { from: flag("--from"), id: flag("--id"), needsTurns: true });
        console.log(`imported session ${r.id} (${r.records} records${r.warnings.length ? `, ${many(r.warnings.length, "preserved unknown record")}` : ""})`);
        return 0;
      }
      if (sub === "validate") {
        const { validateSession } = await import("../src/spec.js");
        const v = validateSession(readNamedFile(id));
        for (const e of v.errors) console.log(`✗ line ${e.line}: ${e.message}`);
        for (const w of v.warnings) console.log(`· line ${w.line}: ${w.message}`);
        console.log(v.ok ? `✓ valid cli-baton/session/1 (${v.records.length} records)` : "✗ not a valid cli-baton/session/1 file");
        return v.ok ? 0 : 1;
      }
      console.error(`unknown sessions command ${sub}`);
      return 2;
    }
    case "hist": {
      // Every exact turn of a session (D-175): the user's prompts, one turn, a range, or a search.
      const { resolveHistory, parseHistArgs, selectTurns, renderHistory, historyJson } = await import("../src/history.js");
      const args = rest.filter((a, i) => !["--config", "--safe-permissions", "--full-access", "--permissions", "--no-code-map"].includes(a) && rest[i - 1] !== "--config" && rest[i - 1] !== "--permissions");
      const [session, ...more] = args;
      if (!session || session.startsWith("--")) { console.error(`usage: ${SELF} hist <session> [N | from to | --grep text] [--json]\n  <session>: latest (this folder), a cli-baton session id, or a Claude Code / Codex session id or its start`); return 2; }
      const gw = await createGateway({ ...gwOpts(), detect: false, config: { targets: {} } });
      try {
        const o = parseHistArgs(more);
        const h = await resolveHistory(gw, session, { cwd: process.cwd(), env: process.env });
        const sel = selectTurns(h.turns, o);
        const { redactDeep } = await import("../src/redact.js");
        console.log(o.json ? JSON.stringify(redactDeep(historyJson(h, sel), gw.redact), null, 1) : gw.redact(renderHistory(h, sel)));
      } finally { await gw.close(); }
      return 0;
    }
    case "events": {
      // Relay events for other tools (D-187): the log, a follow mode, and webhooks.
      const { defaultSharedDir } = await import("../src/state.js");
      const ev = await import("../src/events.js");
      const wh = await import("../src/webhooks.js");
      const dir = defaultSharedDir();
      if (flags.has("--webhooks")) {
        const list = wh.listWebhooks(dir);
        console.log(list.length ? list.map((h) => `  ${h.url}`).join("\n") : "No webhooks. `cli-baton events --webhook <https url>` adds one.");
        return 0;
      }
      const testHook = flag("--test-webhook");
      if (testHook) {
        // One signed sample event, sent now, to check a receiver (D-187).
        const r = await wh.sendTestEvent(dir, testHook);
        if (r.ok) { console.log(`Sent a signed test event (done, relay "test") to ${testHook}: HTTP ${r.status}. The receiver should say its signature is good.`); return 0; }
        console.error(`--test-webhook: ${r.error}`);
        return 1;
      }
      const hook = flag("--webhook");
      if (hook) {
        if (flags.has("--remove")) { console.log(wh.removeWebhook(dir, hook) ? `Removed the webhook ${hook}.` : `No webhook ${hook}.`); return 0; }
        try {
          const { secret } = wh.addWebhook(dir, hook);
          console.log(`Every relay event now goes to ${hook}, as a signed JSON POST.\nSecret (shown once; keep it with the receiver): ${secret}\nCheck X-Cli-Baton-Signature: sha256=HMAC-SHA256(secret, "<X-Cli-Baton-Timestamp>.<body>"). docs/TROUBLESHOOTING.md has an example.`);
          return 0;
        } catch (e) { console.error(`--webhook: ${e.message}`); return 2; }
      }
      const json = flags.has("--json"), limit = Number(flag("--limit", 50)) || 50;
      const show = (list) => { for (const e of list) console.log(json ? JSON.stringify(e) : ev.renderEvent(e)); };
      let events, cursor;
      if (flag("--since")) ({ events, cursor } = ev.eventsSince(dir, flag("--since"), { limit }));
      else { const all = ev.readEvents(dir); events = all.slice(-limit); cursor = all.at(-1)?.id ?? null; } // the newest ones
      if (!events.length && !json) console.log("No relay events yet. They appear as relays start, finish turns, switch agents, need you and finish.");
      show(events);
      if (!flags.has("--follow")) return 0;
      // Like tail -f (D-187): read the log only when it changed, and print what is after the cursor.
      await ev.followEvents(dir, cursor, { onEvents: show });
      return 0;
    }
    case "settings": {
      // One list behind this command and the dashboard's Settings page (D-266).
      const [sub = "list", name, ...more] = positional;
      const { st, rows, broken } = await settingsHere();
      const said = (r) => `${r.name} is now ${r.shown}${r.from !== "user" ? ` (but ${r.from === "flag" ? "a flag" : r.from === "environment" ? `${r.setting.env} in your environment` : "this project's file"} decides here)` : ""}`;
      if (sub === "list") {
        if (flags.has("--json")) { console.log(JSON.stringify(st.settingsData(rows), null, 2)); return 0; }
        console.log(st.renderSettings(rows, { file: st.settingsFile(), broken }));
        return 0;
      }
      if (sub === "get") {
        const r = rows.find((x) => x.name === String(name ?? "").toLowerCase());
        if (!r) { console.error(`${name ? `No setting named ${name}.` : "Which one?"} The settings: ${rows.map((x) => x.name).join(", ")}`); return 2; }
        console.log(flags.has("--json") ? JSON.stringify(st.settingsData([r])[0], null, 2) : st.renderSetting(r));
        return 0;
      }
      if (sub === "set") {
        if (!name || !more.length) { console.error("usage: cli-baton settings set <name> <value>   (cli-baton settings lists them)"); return 2; }
        try { st.setUserSetting(name, more.join(" ")); } catch (e) { console.error(e.message); return 2; }
        const r = (await settingsHere()).rows.find((x) => x.name === st.settingNamed(name).name);
        console.log(said(r));
        if (r.name === "takeover" && r.value) await takeoverTurnedOn();
        if (r.name === "hand-over") { const said = await (r.value === "off" ? st.handOverOff : st.handOverReady)(process.env); if (said) console.log(said); }
        return 0;
      }
      if (sub === "reset") {
        if (!name && !flags.has("--all")) { console.error("usage: cli-baton settings reset <name>, or --all for every one"); return 2; }
        try { const n = st.resetUserSetting(name ?? null); console.log(n.length ? `Back to the default: ${n.join(", ")}.` : "Nothing to reset: all of them are at their defaults."); if (n.includes("hand-over")) { const said = await st.handOverOff(process.env); if (said) console.log(said); } } catch (e) { console.error(e.message); return 2; }
        return 0;
      }
      if (sub === "guide") {
        // A short guided mode: the four choices people make once. Enter keeps what is there.
        if (!process.stdin.isTTY) { console.error("`settings guide` asks questions, so it needs a terminal. Use `cli-baton settings set <name> <value>` instead."); return 2; }
        const { createInterface } = await import("node:readline/promises");
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const now = (n) => rows.find((x) => x.name === n);
        const askFor = async (n, question) => {
          for (;;) {
            const a = (await rl.question(`${question} [${now(n).shown}] `)).trim();
            if (!a) return;
            try { st.setUserSetting(n, a); return; } catch (e) { console.log(`  ${e.message}`); }
          }
        };
        try {
          console.log("A few questions; press Enter to keep what is in brackets.\n");
          await askFor("takeover", "When one of your agents stops at its usage limit, should cli-baton finish the task by itself? (on/off)");
          await askFor("hand-over", "Near the limit (95%), may a session you use hand its task over before it is cut off? off (only a warning), ask (a Hand over now button) or auto");
          await askFor("permissions", "What may agents do without asking? auto (they check risky commands themselves), safe (edits and tests only) or full (anything)");
          await askFor("quiet-hours", "Hours with no phone messages, like 22:00-07:00 (none for any time)");
          await askFor("never-touch", "Folders cli-baton must never work in, separated by commas (none for no such folder)");
        } finally { rl.close(); }
        const after = (await settingsHere()).rows;
        console.log(`\n${st.renderSettings(after)}\n\nThe agents and their order: ${SELF} models    Phone messages: ${SELF} notify`);
        if (after.find((x) => x.name === "takeover").value && !now("takeover").value) await takeoverTurnedOn();
        if (after.find((x) => x.name === "hand-over").value !== now("hand-over").value) { const said = await (after.find((x) => x.name === "hand-over").value === "off" ? st.handOverOff : st.handOverReady)(process.env); if (said) console.log(said); }
        return 0;
      }
      console.error(`unknown: settings ${sub}. Try: cli-baton settings, settings get <name>, settings set <name> <value>, settings reset <name>, settings guide`);
      return 2;
    }
    case "notify": {
      // Phone notifications (D-160): `notify --test` sends one test message to each channel set up.
      const { notifyChannels, sendNotification, channelName, readSavedChannels, saveChannel, savedProblem } = await import("../src/notify.js");
      const sub = positional[0];
      if (sub === "setup") {
        // D-267: pick a service, paste, get a test message. Saved in a file only you can read.
        const ns = await import("../src/notify-setup.js");
        const here = ns.servicesHere();
        const piped = !process.stdin.isTTY;
        // Piped in (a script): one line per answer, in order; nothing is asked.
        const lines = piped ? readFileSync(0, "utf8").split(/\r?\n/) : null;
        const asker = piped ? null : await ns.terminalAsker();
        const ask = async (q) => (piped ? (process.stdout.write(`${q}\n`), lines.shift() ?? "") : asker.ask(q));
        // What you paste isn't shown.
        const askSecret = async (q) => (piped ? ask(q) : asker.askSecret(q));
        try {
          let kind = positional[1]?.toLowerCase();
          if (!kind) {
            console.log("Which service should cli-baton message?");
            here.forEach((s, i) => console.log(`  ${i + 1}  ${s.name.padEnd(9)} ${s.note}`));
            const a = (await ask("Number: ")).trim();
            kind = here[Number(a) - 1]?.kind ?? here.find((s) => s.kind === a.toLowerCase())?.kind;
            if (!kind) { console.error("No such choice; nothing was saved."); return 2; }
          }
          const r = await ns.setupService(kind, { ask, askSecret, say: (t) => console.log(t), confirm: async (q) => !piped && /^y(es)?$/i.test((await ask(`${q} [y/N] `)).trim()), project: process.cwd().split(/[\\/]/).filter(Boolean).at(-1) ?? "project" });
          // Pictures go to your own Telegram chat and Discord channel only (D-321), so they are offered here.
          if (r.saved && (kind === "telegram" || kind === "discord")) {
            const st = await import("../src/settings.js");
            if (!st.settingValue("screenshot").value && /^y(es)?$/i.test((await ask("Send pictures of the finished page with each done message (before, after, and at phone size)? They show whatever is on that page. [y/N] ")).trim())) {
              st.setUserSetting("screenshot", "on");
              console.log("Pictures are on (screenshot). They use a Chrome, Edge or Chromium already installed; cli-baton installs none. `cli-baton settings set screenshot off` turns them off.");
            }
          }
          return r.saved ? 0 : 1;
        } finally { asker?.close(); }
      }
      if (sub === "remove") {
        const kind = positional[1]?.toLowerCase(), saved = readSavedChannels();
        if (!kind || !(kind in saved)) { console.error(`${kind ? `${kind} isn't set up with notify setup.` : "Which one?"} Saved: ${Object.keys(saved).join(", ") || "none"}`); return 2; }
        saveChannel(kind, null);
        console.log(`Removed ${kind}: it gets no more relay messages.`);
        return 0;
      }
      const gw = await createGateway({ ...gwOpts(), stateDir: false });
      const config = gw.notifyConfig;
      // D-266: a project's config file came with the repository, so its notify section isn't read.
      const fromProject = gw.projectConfigFile && gw.settings?.notify ? gw.projectConfigFile : null;
      await gw.close();
      if (fromProject) console.error(`  ! ${fromProject} has a "notify" section, which cli-baton no longer reads: a project's file comes with the repository, so somebody else may have written it. Set yours with \`cli-baton notify setup\`.`);
      const saved = readSavedChannels();
      const { channels, problems } = notifyChannels(process.env, config, saved);
      if (savedProblem()) problems.unshift(savedProblem());
      for (const p of problems) console.error(`  ✗ ${p}`);
      if (!flags.has("--test")) {
        console.log(channels.length ? `Phone notifications go to: ${channels.map((c) => `${channelName(c)} (${c.from})`).join(", ")}. \`cli-baton notify --test\` sends a test message; \`cli-baton notify setup\` adds another.` : NOTIFY_SETUP);
        return problems.length ? 1 : 0;
      }
      if (!channels.length) { console.log(NOTIFY_SETUP); return 1; }
      const project = process.cwd().split(/[\\/]/).filter(Boolean).at(-1) ?? "project";
      const results = await sendNotification({ project, status: "test", summary: "A test message from cli-baton notify --test. Relays will tell you here when they are done, stuck, waiting for a usage reset or need a review." }, { config, saved });
      for (const r of results) console.log(r.ok ? `  ✓ ${r.channel}: sent` : `  ✗ ${r.channel}: ${r.error}`);
      return results.every((r) => r.ok) && !problems.length ? 0 : 1;
    }
    case "cooldowns": {
      const gw = await createGateway({ ...gwOpts(), stateDir: false });
      // With nothing after it, the list (found for real, D-221: it printed only a usage line).
      if (!positional.length) {
        const cooling = gw.status().targets.filter((t) => t.state === "cooling" || t.state === "unavailable");
        for (const t of cooling) console.log(`${t.target.padEnd(18)} ${t.state === "cooling" ? `until ${when(t.until)}` : "unavailable"}${t.code ? `  [${t.code}]` : ""}${t.reason ? `  ${String(t.reason).slice(0, 120)}` : ""}`);
        console.log(cooling.length ? "\n`cli-baton cooldowns clear <target>` lets one go now (it will hit the same limit if it hasn't reset)." : "No agent is cooling down or unavailable.");
        await gw.close();
        return 0;
      }
      if (positional[0] !== "clear") { console.error("usage: cooldowns [clear [<target>]]"); return 2; }
      if (positional[1] && !gw.status().targets.some((t) => t.target === positional[1])) { console.error(`There is no agent called ${positional[1]} here. \`${SELF} cooldowns\` lists the ones that wait.`); await gw.close(); return 1; }
      gw.clearCooldown(positional[1]);
      console.log(`cleared ${positional[1] ?? "all cooldowns"}`);
      return 0;
    }
    case "version": case "--version": case "-v": {
      console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
      return 0;
    }
    default: {
      if (process.argv.length > 2 && !["help", "--help", "-h"].includes(cmd)) { console.error(unknownCommand(cmd, HELP_ALL)); return 2; }
      const topic = positional[0] ?? null;
      console.log(topic === "all" ? HELP_ALL : topic === "relay" ? HELP_RELAY : (topic && commandHelp(HELP_ALL, topic)) || HELP);
      // No arguments: the first thing a new user runs. With no agent, or one, it says what to do next (D-200).
      if (process.argv.length <= 2) {
        const fr = await import("../src/first-run.js");
        const gw = await createGateway({ ...gwOpts(), stateDir: false });
        const here = fr.agentsHere(gw.detected, (await import("../src/model-order.js")).readModelOrder(gw), gw.config.targets);
        const lines = fr.firstRunLines(here.agents, { waiting: here.waiting });
        await gw.close();
        if (lines.length) console.log(`\n${lines.join("\n")}`);
        return 0;
      }
      return 0;
    }
  }
}

main().then((code) => { if (code !== undefined) process.exitCode = code; }, async (e) => {
  // A GatewayError says what happened and what to do; anything else is a bug in cli-baton (D-210).
  const crash = await import("../src/crash.js");
  if (!crash.isUnexpected(e)) { console.error(describeError(e)); process.exitCode = 1; return; }
  // A port something else holds isn't a bug in cli-baton (found for real, D-218: \`serve\` and
  // \`dashboard\` started twice were reported as crashes).
  if (e?.code === "EADDRINUSE") {
    console.error(`Port ${e.port ?? "(the one asked for)"} on ${e.address ?? "127.0.0.1"} is already in use: by another copy of this command you started earlier, or another program. Use that one, or pass --port with a free port.`);
    process.exitCode = 1;
    return;
  }
  const disk = crash.diskTrouble(e);
  if (disk) { console.error(disk); process.exitCode = 1; return; }
  let saved = null, file = null;
  try {
    const { defaultSharedDir } = await import("../src/state.js");
    const dir = defaultSharedDir();
    const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
    saved = crash.saveCrash(e, { stateDir: dir, version });
    file = saved ? crash.crashFile(dir) : null;
  } catch { /* report it below instead */ }
  for (const line of crash.crashLines({ saved: Boolean(saved), file })) console.error(line);
  if (!saved) console.error(crash.crashScrubber()(e?.stack ?? String(e)));
  process.exitCode = crash.CRASH_EXIT;
});

/** Resumes, supervised and detached, every relay on this machine that a crash or reboot cut off. */
/** Relays on this machine that a crash or reboot cut off: [{ cwd, goal, args }]. */
async function cutOffRelays(o = {}) {
  const { interruptedRelays } = await import("../src/supervise.js");
  const { defaultSharedDir } = await import("../src/state.js");
  return interruptedRelays(defaultSharedDir(), await relayStates(), undefined, o);
}

/** Reads the state of a relay or queue in the registry. */
async function relayStates() {
  const { join } = await import("node:path");
  const { readRelay } = await import("../src/relay.js");
  const { readStateFile } = await import("../src/supervise.js");
  return (cwd, entry) => {
    const stateDir = projectStateDir(cwd);
    if (entry.queue) { try { return readStateFile(join(stateDir, "queue.json")); } catch { return null; } }
    return readRelay({ stateDir }, entry.id);
  };
}

/** Relays and queues on this machine that a live process is running. */
async function runningRelays() {
  const { readRegistry, pidAlive } = await import("../src/supervise.js");
  const { defaultSharedDir } = await import("../src/state.js");
  const read = await relayStates();
  return Object.values(readRegistry(defaultSharedDir()).relays).filter((r) => { const st = existsSyncSafe(r.cwd) ? read(r.cwd, r) : null; return st && ["running", "waiting"].includes(st.status) && st.pid && pidAlive(st.pid, st.writtenAt); });
}

async function resumeCutOffRelays(onStart = () => {}, { paused = false } = {}) {
  const { mkdirSync, openSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { spawn } = await import("node:child_process");
  const found = await cutOffRelays({ paused });
  for (const r of found) {
    const { fd: log, shown } = openRelayLog(r.cwd);
    const child = spawn(process.execPath, [process.argv[1], "relay", ...r.args, "--supervise"], { cwd: r.cwd, stdio: ["ignore", log, log], detached: true, windowsHide: true });
    onStart(child);
    child.unref();
    console.log(`resumed the ${r.branch === "queue" ? "queue" : `relay on ${r.branch}`} in ${r.cwd} that was ${paused ? "stopped" : "cut off"} (pid ${child.pid}); log: ${shown}`);
  }
  return found;
}

/** The targets whose CLI says it isn't signed in (`claude auth status`, `codex login status`): one ask per CLI. */
async function signedOut(gw) {
  const { signInStatus } = await import("../src/probe.js");
  const out = new Set(), asked = new Map();
  const all = Object.values(gw.config.targets).map((t) => ({ t, key: `${t.adapter}|${t.bin ?? ""}` }));
  for (const { t, key } of all) if (!asked.has(key)) asked.set(key, signInStatus(t.adapter, t.bin, process.env)); // all at once
  for (const { t, key } of all) {
    if ((await asked.get(key)).signedIn === false) out.add(t.id);
  }
  return out;
}

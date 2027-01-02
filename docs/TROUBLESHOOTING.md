# Troubleshooting

Start with these two commands. Both are read-only and make no model calls:

```bash
cli-baton doctor     # each CLI found: version, what it supports, sign-in state, quota source
cli-baton quota      # each subscription: usage per window, next reset, predicted wall
```

If you're reporting a problem, `cli-baton bug-report` prints a redacted bundle: versions,
capabilities, target states, and environment variable *names* only. It is printed in full before
anything is saved, and it is never sent anywhere. Paste the parts you're comfortable sharing
into the issue.

If cli-baton says "cli-baton hit a bug it didn't expect", that's our bug, not your setup. It saved what
happened (redacted, the last 5 crashes) in `crash.json` in its state folder; `cli-baton bug-report --last-crash`
adds the newest to the bundle.

## Things we hit for real, and what to do

**The dashboard shows other relays and limits than a terminal inside Claude desktop does** (before
0.2.0). Windows gives apps installed from the Microsoft Store, like Claude desktop, their own private
copy of `%LOCALAPPDATA%`, where cli-baton used to keep its machine-wide state, so the two kinds of
terminal kept separate relay lists and usage readings. cli-baton now keeps it in
`%USERPROFILE%\.cli-baton\state`, which isn't redirected, and copies the old state there on first run
from each kind of terminal (D-192). Relays started before that keep their worktrees where they were.
A watcher still running the old version writes to the old place: restart it (`cli-baton watch`). `cli-baton doctor` shows where state is, whether the old state was copied, and any watcher still running from the old folder.

**`cli-baton upgrade` says "Your local changes to the following files would be overwritten by merge:
packages/core/bin/cli-baton.js"** (installed with the install script before 28 December 2026). npm marks
that file executable in the app folder, and git took the mark for a change of yours, so every update
that touched the file stopped there. Your installed version still works. Run the install line from the
README again: it updates the app folder in place and fixes this for good (D-310).

**"the setup command `npm ci` left a broken link in node_modules, twice"** (relay, before any agent).
A link npm made in the relay's worktree points to a folder that doesn't exist, so the tests would
fail for a reason no agent can fix in the code. On Windows, the usual cause was cli-baton's folder
being one a Microsoft Store app (Claude desktop) redirects; cli-baton 0.2.0 moved it (D-192), so
update. Otherwise, check that the workspace packages are where `package.json` says.

**"12 records of a kind cli-baton doesn't know yet were skipped: …"** (when `continue` imports a
session). The agent changed its log format: the log holds a kind of record cli-baton
doesn't read yet. Everything else was imported, and the handoff uses it. What those records hold
(a new kind of message, say) may be missing from the handoff. `cli-baton doctor` reads the newest
log of each agent, only reading them and never changing them. It names any unknown kinds
along with the CLI version that wrote them. A report with those names and that version tells us
what to teach cli-baton.
**The handoff ends with a "Code map".** In a git repo, the next agent gets the files the session
touched or named, with their top-level functions and classes and their line numbers at the current
commit. It's small (at most 2% of the handoff) and holds no file contents. To leave it out, add
`--no-code-map` to `continue` or `relay`.

**"The arguments look split by your shell"** (relay exits 2 before starting). In Windows
PowerShell 5.1, quotes inside a single-quoted argument are dropped, so
`--verify 'npx vitest run -t "^(?!slow tests)"'` arrives in pieces. Use PowerShell 7 (`pwsh`),
write the inner quotes as `\"`, or put the command in an npm script and pass `--verify "npm run
test:relay"`.

**"Codex: model is not supported when using Codex with a ChatGPT account"** (MODEL_NOT_FOUND)
Your `~/.codex/config.toml` names a model your plan can't use. cli-baton picks the account's
default model from `codex app-server` (`model/list`) when it detects Codex, so this only happens
if you pinned `model` on a target. Run `cli-baton doctor` to see the models your account
offers.

**An agent answers with a warning instead of an answer** (for example "⚠ You do not have a
valid license"). Some ACP agents report refusals as ordinary messages. cli-baton classifies the
known shapes as AUTH_REQUIRED and fails over. If you see one that isn't caught, please report it
with `cli-baton bug-report`.

**`quota` shows "has reset since … no fresh signal yet."** The last snapshot is from a window
that has already reset. Claude reports usage only as part of a call, so the number refreshes on
your next Claude call. Codex is read live from `codex app-server`.

**A coding agent says it "could not run npm test".** That's the CLI's own permission system
working. In a relay, Claude Code, Codex and Antigravity run in their auto modes, which refuse what looks risky; the other
agents may edit files and run the project's tests. It rarely matters: cli-baton runs your test command
itself after every turn. `--full-access` turns the agents' checks off; use it only in a folder you're
willing to let them change.

**Claude Code started on a task the relay already finished**, or that you went on with in another agent. It goes on
by itself when its limit resets, as long as it is open: close it before `cli-baton continue`. For relays, run
`cli-baton watch --install --relay auto` once: it adds the hook that stops that restart (`cli-baton doctor` says if
it's missing). Or turn it off for every session with `"autoContinueAtUsageLimit": false` in `~/.claude/settings.json`.

**No notification when Claude hit its limit.** The hook is opt-in: run `cli-baton hooks status`
in the project (or `--user`), then `hooks install`. It uses Claude Code's `StopFailure` event
(`rate_limit`). Its last event is in `.clibaton/last-wall.json`. Notifications use a Windows
toast, `osascript` on macOS, or `notify-send` on Linux (with the Windows or Mac app, they come from the app, with
its name, and a click opens it); if your desktop blocks them, the terminal notification (OSC 9) still shows in
terminals that support it.

**Every call fails with ALL_TARGETS_COOLING.** Every backend in the alias is waiting out a wall.
The error carries `retryAt`. `cli-baton queue add …` runs the job after the reset, or you
can add another backend to the alias.

**A CLI updated and calls now fail with FORMAT_CHANGED.** cli-baton saw output it doesn't
recognize, tried its fallback driver, and is telling you rather than guessing. Update cli-baton,
or pin the target to the older driver (`driver: "json"`) until a release supports the new
format.

**Gemini CLI: "This client is no longer supported for Gemini Code Assist for individuals"**
(AUTH_REQUIRED). Google has ended Gemini CLI sign-in for individual Google accounts. Use your own
`GEMINI_API_KEY` (or `GOOGLE_CLOUD_PROJECT`), or cli-baton's `gemini-api` adapter. If the key is
set and you still get this error, Gemini CLI is using its saved Google sign-in: run `gemini`, type
`/auth` and choose "Use Gemini API Key". For a Google subscription, use Antigravity (`agy`)
instead. A free key allows about 20 requests a day per model, which a few agent turns use up
(cli-baton waits for the reset).

**Antigravity (`agy`) is skipped with "only used with allowEdits"** (`UNSUPPORTED_MODE`). Antigravity follows
**your own agy permission settings** and edited files without asking in testing, so cli-baton can't keep it
read-only. It works in your project only where edits are allowed: in a relay always, with `continue` when you
add `--allow-edits`. It then runs in agy's auto mode (edits and safe commands), or its accept-edits mode in a
version without auto; what agy still asks about is refused. Plain prompts are unaffected: they run in an empty
folder.

**Antigravity only checks work and never finishes it.** Working on a task needs an Antigravity with `agy acp`;
`cli-baton doctor` says if yours has it. `agy update` gets the newest.

**OpenCode hit its limit and no other agent took over.** When the limit says when to come back, OpenCode waits for that
by itself and then goes on in the same folder, so cli-baton tells you and starts nothing beside it. To let another
agent finish it now, press Esc in OpenCode, then Finish it on the page or `cli-baton relay --pickup --from opencode`.
When OpenCode gave up, another agent takes over as usual. A limit counts after a minute without a sign of life: until
then OpenCode may be trying again. Sessions begun with `opencode run` are a program's and don't count.

**Antigravity stopped at its limit and cli-baton didn't notice.** It notices sessions you typed in, in Antigravity's app
or in `agy` in a terminal, in a folder you had open. A one-off `agy -p` call isn't one of them. cli-baton reads
Antigravity's own files (in `~/.gemini`), which an update of Antigravity can change: the "Antigravity log" line of
`cli-baton doctor` says whether it still can. `cli-baton relay --pickup --from agy` in that folder takes your newest
session there whether it was noticed or not.

**"No coding agent found", but you have the Claude or Codex app.** cli-baton uses the program inside the
app when there is no `claude` or `codex` command. If it still isn't found, open a coding session
in the app once, update the app, and run `cli-baton doctor` again.

**Windows: an agent CLI isn't found even though it works in your terminal.** Set the
`*_BIN` variable to the full path (for example `CLAUDE_BIN`), or make sure the folder is on
the PATH that your Node process inherits.

## On a Mac

Three things a Mac does by itself:

- **Sleep and a closed lid.** While an agent works, cli-baton keeps the Mac from going to sleep by itself, and lets
  go when the relay ends. Closing the lid puts a Mac to sleep all the same, unless it is on power with an outside
  display. Nothing runs while it sleeps, the agent included, so keep the lid open, or the Mac on power with a
  display, while a task runs.
- **At login.** The watcher (`cli-baton watch --install`) is a login item. macOS
  says "Background Items Added" once, under the name of the Node it runs on; it is in System Settings → General →
  Login Items, and `cli-baton uninstall` takes it away.
- **Notifications** come from the cli-baton app, with its name and icon, once you allow them when the app asks at
  the end of its first start (or in System Settings → Notifications → cli-baton). A click opens the app: a finished
  task on Finished, anything else on Home. Without the app, or while its notifications aren't allowed, they go
  through `osascript`, so they show as Script Editor's, and only if Script Editor may show notifications.

## Relay: why it stopped, and what its notes mean

[How cli-baton decides a task is done](DONE.md) has the full list of checks.

**"stuck: no progress in 3 turns".** The agents kept handing back the same code with the same
failing tests. Read the last failure in `cli-baton dashboard --once` (or the relay's output), give the next agent a hint with
the `cli-baton run --session … --agent --allow-edits "<hint>"` line the relay printed, then
`cli-baton relay --resume`.

**"needs-review: … --review needs an approval from an agent other than X".** You asked for a
review and no agent other than the one that did the work answered. Sign in another agent (or drop
`--review-by` if it names only the implementer), then `cli-baton relay --resume`. The relay keeps
the pending review, so the work isn't redone. Exit code 3.

**"changes-requested: … did not approve it after N review round(s)".** The reviewer still found
problems after the last round. Read them in the output, fix or give a hint, then `--resume`
(another round starts). Exit code 3.

**"unverified: … isn't shown to hold".** The tests pass, but a separate check couldn't confirm
something you asked for, under "What was asked" (✗ marks it). Often the agent said done without
doing it. `--resume` gives the agents two more rounds; `--correct "<text>"` changes the request if
it was wrong, even after the relay finished as done (it reopens on the same branch). Exit code 4.

**"not done yet: only N tests pass now, but M passed before any change".** An agent skipped,
deleted or broke tests to get green. The relay hands that back to the agent; you don't need to do
anything. If it keeps happening on one project, the relay remembers it as a lesson and tells later
agents up front.

**"in a fresh checkout of the commit, … fails".** It passes on disk but not from the commit alone:
a generated, ignored or untracked file. With "only N tests pass", a test file was taken out of git
(`git rm --cached`, or added to `.gitignore`).

**"the checkpoint commit failed".** A commit hook rejected the turn's commit, or git couldn't
write. The relay retries and tells the next agent git's error. If it keeps failing it stops as
stuck, never done. Fix the hook, then `cli-baton relay --resume`.

**"note: the agent moved to branch …; its work is back on baton/relay-…".** The agent switched
branches. Its work was brought back to the relay's branch, which is the one to review. The agent's
branch is still there; delete it if you don't want it.

**"note: removed git's index.lock" / "note: the agent changed git's hooks path".** Left behind by
the agent's turn and put right. Nothing to do.

**"… passed (2 packages counted as one test each; `go test -v` counts each test)".** Plain
`go test` prints one line for each package that passes, so the relay can only count packages, and
a test deleted from a package that still has others goes unnoticed. Give `--verify "go test -v ./..."`
to count each test.

**"↻ `<test>` failed, then passed when run again on the same code: flaky, not counted".** A test
in your suite is flaky. The relay ran the tests again with nothing changed, and they passed, so it
carried on. The summary lists every flaky test it saw. It's worth fixing them: a test that fails
twice in a row counts as a real failure, and a relay can lose a turn to it.

**"the work doesn't do everything the goal asks yet: a hidden acceptance check fails".** Everything
else passed, but a `--hidden-check` didn't. The agents get another turn and aren't told the check's
command. If it keeps failing, run the check yourself on the relay's branch to see what's missing,
and make the goal say it plainly. **"the hidden check names …, which is in the repository"**: move
that file outside the repository, or the agents can read it.

**"note: stopped a process left running after turn N: …"**. The agent started something in the
background (a dev server, a watcher) and its turn ended with it still running. The relay stopped
it, since nothing else would. If your tests need a server, start it in `--setup`: processes setup
starts are left alone. To keep them all, use `--keep-processes`.

**"main changed since the relay started, and merging it conflicts in …; the next turn resolves it".**
Your branch moved on while the agents worked, at the same place as the task's change. The next
agent resolves the conflict on the relay's branch; yours isn't touched. Check the resolution
when you review: the summary lists the files. If you'd rather resolve it yourself, run the relay
with `--no-update-branch`.

**"note: aa asked "…" and changed nothing; the next turn is told nobody can answer".** The agent
ended its turn with a question instead of working. Nobody answers during a relay, so the next
turn is told to choose and carry on. The summary repeats the question: check that what was
chosen is what you wanted, and make the goal say it next time.

**"`npm test` did not finish within 60 minutes before any change".** The relay stopped before any
agent ran, because a test command that never finishes can't show the task is done. The tests
already run with `CI=true`; if the command still watches for changes, give one that runs once and
exits (`npx jest`, `npx vitest run`). If the suite is just slow, pass `--verify-timeout <minutes>`.

**"did not finish within N minutes and was stopped".** During the task, a run of the tests took
longer than its limit (three times the first run, at least 5 minutes). Usually the agent's change
made a test hang, and the next agent is told. If the suite is sometimes this slow on its own, raise
the limit with `--verify-timeout <minutes>`.

**"files in your own checkout changed during turn N".** While a worktree relay ran, files changed in
your own checkout. If you were working there, that's you. If not, an agent wrote outside its
worktree: check those files. The relay never reverts them.

**"Every agent is cooling down after a timeout or an outage".** Not a usage limit: a backend timed
out or was unreachable. The relay waits a short cooldown and carries on.

## The dashboard on your phone

`cli-baton dashboard` listens on this computer only. Two opt-in ways let another device in:

- **`--tailscale`** (recommended): the page on your tailnet, over HTTPS, at an address like
  `https://<this-machine>.<tailnet>.ts.net/`. Only devices signed in to your tailnet can reach
  it, never the public internet (cli-baton never runs `tailscale funnel`). It needs:
  - Tailscale installed on this computer and your phone, both signed in to the same tailnet;
  - MagicDNS and HTTPS certificates turned on in the Tailscale admin console. The first time,
    Tailscale may print a link to turn HTTPS on; cli-baton shows it.

  The mapping lasts only while the dashboard runs. cli-baton never touches a `tailscale serve`
  mapping you made yourself, and takes port 8443 or 10000 when 443 is in use.
- **`--lan`**: the page also on this computer's private address (10.x, 172.16–31.x, 192.168.x
  or an IPv6 fd00:: address), on the same port. It is plain http: on a network you don't
  control, the pairing code and the device cookie can be read by others on it. Use it at home,
  and `--tailscale` elsewhere. cli-baton refuses to listen on a public address or 0.0.0.0.

**Pairing a phone.** The terminal shows a square QR code when the dashboard starts; on the
computer's page, **Pair a device** makes a new one. Point the phone's camera at it, open the link,
and press **Pair this device**: the code is already filled in. Without a camera, open the printed
address on the phone and type the 6-digit code. A code works once, for 10 minutes. The phone then keeps
a device cookie for 30 days: it sees the page and can press **Finish it unattended**, **Resume**
and **Dismiss**. It can't make pairing codes. Paired devices are listed under **Devices** with
**Revoke**. Only a hash of each device's secret is stored, in cli-baton's shared state folder
(`dashboard-devices.json`).

**Revoking a phone.** On the computer's page (or any paired device), under **Devices**, press
**Revoke** next to it. Its cookie stops working at once; the next time it loads the page it asks
for a code again. Pairing it again needs a new code from the computer. A lost phone: revoke it.
To drop every device, stop the dashboard and delete `dashboard-devices.json` from cli-baton's
shared state folder.

**What `--lan` exposes, and to whom.** Anyone on the same network can open the address and see
the page's shell and the pairing form, nothing else. Without a paired device or the token they
get no relay, folder, goal or usage data, and every button press is refused. A paired device
sees everything the dashboard shows (goals, folders, agents, spending, verification results) and
can press the buttons. Because `--lan` is plain http, someone who can watch that network's
traffic could read a pairing code as it's typed, or a device's cookie, and use them. So use
`--lan` on a network you trust, and `--tailscale` anywhere else.

**On a phone** (a screen 640 pixels wide or less), "Needs you" comes first, its buttons fill the
width, and tables become stacked rows with each value under its column's name, so nothing
scrolls sideways.

**"too many wrong codes; pairing is locked".** Five wrong codes in 10 minutes lock pairing for
10 minutes, whoever typed them. Wait, then make a new code on the computer.

**"unknown host" (421).** The page was opened under an address the dashboard didn't print (a
different name for this machine, or a DNS trick). Open the address the terminal printed.

**"this request didn't come from a page of this dashboard" (403).** A button press came without
the dashboard's own page as its origin, or from another site. Reload the page from the printed
address. A script using the token can leave the Origin header out.

## Phone notifications

A relay can tell your phone when it ends **done**, **stuck**, **waiting for a usage reset** or
**needs review**, besides the desktop notification.

**The easy way:** `cli-baton notify setup`. Pick ntfy, Telegram, Discord, Slack, or Apprise (offered when
the `apprise` command is installed: then every service Apprise knows works too, with your own Apprise
setup). Paste the one thing it asks for and you get a test message at once. For ntfy, press Enter and it
makes a topic of your own; for Telegram you paste the bot's token and send the bot the number it shows,
which is how it knows the chat is yours. What you paste isn't shown on the screen; it goes to `notify.json` in your settings folder (only you can
read it), never into a project, and is never printed. `cli-baton notify` lists what is set up and
`cli-baton notify remove <service>` stops one. The same message is not sent twice within half an hour.

Or set one or more channels as environment variables (they win over what setup saved), or in the
`notify` section of a config file you name with `--config`. Never put them on
the command line: they'd end up in your shell history. A project's own `clibaton.config.json` is not
read for this: it comes with the repository, so somebody else may have written it (`cli-baton notify`
says so when one has a `notify` section).

| Channel | Set | How to get it |
| --- | --- | --- |
| ntfy | `CLI_BATON_NTFY=https://ntfy.sh/<topic>` | Install the ntfy app and subscribe to a topic name nobody would guess. Anyone who knows the name can read it. |
| Telegram | `CLI_BATON_TELEGRAM_TOKEN=<bot token>` and `CLI_BATON_TELEGRAM_CHAT=<chat id>` | Create a bot with @BotFather, send it a message, then open `https://api.telegram.org/bot<token>/getUpdates` to read your chat id. |
| Discord | `CLI_BATON_DISCORD_WEBHOOK=https://discord.com/api/webhooks/<id>/<token>` | In a channel's settings: Integrations, Webhooks, New Webhook, Copy Webhook URL. |
| Slack | `CLI_BATON_SLACK_WEBHOOK=https://hooks.slack.com/services/<…>` | Create a Slack app with Incoming Webhooks turned on, add one to a channel and copy its URL. |

In that file, the same as `"notify": { "ntfy": "…", "telegram": { "token": "…", "chat": "…" },
"discord": "…" }`. An environment variable wins over the file. Keep a file with a token out of git.

Which events send a message, and hours with none: `cli-baton settings set notify-on done,stuck` and
`cli-baton settings set quiet-hours 22:00-07:00` (the test message always goes).

Run `cli-baton notify --test` to send one test message to each channel. It prints ✓ or ✗ for each
one. `cli-baton notify` alone lists the channels that are set, and any value that looks wrong.

Each message holds the project folder's name, the status, one line of summary and the pull
request's link if there is one. It never holds code, diffs, file contents, tokens or the goal's
text. A notification that fails is only a warning (`warning: the Telegram notification failed
(HTTP 401); the relay goes on`). The relay's result doesn't change.

**Buttons on your phone (Telegram).** When Telegram is set up and the watcher is running, a message
comes with buttons: **Stop** while a relay waits for a usage reset (it pauses everything with its work
saved, like `cli-baton pause`), and **Keep going** when a relay is stuck or stopped (it lifts the pause and
resumes that relay). The watcher asks Telegram for button
presses only while a button waits, and opens no port. Only the chat you set up may press; each button
works once and is gone a day later. Typing to the bot does nothing: it never takes a typed message as a
command. ntfy, Discord and Slack get the same messages without buttons (anyone who knows an ntfy topic's
name can read it, and webhooks only send). No watcher running means no buttons, since nothing would
answer them, and neither does a group or a channel, where anyone could press. Two computers with cli-baton
need a bot each: Telegram gives a press to whichever asks first, and the other one's button then says it
expired.

**Pictures of the result.** Off until you turn it on (`cli-baton settings set screenshot on`, or say yes when
`cli-baton notify setup` asks), because a picture shows whatever is on that page. A **done** message on Telegram or
Discord, and the relay's card on the dashboard, then show up to three pictures of the page the work changed: before,
after, and after at phone size. A page the work changed comes first; otherwise the first page.

- cli-baton installs nothing. It uses a Chrome, Edge or Chromium that is already on this computer (or the one
  `CLI_BATON_BROWSER` names), headless, with a throwaway profile that is deleted afterwards.
- A project with a static page (an `index.html` at the top or in `public/`, `dist/`, `build/` …) is served by cli-baton
  itself, on 127.0.0.1 only. Otherwise its `dev` (or `start`) script runs, when it starts a web server (Vite, Next and
  the like), with `HOST=127.0.0.1` and a free `PORT`, and exactly that process is stopped afterwards. The before
  picture is taken only of a static page, from the commit the relay started from: a dev server would need its
  packages installed again. The dev script runs only in the relay's own worktree with its packages installed, never in your
  own checkout, where it could get in the way of the one you have running.
- The phone picture shows the page in a frame 390 pixels wide, since a browser window can't be that narrow. A page that
  doesn't allow a frame gets no phone picture.
- With no such browser, a project that has Playwright still gets its one picture, as before.
- A project with no page gets the last lines of its final check instead, with secrets taken out.
- ntfy never gets pictures or those lines: anyone who knows a topic's name can read it.
- A picture that can't be taken never fails a relay: the message goes without it, and the relay's log says why.

**"No pull request: …" after `relay --pr`.** The relay is done; only the draft pull request
wasn't made. The message says why and what to run. The usual causes:
- the repository has no GitHub remote,
- GitHub's CLI isn't installed (https://cli.github.com),
- `gh auth login` hasn't been run,
- or the push was refused.

The squashed branch `baton/pr-<id>` is ready locally either way.

## Relay events and webhooks

Relays record what they do as events, so other tools can follow them: **relay-started**,
**turn-finished** (agent, test result, tokens, cost at API prices), **agent-switched**,
**needs-you** (`limit` with an `until` time, `interrupted`, `stuck`, `done-not-merged`,
`needs-review`, …) and **done** (`verified` true or false, turns, cost, the PR link if any). They
are kept in `events.jsonl` in the shared state folder (next to `state.json`), the last 1,000
only. An event never holds code, a diff or a summary, and a goal is cut to 200 characters.

- `cli-baton events` shows the latest 50; `--follow` keeps printing new ones, like `tail -f` (it
  looks every 2 seconds and reads the log only when it changed); `--json` prints one
  JSON object a line; `--since <id>` starts after that event (the id is the cursor).
- The MCP tool `baton_events` takes `since` and `limit` and returns `events`, `cursor` and `more`.
  Pass the `cursor` back as `since` next time.
- Webhooks: `cli-baton events --webhook <url>` saves one and prints its secret **once**. The URL
  must be https; plain http only to `localhost`, `127.0.0.1` or `[::1]`. `--webhooks` lists them,
  `--webhook <url> --remove` removes one. They are kept owner-only in `webhooks.json` in the
  shared state folder.

Each delivery is a `POST` with the event as its JSON body and these headers:
`X-Cli-Baton-Event` (the kind), `X-Cli-Baton-Delivery` (the event id),
`X-Cli-Baton-Timestamp` (seconds) and `X-Cli-Baton-Signature: sha256=<hex>`, the HMAC-SHA256 of
`<timestamp>.<body>` with the secret. Check the signature on the raw body, and refuse old
timestamps. A small receiver to try it (Node, no packages):

```js
// receiver.mjs: run with  CLI_BATON_WEBHOOK_SECRET=<the secret> node receiver.mjs
import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
const secret = process.env.CLI_BATON_WEBHOOK_SECRET;
createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const ts = req.headers["x-cli-baton-timestamp"] ?? "";
    const want = Buffer.from(`sha256=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`);
    const got = Buffer.from(String(req.headers["x-cli-baton-signature"] ?? ""));
    const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300;
    const ok = fresh && got.length === want.length && timingSafeEqual(got, want);
    console.log(ok ? "signature ok" : "BAD signature", req.headers["x-cli-baton-event"], body);
    res.statusCode = ok ? 204 : 401;
    res.end();
  });
}).listen(8787, "127.0.0.1");
```

The same check in Python (standard library only):

```python
# receiver.py: run with  CLI_BATON_WEBHOOK_SECRET=<the secret> python3 receiver.py
import hashlib, hmac, os, time
from http.server import BaseHTTPRequestHandler, HTTPServer

SECRET = os.environ["CLI_BATON_WEBHOOK_SECRET"].encode()

class Hook(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        ts = self.headers.get("X-Cli-Baton-Timestamp", "")
        want = "sha256=" + hmac.new(SECRET, ts.encode() + b"." + body, hashlib.sha256).hexdigest()
        have = self.headers.get("X-Cli-Baton-Signature", "")
        fresh = ts.isdigit() and abs(time.time() - int(ts)) < 300
        ok = fresh and hmac.compare_digest(have, want)
        print("signature ok" if ok else "BAD signature", self.headers.get("X-Cli-Baton-Event"), body.decode())
        self.send_response(204 if ok else 401)
        self.end_headers()

HTTPServer(("127.0.0.1", 8787), Hook).serve_forever()
```

To try a receiver without starting a relay, `cli-baton events --test-webhook <url>` sends one
signed sample event (a `done` for relay `test`, with the header `X-Cli-Baton-Test: 1`) to a webhook
you saved, and prints what the receiver answered. Both receivers above answer 204 when the
signature is good and 401 when it isn't.

A delivery runs in the background: the relay never waits for it. A failure (no answer in 10
seconds, no connection, HTTP 5xx, 408 or 429) is tried again after 1 and then 4 more seconds. A
refusal (another 4xx) isn't. After that the event is dropped for that webhook with a note such
as `note: the done event wasn't delivered to the webhook at https://hooks.example.com (HTTP 503,
3 tries); it was dropped (the relay goes on)`. The note gives only the URL's origin, since a path
can hold a token. Redirects aren't followed. When a relay ends, cli-baton waits up to 5 seconds
for deliveries still in flight before it exits.

Phone notifications (above) are unchanged: they go out on the same events as before.

## The first hour: what you might see, and what to do

Each of these prints what happened and one line saying what to do. `test/first-hour-errors.test.js`
triggers every one through the real CLI.

| you see | what to do |
| --- | --- |
| `… isn't a git project, and a relay needs one` | Run the three commands it prints in that folder, once: `git init`, `git add -A`, `git commit -m start`. Then run the relay again. `cli-baton continue` works without git. |
| `git can't open the repository in …` | Run `git status` there: it says what is wrong, for example that the folder belongs to another user, and how to fix it. |
| `This folder can't be made one: it is your home folder` | It holds more than one project. Go to the project's own folder. |
| `the repository has no commits yet, so a relay has nothing to branch from` | Commit what's there (`git add -A` then `git commit -m start`), then run the relay again. |
| `the working tree has uncommitted changes` | Only with `--in-place`. Commit or stash them first, or drop `--in-place` so the relay works in its own worktree. |
| `No agent can continue: none is ready …` | `cli-baton doctor` shows which agent CLIs it found and why each isn't ready (not installed, not signed in). |
| `Every agent is at its usage limit. Waiting until …` | Nothing to fix: the relay carries on at the earliest reset. Stop it with Ctrl-C and run `cli-baton relay --resume --id <id>` later. |
| `` `<command>` did not finish within … `` | The `--verify` command never exits (a watcher, or a hang). Give one that runs once and exits, or raise `--verify-timeout <minutes>`. |
| `No pull request: …` | `gh` is missing or not signed in (`gh auth login`). The relay's work is kept; the line under it gives the command to open the pull request later. |
| `a relay in this folder is already running (pid …)` | Wait for it, or stop it with Ctrl-C in its terminal. A relay that crashed leaves no lock that blocks you: a dead pid is ignored. |
| `unknown option --x for relay (did you mean --y?)` | Fix the spelling; `cli-baton help relay` lists every option. Nothing was started. |
| `There is no command "x"` | It names the nearest one; `cli-baton help all` lists every command. |

## Every error code

Every error is a `GatewayError` with a `cls` (which drives failover and cooldowns), a `code`,
and a `hint`. This table is generated from `packages/core/src/errors.js`; a test fails if a
code is missing.

| code | class | what to do |
| --- | --- | --- |
| `QUOTA_LIMIT` | quota | The backend's usage limit was reached. The gateway waits until the parsed reset; add more targets to the alias to keep working meanwhile. |
| `RATE_LIMITED` | quota | The provider is rate-limiting this key. Lower concurrency for this target or add another target to the alias. |
| `AUTH_REQUIRED` | auth | Sign in to the CLI once interactively (for example `claude`, `codex login`, `gemini`), or check the API key. |
| `INSUFFICIENT_BALANCE` | auth | The API account has no credit left. Top it up or remove the target from the alias. |
| `MODEL_NOT_FOUND` | auth | The configured model id is not available to this account. Run `cli-baton detect` to list models, then fix the target's `model`. |
| `CLI_NOT_FOUND` | auth | Install the CLI and make sure it is on PATH, or set its *_BIN environment variable (for example CLAUDE_BIN) to the executable. |
| `API_KEY_CONFLICT` | auth | An API-key variable is set that would make the CLI bill the API instead of your subscription. Unset it, or use the API adapter on purpose. |
| `BACKEND_UNAVAILABLE` | transient | The backend is overloaded or unreachable. The gateway retries it after a short cooldown; nothing to do unless it persists. |
| `NETWORK_UNREACHABLE` | transient | This agent can't reach its company's servers. Check the internet connection, VPN, proxy or firewall; it is tried again after a short wait. |
| `TIMEOUT` | timeout | The backend took longer than timeoutMs. Raise `timeoutMs`, shorten the input, or prefer a faster target. |
| `OUTPUT_TOO_LARGE` | bad-output | The CLI printed more than the output cap. Ask for a shorter answer or raise `maxOutputBytes` on the target. |
| `BAD_JSON` | bad-output | The backend did not return valid JSON. Simplify the schema or move targets with native structured output earlier in the alias. |
| `SCHEMA_MISMATCH` | bad-output | The JSON did not match the schema. Check the schema, or add an example to the prompt. |
| `VALIDATION_FAILED` | bad-output | The JSON failed a `validate` rule. Check the rule, or state the constraint in the prompt as well. |
| `EMPTY_OUTPUT` | bad-output | The backend returned nothing. Try again or check the CLI's own logs. |
| `PROMPT_TOO_LARGE` | other | The prompt exceeds what this backend accepts (for example a command-line length cap). Use a target with a larger input limit. |
| `BACKEND_ERROR` | other | The backend reported an error the gateway does not recognize. The message has the backend's own text. |
| `INVALID_REQUEST` | invalid-request | Fix the call arguments; the message names the field. |
| `INVALID_SCHEMA` | invalid-request | The JSON Schema could not be compiled (Draft-07). The message names the problem. |
| `UNSUPPORTED_MODE` | invalid-request | No target here can run this call as asked (agent mode). Add one that can (claude, codex, gemini-cli, or an Antigravity that has `agy acp`), or pass allowEdits where a target needs it; each target's reason says which. |
| `UNKNOWN_MODEL` | invalid-request | Use an alias from `gw.status().aliases` or `@<target-id>`. |
| `CONFIG_INVALID` | config | Fix the gateway config; the message names the field and file. |
| `NO_TARGETS` | config | No backend was found. Install a CLI (claude, codex, agy, gemini), set an API key, or pass `config.targets`. |
| `ADAPTER_MISSING` | config | A target names an adapter that is not registered. Pass it in `createGateway({ adapters })`. |
| `BUDGET_EXCEEDED` | budget | The call would exceed the budget. Raise `budget`, shorten the input, or choose a cheaper alias. |
| `CANCELLED` | cancelled | The caller's AbortSignal fired; the backend process tree was stopped. |
| `GATEWAY_CLOSED` | cancelled | `gw.close()` was called; create a new gateway to keep going. |
| `CONTEXT_OVERFLOW` | context-overflow | Pinned context alone exceeds the target's window. Unpin something, shrink a file, or use the `long-context` alias. |
| `STREAM_INTERRUPTED` | stream-interrupted | The backend failed after text was already streamed, so no failover was attempted. `partialText` has what arrived; retry the call. |
| `ALL_TARGETS_COOLING` | exhausted | Every target is cooling down or over budget. Wait until `retryAt`, or add another backend to the alias. |
| `ALL_TARGETS_FAILED` | exhausted | Every target was tried and none produced a valid answer. See `attempts` for each backend's reason. |
| `ALL_TARGETS_UNAVAILABLE` | exhausted | Every target needs sign-in or is missing. Run `cli-baton doctor`. |
| `SESSION_CORRUPT` | config | The session file could not be read. Delete it with `gw.sessions.delete(id)` or restore it from version control. |
| `MEMORY_CONFLICT` | config | The file is hand-written, so it was left alone. Use block mode (`--block`) to manage only a marked section, or delete the file. |
| `FORMAT_CHANGED` | other | This CLI version prints output cli-baton does not recognize (it was probably updated). cli-baton tried its fallback driver; update cli-baton, or pin a driver with `driver: "json"` on the target, and run `cli-baton doctor`. |
| `INTERNAL` | other | This looks like a bug in cli-baton. Please report it with the requestId. |

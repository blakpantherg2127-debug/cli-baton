# cli-baton work queue

The local session (Windows, real CLIs) writes items here; the cloud session takes them.
One item at a time, top to bottom. Status values: OPEN · TAKEN by cloud · PR #n · BLOCKED: why · DONE.
Shared rules: branch from the latest main, one PR per item, tests for every change, the D-number given
here (the local session assigns them), merge main into a branch instead of rebasing. Never publish,
tag, release, change visibility, contact anyone, force-push main, commit secrets or personal paths,
or add attribution lines. Squash-merge when every CI job passed (a macOS job GitHub cancelled with no
failed test doesn't count) and the item says MERGE: when green.
Read ORCHESTRA.md: log every problem with the process to orchestra-log.jsonl (both sessions may append
there), and follow its self-healing and pivoting rules.

---

## 1. Surface an agent's "this fails for a reason outside the code"
STATUS: TAKEN by cloud
WHY: D-193 (#187) tells agents, in every prompt, to say in their final message when a test that failed
before the relay started fails for a reason outside the code (missing tool, broken install, no network).
Nothing reads that answer yet, so it's lost in the session log.
BUILD: in packages/core/src/relay.js, after each turn, when st.failingBefore is set and the turn's final
text names one of those tests together with a reason (a missing tool, not installed, broken install,
no network, permission), record { test, reason, turn, agent } in st.outsideCode (dedupe by test, keep the
latest). Put it in the summary of a stuck/limit relay ("Agent X says `<test>` fails because <reason>"),
in the needs-you event (field `outsideCode`, add it to events.js's allowed fields), and on the dashboard
card. Keep the reason to 200 characters; never store code.
TEST: a stand-in agent whose final text says "`the tool is installed` fails because jq isn't installed
here"; check st.outsideCode, the stuck summary, the event and the card. A turn that names no such test
records nothing. Local check after merge: one real relay on a repo with a test needing a missing tool.
D-NUMBER: D-197
BASE: main
MERGE: when green

## 2. Dashboard and report show why a relay couldn't run, and tests left failing
STATUS: OPEN
WHY: D-194 (#189) stops a relay before any agent when setup leaves broken links; the dashboard says only
"couldn't run". D-193 records st.failingBefore and st.leftFailing; neither shows on the dashboard.
BUILD: packages/core/src/dashboard.js: a relay card with status "unavailable" shows the first line of its
summary (escaped, 300 characters). A running or finished relay with st.failingBefore shows "N tests failed
before it started" (with --ignore-failing-before: "N left out"). `cli-baton report` (overnight.js) lists
relays that couldn't run under "Needs you" with that first line.
TEST: fixture relays in a temp state folder (unavailable with a broken-link summary; done with leftFailing;
running with failingBefore); check the page's data and HTML escaping, and the report text.
D-NUMBER: D-198
BASE: main
MERGE: when green

## 3. README and BETA say where things live now
STATUS: OPEN
WHY: D-192 and D-196 moved Windows state to %USERPROFILE%\.cli-baton\state and the install folder to
%USERPROFILE%\.cli-baton\app; the README and docs/BETA.md may still describe the old places or not say.
BUILD: README (install and "where cli-baton keeps things") and docs/BETA.md: one short table of folders per
OS (app, state, per-project .clibaton/), CLI_BATON_STATE_DIR and CLI_BATON_HOME, and one line on the
one-time copy of old Windows state. Keep test/readme-commands.test.js passing.
TEST: the readme-commands test; grep that no doc still names %LOCALAPPDATA%\cli-baton as the current place
(DECISIONS and CHANGELOG history are fine).
D-NUMBER: none
BASE: main
MERGE: when green

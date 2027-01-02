#!/bin/bash
# For CI: cli-baton's notifications on a Mac (D-396), with each answer macOS's question can have: yes, no, and
# none yet. Nobody can answer it on GitHub's Macs, so a switch for the test stands for the answer.
#   bash scripts/mac-notes-check.sh <cli-baton.app> <work folder>
# For each answer: Done on the first start asks once (and a second "first-done" doesn't ask again), the app keeps
# working, a click opens Finished, and a notification is shown exactly once, by the app or as before.
set -u
APP="$1"; W="$2"; EXE="$APP/Contents/MacOS/cli-baton"
failed=0
ok() { echo "ok: $*"; }
bad() { echo "FAILED: $*"; failed=1; }
for answer in yes no waiting; do
  echo "== macOS's answer: $answer"
  T="$W/$answer"; mkdir -p "$T"
  defaults delete io.github.cli-baton.app askedNotifications >/dev/null 2>&1 || echo "(nothing asked before)"
  export CLI_BATON_STATE_DIR="$T/state" CLI_BATON_CONFIG_DIR="$T/config" CLI_BATON_HOME="$T/no-install" CLI_BATON_NO_APP_COPIES=1 CLI_BATON_APP_LOG_DIR="$T/log" CLI_BATON_TEST_NOTIFICATIONS="$answer"
  "$EXE" --smoke-test "$T/smoke.json" --notes-test & pid=$!
  for _ in $(seq 1 180); do kill -0 $pid 2>/dev/null || break; sleep 1; done
  if kill -0 $pid 2>/dev/null; then kill -KILL $pid; bad "$answer: the app didn't finish within 3 minutes"; continue; fi
  wait $pid; echo "the app ended with $?"
  [ -f "$T/smoke.json" ] || { bad "$answer: no report"; continue; }
  fact() { node -e 'const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(j[process.argv[2]] ?? "")' "$T/smoke.json" "$1"; }
  echo "pressed: $(fact pressed), asked: $(fact askedFlag), page after a click: $(fact pageAfterClick)"
  case "$(fact pressed)" in Done|"Continue anyway") ok "$answer: Done was on the first start's sheet";; *) bad "$answer: no Done button on the first start";; esac
  asked=$(grep -c "notifications: asked$" "$T/log/app.log" 2>/dev/null); again=$(grep -c "notifications: asked before, not again" "$T/log/app.log" 2>/dev/null)
  [ "$asked" = 1 ] && [ "$again" = 1 ] && ok "$answer: macOS asked once; the second time, not again" || bad "$answer: asked $asked times, not again $again times"
  case $answer in
    yes) grep -q "notifications: allowed" "$T/log/app.log" && ok "yes: the answer was heard" || bad "yes: the answer wasn't heard";;
    no) grep -q "notifications: not allowed" "$T/log/app.log" && ok "no: the answer was heard" || bad "no: the answer wasn't heard";;
    waiting) ! grep -q "notifications: allowed\|notifications: not allowed" "$T/log/app.log" && ok "waiting: no answer, and the app went on" || bad "waiting: an answer came from nowhere";;
  esac
  [ "$(fact pageAfterClick)" = finished ] && ok "$answer: a click opens the window on Finished" || bad "$answer: after a click the window is on '$(fact pageAfterClick)'"
  node scripts/notify-check.mjs "$EXE" "$answer" || failed=1
done
defaults delete io.github.cli-baton.app askedNotifications >/dev/null 2>&1 || echo "(nothing left to clear)"
echo "notifications on a Mac: ran to the end"
exit $failed

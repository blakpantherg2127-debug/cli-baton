#!/bin/bash
# For CI: cli-baton's notifications on a Mac (D-396), with each answer macOS's question can have: yes, no, and
# none yet. Nobody can answer it on GitHub's Macs, so a switch for the test stands for the answer.
#   bash scripts/mac-notes-check.sh <cli-baton.app> <work folder>
# For each answer: Done on the first start asks once (and asking again from the page doesn't), the app keeps
# working, a click opens Finished, and a notification is shown exactly once, by the app or as before. And someone
# who set cli-baton up in the terminal, who never sees the welcome, is asked the first time the window shows.
set -u
APP="$1"; W="$2"; EXE="$APP/Contents/MacOS/cli-baton"
failed=0
ok() { echo "ok: $*"; }
bad() { echo "FAILED: $*"; failed=1; }
for run in yes no waiting terminal; do
  answer=$run; [ "$run" = terminal ] && answer=yes
  echo "== macOS's answer: $answer$([ "$run" = terminal ] && echo ", after setting cli-baton up in the terminal")"
  T="$W/$run"; mkdir -p "$T/state"
  [ "$run" = terminal ] && echo '{"at":0}' > "$T/state/setup.json"
  defaults delete io.github.cli-baton.app askedNotifications >/dev/null 2>&1 || echo "(nothing asked before)"
  export CLI_BATON_STATE_DIR="$T/state" CLI_BATON_CONFIG_DIR="$T/config" CLI_BATON_HOME="$T/no-install" CLI_BATON_NO_APP_COPIES=1 CLI_BATON_APP_LOG_DIR="$T/log" CLI_BATON_TEST_NOTIFICATIONS="$answer"
  "$EXE" --smoke-test "$T/smoke.json" --notes-test & pid=$!
  for _ in $(seq 1 180); do kill -0 $pid 2>/dev/null || break; sleep 1; done
  if kill -0 $pid 2>/dev/null; then kill -KILL $pid; bad "$run: the app didn't finish within 3 minutes"; continue; fi
  wait $pid; echo "the app ended with $?"
  [ -f "$T/smoke.json" ] || { bad "$run: no report"; continue; }
  fact() { node -e 'const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(j[process.argv[2]] ?? "")' "$T/smoke.json" "$1"; }
  echo "pressed: $(fact pressed), asked: $(fact askedFlag), page after a click: $(fact pageAfterClick)"
  if [ "$run" = terminal ]; then
    [ "$(fact pressed)" = "no button" ] && ok "after the terminal: no welcome" || bad "after the terminal, the welcome showed ($(fact pressed))"
  else
    case "$(fact pressed)" in Done|"Continue anyway") ok "$run: Done was on the first start's sheet";; *) bad "$run: no Done button on the first start";; esac
  fi
  asked=$(grep -c "notifications: asked$" "$T/log/app.log" 2>/dev/null); again=$(grep -c "notifications: asked before, not again" "$T/log/app.log" 2>/dev/null)
  [ "$asked" = 1 ] && [ "$again" = 1 ] && ok "$run: macOS asked once; the second time, not again" || bad "$run: asked $asked times, not again $again times"
  case $answer in
    yes) grep -q "notifications: allowed" "$T/log/app.log" && ok "$run: the answer was heard" || bad "$run: the answer wasn't heard";;
    no) grep -q "notifications: not allowed" "$T/log/app.log" && ok "no: the answer was heard" || bad "no: the answer wasn't heard";;
    waiting) ! grep -q "notifications: allowed\|notifications: not allowed" "$T/log/app.log" && ok "waiting: no answer, and the app went on" || bad "waiting: an answer came from nowhere";;
  esac
  [ "$(fact pageAfterClick)" = finished ] && ok "$run: a click opens the window on Finished" || bad "$run: after a click the window is on '$(fact pageAfterClick)'"
  [ "$run" = terminal ] || node scripts/notify-check.mjs "$EXE" "$answer" || failed=1
done
defaults delete io.github.cli-baton.app askedNotifications >/dev/null 2>&1 || echo "(nothing left to clear)"
echo "notifications on a Mac: ran to the end"
exit $failed

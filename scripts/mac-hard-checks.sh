#!/bin/bash
# The Mac app checked as hard as the Windows app (windows-app.yml), on GitHub's Mac machines. One check per call:
#   bash scripts/mac-hard-checks.sh <check> <cli-baton.app> <work folder>
# many      with 200 projects and 1,000 finished tasks, the window opens about as fast as with nothing
# crash     a task that is running carries on when the app is killed; its dashboard and watcher end with it
# slow      a slow first start says Starting… at once, not an empty window
# again     when its dashboard or watcher stops, it starts again
# idle      at login, hidden, it uses close to no processor
# memory    memory open, hidden (the page let go) and open again, and the page comes back
# icon      hidden for ten minutes, then an agent stops at its limit: the menu bar icon changes within a minute
set -u
CHECK=$1 APP=$2 D=$3
ROOT=$(cd "$(dirname "$0")/.." && pwd)
EXE="$APP/Contents/MacOS/cli-baton"
NODE="$APP/Contents/Resources/node/bin/node"
CORE="$APP/Contents/Resources/engine/packages/core"
mkdir -p "$D"
export CLI_BATON_STATE_DIR="$D/state" CLI_BATON_CONFIG_DIR="$D/config" CLI_BATON_HOME="$D/no-install" CLI_BATON_NO_APP_COPIES=1
LOG="$HOME/Library/Logs/cli-baton/app.log"
fail() { echo "✗ $*"; tail -n 30 "$LOG" 2>/dev/null; exit 1; }
ok() { echo "✓ $*"; }
# The app, the processes it started, and WebKit's processes for its pages (only this app uses WebKit here).
tree() { # <app pid> -> "pid ..." lines: pid rss(KB) cpu(seconds)
  ps -axo pid=,ppid=,rss=,time=,command= | awk -v root="$1" '
    { pid[NR]=$1; ppid[NR]=$2; rss[NR]=$3; t[NR]=$4; cmd=""; for (i=5;i<=NF;i++) cmd=cmd" "$i; c[NR]=cmd }
    END {
      keep[root]=1; grew=1
      while (grew) { grew=0; for (i=1;i<=NR;i++) if (keep[ppid[i]] && !keep[pid[i]]) { keep[pid[i]]=1; grew=1 } }
      for (i=1;i<=NR;i++) if (keep[pid[i]] || c[i] ~ /com\.apple\.WebKit\./) {
        n=split(t[i], a, /[:-]/); s=0; for (j=1;j<=n;j++) s=s*60+a[j]; if (t[i] ~ /-/) s=s; print pid[i], rss[i], s
      }
    }'
}
sum() { awk '{ n++; r+=$2; c+=$3 } END { printf "%d %d %.2f\n", n, r/1024, c }'; }
pids_of() { pgrep -f "$NODE .*$1" || true; }
opened() { # <tag> -> prints the first screen time; the smoke report in $D/smoke.json
  rm -f "$D/smoke.json"
  "$EXE" --smoke-test "$D/smoke.json" & local p=$!
  for i in $(seq 180); do kill -0 $p 2>/dev/null || break; sleep 1; done
  kill $p 2>/dev/null; wait $p 2>/dev/null
  [ -f "$D/smoke.json" ] || fail "$1: no report within 3 minutes"
  local ms; ms=$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(!r.ok) process.exit(1); console.log(Math.round(r.timings.firstState))' "$D/smoke.json") || fail "$1: the first screen wasn't shown"
  printf '%-28s first screen after %5s ms\n' "$1" "$ms" >&2
  echo "$ms"
}

case $CHECK in
many)
  opened "with nothing:" >/dev/null; e=$(opened "with nothing, again:")
  "$NODE" "$ROOT/windows/test/many-projects.mjs" "$CORE" "$D/projects" 200 1000
  opened "with 200 projects:" >/dev/null; m=$(opened "with 200 projects, again:")
  # GitHub's Mac machines vary: it fails only when clearly slow, as on Windows.
  if [ "$m" -gt 5000 ] || { [ "$m" -gt $((2 * e)) ] && [ "$m" -gt $((e + 1000)) ]; }; then fail "with 200 projects and 1,000 finished tasks, the first screen took $m ms (with nothing: $e ms)"; fi
  ok "with 200 projects and 1,000 finished tasks: $m ms (with nothing: $e ms)" ;;
crash)
  export CLI_BATON_APP_ENTRY="$ROOT/windows/test/stand-in-engine.mjs" CLI_BATON_STAND_IN_REAL="$CORE/bin/cli-baton.js" CLI_BATON_STAND_IN_PIDS="$D/pids"
  "$EXE" --tray & app=$!
  for i in $(seq 120); do [ -f "$D/pids/dashboard.pid" ] && [ -f "$D/pids/watch.pid" ] && break; sleep 0.5; done
  [ -f "$D/pids/watch.pid" ] || { kill -9 $app; fail "the stand-in engine didn't start"; }
  sleep 3
  relays="$(cat "$D/pids/dashboard.pid") $(cat "$D/pids/watch.pid")"
  engine=$(pgrep -f "stand-in-engine.mjs (dashboard|watch)" | tr '\n' ' ')
  echo "app $app, its dashboard and watcher: $engine, the relays they started: $relays"
  kill -9 $app
  for i in $(seq 20); do [ -z "$(pgrep -f 'stand-in-engine.mjs (dashboard|watch)')" ] && break; sleep 0.5; done
  left=$(pgrep -f "stand-in-engine.mjs (dashboard|watch)" | tr '\n' ' ')
  alive=0; for r in $relays; do kill -0 "$r" 2>/dev/null && alive=$((alive + 1)); done
  for r in $relays $left; do kill -9 "$r" 2>/dev/null; done
  [ -z "$left" ] || fail "the dashboard or the watcher outlived the app that was killed: $left"
  [ $alive -eq 2 ] || fail "a relay started by the dashboard or the watcher ended with the app ($alive of 2 still ran)"
  ok "both relays still ran after the app was killed; its dashboard and watcher had ended within 10 seconds" ;;
slow)
  export CLI_BATON_APP_ENTRY="$ROOT/windows/test/stand-in-engine.mjs" CLI_BATON_STAND_IN_REAL="$CORE/bin/cli-baton.js" CLI_BATON_STAND_IN_PIDS="$D/pids" CLI_BATON_STAND_IN_DELAY_MS=10000
  "$EXE" --smoke-test "$D/smoke.json" & p=$!
  for i in $(seq 90); do kill -0 $p 2>/dev/null || break; sleep 1; done
  kill $p 2>/dev/null; pkill -f stand-in-engine.mjs; cat "$D/smoke.json"
  node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit(r.startingAt2s===true && r.ok ? 0 : 1)' "$D/smoke.json" || fail "2 seconds after the window showed, it didn't say Starting… (or no screen came after)"
  ok "while the dashboard was still starting, the window said Starting…; the first screen came after $(node -e 'console.log(Math.round(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).timings.firstState))' "$D/smoke.json") ms" ;;
again)
  CLI_BATON_APP_TEST_KILL=dashboard "$EXE" --smoke-test "$D/smoke.json" & p=$!
  for i in $(seq 180); do kill -0 $p 2>/dev/null || break; sleep 1; done
  kill $p 2>/dev/null
  node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit(r.ok && r.restarted===true && r.mood!=="offline" ? 0 : 1)' "$D/smoke.json" || { cat "$D/smoke.json"; fail "after its dashboard stopped, it didn't start it again and show the screen"; }
  ok "the dashboard was ended; it started again and the window showed: $(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).headline)' "$D/smoke.json")"
  "$EXE" --tray & app=$!
  for i in $(seq 120); do [ -n "$(pids_of ' watch$')" ] && break; sleep 0.5; done
  first=$(pids_of ' watch$'); [ "$(echo "$first" | wc -w)" -eq 1 ] || { kill -9 $app; fail "its watcher didn't start ($first)"; }
  sleep 16   # past the first 15 seconds, when a watcher that ends at once means another one runs
  kill -9 "$first"
  for i in $(seq 60); do n=$(pids_of ' watch$' | grep -vx "$first"); [ -n "$n" ] && break; sleep 0.5; done
  kill $app; wait $app 2>/dev/null
  [ -n "$n" ] || fail "after its watcher was ended, no new one started"
  ok "the watcher was ended; a new one started" ;;
idle)
  "$EXE" --tray & app=$!
  sleep 40
  a=$(tree $app | sum); sleep 120; b=$(tree $app | sum)
  kill $app; wait $app 2>/dev/null
  cores=$(sysctl -n hw.ncpu)
  read -r n _ ca <<<"$a"; read -r n2 mb cb <<<"$b"
  share=$(awk -v a="$ca" -v b="$cb" -v c="$cores" 'BEGIN { printf "%.3f", (b - a) / (120 * c) * 100 }')
  echo "$n2 processes, $(awk -v a="$ca" -v b="$cb" 'BEGIN { printf "%.2f", b - a }') s of processor in 120 s, $share% of this machine, $mb MB in RAM"
  awk -v s="$share" 'BEGIN { exit !(s <= 0.5) }' || fail "hidden, it used more than 0.5% of the processor"
  ok "hidden at login, it used $share% of the processor" ;;
memory)
  CLI_BATON_APP_LET_GO_AFTER=2 "$EXE" --memory-test "$D/phase.txt" & app=$!
  measure() { sleep 8; local r; r=$(tree $app | sum); read -r n mb _ <<<"$r"; printf '%-10s %3s processes, %5s MB in RAM\n' "$1" "$n" "$mb"; eval "mem_$1=$mb"; }
  last=""; back=""
  for i in $(seq 240); do
    ph=$(cat "$D/phase.txt" 2>/dev/null)
    if [ "$ph" != "$last" ]; then
      last=$ph
      case $ph in open) measure open ;; hidden) measure hidden ;; hidden-but-kept) measure hidden; echo "the page wasn't let go" ;; back*) back=${ph#back }; measure openAgain ;; done) break ;; esac
    fi
    kill -0 $app 2>/dev/null || break; sleep 0.5
  done
  kill $app 2>/dev/null; wait $app 2>/dev/null
  echo "shown again: the page answered after ${back:-?} ms"
  [ -n "${mem_open:-}" ] && [ -n "${mem_hidden:-}" ] || fail "the memory test didn't reach its phases (last: $last)"
  [ "$last" = done ] || [ -n "$back" ] || fail "the memory test didn't finish (last: $last)"
  [ "${back:--1}" -ge 0 ] || fail "the page didn't come back after the window was shown again"
  [ "$mem_hidden" -le $((mem_open * 6 / 10)) ] || fail "hidden, it still held more than 60% of the memory it used open ($mem_hidden of $mem_open MB)"
  [ "$back" -le 5000 ] || fail "the page took more than 5 seconds to come back ($back ms)"
  ok "open $mem_open MB, hidden $mem_hidden MB, open again ${mem_openAgain:-?} MB; the page came back in $back ms" ;;
icon)
  # Stand-in agents: Claude stops at its limit, Codex takes over and works for a few minutes.
  export CLAUDE_BIN="$CORE/src/testing/fake-cli.mjs" CODEX_BIN="$CORE/src/testing/fake-cli.mjs" FAKE_CLI_STATE="$D/fake" FAKE_CLI_SCENARIO="$D/scenario.json"
  mkdir -p "$D/fake" "$D/shop"
  printf '{"codex":{"default":{"mode":"ok","delayMs":240000,"append":"notes.txt"}},"claude":{"default":"quota"}}\n' > "$FAKE_CLI_SCENARIO"
  "$EXE" --tray & app=$!
  wait_for=${CLI_BATON_CHECK_HIDDEN_SECONDS:-600}
  echo "the app is in the menu bar with no window; waiting $wait_for seconds"
  sleep "$wait_for"
  kill -0 $app 2>/dev/null || fail "the app ended while hidden"
  before=$(wc -l < "$LOG")
  ( cd "$D/shop" && printf '{"name":"shop","private":true,"scripts":{"test":"node test.js"}}\n' > package.json && printf "console.log('# pass 1'); console.log('# fail 0');\n" > test.js \
    && git init -q && git add -A && git -c user.name=s -c user.email=s@example.invalid commit -qm start \
    && "$NODE" "$CORE/bin/cli-baton.js" relay "show the delivery date at checkout" --verify "npm test" --no-verify-requirements > "$D/relay.log" 2>&1 & )
  started=$(date +%s); changed=""
  while [ $(( $(date +%s) - started )) -le 75 ]; do
    changed=$(tail -n +"$((before + 1))" "$LOG" | grep -Eo "icon: (running|waiting|limit|needs-you|failed)" | head -1)
    [ -n "$changed" ] && break; sleep 2
  done
  took=$(( $(date +%s) - started ))
  kill $app; wait $app 2>/dev/null; pkill -f "fake-cli.mjs" 2>/dev/null; pkill -f "cli-baton.js relay" 2>/dev/null
  tail -n +"$((before + 1))" "$LOG" | grep "icon:" | head -5
  [ -n "$changed" ] && [ $took -le 60 ] || { tail -20 "$D/relay.log"; fail "hidden for $wait_for seconds, the icon didn't change within a minute of the agent stopping (${changed:-no change} after $took s)"; }
  ok "hidden for $wait_for seconds, the icon showed '${changed#icon: }' $took seconds after the relay started" ;;
*) echo "unknown check $CHECK"; exit 2 ;;
esac

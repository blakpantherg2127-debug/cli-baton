#!/bin/bash
# The Mac app checked as hard as the Windows app (windows-app.yml), on GitHub's Mac machines. One check per call:
#   bash scripts/mac-hard-checks.sh <check> <cli-baton.app> <work folder>
# many      with 200 projects and 1,000 finished tasks, the window opens about as fast as with nothing
# crash     a task that is running carries on when the app is killed; its dashboard and watcher end with it
# slow      a slow first start says Starting… at once, not an empty window
# again     when its dashboard or watcher stops, it starts again
# idle      at login, hidden, it uses close to no processor
# memory    memory open, hidden (the page let go) and open again, and the page comes back
# stopped   when it can't start, the reason stays after the window is closed, the page let go and the window opened
# full      with its log on a full disk, the app still starts and shows its first screen
# install   a cli-baton installed from the terminal is used only when it can serve the window's page, as on Windows
# term      TERM (as the install line sends it) is Quit: the app ends with its dashboard and watcher
# shell     agents set up in ~/.zshrc (nvm, fnm, bun, pnpm) are found, past a greeting, and a .zshrc that hangs doesn't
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
  node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit(typeof r.startingLightness==="number" && r.startingLightness < 0.4 ? 0 : 1)' "$D/smoke.json" || fail "while starting, the window was light, not the night's blue behind Starting… (lightness $(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).startingLightness' "$D/smoke.json"))"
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
  # WebKit's page processes (WebContent) hold what the page holds; Node's dashboard and watcher stay while hidden.
  pages() { ps -axo rss=,command= | awk '/com\.apple\.WebKit\.WebContent/ { n++; r += $1 } END { printf "%d %d\n", n, r / 1024 }'; }
  measure() { sleep 8; local r w; r=$(tree $app | sum); w=$(pages); read -r n mb _ <<<"$r"; read -r wn wmb <<<"$w"
    printf '%-10s %3s processes, %5s MB in RAM, of which %s page processes with %s MB\n' "$1" "$n" "$mb" "$wn" "$wmb"; eval "mem_$1=$mb; pages_$1=$wn; pmb_$1=$wmb"; }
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
  # On Windows WebView2 is most of the memory, so the check there wants 60% of it gone. Here WebKit's page is a
  # fifth of it and Node's dashboard and watcher the rest, and they stay to watch for limits: so the page's own
  # processes must be gone, and what they held with them.
  [ "$pages_hidden" -eq 0 ] || fail "hidden, $pages_hidden of WebKit's page processes still ran ($pmb_hidden MB)"
  [ "$mem_hidden" -le $((mem_open - pmb_open * 8 / 10)) ] || fail "hidden, it let go of less than what the page held ($mem_hidden of $mem_open MB; the page held $pmb_open MB)"
  [ "$back" -le 5000 ] || fail "the page took more than 5 seconds to come back ($back ms)"
  ok "open $mem_open MB (the page $pmb_open MB), hidden $mem_hidden MB with no page process, open again ${mem_openAgain:-?} MB; the page came back in $back ms" ;;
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
stopped)
  CLI_BATON_APP_NODE=/nonexistent/node "$EXE" --stopped-test "$D/stopped.json" & p=$!
  for i in $(seq 60); do kill -0 $p 2>/dev/null || break; sleep 1; done; kill $p 2>/dev/null
  cat "$D/stopped.json"; echo
  node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit(r.letGo && /couldn.t start/.test(r.shownAgain) ? 0 : 1)' "$D/stopped.json" && ok "the reason it couldn't start is there again after the page was let go" || fail "after the page was let go, the reason it couldn't start was gone" ;;
full)
  # A small disk, filled up, holding the app's log (the app writes there first at every start).
  hdiutil create -quiet -size 2m -fs HFS+ -volname cbfull "$D/full.dmg"
  mnt="$D/mnt"; mkdir -p "$mnt"; hdiutil attach -quiet -nobrowse -mountpoint "$mnt" "$D/full.dmg"
  mkdir -p "$mnt/logs"; : > "$mnt/logs/app.log"
  dd if=/dev/zero of="$mnt/filler" bs=64k 2>/dev/null || true
  df -k "$mnt" | tail -1
  CLI_BATON_APP_LOG_DIR="$mnt/logs" "$EXE" --smoke-test "$D/smoke.json" & p=$!
  for i in $(seq 120); do kill -0 $p 2>/dev/null || break; sleep 1; done
  kill $p 2>/dev/null; wait $p; code=$?
  hdiutil detach -quiet "$mnt" || hdiutil detach -force -quiet "$mnt"
  node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).ok ? 0 : 1)' "$D/smoke.json" 2>/dev/null && ok "with its log on a full disk, it starts and shows its first screen" || fail "with its log on a full disk it didn't show its first screen (exit $code)" ;;
install)
  # A copy of cli-baton installed with the terminal line, new enough: the app uses it, with its settings.
  mkdir -p "$D/new" "$D/old"
  cp -R "$APP/Contents/Resources/engine/." "$D/new/"; echo '{"method":"script"}' > "$D/new/.cli-baton-install.json"
  # One from before the app: no page to serve.
  cp -R "$APP/Contents/Resources/engine/." "$D/old/"; echo '{"method":"script"}' > "$D/old/.cli-baton-install.json"; rm -rf "$D/old/packages/core/app"
  for which in new old; do
    CLI_BATON_HOME="$D/$which" "$EXE" --smoke-test "$D/$which.json" & p=$!
    for i in $(seq 120); do kill -0 $p 2>/dev/null || break; sleep 1; done; kill $p 2>/dev/null
  done
  from_new=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).cliBatonFrom' "$D/new.json")
  from_old=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).cliBatonFrom' "$D/old.json")
  ok_old=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).ok' "$D/old.json")
  [ "$from_new" = install ] && ok "an install that serves the page is used" || fail "an install that serves the page wasn't used ($from_new)"
  [ "$from_old" = app ] && [ "$ok_old" = true ] && ok "an install from before the app isn't; the app's own copy shows the page" || fail "with an install from before the app: $from_old, first screen $ok_old" ;;
term)
  # TERM, as the install line sends it to quit the app for an update, is Quit: the app ends, and its dashboard and watcher with it.
  "$EXE" --tray & app=$!
  for i in $(seq 120); do [ -n "$(pids_of ' watch$')" ] && break; sleep 0.5; done
  [ -n "$(pids_of ' watch$')" ] || { kill -9 $app; fail "its watcher didn't start"; }
  kill -TERM $app
  for i in $(seq 20); do kill -0 $app 2>/dev/null || break; sleep 0.5; done
  kill -0 $app 2>/dev/null && { kill -9 $app; fail "the app didn't quit on TERM within 10 seconds"; }
  sleep 1
  left="$(pids_of ' watch$') $(pids_of 'dashboard --port 0$')"
  [ -z "$(echo $left)" ] || fail "after TERM, its dashboard or watcher still ran: $left"
  grep -q "watcher ended\|dashboard ended" "$LOG" && ok "on TERM the app quit and stopped its dashboard and watcher" || ok "on TERM the app quit, and its dashboard and watcher ended" ;;
shell)
  # The person's own zsh files, in a folder of their own (ZDOTDIR): one that greets and adds a folder with a stand-in codex.
  mkdir -p "$D/z" "$D/bin"
  printf '#!/bin/sh\necho "codex-cli 0.0.0-stand-in"\n' > "$D/bin/codex"; chmod +x "$D/bin/codex"
  printf 'echo "Good morning! Today is a good day."\nexport PATH="%s:$PATH"\n' "$D/bin" > "$D/z/.zshrc"
  SHELL=/bin/zsh ZDOTDIR="$D/z" "$EXE" --path-test "$D/path.txt"
  p=$(sed -n 1p "$D/path.txt"); ms=$(sed -n 2p "$D/path.txt")
  case ":$p:" in *":$D/bin:"*) ok "a folder added in .zshrc is on the PATH the app hands cli-baton ($ms ms)" ;; *) fail "the folder from .zshrc isn't on the PATH: $p" ;; esac
  case "$p" in *Good*|*morning*) fail "the greeting got into the PATH: $p" ;; *) ok "a greeting printed by .zshrc stays out of it" ;; esac
  PATH="$p" command -v codex | grep -q "$D/bin/codex" && ok "cli-baton finds the stand-in codex there" || fail "codex isn't found on that PATH"
  # A .zshrc that never ends: after 10 seconds the app goes on without it, with a login shell's PATH.
  printf 'sleep 120\n' > "$D/z/.zshrc"
  start=$(date +%s)
  SHELL=/bin/zsh ZDOTDIR="$D/z" "$EXE" --path-test "$D/path2.txt"
  took=$(( $(date +%s) - start )); p=$(sed -n 1p "$D/path2.txt")
  [ $took -le 25 ] && case ":$p:" in *":/usr/bin:"*) true ;; *) false ;; esac && ok "a .zshrc that hangs costs $took seconds, and the PATH still has the usual folders" || fail "with a .zshrc that hangs: $took s, PATH $p"
  pgrep -f "sleep 120" >/dev/null && { pkill -f "sleep 120"; fail "the hanging shell was left running"; } || ok "the hanging shell was ended" ;;
*) echo "unknown check $CHECK"; exit 2 ;;
esac

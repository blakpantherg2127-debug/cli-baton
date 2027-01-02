#!/bin/bash
# What happens on a Mac while the person is away (D-386), on GitHub's Mac machines: the watcher started at login
# (a LaunchAgent), a notification, and keeping the Mac awake while an agent works. It can't close a lid or put the
# machine to sleep, so it shows what cli-baton holds and says the rest.
#
#   bash scripts/mac-while-away.sh
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/while-away.XXXX")
export HOME="$T/Users/Zoë Ann" CLI_BATON_NO_APP_COPIES=1 CLI_BATON_NO_TIP=1 NO_COLOR=1
mkdir -p "$HOME"
CLI="$ROOT/packages/core/bin/cli-baton.js"
LABEL=dev.clibaton.watch
failed=0
ok() { printf '✓ %s\n' "$1"; }
bad() { printf '✗ %s\n' "$1"; [ -n "${2:-}" ] && printf '%s\n' "$2" | tail -30; failed=$((failed + 1)); }
note() { printf '  %s\n' "$1"; }

# 1. Starting at login: `watch --install` writes a LaunchAgent and loads it now.
out=$(node "$CLI" watch --install 2>&1); code=$?
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
[ $code -eq 0 ] && [ -f "$PLIST" ] && plutil -lint "$PLIST" >/dev/null && ok "watch --install writes a LaunchAgent that macOS reads" || bad "watch --install" "$out"
printf '%s\n' "$out" | grep -i "warn\|deprecat" | sed 's/^/  said: /'
sleep 3
st=$(launchctl print "gui/$(id -u)/$LABEL" 2>&1)
printf '%s' "$st" | grep -q "state = running" && ok "launchd runs the watcher now, and will at every login" || bad "launchd doesn't run the watcher" "$st"
pid=$(printf '%s' "$st" | awk '/^\tpid = /{print $3}')
[ -n "$pid" ] && note "the watcher runs as $(ps -o command= -p "$pid" | cut -c1-120)"
note "macOS shows \"Background Items Added\" once for it, under the name of the Node it runs on (seen only by a person, not checked here)"
out=$(node "$CLI" watch --uninstall 2>&1); code=$?
sleep 2
if [ $code -eq 0 ] && [ ! -f "$PLIST" ] && ! launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then ok "watch --uninstall stops it and takes it out of login"; else bad "watch --uninstall" "$out"; fi

# 2. A notification: cli-baton asks macOS through osascript, so it shows as Script Editor's.
r=$(node --input-type=module -e "import { desktopNotify } from '$ROOT/packages/core/src/wall.js'; console.log(await desktopNotify({ title: 'cli-baton', message: 'A test from the Mac check' }))" 2>&1)
[ "$r" = true ] && ok "a notification is handed to macOS (osascript said yes)" || bad "a notification" "$r"
note "Whether it shows depends on Script Editor being allowed notifications in System Settings; macOS doesn't tell a program that asks this way"

# 3. Keeping the Mac awake while an agent works: caffeinate holds it, and lets go when the relay ends.
P="$T/Projects/shop"; mkdir -p "$P" "$T/fake"
cd "$P" || exit 1
printf '{"name":"shop","private":true,"scripts":{"test":"node test.js"}}\n' > package.json
printf "console.log('# pass 1'); console.log('# fail 0');\n" > test.js
git init -q && git add -A && git -c user.name=s -c user.email=s@example.invalid commit -qm start
printf '{"codex":{"default":{"mode":"ok","delayMs":40000,"append":"notes.txt"}},"claude":{"default":"quota"}}\n' > "$T/scenario.json"
CLAUDE_BIN="$ROOT/packages/core/src/testing/fake-cli.mjs" CODEX_BIN="$ROOT/packages/core/src/testing/fake-cli.mjs" FAKE_CLI_STATE="$T/fake" FAKE_CLI_SCENARIO="$T/scenario.json" \
  node "$CLI" relay "add a line to notes.txt" --verify "npm test" --on codex --no-verify-requirements > "$T/relay.log" 2>&1 &
relay=$!
held=""
for _ in $(seq 1 40); do sleep 1; held=$(pmset -g assertions | grep -i "caffeinate"); [ -n "$held" ] && break; done
if [ -n "$held" ]; then ok "while the agent works, caffeinate keeps the Mac from going to sleep by itself"; note "$(printf '%s' "$held" | head -2 | tr -s ' ' | cut -c1-140)"; else bad "nothing held the Mac awake" "$(tail -20 "$T/relay.log")"; fi
kill "$relay" 2>/dev/null; wait "$relay" 2>/dev/null
gone=no
for _ in $(seq 1 20); do sleep 1; pmset -g assertions | grep -qi caffeinate || { gone=yes; break; }; done
[ $gone = yes ] && ok "when the relay ends, the Mac may sleep again" || bad "caffeinate still holds the Mac after the relay ended" "$(pmset -g assertions)"
note "Closing the lid puts a Mac to sleep all the same (unless it is on power with an outside display), and the relay stops with it. This machine can't sleep, so what happens when a Mac wakes isn't checked here."

[ $failed -eq 0 ] && echo "While you're away, a Mac does what the docs say." || echo "$failed step(s) failed."
exit $failed

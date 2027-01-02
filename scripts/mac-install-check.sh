#!/bin/bash
# The two ways to get the Mac app (D-384), tried on GitHub's Mac machines with the zip and .dmg mac/package.sh
# made: the install line (scripts/install-app.sh) installs into an Applications folder, the app it leaves has
# no quarantine mark and opens the way a double-click does; a wrong checksum, a damaged app and an older
# version are refused; a newer one replaces the running app; --uninstall takes it all away. Then the .dmg,
# marked as a browser marks a download: macOS stops it, and a picture shows what it says.
#
#   bash scripts/mac-install-check.sh <folder with the zip and dmg> <arm64|x64> <folder for pictures>
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
REL=$1 ARCH=$2 PICS=$3
mkdir -p "$PICS"
T=$(mktemp -d "${RUNNER_TEMP:-/tmp}/install-check.XXXX")
export CLI_BATON_APP_DIR="$T/Applications" CLI_BATON_NO_OPEN=1 CLI_BATON_STATE_DIR="$T/state" CLI_BATON_CONFIG_DIR="$T/config" CLI_BATON_HOME="$T/no-install" CLI_BATON_NO_APP_COPIES=1
APP="$CLI_BATON_APP_DIR/cli-baton.app"
ZIP="$REL/cli-baton-mac-$ARCH.zip"; SUM=$(awk '{print $1}' "$ZIP.sha256")
failed=0
ok() { printf '✓ %s\n' "$1"; }
bad() { printf '✗ %s\n' "$1"; [ -n "${2:-}" ] && printf '%s\n' "$2" | tail -30; failed=$((failed + 1)); }
install() { CLI_BATON_APP_ZIP="$1" CLI_BATON_APP_SHA256="$2" sh "$ROOT/scripts/install-app.sh" 2>&1; }
version() { defaults read "$APP/Contents/Info" CFBundleShortVersionString 2>/dev/null; }
# A copy of the release's app with another version, signed ad hoc again as the build signs it.
remake() { # <version> <out.zip>
  local d; d=$(mktemp -d); ditto -x -k "$ZIP" "$d"
  plutil -replace CFBundleShortVersionString -string "$1" "$d/cli-baton.app/Contents/Info.plist"
  codesign --force --sign - --timestamp=none "$d/cli-baton.app" >/dev/null 2>&1
  ditto -c -k --keepParent "$d/cli-baton.app" "$2"; rm -rf "$d"
}
# For a command that may wait for an answer on the screen, which no one gives here: ended after so many seconds.
within() { # <seconds> <command…>
  local s=$1 p w c; shift
  "$@" & p=$!
  ( sleep "$s"; kill -9 "$p" ) >/dev/null 2>&1 & w=$!
  wait "$p" 2>/dev/null; c=$?
  kill "$w" 2>/dev/null; wait "$w" 2>/dev/null
  return $c
}
opens() { # <smoke.json> : opened the way the Finder opens it, it shows its first screen
  rm -f "$1"; within 60 open -n "$APP" --args --smoke-test "$1"
  for _ in $(seq 1 240); do [ -s "$1" ] && break; sleep 0.5; done
  [ -s "$1" ] && node -e 'process.exit(require(process.argv[1]).ok ? 0 : 1)' "$1"
}

out=$(install "$ZIP" "$SUM"); code=$?
[ $code -eq 0 ] && [ -x "$APP/Contents/MacOS/cli-baton" ] && ok "the install line puts cli-baton $(version) in an Applications folder" || bad "the install line" "$out"
marks=$(xattr -r -l "$APP" 2>/dev/null | grep -c com.apple.quarantine)
[ "$marks" -eq 0 ] && ok "nothing in the app carries the quarantine mark, so macOS opens it without a warning" || bad "$marks files in the app carry the quarantine mark"
opens "$T/first.json" && ok "opened the way a double-click opens it, it shows its first screen" || bad "opened with open, it didn't show its first screen" "$(cat "$T/first.json" 2>/dev/null)"
sleep 5

out=$(install "$ZIP" 0000000000000000000000000000000000000000000000000000000000000000); code=$?
[ $code -ne 0 ] && printf '%s' "$out" | grep -q "Nothing was changed" && ok "a download whose SHA-256 differs is refused, and nothing changes" || bad "a wrong checksum" "$out"

d=$(mktemp -d); ditto -x -k "$ZIP" "$d"; echo "changed" >> "$d/cli-baton.app/Contents/Resources/engine/packages/core/README.md"; ditto -c -k --keepParent "$d/cli-baton.app" "$T/damaged.zip"
out=$(install "$T/damaged.zip" "$(shasum -a 256 "$T/damaged.zip" | awk '{print $1}')"); code=$?
[ $code -ne 0 ] && printf '%s' "$out" | grep -q "damaged" && ok "an app whose files don't match its signature is refused" || bad "a damaged app" "$out"

remake 0.0.1 "$T/older.zip"
before=$(version)
out=$(install "$T/older.zip" "$(shasum -a 256 "$T/older.zip" | awk '{print $1}')"); code=$?
[ $code -eq 0 ] && [ "$(version)" = "$before" ] && ok "an older version doesn't replace a newer one" || bad "an older version" "$out"

remake 99.0.0 "$T/newer.zip"
open -n "$APP" --args --tray; sleep 8
running=$(pgrep -f "$APP/Contents/MacOS/cli-baton" | wc -l | tr -d ' ')
out=$(install "$T/newer.zip" "$(shasum -a 256 "$T/newer.zip" | awk '{print $1}')"); code=$?
[ $code -eq 0 ] && [ "$(version)" = "99.0.0" ] && ! pgrep -f "$APP/Contents/MacOS/cli-baton" >/dev/null && ok "a newer version quits the running app ($running running) and takes its place" || bad "a newer version" "$out"

# Install it and Uninstall, started from the app itself, as its buttons do: the script is then the app's own child,
# and the app it quits is its ancestor. At the end the old app is gone, the new one is open, and settings are as before.
CB() { "$APP/Contents/Resources/node/bin/node" "$APP/Contents/Resources/engine/packages/core/bin/cli-baton.js" "$@"; }
CB settings set takeover on >/dev/null 2>&1
before=$(CB settings 2>/dev/null | grep -i takeover)
remake 101.0.0 "$T/from-app.zip"
env -u CLI_BATON_NO_OPEN "$APP/Contents/MacOS/cli-baton" --tray --update-now "$T/from-app.zip" "$(shasum -a 256 "$T/from-app.zip" | awk '{print $1}')" >/dev/null 2>&1 &
old_pid=$!
for _ in $(seq 1 120); do kill -0 $old_pid 2>/dev/null || break; sleep 0.5; done
sleep 8
gone=yes; kill -0 $old_pid 2>/dev/null && gone=no
newpid=$(pgrep -f "$APP/Contents/MacOS/cli-baton" | head -1)
after=$(CB settings 2>/dev/null | grep -i takeover)
[ $gone = yes ] && [ "$(version)" = "101.0.0" ] && [ -n "$newpid" ] && [ "$before" = "$after" ] && ok "Install it from the app quits it, puts 101.0.0 in its place and opens it; settings are as before" || bad "Install it from the app (old app gone: $gone, version $(version), new one running: ${newpid:-no})" "$(tail -8 "$HOME/Library/Logs/cli-baton/update.log" 2>/dev/null)"
[ -z "$(ls -A "$CLI_BATON_APP_DIR" | grep -v '^cli-baton.app$')" ] && ok "nothing is left beside it" || bad "left beside the app" "$(ls -la "$CLI_BATON_APP_DIR")"
[ -n "$newpid" ] && { pkill -TERM -f "$APP/Contents/MacOS/cli-baton"; sleep 3; }
cp -R "$APP" "$T/keep.app"
"$APP/Contents/MacOS/cli-baton" --tray --uninstall-now >/dev/null 2>&1 &
old_pid=$!
for _ in $(seq 1 120); do kill -0 $old_pid 2>/dev/null || break; sleep 0.5; done
sleep 3
kill -0 $old_pid 2>/dev/null && { kill -9 $old_pid; gone=no; } || gone=yes
[ $gone = yes ] && [ ! -e "$APP" ] && ok "Uninstall from the app quits it and takes it away" || bad "Uninstall from the app (app gone: $gone, still there: $([ -e "$APP" ] && echo yes || echo no))" "$(tail -8 "$HOME/Library/Logs/cli-baton/update.log" 2>/dev/null)"
[ -e "$APP" ] || mv "$T/keep.app" "$APP"
plutil -replace CFBundleShortVersionString -string 99.0.0 "$APP/Contents/Info.plist" && codesign --force --sign - --timestamp=none "$APP" >/dev/null 2>&1

# With no app there, --uninstall says so and says nothing was changed.
out=$(CLI_BATON_APP_DIR="$T/empty" sh "$ROOT/scripts/install-app.sh" --uninstall 2>&1); code=$?
[ $code -ne 0 ] && printf '%s' "$out" | grep -q "there is no cli-baton app" && ok "--uninstall with no app says so" || bad "--uninstall with no app" "$out"

# A download cut off anywhere runs nothing: `curl … | sh` runs what has arrived.
remake 100.0.0 "$T/newest.zip"; NSUM=$(shasum -a 256 "$T/newest.zip" | awk '{print $1}')
size=$(wc -c < "$ROOT/scripts/install-app.sh"); cut_bad=""
for tenth in 1 2 3 4 5 6 7 8 9; do
  n=$((size * tenth / 10))
  head -c "$n" "$ROOT/scripts/install-app.sh" | CLI_BATON_APP_ZIP="$T/newest.zip" CLI_BATON_APP_SHA256="$NSUM" sh >/dev/null 2>&1
  [ "$(version)" = "99.0.0" ] && [ -z "$(ls -A "$CLI_BATON_APP_DIR" | grep -v '^cli-baton.app$')" ] || cut_bad="$cut_bad $n"
done
[ -z "$cut_bad" ] && ok "the script cut off at any tenth of its length changes nothing" || bad "cut off after these bytes it changed something:$cut_bad" "$(ls -la "$CLI_BATON_APP_DIR")"

# Stopped (Ctrl-C) between taking the old app away and putting the new one in: the old one is back.
out=$(CLI_BATON_TEST_STOP_BETWEEN=1 CLI_BATON_APP_ZIP="$T/newest.zip" CLI_BATON_APP_SHA256="$NSUM" sh "$ROOT/scripts/install-app.sh" 2>&1); code=$?
[ $code -ne 0 ] && [ "$(version)" = "99.0.0" ] && [ -z "$(ls -A "$CLI_BATON_APP_DIR" | grep -v '^cli-baton.app$')" ] && ok "stopped halfway through the update, the old app is back and nothing is left over" || bad "stopped halfway through the update" "$out$(ls -la "$CLI_BATON_APP_DIR")"

# A folder it can't write to: it says so before it quits anything.
chmod a-w "$CLI_BATON_APP_DIR"
out=$(install "$T/newest.zip" "$NSUM"); code=$?
chmod u+w "$CLI_BATON_APP_DIR"
[ $code -ne 0 ] && [ "$(version)" = "99.0.0" ] && printf '%s' "$out" | grep -q "can't write to" && printf '%s' "$out" | tail -1 | grep -q "^cli-baton-update: failed: " && ok "an Applications folder it can't write to: it says so, last, and changes nothing" || bad "an Applications folder it can't write to" "$out"

# Failing after it quit the app: the old app is opened again, and the log's last line says why.
unset CLI_BATON_NO_OPEN
open -n "$APP" --args --tray; sleep 8
out=$(CLI_BATON_TEST_FAIL_AFTER_QUIT=1 CLI_BATON_APP_ZIP="$T/newest.zip" CLI_BATON_APP_SHA256="$NSUM" sh "$ROOT/scripts/install-app.sh" 2>&1); code=$?
sleep 6
again=$(pgrep -f "$APP/Contents/MacOS/cli-baton" | wc -l | tr -d ' ')
[ $code -ne 0 ] && [ "$(version)" = "99.0.0" ] && [ "$again" -ge 1 ] && printf '%s' "$out" | tail -1 | grep -q "failed: a test stop" && ok "failing after it quit the app, it opens the old one again and says why" || bad "failing after it quit the app ($again running)" "$out"
pkill -TERM -f "$APP/Contents/MacOS/cli-baton"; sleep 3
export CLI_BATON_NO_OPEN=1

# A task started from the app runs on its Node and files: the update and uninstalling wait, and change nothing.
"$APP/Contents/Resources/node/bin/node" -e 'setTimeout(() => {}, 120000)' "$APP/Contents/Resources/engine/packages/core/bin/cli-baton.js" relay >/dev/null 2>&1 &
task=$!; sleep 1
out=$(install "$T/newest.zip" "$NSUM"); code=$?
[ $code -ne 0 ] && [ "$(version)" = "99.0.0" ] && printf '%s' "$out" | grep -q "still running" && ok "with a task running, the update says so and changes nothing" || bad "an update with a task running" "$out"
out=$(sh "$ROOT/scripts/install-app.sh" --uninstall 2>&1); code=$?
[ $code -ne 0 ] && [ -d "$APP" ] && printf '%s' "$out" | grep -q "still running" && ok "with a task running, uninstalling says so and changes nothing" || bad "uninstalling with a task running" "$out"
kill "$task" 2>/dev/null; wait "$task" 2>/dev/null

# Another cli-baton installed from the terminal: uninstalling the app leaves its watcher at login, hooks and skills.
WATCH="$HOME/Library/LaunchAgents/dev.clibaton.watch.plist"
if [ ! -e "$WATCH" ]; then
  mkdir -p "$(dirname "$WATCH")"; printf '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>dev.clibaton.watch</string></dict></plist>\n' > "$WATCH"
  mkdir -p "$T/other"; echo '{"method":"script"}' > "$T/other/.cli-baton-install.json"
  out=$(CLI_BATON_HOME="$T/other" sh "$ROOT/scripts/install-app.sh" --uninstall 2>&1); code=$?
  [ $code -eq 0 ] && [ ! -e "$APP" ] && [ -e "$WATCH" ] && printf '%s' "$out" | grep -q "Another cli-baton" && ok "with another cli-baton installed, uninstalling the app leaves that one's watcher at login" || bad "uninstalling with another cli-baton" "$out"
  rm -f "$WATCH"
  out=$(install "$ZIP" "$SUM")
else
  echo "  (skipped: this Mac already has cli-baton's watcher at login)"
fi

out=$(sh "$ROOT/scripts/install-app.sh" --uninstall 2>&1); code=$?
[ $code -eq 0 ] && [ ! -e "$APP" ] && [ ! -e "$HOME/Library/Logs/cli-baton" ] && ok "--uninstall takes the app and its log away" || bad "--uninstall" "$out$(ls "$CLI_BATON_APP_DIR" "$HOME/Library/Logs/cli-baton" 2>&1)"

# The .dmg, as a browser leaves it: the mark on the file, and on what is copied out of it.
DMG="$REL/cli-baton-mac-$ARCH.dmg"
cp "$DMG" "$T/from-browser.dmg"
xattr -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;$(uuidgen)" "$T/from-browser.dmg"
mnt=$(mktemp -d)
hdiutil attach -quiet -nobrowse -mountpoint "$mnt" "$T/from-browser.dmg"
[ -d "$mnt/cli-baton.app" ] && [ -L "$mnt/Applications" ] && ok "the .dmg holds the app and a link to Applications" || bad "what the .dmg holds" "$(ls -la "$mnt")"
mkdir -p "$CLI_BATON_APP_DIR"; ditto "$mnt/cli-baton.app" "$APP"
hdiutil detach -quiet "$mnt"
marks=$(xattr -r -l "$APP" 2>/dev/null | grep -c com.apple.quarantine)
echo "  the app copied out of the marked .dmg: $marks files carry the quarantine mark"
spctl --assess --type execute -vv "$APP" 2>&1 | sed 's/^/  Gatekeeper: /'
# macOS puts its question on the screen, and `open` waits for the answer: it is left waiting while the picture is taken.
open "$APP" > "$T/open.txt" 2>&1 & asked=$!
sleep 8
within 20 screencapture -x "$PICS/gatekeeper-$ARCH.png" && echo "  a picture of the screen: gatekeeper-$ARCH.png"
if pgrep -f "$APP/Contents/MacOS/cli-baton" >/dev/null; then echo "  the app started from the marked .dmg (macOS didn't stop it here)"; pkill -f "$APP/Contents/MacOS/cli-baton"; else ok "macOS stops the app from a browser's .dmg, as the docs say it will"; fi
within 10 osascript -e 'tell application "System Events" to key code 53' >/dev/null 2>&1 || true
killall CoreServicesUIAgent 2>/dev/null || true # the question itself, if Escape didn't close it
kill -9 "$asked" 2>/dev/null; wait "$asked" 2>/dev/null
sed 's/^/  open: /' "$T/open.txt"
xattr -dr com.apple.quarantine "$APP"
opens "$T/after.json" && ok "with the mark taken away (what Open Anyway does), it opens" || bad "without the mark, it didn't open"
sleep 5; rm -rf "$APP"

[ $failed -eq 0 ] && echo "Both ways to get the app work on this Mac." || echo "$failed step(s) failed."
exit $failed

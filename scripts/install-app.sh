#!/bin/sh
# The cli-baton app for a Mac, installed from a terminal (D-384):
#
#   curl -fsSL https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install-app.sh | sh
#
# It downloads the app for this kind of Mac from this project's newest release on GitHub, checks it against the
# SHA-256 published beside it, puts it in ~/Applications (no admin password), and opens it. A file curl
# downloads carries no quarantine mark, so macOS opens the app without the warning it shows for an app from a
# browser that isn't signed by an Apple Developer ID. The app runs this same script to update itself, and
# to uninstall.
#
#   sh install-app.sh                 install, or update when the release is newer
#   sh install-app.sh --uninstall     take the app and everything it added away; your projects stay
#
# Settings (environment variables):
#   CLI_BATON_APP_DIR    where the app goes (default ~/Applications)
#   CLI_BATON_APP_ZIP    a zip of the app to install instead of the release's (tests); needs CLI_BATON_APP_SHA256
#   CLI_BATON_APP_SHA256 the zip's SHA-256
#   CLI_BATON_NO_OPEN=1  don't open the app afterwards
set -eu

REPO="blakpantherg2127-debug/cli-baton"
DIR="${CLI_BATON_APP_DIR:-$HOME/Applications}"
APP="$DIR/cli-baton.app"
ID="io.github.cli-baton.app"
say() { printf '%s\n' "$*"; }
fail() { printf 'cli-baton: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || fail "this installs the Mac app. On Linux, use scripts/install.sh; on Windows, the installer from the release page."

# Ask a running cli-baton app to quit (it keeps a task running), and wait up to 15 seconds.
quit_app() {
  pgrep -f "$APP/Contents/MacOS/cli-baton" >/dev/null 2>&1 || return 0
  osascript -e "tell application id \"$ID\" to quit" >/dev/null 2>&1 || pkill -TERM -f "$APP/Contents/MacOS/cli-baton" 2>/dev/null || true
  i=0; while pgrep -f "$APP/Contents/MacOS/cli-baton" >/dev/null 2>&1 && [ $i -lt 30 ]; do sleep 0.5; i=$((i + 1)); done
  pkill -KILL -f "$APP/Contents/MacOS/cli-baton" 2>/dev/null || true
}

if [ "${1:-}" = "--uninstall" ]; then
  # cli-baton's own traces first (the watcher at login, hooks, skills), with the app's own Node and copy.
  if [ -x "$APP/Contents/Resources/node/bin/node" ]; then
    "$APP/Contents/Resources/node/bin/node" "$APP/Contents/Resources/engine/packages/core/bin/cli-baton.js" uninstall --yes >/dev/null 2>&1 || true
  fi
  quit_app
  launchctl bootout "gui/$(id -u)/$ID.login" >/dev/null 2>&1 || true
  rm -f "$HOME/Library/LaunchAgents/$ID.login.plist"
  rm -rf "$APP" "$HOME/Library/Logs/cli-baton" "$HOME/Library/Caches/$ID" "$HOME/Library/WebKit/$ID" "$HOME/Library/HTTPStorages/$ID" "$HOME/Library/Saved Application State/$ID.savedState"
  defaults delete "$ID" >/dev/null 2>&1 || true
  rm -f "$HOME/Library/Preferences/$ID.plist"
  say "✓ cli-baton is uninstalled. Your projects are as they were."
  exit 0
fi

# 1. Which app: Apple silicon or Intel. A terminal running under Rosetta still says arm64 here.
ARCH=x64
[ "$(uname -m)" = arm64 ] && ARCH=arm64
[ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ] && ARCH=arm64
MAJOR=$(sw_vers -productVersion | cut -d. -f1)
[ "$MAJOR" -ge 13 ] || fail "the app needs macOS 13 (Ventura) or newer; this Mac has $(sw_vers -productVersion). The command line works here: scripts/install.sh."

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
ZIP="$T/cli-baton.zip"

# 2. The zip and its checksum: from the newest release, or the ones named for a test.
if [ -n "${CLI_BATON_APP_ZIP:-}" ]; then
  cp "$CLI_BATON_APP_ZIP" "$ZIP"
  WANT="${CLI_BATON_APP_SHA256:-}"
  [ -n "$WANT" ] || fail "CLI_BATON_APP_ZIP needs CLI_BATON_APP_SHA256."
else
  BASE="https://github.com/$REPO/releases/latest/download"
  say "Downloading cli-baton for this Mac ($ARCH)…"
  curl -fsSL --retry 3 -o "$ZIP" "$BASE/cli-baton-mac-$ARCH.zip" || fail "couldn't download the app from $BASE. Is there a newer release with the Mac app yet?"
  WANT=$(curl -fsSL --retry 3 "$BASE/cli-baton-mac-$ARCH.zip.sha256" | awk '{print $1}') || fail "couldn't download the app's checksum."
fi
GOT=$(shasum -a 256 "$ZIP" | awk '{print $1}')
[ "$GOT" = "$WANT" ] || fail "the download's SHA-256 is $GOT, not the published $WANT. Nothing was changed."

# 3. Unpacked and looked at before anything is replaced: this project's app, whole, and newer than the one here.
ditto -x -k "$ZIP" "$T/new"
NEW="$T/new/cli-baton.app"
[ -d "$NEW" ] || fail "the download doesn't hold cli-baton.app. Nothing was changed."
[ "$(defaults read "$NEW/Contents/Info" CFBundleIdentifier 2>/dev/null)" = "$ID" ] || fail "the download isn't cli-baton's app. Nothing was changed."
codesign --verify --strict "$NEW" 2>/dev/null || fail "the app in the download is damaged (its signature doesn't match its files). Nothing was changed."
NEWV=$(defaults read "$NEW/Contents/Info" CFBundleShortVersionString)
if [ -d "$APP" ]; then
  OLDV=$(defaults read "$APP/Contents/Info" CFBundleShortVersionString 2>/dev/null || echo 0)
  newer=$(printf '%s\n%s\n' "$OLDV" "$NEWV" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)
  if [ "$NEWV" = "$OLDV" ] || [ "$newer" != "$NEWV" ]; then say "cli-baton $OLDV is up to date."; [ "${CLI_BATON_NO_OPEN:-}" = 1 ] || open "$APP"; exit 0; fi
  say "Updating cli-baton $OLDV to $NEWV"
else
  say "Installing cli-baton $NEWV into $DIR"
fi

# 4. In place of the old one. The old app is kept until the new one is there, and after that for as long as a
# task started from it still runs (a relay reads its files while it works): such copies wait in
# ~/Library/Caches/io.github.cli-baton.app with the numbers of their tasks, and go once those have ended.
mkdir -p "$DIR"
quit_app
STASH="$HOME/Library/Caches/$ID"
mkdir -p "$STASH"
for o in "$STASH"/old-*.app; do
  [ -d "$o" ] || continue
  left=0; for p in $(cat "$o.tasks" 2>/dev/null); do kill -0 "$p" 2>/dev/null && left=1; done
  [ $left = 0 ] && rm -rf "$o" "$o.tasks"
done
OLD=""
if [ -d "$APP" ]; then
  OLD="$STASH/old-$(date +%s).app"
  tasks=$(pgrep -f "$APP/Contents/Resources/" 2>/dev/null | tr '\n' ' ')
  mv "$APP" "$OLD"
  if [ -n "$tasks" ]; then printf '%s\n' "$tasks" > "$OLD.tasks"; say "A task started from the old version keeps running until it is done."; fi
fi
mv "$NEW" "$APP" || { [ -n "$OLD" ] && mv "$OLD" "$APP"; fail "couldn't put the app in $DIR. The old one is back."; }
[ -n "$OLD" ] && [ ! -f "$OLD.tasks" ] && rm -rf "$OLD"
say "✓ cli-baton $NEWV is in $DIR"
[ "${CLI_BATON_NO_OPEN:-}" = 1 ] || open "$APP"

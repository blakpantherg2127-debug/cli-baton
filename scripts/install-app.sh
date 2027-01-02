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
#
# Everything runs from main, called on the last line: `curl … | sh` runs what has arrived, so a download cut off
# halfway defines a few functions and runs nothing.
set -eu

REPO="blakpantherg2127-debug/cli-baton"
# Where the app is: ~/Applications, or /Applications when the .dmg put it there (and not in ~/Applications).
if [ -n "${CLI_BATON_APP_DIR:-}" ]; then DIR=$CLI_BATON_APP_DIR
elif [ -d /Applications/cli-baton.app ] && [ ! -d "$HOME/Applications/cli-baton.app" ]; then DIR=/Applications
else DIR="$HOME/Applications"; fi
APP="$DIR/cli-baton.app"
ID="io.github.cli-baton.app"
say() { printf '%s\n' "$*"; }
# The last line of a failed run says why, after "cli-baton-update: failed:", so the app can show it (update.log).
fail() { printf 'cli-baton: %s\n' "$*" >&2; WHY="$*"; exit 1; }

# The running app's process numbers. From ps, as the tasks below: pgrep and pkill leave out their own ancestors, and the
# app is this script's when it runs it itself (Install it, Uninstall).
app_pids() {
  ps -axo pid=,command= | grep -F "$APP/Contents/MacOS/cli-baton" | grep -v -e 'grep -F' | awk '{print $1}' | tr '\n' ' '
}

# Ask a running cli-baton app to quit (it keeps a task running), and wait up to 15 seconds. Nothing is taken from under
# an app that still runs.
quit_app() {
  [ -n "$(app_pids)" ] || return 0
  # TERM, which the app takes as Quit: asking it through osascript could make macOS ask first whether this terminal
  # may control cli-baton, and wait for the answer.
  kill -TERM $(app_pids) 2>/dev/null || true
  i=0; while [ -n "$(app_pids)" ] && [ $i -lt 30 ]; do sleep 0.5; i=$((i + 1)); done
  [ -z "$(app_pids)" ] || { kill -KILL $(app_pids) 2>/dev/null || true; sleep 1; }
  [ -z "$(app_pids)" ] || fail "cli-baton is still running and couldn't be quit. Quit it from its icon in the menu bar, then try again."
  QUIT=1
}

# Tasks started from this app: processes that run its own Node or files, other than its dashboard and watcher
# (they end with the app) and this script. A relay reads the app's files while it works, so replacing or removing
# the app under it would break it halfway (D-332).
app_tasks() {
  [ -d "$APP" ] || return 0
  ps -axo pid=,command= | grep -F "$APP/Contents/Resources/" \
    | grep -v -e ' dashboard --port 0$' -e ' watch$' -e 'install-app\.sh' -e 'grep -F' | awk '{print $1}' | tr '\n' ' '
}
refuse_while_tasks() { # <what waits>
  busy=$(app_tasks)
  [ -z "$busy" ] || fail "a task started from cli-baton is still running. $1 waits until it is done: try again then. Nothing was changed."
}

# Another cli-baton on this Mac (the terminal line's, or npm's), as D-340 has it on Windows: what `cli-baton
# uninstall` would take away (the watcher at login, hooks, skills) is then that one's. When unsure, the same.
other_install() {
  home="${CLI_BATON_HOME:-$HOME/.cli-baton/app}"
  [ -f "$home/.cli-baton-install.json" ] && { printf '%s' "$home"; return 0; }
  found=$(command -v cli-baton 2>/dev/null || true)
  case "$found" in ""|"$APP"/*) return 1 ;; *) printf '%s' "$found"; return 0 ;; esac
}

uninstall() {
  [ -d "$APP" ] || fail "there is no cli-baton app in $DIR. Nothing was changed."
  [ -w "$DIR" ] || fail "cli-baton can't write to $DIR, so it can't take the app away. Nothing was changed."
  refuse_while_tasks "Uninstalling"
  if other=$(other_install); then
    say "Another cli-baton is installed ($other): its watcher at login, hooks and skills stay, and so does it."
  elif [ -x "$APP/Contents/Resources/node/bin/node" ]; then
    # cli-baton's own traces (the watcher at login, hooks, skills), with the app's own Node and copy.
    "$APP/Contents/Resources/node/bin/node" "$APP/Contents/Resources/engine/packages/core/bin/cli-baton.js" uninstall --yes >/dev/null 2>&1 || true
  fi
  quit_app
  launchctl bootout "gui/$(id -u)/$ID.login" >/dev/null 2>&1 || true
  rm -f "$HOME/Library/LaunchAgents/$ID.login.plist"
  rm -rf "$APP" "$HOME/Library/Logs/cli-baton" "$HOME/Library/Caches/$ID" "$HOME/Library/WebKit/$ID" "$HOME/Library/HTTPStorages/$ID" "$HOME/Library/Saved Application State/$ID.savedState"
  defaults delete "$ID" >/dev/null 2>&1 || true
  rm -f "$HOME/Library/Preferences/$ID.plist"
  say "✓ cli-baton is uninstalled. Your projects are as they were."
}

install() {
  # 1. Which app: Apple silicon or Intel. A terminal running under Rosetta still says arm64 here.
  ARCH=x64
  [ "$(uname -m)" = arm64 ] && ARCH=arm64
  [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ] && ARCH=arm64
  MAJOR=$(sw_vers -productVersion | cut -d. -f1)
  [ "$MAJOR" -ge 13 ] || fail "the app needs macOS 13 (Ventura) or newer; this Mac has $(sw_vers -productVersion). The command line works here: scripts/install.sh."

  T=$(mktemp -d)
  OLD="$DIR/.cli-baton-old-$$.app"
  # Whatever ends the script (an error, Ctrl-C, a closed terminal) before the new app is in place puts the old one back.
  trap 'ended $?' EXIT
  trap 'exit 130' INT TERM HUP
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
    curl -fsSL --retry 3 -o "$T/sum" "$BASE/cli-baton-mac-$ARCH.zip.sha256" || fail "couldn't download the app's checksum. Nothing was changed."
    WANT=$(awk '{print $1}' "$T/sum")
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
    refuse_while_tasks "The update"
    say "Updating cli-baton $OLDV to $NEWV"
  else
    say "Installing cli-baton $NEWV into $DIR"
  fi

  # 4. In place of the old one. The new app is copied beside the old one first, in the same folder, so a full disk
  # or another volume can't leave half an app once the old one is quit; the old one waits there until the new one is in.
  mkdir -p "$DIR" 2>/dev/null || true
  [ -w "$DIR" ] || fail "cli-baton can't write to $DIR, so it can't put the new version there. Nothing was changed."
  STAGED="$DIR/.cli-baton-new-$$.app"
  ditto "$NEW" "$STAGED" || { rm -rf "$STAGED"; fail "couldn't copy the new version into $DIR (is the disk full?). Nothing was changed."; }
  NEW=$STAGED
  quit_app
  [ -z "${CLI_BATON_TEST_FAIL_AFTER_QUIT:-}" ] || fail "a test stop, after the app was quit"
  [ -d "$APP" ] && mv "$APP" "$OLD"
  [ -z "${CLI_BATON_TEST_STOP_BETWEEN:-}" ] || kill -INT $$
  mv "$NEW" "$APP" || fail "couldn't put the app in $DIR."
  rm -rf "$OLD"
  say "✓ cli-baton $NEWV is in $DIR"
  [ "${CLI_BATON_NO_OPEN:-}" = 1 ] || open "$APP"
}

# At the end, whatever ended the run: the old app back if the new one isn't in place; a failure said on the last line;
# and the app opened again if this run had quit it, so a failed update doesn't leave cli-baton closed.
ended() {
  code=$1
  restore; rm -rf "$T"
  if [ "$code" != 0 ]; then
    printf 'cli-baton-update: failed: %s\n' "${WHY:-it stopped before it finished}"
    [ "${QUIT:-}" = 1 ] && [ -d "$APP" ] && [ "${CLI_BATON_NO_OPEN:-}" != 1 ] && open "$APP"
  fi
}

restore() {
  [ -n "${STAGED:-}" ] && rm -rf "$STAGED"
  if [ -n "${OLD:-}" ] && [ -d "$OLD" ]; then
    if [ -d "$APP" ]; then rm -rf "$OLD"; else mv "$OLD" "$APP" && printf 'cli-baton: stopped before the new version was in place; the old one is back.\n' >&2; fi
  fi
}

main() {
  [ "$(uname -s)" = Darwin ] || fail "this installs the Mac app. On Linux, use scripts/install.sh; on Windows, the installer from the release page."
  if [ "${1:-}" = "--uninstall" ]; then uninstall; else install; fi
}

main "$@"

#!/bin/bash
# The Mac app's settings that only the window knows (D-387), for GitHub's Mac machines: open at login writes a
# LaunchAgent that macOS reads and takes it away again; an update is offered only for a newer version of this
# project's own release that carries the app for this kind of Mac with its checksum.
#   bash scripts/mac-app-settings.sh <cli-baton.app> <arm64|x64>
set -u
APP=$1 ARCH=$2
EXE="$APP/Contents/MacOS/cli-baton"
failed=0
ok() { printf '✓ %s\n' "$1"; }
bad() { printf '✗ %s\n' "$1"; [ -n "${2:-}" ] && printf '%s\n' "$2"; failed=$((failed + 1)); }
T=$(mktemp -d)

out=$("$EXE" --login-test on); f=${out#on }
if [ "${out%% *}" = on ] && plutil -lint "$f" >/dev/null && [ "$(plutil -extract ProgramArguments.1 raw "$f")" = "--tray" ] && [ "$(plutil -extract ProgramArguments.0 raw "$f")" = "$EXE" ]; then ok "open at login writes a LaunchAgent that opens this app, hidden, at login"; else bad "open at login" "$out"; fi
out=$("$EXE" --login-test off)
[ "${out%% *}" = off ] && [ ! -e "$f" ] && ok "turned off, it is gone" || bad "open at login off" "$out"

D="https://github.com/blakpantherg2127-debug/cli-baton/releases/download"
release() { # <tag> <asset urls...>
  local tag=$1; shift; local a=""; for u in "$@"; do a="$a{\"browser_download_url\":\"$u\"},"; done
  printf '{"tag_name":"%s","assets":[%s]}' "$tag" "${a%,}" > "$T/r.json"
}
check() { # <what> <want> <current>
  local got; got=$("$EXE" --update-test "$T/r.json" "$3")
  case "$got" in $2*) ok "$1: $got" ;; *) bad "$1" "$got" ;; esac
}
release v0.3.0 "$D/v0.3.0/cli-baton-mac-$ARCH.zip" "$D/v0.3.0/cli-baton-mac-$ARCH.zip.sha256"; check "a newer release with this Mac's app and its checksum is offered" "offer 0.3.0" 0.2.0
check "the same version is not" "no:" 0.3.0
check "an older one is not" "no:" 0.4.1
release v0.3.0 "$D/v0.3.0/cli-baton-mac-$ARCH.zip"; check "without its checksum it is not" "no:" 0.2.0
other=arm64; [ "$ARCH" = arm64 ] && other=x64
release v0.3.0 "$D/v0.3.0/cli-baton-mac-$other.zip" "$D/v0.3.0/cli-baton-mac-$other.zip.sha256"; check "the other kind of Mac's app is not this one's" "no:" 0.2.0
release v0.3.0 "https://github.com/someone-else/cli-baton/releases/download/v0.3.0/cli-baton-mac-$ARCH.zip" "https://github.com/someone-else/cli-baton/releases/download/v0.3.0/cli-baton-mac-$ARCH.zip.sha256"; check "files of another repository are not" "no:" 0.2.0
release v0.3.0 "$D/v0.2.9/cli-baton-mac-$ARCH.zip" "$D/v0.2.9/cli-baton-mac-$ARCH.zip.sha256"; check "files of another release are not" "no:" 0.2.0
release "v0.3.0-beta" "$D/v0.3.0-beta/cli-baton-mac-$ARCH.zip" "$D/v0.3.0-beta/cli-baton-mac-$ARCH.zip.sha256"; check "a tag that isn't a plain version is not" "no:" 0.2.0
[ -f "$APP/Contents/Resources/install-app.sh" ] && ok "the app carries the install line's script, which it runs to update and uninstall" || bad "install-app.sh isn't in the app"
# Moved after Open at login was turned on: at its next start, the login item names where the app is now.
"$EXE" --login-test on >/dev/null
cp -R "$APP" "$T/moved.app"
"$T/moved.app/Contents/MacOS/cli-baton" --smoke-test "$T/moved.json" >/dev/null 2>&1
now=$(plutil -extract ProgramArguments.0 raw "$HOME/Library/LaunchAgents/io.github.cli-baton.app.login.plist" 2>/dev/null)
[ "$now" = "$T/moved.app/Contents/MacOS/cli-baton" ] && ok "moved, the app writes Open at login again for where it is now" || bad "after a move, Open at login still names $now"
"$EXE" --login-test off >/dev/null

# At login, two copies starting at once (the window's copy reopened, and the login item): exactly one stays.
"$EXE" --tray >/dev/null 2>&1 & a=$!
"$EXE" --tray >/dev/null 2>&1 & b=$!
sleep 10
n=0; for p in $a $b; do kill -0 $p 2>/dev/null && n=$((n + 1)); done
for p in $a $b; do kill -TERM $p 2>/dev/null; done; sleep 3
[ $n -eq 1 ] && ok "two copies started at once: one stays" || bad "two copies started at once: $n stayed"
exit $failed

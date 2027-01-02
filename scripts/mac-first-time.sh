#!/bin/bash
# A first-time user on a clean Mac (D-380), for GitHub's Mac machines: the README's install line as a
# newcomer meets it, then setup, doctor, a first hand-over with stand-in agents, upgrade and uninstall.
# It runs in a home whose path has a space and an accent ("Zoë Ann"), with no Homebrew on PATH and
# Node from nodejs.org's installer, whose global npm folder a user can't write to. First it checks what
# the install line says on a Mac without Node, without git, and before Apple's command line tools are
# installed (when /usr/bin/git only offers them).
#
#   CLI_BATON_REPO=<repo> CLI_BATON_REF=<branch> bash scripts/mac-first-time.sh
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/mac-first-time.XXXX")
NODE_DIR=$(dirname "$(command -v node)")
failed=0
ok() { printf '✓ %s\n' "$1"; }
bad() { printf '✗ %s\n' "$1"; [ -n "${2:-}" ] && printf '%s\n' "$2" | tail -40; failed=$((failed + 1)); }

# A folder with the system's own commands (/usr/bin and /bin) and nothing else: no Homebrew, no
# /usr/local/bin. Leave out one of them by name.
tools() {
  local dir="$T/tools-$1"; mkdir -p "$dir"
  for f in /usr/bin/* /bin/*; do
    local n; n=$(basename "$f")
    [ "$n" = "$1" ] || [ -e "$dir/$n" ] || ln -s "$f" "$dir/$n"
  done
  printf '%s' "$dir"
}
# A clean environment, but with the network settings of the machine it runs on (a proxy and its certificates).
# (macOS has bash 3.2, where an empty list under set -u needs ${NET[@]+…}.)
NET=(); for k in HTTPS_PROXY HTTP_PROXY NO_PROXY https_proxy http_proxy no_proxy NODE_EXTRA_CA_CERTS SSL_CERT_FILE npm_config_cafile; do [ -n "${!k:-}" ] && NET+=("$k=${!k}"); done
install_line() { # <PATH> <HOME>
  env -i ${NET[@]+"${NET[@]}"} PATH="$1" HOME="$2" TMPDIR="${TMPDIR:-/tmp}" LANG=en_US.UTF-8 CLI_BATON_REPO="$CLI_BATON_REPO" CLI_BATON_REF="$CLI_BATON_REF" \
    npm_config_prefix="$T/system-npm" CLIBATON_NO_SERVICE_START=1 sh < "$ROOT/scripts/install.sh" 2>&1
}
mkdir -p "$T/system-npm"; chmod 555 "$T/system-npm"   # like /usr/local after nodejs.org's installer

# 1. No Node at all: the line says where to get it, and installs nothing.
h="$T/no-node"; mkdir -p "$h"
out=$(install_line "$(tools none)" "$h"); code=$?
if [ $code -ne 0 ] && printf '%s' "$out" | grep -q "nodejs.org" && [ ! -e "$h/.cli-baton" ]; then ok "without Node, it says where to get Node and changes nothing"; else bad "without Node" "$out"; fi

# 2. No git on PATH.
h="$T/no-git"; mkdir -p "$h"
out=$(install_line "$NODE_DIR:$(tools git)" "$h"); code=$?
if [ $code -ne 0 ] && printf '%s' "$out" | grep -q "xcode-select --install" && [ ! -e "$h/.cli-baton" ]; then ok "without git, it says how to get it and changes nothing"; else bad "without git" "$out"; fi

# 3. Before Apple's command line tools: /usr/bin/git is there but only offers to install them.
h="$T/no-tools"; stub="$T/stub"; mkdir -p "$h" "$stub"
printf '#!/bin/sh\necho "xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools), missing xcrun at: /Library/Developer/CommandLineTools/usr/bin/xcrun" >&2\nexit 1\n' > "$stub/git"; chmod +x "$stub/git"
out=$(install_line "$stub:$NODE_DIR:$(tools git)" "$h"); code=$?
if [ $code -ne 0 ] && printf '%s' "$out" | grep -q "command line developer tools" && [ ! -e "$h/.cli-baton" ]; then ok "before Apple's command line tools, it says to choose Install in the window macOS shows"; else bad "before Apple's command line tools" "$out"; fi

# 4. The real thing, in a home with a space and an accent, without Homebrew.
HOME_="$T/Users/Zoë Ann"; mkdir -p "$HOME_"
P="$NODE_DIR:$(tools none)"
out=$(install_line "$P" "$HOME_"); code=$?
BIN="$HOME_/.cli-baton/bin"; HINT="export PATH=\"$BIN:\$PATH\""
# Run as root (to try this script on Linux), the system folder is writable after all.
if [ -w "$T/system-npm" ]; then BIN="$T/system-npm/bin"; HINT="$BIN"; fi
if [ $code -eq 0 ] && [ -x "$BIN/cli-baton" ] && printf '%s' "$out" | grep -qF "$HINT"; then ok "installs into the home, and says the one line to add to ~/.zshrc"; else bad "the install line" "$out"; echo "Nothing after the install can be tried."; exit 1; fi
# What a person does next: adds that line, opens a new terminal.
run() { env -i ${NET[@]+"${NET[@]}"} PATH="$BIN:$P" HOME="$HOME_" TMPDIR="${TMPDIR:-/tmp}" LANG=en_US.UTF-8 CLIBATON_NO_SERVICE_START=1 "$@" 2>&1; }
out=$(run cli-baton version); [ $? -eq 0 ] && ok "cli-baton version: $out" || bad "cli-baton version" "$out"
out=$(run cli-baton setup); code=$?
if [ $code -eq 0 ] && ! run launchctl print "gui/$(id -u)/com.cli-baton.watch" >/dev/null 2>&1; then ok "setup without a terminal asks nothing and starts nothing at login"; else bad "setup" "$out"; fi
out=$(run node "$ROOT/scripts/first-hand-over.mjs" cli-baton "$T/Users/Zoë Ann/Projects"); code=$?
printf '%s\n' "$out" | grep -E '^(✓|✗)' | sed 's/^/  /'
[ $code -eq 0 ] && ok "a first hand-over, with stand-in agents" || bad "a first hand-over" "$out"
# The same folder written another way in Claude Code's log: accents composed or not, /var or /private/var
# (TMPDIR is under /var, which is a link), and another case (a Mac's disk doesn't tell case apart).
for v in "nfc Café" "nfd Café" "var shop" "case Shop"; do
  how=${v%% *}; name=${v#* }
  [ "$how" = nfd ] && name=$(node -p 'process.argv[1].normalize("NFC")' "$name")   # the folder composed, the log not
  [ "$how" = nfc ] && name=$(node -p 'process.argv[1].normalize("NFD")' "$name")   # the folder decomposed, the log not
  out=$(run node "$ROOT/scripts/first-hand-over.mjs" cli-baton "${TMPDIR:-/tmp}/fho-$how" --name "$name" --log-path "$how"); code=$?
  [ $code -eq 0 ] && ok "a hand-over when Claude Code's log writes the folder's path another way ($how)" || bad "a hand-over when Claude Code's log writes the folder's path another way ($how)" "$out"
done
# GitHub's machine can lose the network for a moment ("Could not resolve host"): then, and only then, once more.
out=$(run cli-baton upgrade); code=$?
if [ $code -ne 0 ] && printf '%s' "$out" | grep -q "Could not resolve host"; then
  echo "cli-baton upgrade: this machine lost the network; trying once more in 20 seconds"; sleep 20
  out=$(run cli-baton upgrade); code=$?
fi
[ $code -eq 0 ] && ok "cli-baton upgrade" || bad "cli-baton upgrade" "$out"
out=$(run cli-baton uninstall --yes); code=$?
sleep 3
if [ $code -eq 0 ] && [ ! -e "$HOME_/.cli-baton/app" ] && [ ! -e "$BIN/cli-baton" ]; then ok "cli-baton uninstall takes the command and the app folder away"; else bad "cli-baton uninstall" "$out$(ls -la "$HOME_/.cli-baton" 2>&1)"; fi
if [ -d "$T/Users/Zoë Ann/Projects/shop/.git" ]; then ok "and leaves the project alone"; else bad "the project is gone after uninstall"; fi

chmod 755 "$T/system-npm"
[ $failed -eq 0 ] && echo "A first-time user on this Mac gets through." || echo "$failed step(s) would stop a first-time user on this Mac."
exit $failed

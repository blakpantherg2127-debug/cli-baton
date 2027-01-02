#!/bin/sh
# Gets cli-baton on macOS and Linux, from one line in a terminal.
#
#   curl -fsSL https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.sh | sh
#
# It clones cli-baton into ~/.cli-baton/app, installs what it needs to run, links the `cli-baton`
# command, and runs `cli-baton setup`. Running it again updates that install. It changes no npm or
# shell settings: if the global npm folder isn't writable, the command goes in ~/.cli-baton/bin and
# the script tells you the line to add to your shell profile.
#
# Settings (environment variables):
#   CLI_BATON_HOME   where the app goes (default ~/.cli-baton/app)
#   CLI_BATON_REPO   the git repository to install from (default: the GitHub repo)
#   CLI_BATON_REF    the branch or tag (default main)
#   CLI_BATON_YES=1  answer yes to setup's question (start the watcher at login)
#   CLI_BATON_NO_SETUP=1  skip `cli-baton setup`
set -eu

REPO="${CLI_BATON_REPO:-https://github.com/blakpantherg2127-debug/cli-baton.git}"
REF="${CLI_BATON_REF:-main}"
APP="${CLI_BATON_HOME:-$HOME/.cli-baton/app}"
MARKER=".cli-baton-install.json"

say() { printf '%s\n' "$*"; }
fail() { printf 'cli-baton install: %s\n' "$*" >&2; exit 1; }

# 1. What it needs: Node 22.13+, npm and git.
command -v node >/dev/null 2>&1 || fail "Node.js is not installed. Install Node 22.13 or newer from https://nodejs.org (or with nvm), then run this again."
command -v npm >/dev/null 2>&1 || fail "npm is not on your PATH. It comes with Node.js: reinstall Node from https://nodejs.org."
command -v git >/dev/null 2>&1 || fail "git is not installed. Install it (macOS: xcode-select --install; Linux: your package manager), then run this again."
# A Mac has a stand-in for git until Apple's command line tools are there: it only opens the window that offers them.
git --version >/dev/null 2>&1 || fail "git is not ready to use yet. On a Mac, a window offers to install the command line developer tools: choose Install, and run this again when it's done. (No window? Run: xcode-select --install)"
NODE_OK=$(node -e 'const [a,b]=process.versions.node.split(".").map(Number);console.log(a>22||(a===22&&b>=13)?1:0)')
[ "$NODE_OK" = 1 ] || fail "cli-baton needs Node 22.13 or newer; this is $(node -v). Update Node from https://nodejs.org, then run this again."

# 2. The app folder: a new clone, or an update of the one this script made before.
if [ -d "$APP" ] && [ -f "$APP/$MARKER" ]; then
  say "Updating cli-baton in $APP"
  # npm marks the command's files executable; without this, git takes that for a change of yours and
  # refuses every update that touches them (D-310). It also heals a folder an older script made.
  git -C "$APP" config core.fileMode false
  git -C "$APP" fetch --quiet origin "$REF"
  git -C "$APP" checkout --quiet "$REF" 2>/dev/null || git -C "$APP" checkout --quiet -b "$REF" "origin/$REF"
  git -C "$APP" merge --ff-only --quiet "origin/$REF" || fail "$APP has changes of its own, so it wasn't updated. Remove the folder and run this again for a fresh install."
elif [ -e "$APP" ] && [ -n "$(ls -A "$APP" 2>/dev/null)" ]; then
  fail "$APP already exists and wasn't made by this installer. Set CLI_BATON_HOME to another folder, or remove it."
else
  say "Installing cli-baton into $APP"
  mkdir -p "$(dirname "$APP")"
  git clone --quiet --branch "$REF" "$REPO" "$APP" || fail "could not clone $REPO ($REF)."
  git -C "$APP" config core.fileMode false
fi

# 3. What it needs to run (no dev tools), then the command.
( cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error ) || fail "npm ci failed in $APP (see above)."
PREFIX=""
if ! ( cd "$APP" && npm install -g ./packages/core --no-audit --no-fund --loglevel=error ) 2>/dev/null; then
  # The global npm folder isn't writable (a system Node): put the command in ~/.cli-baton instead.
  PREFIX="$(dirname "$APP")"
  ( cd "$APP" && npm install -g --prefix "$PREFIX" ./packages/core --no-audit --no-fund --loglevel=error ) || fail "could not link the cli-baton command (see above)."
fi

# 4. Record how it was installed (upgrade and uninstall go by this), then the first-run setup.
BIN="$APP/packages/core/bin/cli-baton.js"
node "$BIN" setup --record-install "$APP" --ref "$REF" --repo "$REPO" ${PREFIX:+--prefix "$PREFIX"} || fail "could not record the install."
say "✓ cli-baton $(node "$BIN" version) installed"

if [ -n "$PREFIX" ]; then
  case ":$PATH:" in
    *":$PREFIX/bin:"*) ;;
    *) say ""; say "The command is in $PREFIX/bin, which isn't on your PATH yet. Add this line to your shell profile (~/.zshrc or ~/.bashrc):"; say "  export PATH=\"$PREFIX/bin:\$PATH\"" ;;
  esac
elif ! command -v cli-baton >/dev/null 2>&1; then
  say ""; say "The command was linked into $(npm prefix -g)/bin, which isn't on your PATH. Add that folder to your PATH."
fi

if [ "${CLI_BATON_NO_SETUP:-}" != 1 ]; then
  say ""
  YES=""; [ "${CLI_BATON_YES:-}" = 1 ] && YES="--yes"
  # Piped from curl, stdin is this script: setup's one question reads the terminal instead.
  if [ -z "$YES" ] && [ -t 1 ] && { : </dev/tty; } 2>/dev/null; then
    CLI_BATON_NO_TIP=1 node "$BIN" setup </dev/tty || true
  else
    CLI_BATON_NO_TIP=1 node "$BIN" setup $YES || true
  fi
fi

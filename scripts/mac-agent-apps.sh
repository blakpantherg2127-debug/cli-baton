#!/bin/bash
# Where the Claude and Codex apps for Mac keep their command-line programs (D-381), for GitHub's Mac
# machines. Each app comes from its maker's own download host, pinned in mac/agent-apps.json to a version
# and a SHA-256, and is unpacked into a temporary home's Applications folder. Nothing in the apps is
# started but `--version`, with an empty home, so nothing can sign in. Then it asks cli-baton's own
# app-copies.js what it would find, and fails where that differs from what is there.
#
#   bash scripts/mac-agent-apps.sh [<folder for the report>]
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:-$(mktemp -d)}; mkdir -p "$OUT"
T=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/agent-apps.XXXX")
HOME_="$T/home"; APPS="$HOME_/Applications"; mkdir -p "$APPS"
ARCH=$(uname -m)
failed=0
pin() { node -e 'const p=require(process.argv[1])[process.argv[2]];process.stdout.write(String(p[process.argv[3]]??""))' "$ROOT/mac/agent-apps.json" "$1" "$2"; }
# No network for what the apps start, no home of anyone's, and a time limit.
quiet() { env -i PATH=/usr/bin:/bin HOME="$T/empty" TMPDIR="$T/tmp" /usr/bin/perl -e 'alarm 20; exec @ARGV' "$@"; }
mkdir -p "$T/empty" "$T/tmp"

for tool in claude codex; do
  app=$(pin "$tool" app); url=$(pin "$tool" url); sum=$(pin "$tool" sha256); ver=$(pin "$tool" version)
  echo "== $app $ver"
  if [ "$(pin "$tool" arm64Only)" = true ] && [ "$ARCH" != arm64 ]; then echo "   made for Apple silicon only; left out on $ARCH"; continue; fi
  zip="$T/$tool.zip"
  # A maker takes old versions down: that is news (a notice in the run's summary, to pin a newer one), not a failure.
  code=$(curl -sSL --retry 3 -o "$zip" -w '%{http_code}' "$url" || echo 000)
  case "$code" in
    200) ;;
    403|404|410) echo "::notice title=$app $ver is gone from its maker::$url answered $code. Pin a newer version in mac/agent-apps.json."; continue ;;
    *) echo "✗ could not download $url (HTTP $code)"; failed=$((failed + 1)); continue ;;
  esac
  got=$(shasum -a 256 "$zip" | cut -d' ' -f1)
  [ "$got" = "$sum" ] || { echo "✗ $app: SHA-256 $got, not the pinned $sum"; failed=$((failed + 1)); continue; }
  ditto -x -k "$zip" "$APPS" || { echo "✗ could not unpack $app"; failed=$((failed + 1)); continue; }
  codesign -dv "$APPS/$app" 2>&1 | grep -E "^(Identifier|TeamIdentifier|Authority)=" | head -3 | sed 's/^/   /'
  # Every program in the app whose name is the tool's, or that says it is its command line.
  echo "   programs named $tool* inside $app:"
  find "$APPS/$app" -type f -perm -u+x \( -name "$tool" -o -name "$tool-*" -o -name "$tool.js" \) 2>/dev/null | while read -r f; do
    rel=${f#"$APPS/"}
    kind=$(file -b "$f" | cut -c1-60)
    # Only a program named exactly claude or codex is asked its version: a helper such as claude-ios-sim
    # takes no --version and would start (found on the first run).
    v=""; case "$(basename "$f")" in "$tool"|"$tool.js") v=$(quiet "$f" --version 2>&1 | head -1 | cut -c1-80) ;; *) v="(not started)" ;; esac
    printf '   - %s\n     %s\n     --version: %s\n' "$rel" "$kind" "${v:-(nothing)}"
    printf '%s\t%s\t%s\n' "$tool" "$rel" "$v" >> "$OUT/found.tsv"
  done
  # Where the app says it keeps a program it downloads later (Claude Code, for Claude's app): the folder names in its
  # own code, read as text, never run.
  asar="$APPS/$app/Contents/Resources/app.asar"
  if [ -f "$asar" ]; then
    echo "   folders its code names for $tool programs (from app.asar, read as text):"
    LC_ALL=C grep -aoE "[A-Za-z .]{0,40}(claude-code|claude_code|ClaudeCode)[A-Za-z0-9_./-]{0,40}" "$asar" | LC_ALL=C grep -E "/|Support|bin" | sort | uniq -c | sort -rn | head -15 | sed 's/^/     /'
  fi
  du -sh "$APPS/$app" | sed 's/^/   size: /'
done

# What cli-baton finds in this home today.
echo "== what cli-baton's app-copies.js finds in a home with these apps in ~/Applications"
HOME="$HOME_" node --input-type=module -e '
  import { appCopy } from "'"$ROOT"'/packages/core/src/app-copies.js";
  for (const t of ["claude", "codex"]) console.log(`${t}\t${appCopy(t, { env: { HOME: process.env.HOME }, platform: "darwin", home: process.env.HOME }) ?? "-"}`);
' | tee "$OUT/cli-baton-finds.tsv" | sed 's/^/   /'

# Each program found must be one cli-baton finds (the newest one, if there are several).
while IFS=$'\t' read -r tool rel v; do
  finds=$(awk -F'\t' -v t="$tool" '$1==t{print $2}' "$OUT/cli-baton-finds.tsv")
  case "$v" in *[0-9].[0-9]*) ;; *) continue ;; esac   # only programs that answer --version with a version
  if [ "$finds" = "-" ]; then echo "✗ $tool: $rel is there and answers --version, but cli-baton doesn't find it"; failed=$((failed + 1))
  else echo "✓ $tool: cli-baton finds ${finds#"$APPS/"}"; fi
done < <(sort -u "$OUT/found.tsv" 2>/dev/null)
echo "(Claude's app may also fetch Claude Code into ~/Library/Application Support/Claude/claude-code when it first runs; that needs the app started and signed in, which this doesn't do.)"
exit $failed

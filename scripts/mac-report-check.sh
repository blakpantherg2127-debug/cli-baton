#!/bin/bash
# Copy a report in the Mac app (D-389), on GitHub's Mac machines: from the same made-up log as the Windows step, with
# this Mac's own user and computer names in it too, the report keeps what happened and no name, folder, project,
# prompt or key. When the engine can't run, the app still says its version, macOS's and why, with no log lines.
#   bash scripts/mac-report-check.sh <cli-baton.app>
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
EXE="$1/Contents/MacOS/cli-baton"
T=$(mktemp -d)
failed=0
ok() { printf '✓ %s\n' "$1"; }
bad() { printf '✗ %s\n' "$1"; [ -n "${2:-}" ] && printf '%s\n' "$2"; failed=$((failed + 1)); }
cp "$ROOT/windows/test/made-up-log.txt" "$T/app.log"
printf '2026-12-29T10:00:11 watch! signed in as %s on %s, home %s\n' "$(id -un)" "$(scutil --get ComputerName 2>/dev/null || hostname)" "$HOME" >> "$T/app.log"
export CLI_BATON_REPORT_TEST_NAMES="MIRA-DESKTOP|Mira Østby|Mira|$(scutil --get ComputerName 2>/dev/null || echo none)"
"$EXE" --report-test "$T/app.log" "$T/report.txt"
cat "$T/report.txt"
leaks=""
for s in Mira stby MIRA-DESKTOP "$(id -un)" "$(scutil --get ComputerName 2>/dev/null || echo zzzzzz)" secret-launch-project Globex acme-web "delivery date" plans.md notes.txt fileserver Zm9vYmFy cbt_EXAMPLE sk-ant-EXAMPLE mira.ostby example.com ghp_EXAMPLE Clients "work here" AppData launch-plan q3-numbers globex-env budget; do
  [ ${#s} -ge 3 ] && grep -qF -- "$s" "$T/report.txt" && leaks="$leaks, $s"
done
[ -z "$leaks" ] && ok "the report keeps no name, folder, project, prompt or key" || bad "the report holds${leaks#,}"
grep -qE "^cli-baton [0-9]+\.[0-9]+\.[0-9]+, the Mac app" "$T/report.txt" && grep -q "^macOS [0-9]" "$T/report.txt" && ok "it says cli-baton's and macOS's versions" || bad "no versions"
grep -q "dashboard started again" "$T/report.txt" && grep -q "hit its limit" "$T/report.txt" && ok "it keeps what happened" || bad "what happened was taken out too"
CLI_BATON_APP_NODE=/nonexistent/node "$EXE" --report-test "$T/app.log" "$T/broken.txt"
cat "$T/broken.txt"
grep -q "couldn't start" "$T/broken.txt" && grep -q "^macOS [0-9]" "$T/broken.txt" && ! grep -q "Globex\|Mira" "$T/broken.txt" && ok "when the engine can't run, it still says the versions and why, with no log lines" || bad "the report without the engine"
# An engine that says nothing: the report gives up after 20 seconds and still says the versions, with no log lines.
printf 'setTimeout(() => {}, 120000);\n' > "$T/silent.mjs"
start=$(date +%s)
CLI_BATON_APP_ENTRY="$T/silent.mjs" "$EXE" --report-test "$T/app.log" "$T/silent.txt"
took=$(( $(date +%s) - start ))
[ $took -le 30 ] && grep -q "^macOS [0-9]" "$T/silent.txt" && ! grep -q "Globex\|Mira" "$T/silent.txt" && ok "an engine that says nothing costs $took seconds, and the report still says the versions" || bad "with a silent engine: $took s" "$(cat "$T/silent.txt")"
pkill -f "$T/silent.mjs" 2>/dev/null && bad "the silent engine was left running" || ok "the silent engine was ended"
exit $failed

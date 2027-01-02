#!/bin/bash
# A picture of the cli-baton window, title bar included, once the app has written its smoke test report
# (which carries the window's number). For CI on GitHub's Mac machines.
#   bash scripts/mac-picture.sh <smoke.json> <out.png>
set -u
for _ in $(seq 1 240); do [ -s "$1" ] && break; sleep 0.5; done
[ -s "$1" ] || { echo "no report, so no picture"; exit 1; }
n=$(node -p 'require(process.argv[1]).windowNumber' "$1")
sleep 0.5
screencapture -x -o -l "$n" "$2" && echo "picture of window $n: $2"

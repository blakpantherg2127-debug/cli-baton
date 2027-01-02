#!/bin/bash
# The two ways to get the Mac app for a release (D-384), each with its SHA-256 beside it:
#   cli-baton-mac-<arch>.zip   what the install line (scripts/install-app.sh) and the app's own update download
#   cli-baton-mac-<arch>.dmg   for a browser: the app and a link to Applications, to drag it onto
#
#   bash mac/package.sh --app <built cli-baton.app> --arch arm64|x64 --out <folder>
set -euo pipefail
APP="" ARCH="" OUT=""
while [ $# -gt 0 ]; do case "$1" in --app) APP=$2; shift 2 ;; --arch) ARCH=$2; shift 2 ;; --out) OUT=$2; shift 2 ;; *) echo "usage: mac/package.sh --app <cli-baton.app> --arch arm64|x64 --out <folder>" >&2; exit 2 ;; esac; done
[ -d "$APP" ] && [ -n "$ARCH" ] && [ -n "$OUT" ] || { echo "usage: mac/package.sh --app <cli-baton.app> --arch arm64|x64 --out <folder>" >&2; exit 2; }
mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
zip="$OUT/cli-baton-mac-$ARCH.zip" dmg="$OUT/cli-baton-mac-$ARCH.dmg"
rm -f "$zip" "$dmg"
ditto -c -k --keepParent "$APP" "$zip"
stage=$(mktemp -d)
ditto "$APP" "$stage/cli-baton.app"
ln -s /Applications "$stage/Applications"
# hdiutil can answer "Resource busy" while macOS still holds the folder it just copied: then, and only then, again.
for try in 1 2 3; do
  if said=$(hdiutil create -volname "cli-baton" -srcfolder "$stage" -fs HFS+ -format UDZO -ov "$dmg" 2>&1); then break; fi
  echo "hdiutil: $said" >&2
  case "$said" in *"Resource busy"*) [ "$try" -lt 3 ] && { sleep 10; continue; } ;; esac
  exit 1
done
rm -rf "$stage"
for f in "$zip" "$dmg"; do (cd "$OUT" && shasum -a 256 "$(basename "$f")" > "$(basename "$f").sha256"); cat "$f.sha256"; done

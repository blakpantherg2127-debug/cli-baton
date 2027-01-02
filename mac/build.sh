#!/bin/bash
# Builds cli-baton.app for one kind of Mac (D-383). Needs only macOS with Apple's command line tools (for swiftc,
# iconutil and codesign), Node and npm (for the engine's own pinned packages). The one download, Node, is
# checked against mac/pins.json. The app is signed ad hoc: there is no Apple Developer ID yet (see
# docs/RELEASING.md for what changes with one).
#
#   bash mac/build.sh --out dist/mac [--arch arm64|x64]
#
# What it makes, in <out>/cli-baton.app/Contents:
#   MacOS/cli-baton                      the window and the menu bar icon (mac/app/main.swift)
#   Resources/node/bin/node (+ LICENSE)  the app's own Node, for this kind of Mac
#   Resources/engine/packages/core, Resources/engine/node_modules   cli-baton itself, from this checkout
#   Resources/AppIcon.icns, Info.plist
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT="" ARCH=""
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT=$2; shift 2 ;;
    --arch) ARCH=$2; shift 2 ;;
    *) echo "usage: mac/build.sh --out <folder> [--arch arm64|x64]" >&2; exit 2 ;;
  esac
done
[ -n "$OUT" ] || { echo "usage: mac/build.sh --out <folder> [--arch arm64|x64]" >&2; exit 2; }
[ -n "$ARCH" ] || { [ "$(uname -m)" = arm64 ] && ARCH=arm64 || ARCH=x64; }
case "$ARCH" in arm64) TARGET=arm64-apple-macos13.0 ;; x64) TARGET=x86_64-apple-macos13.0 ;; *) echo "--arch is arm64 or x64" >&2; exit 2 ;; esac
CACHE=${CLI_BATON_BUILD_CACHE:-${TMPDIR:-/tmp}/cli-baton-build-cache}
mkdir -p "$OUT" "$CACHE"
OUT=$(cd "$OUT" && pwd)
APP="$OUT/cli-baton.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/node/bin" "$APP/Contents/Resources/licenses"
pin() { node -e 'const p=require(process.argv[1])[process.argv[2]];process.stdout.write(String(p[process.argv[3]]))' "$ROOT/mac/pins.json" "$1" "$2"; }

# 1. Node, pinned.
url=$(pin "node-$ARCH" url); sum=$(pin "node-$ARCH" sha256); ver=$(pin "node-$ARCH" version)
tgz="$CACHE/$(basename "$url")"
if [ ! -f "$tgz" ] || [ "$(shasum -a 256 "$tgz" | cut -d' ' -f1)" != "$sum" ]; then echo "download $url"; curl -fsSL --retry 3 -o "$tgz" "$url"; fi
got=$(shasum -a 256 "$tgz" | cut -d' ' -f1)
[ "$got" = "$sum" ] || { rm -f "$tgz"; echo "checksum of $(basename "$tgz") is $got, pinned $sum: refused" >&2; exit 1; }
echo "ok $(basename "$tgz") ($got)"
dir="node-v$ver-darwin-$ARCH"
tar -xzf "$tgz" -C "$APP/Contents/Resources/node/bin" --strip-components 2 "$dir/bin/node"
tar -xzf "$tgz" -C "$APP/Contents/Resources/node" --strip-components 1 "$dir/LICENSE"

# 2. The window, with the Swift compiler of Apple's command line tools.
swiftc -O -target "$TARGET" -o "$APP/Contents/MacOS/cli-baton" "$ROOT/mac/app/main.swift" -framework Cocoa -framework WebKit -framework UserNotifications

# 3. The icon: the Windows icon's own drawing, with a Mac's margin.
icons=$(mktemp -d)/AppIcon.iconset
node "$ROOT/windows/make-icon.mjs" --iconset "$icons"
iconutil -c icns -o "$APP/Contents/Resources/AppIcon.icns" "$icons"

# 4. The engine: cli-baton from this checkout, with only its own packages, as the lock file pins them.
stage=$(mktemp -d)
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$stage/"
for w in core jobs learn; do mkdir -p "$stage/packages/$w"; cp "$ROOT/packages/$w/package.json" "$stage/packages/$w/"; done
( cd "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error --workspace cli-baton --include-workspace-root=false )
engine="$APP/Contents/Resources/engine"
mkdir -p "$engine/packages/core"
for d in bin src app spec; do cp -R "$ROOT/packages/core/$d" "$engine/packages/core/$d"; done
for f in package.json LICENSE README.md; do cp "$ROOT/packages/core/$f" "$engine/packages/core/"; done
cp -R "$stage/node_modules" "$engine/node_modules"
# Workspace links npm made for the other packages are not part of cli-baton.
rm -rf "$engine/node_modules/cli-baton" "$engine/node_modules/cli-baton-jobs" "$engine/node_modules/cli-baton-learn" "$stage"
# Tells cli-baton it is the app's copy (D-332): `upgrade` and `uninstall` leave the folder to the app.
version=$(node -p 'require(process.argv[1]).version' "$ROOT/packages/core/package.json")
printf '{"app":"mac","version":"%s"}\n' "$version" > "$engine/.cli-baton-app.json"
cp "$ROOT/LICENSE" "$APP/Contents/Resources/licenses/cli-baton-LICENSE.txt"
# What cli-baton's own messages look like, read from its source, for Copy a report (D-347, D-389). The list needs the
# TypeScript parser, pinned in the lock file with the repository's other tools.
[ -d "$ROOT/node_modules/typescript" ] || ( cd "$ROOT" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error )
node "$ROOT/windows/report-lines.mjs" "$APP/Contents/Resources/report-lines.txt"
# The install line's script, which the app runs to update and to uninstall itself (D-384).
cp "$ROOT/scripts/install-app.sh" "$APP/Contents/Resources/install-app.sh"

# 5. Info.plist, then an ad hoc signature over the whole app. Node keeps the signature it came with.
sed "s/@VERSION@/$version/g" "$ROOT/mac/app/Info.plist" > "$APP/Contents/Info.plist"
codesign --force --sign - --timestamp=none "$APP"
codesign --verify --strict "$APP"
echo "built $APP ($ARCH, $(du -sh "$APP" | cut -f1))"

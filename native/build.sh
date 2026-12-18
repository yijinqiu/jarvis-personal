#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
. native/release-dir.sh
BASE=$(release_dir)
APP="$BASE/JarvisHost.app"
[ ! -L "$APP" ] && [ ! -L "$BASE/JarvisHost-test" ] || exit 1
SWIFT_CACHE="${TMPDIR:-/private/tmp}/jarvis-swift-cache"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$SWIFT_CACHE"
xcrun swiftc -swift-version 5 -parse-as-library -O -target arm64-apple-macos14.0 \
  -module-cache-path "$SWIFT_CACHE" \
  -framework AppKit -framework ApplicationServices -framework ScreenCaptureKit \
  -framework VideoToolbox -framework CoreMedia -framework CoreVideo \
  native/JarvisHost.swift -o "$APP/Contents/MacOS/JarvisHost"
cp native/Info.plist "$APP/Contents/Info.plist"
xcrun swiftc -swift-version 5 -O -module-cache-path "$SWIFT_CACHE" -framework CoreGraphics native/DisplayState.swift -o "${JARVIS_BUILD_DIR:-$PWD/build}/DisplayState"
codesign --force --sign "${JARVIS_SIGN_IDENTITY:--}" --identifier com.jarvis.localhost "$APP"
# AppKit and VideoToolbox can register the enclosing app with Launch Services
# when a test runs. Exercise the same signed executable outside the bundle.
cp "$APP/Contents/MacOS/JarvisHost" "$BASE/JarvisHost-test"
printf '%s\n' "$APP"

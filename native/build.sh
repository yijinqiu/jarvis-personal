#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
APP="${JARVIS_BUILD_DIR:-$(pwd)/build}/JarvisHost.app"
SWIFT_CACHE="${TMPDIR:-/private/tmp}/jarvis-swift-cache"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$SWIFT_CACHE"
xcrun swiftc -swift-version 5 -parse-as-library -O -target arm64-apple-macos14.0 \
  -module-cache-path "$SWIFT_CACHE" \
  -framework AppKit -framework ApplicationServices -framework ScreenCaptureKit \
  -framework VideoToolbox -framework CoreMedia -framework CoreVideo \
  native/JarvisHost.swift -o "$APP/Contents/MacOS/JarvisHost"
cp native/Info.plist "$APP/Contents/Info.plist"
codesign --force --sign "${JARVIS_SIGN_IDENTITY:--}" --identifier com.jarvis.localhost "$APP"
printf '%s\n' "$APP"

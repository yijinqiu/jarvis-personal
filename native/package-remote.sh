#!/bin/sh
# The installed app is never a build target. Build once for a fresh install.
set -eu
cd "$(dirname "$0")/.."
. native/release-dir.sh
BASE=$(release_dir mac)
mkdir -p build/swift-cache
CORE="$BASE/贾维斯远控.app"
if [ -e "$CORE" ] || [ -L "$CORE" ]; then
  echo "已有远控构建包，保留原件。如需开发新版核心，请改用全新构建目录。" >&2
  exit 1
fi
mkdir -p "$CORE/Contents/MacOS" "$CORE/Contents/Resources"
xcrun swiftc -swift-version 5 -parse-as-library -O -target arm64-apple-macos14.0 \
  -module-cache-path build/swift-cache -D JARVIS_REMOTE -framework AppKit -framework Security \
  -framework ApplicationServices -framework ScreenCaptureKit -framework VideoToolbox \
  -framework CoreMedia -framework CoreVideo native/JarvisHost.swift native/RemoteLink.swift native/RemoteApp.swift \
  -o "$CORE/Contents/MacOS/JarvisRemote"
cp native/RemoteInfo.plist "$CORE/Contents/Info.plist"
cp "$BASE/贾维斯.app/Contents/Resources/Jarvis.icns" "$CORE/Contents/Resources/Jarvis.icns"
codesign --force --options runtime --sign "${JARVIS_SIGN_IDENTITY:--}" "$CORE"
codesign --verify --strict --deep "$CORE"

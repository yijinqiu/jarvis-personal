#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
. native/release-dir.sh
BASE=$(release_dir mac)
APP="$BASE/贾维斯.app"
[ ! -L "$APP" ] || exit 1
SVC="$APP/Contents/Resources/service"
mkdir -p "$SVC/node_modules" "$SVC/build" "$APP/Contents/MacOS" build/swift-cache build/Jarvis.iconset
xcrun swiftc -swift-version 5 -O -parse-as-library -module-cache-path build/swift-cache -framework AppKit -framework WebKit -framework Security native/MacWindow.swift native/RemoteLink.swift native/RemoteBridge.swift -o "$APP/Contents/MacOS/Jarvis"
mkdir -p "$APP/Contents/Helpers"
xcrun swiftc -swift-version 5 -O -module-cache-path build/swift-cache -framework ImageIO -framework CoreGraphics native/AndroidFrame.swift -o "$APP/Contents/Helpers/AndroidFrame"
codesign --force --options runtime --sign "${JARVIS_SIGN_IDENTITY:--}" "$APP/Contents/Helpers/AndroidFrame"
xcrun swiftc -swift-version 5 -O -module-cache-path build/swift-cache -framework ImageIO -framework CoreGraphics native/ThreadPreview.swift -o "$APP/Contents/Helpers/ThreadPreview"
codesign --force --options runtime --sign "${JARVIS_SIGN_IDENTITY:--}" "$APP/Contents/Helpers/ThreadPreview"
xcrun swiftc -swift-version 5 -O -module-cache-path build/swift-cache -framework CoreGraphics native/DisplayState.swift -o "$APP/Contents/Helpers/DisplayState"
codesign --force --options runtime --sign "${JARVIS_SIGN_IDENTITY:--}" "$APP/Contents/Helpers/DisplayState"
cp LICENSE THIRD_PARTY_NOTICES.md "$APP/Contents/Resources/"
cp native/MacInfo.plist "$APP/Contents/Info.plist"
for n in 16 32 128 256 512
do
  sips -z "$n" "$n" public/icon-512.png --out "build/Jarvis.iconset/icon_${n}x${n}.png" >/dev/null
  double=$((n * 2))
  sips -z "$double" "$double" public/icon-512.png --out "build/Jarvis.iconset/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns build/Jarvis.iconset -o "$APP/Contents/Resources/Jarvis.icns"
cp -R node_modules/ws node_modules/qrcode-terminal "$SVC/node_modules/"
cp -R public server package.json "$SVC/"
mkdir -p "$SVC/relay" "$SVC/android"
cp android/phone.sh "$SVC/android/"
cp relay/ssh-client.conf "$SVC/relay/"
# Keep the existing public entry points during an upgrade. The running server
# can serve the new layout even before its next restart.
node_modules/.bin/esbuild public/app.js --bundle --format=esm --target=safari16,chrome112 --outfile="$SVC/public/app.js"
cat public/app.css public/voice.css public/console.css public/agent.css public/agent-feed.css public/agent-chat.css public/agent-tour.css public/android.css >"$SVC/public/app.css"
sed -e '/href=".\/android.css"/d' -e '/href=".\/voice.css"/d' -e '/href=".\/console.css"/d' -e '/href=".\/agent[-a-z]*.css"/d' public/index.html >"$SVC/public/index.html"

codesign --force --options runtime --sign "${JARVIS_SIGN_IDENTITY:--}" "$APP"
codesign --verify --strict --deep "$APP"
printf '已打包 %s\n' "$APP"

# Upgrades only require the main app. The initial installer also needs a
# separate core. Never rebuild or sign an installed core on an app update.
if [ "${JARVIS_FIRST_INSTALL:-0}" = 1 ]; then
  JARVIS_BUILD_DIR="$BASE" sh native/package-remote.sh
fi

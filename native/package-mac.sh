#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
BASE="${JARVIS_BUILD_DIR:-$(pwd)/build}"
APP="$BASE/贾维斯.app"
SVC="$APP/Contents/Resources/service"
mkdir -p "$SVC/node_modules" "$SVC/build" "$APP/Contents/MacOS" build/swift-cache build/Jarvis.iconset
xcrun swiftc -swift-version 5 -O -parse-as-library -module-cache-path build/swift-cache -framework AppKit -framework WebKit -D JARVIS_MAC -framework ScreenCaptureKit -framework VideoToolbox -framework ApplicationServices native/MacWindow.swift native/JarvisHost.swift -o "$APP/Contents/MacOS/Jarvis"
cp native/MacInfo.plist "$APP/Contents/Info.plist"
cp LICENSE THIRD_PARTY_NOTICES.md "$APP/Contents/Resources/"
for n in 16 32 128 256 512
do
  sips -z "$n" "$n" public/icon-512.png --out "build/Jarvis.iconset/icon_${n}x${n}.png" >/dev/null
  double=$((n * 2))
  sips -z "$double" "$double" public/icon-512.png --out "build/Jarvis.iconset/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns build/Jarvis.iconset -o "$APP/Contents/Resources/Jarvis.icns"
cp -R node_modules/ws node_modules/qrcode-terminal "$SVC/node_modules/"
cp -R public server package.json "$SVC/"
mkdir -p "$SVC/relay"
cp relay/ssh-client.conf "$SVC/relay/"
# Keep the existing public entry points during an upgrade. The running server
# can serve the new layout even before its next restart.
node_modules/.bin/esbuild public/app.js --bundle --format=esm --target=safari16,chrome112 --outfile="$SVC/public/app.js"
cat public/app.css public/voice.css public/console.css >"$SVC/public/app.css"
sed -e '/href=".\/voice.css"/d' -e '/href=".\/console.css"/d' public/index.html >"$SVC/public/index.html"

codesign --force --sign "${JARVIS_SIGN_IDENTITY:--}" "$APP"
codesign --verify --strict --deep "$APP"

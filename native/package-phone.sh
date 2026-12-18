#!/bin/sh
# Independent local app. Do not replace an existing signed installation.
set -eu
cd "$(dirname "$0")/.."
. native/release-dir.sh
BASE=$(release_dir)
mkdir -p build/swift-cache
app="$BASE/贾维斯安卓.app"
icons="$BASE/JarvisPhone.iconset"
if [ -e "$app" ] || [ -L "$app" ] || [ -L "$icons" ]; then
  echo '请在新的构建目录打包贾维斯安卓。' >&2; exit 1
fi
mkdir -p "$icons"
xcrun swiftc -swift-version 5 -module-cache-path build/swift-cache -framework AppKit \
  native/PhoneIcon.swift -o "$BASE/MakePhoneIcon"
"$BASE/MakePhoneIcon" "$BASE/PhoneIcon.png"
for n in 16 32 128 256 512
do
  sips -z "$n" "$n" "$BASE/PhoneIcon.png" --out "$icons/icon_${n}x${n}.png" >/dev/null
  double=$((n * 2))
  sips -z "$double" "$double" "$BASE/PhoneIcon.png" --out "$icons/icon_${n}x${n}@2x.png" >/dev/null
done
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
iconutil -c icns "$icons" -o "$app/Contents/Resources/JarvisPhone.icns"
xcrun swiftc -swift-version 5 -parse-as-library -O -target arm64-apple-macos14.0 \
  -module-cache-path build/swift-cache -framework AppKit native/PhoneApp.swift \
  -o "$app/Contents/MacOS/JarvisPhone"
cp native/PhoneInfo.plist "$app/Contents/Info.plist"
cp android/phone.sh "$app/Contents/Resources/"
cp native/PhoneAgent.plist "$app/Contents/Resources/"
codesign --force --options runtime --sign "${JARVIS_SIGN_IDENTITY:--}" "$app"
codesign --verify --strict --deep "$app"
printf '已打包 %s\n' "$app"

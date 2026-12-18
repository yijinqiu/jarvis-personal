#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
base="$PWD/build/android-install"
export JAVA_HOME="${JAVA_HOME:-$base/jdk/Contents/Home}"
export PATH="$JAVA_HOME/bin:/usr/bin:/bin:/usr/sbin:/sbin"
bt="${BUILD_TOOLS:-$base/tools}"
jar="${ANDROID_JAR:-$base/platform/android.jar}"
out="$base/input"
mkdir -p "$out"
classes="$(mktemp -d "$out/java.XXXXXX")"
trap 'rm -rf -- "$classes"' EXIT
javac -encoding UTF-8 --release 8 -cp "$jar" -d "$classes" android/{Type,Home,UnitDoor,DoorPattern,MoonLights}.java
"$bt/d8" --min-api 28 --lib "$jar" --output "$out" "$classes"/local/jarvis/phone/*.class
"$bt/aapt2" link -I "$jar" --manifest android/AndroidManifest.xml -o "$out/helper.apk"
(cd "$out" && zip -q -j helper.apk classes.dex)
"$bt/zipalign" -f 4 "$out/helper.apk" "$out/aligned.apk"
# Test-only, private to this AVD. Retain the local signer for future updates.
if [[ ! -s "$base/test.p12" ]]; then
  keytool -genkeypair -alias jarvis -keyalg RSA -keysize 2048 -keystore "$base/test.p12" -storepass android -validity 3650 -dname CN=JarvisPhone
fi
"$bt/apksigner" sign --ks "$base/test.p12" --ks-pass pass:android --out "$base/input.apk" "$out/aligned.apk"
"$bt/apksigner" verify "$base/input.apk"

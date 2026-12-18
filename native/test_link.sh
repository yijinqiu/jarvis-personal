#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build/swift-cache
work=$(mktemp -d /tmp/jarvis-link.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
probe="$work/fixtures.noindex"
mkdir -m 700 "$probe"
xcrun swiftc -swift-version 5 -parse-as-library -module-cache-path build/swift-cache -D LINK_TEST native/RemoteLink.swift native/test_link.swift -o "$probe/probe"
for name in 贾维斯 贾维斯远控; do
  case "$name" in
    贾维斯) exe=Jarvis; info=MacInfo;;
    贾维斯远控) exe=JarvisRemote; info=RemoteInfo;;
  esac
  app="$probe/$name.app"
  mkdir -p "$app/Contents/MacOS"
  cp "$probe/probe" "$app/Contents/MacOS/$exe"
  cp "native/$info.plist" "$app/Contents/Info.plist"
  codesign --force --sign - "$app"
done
"$probe/贾维斯.app/Contents/MacOS/Jarvis" "$probe"

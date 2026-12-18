#!/bin/sh
# Offline rehearsal. All bundles, destinations and state live below build/.
set -eu
umask 077
cd "$(dirname "$0")/.."
mkdir -p build/archive-tests.noindex
work=$(mktemp -d "$PWD/build/archive-tests.noindex/installer-test.XXXXXX")
# The fixture contains executable lookalikes. Do not leave them discoverable.
trap 'rm -rf -- "$work"' EXIT
export HOME="$work/Mock home"
mkdir "$HOME"
apps="$HOME/Applications"
versions="$HOME/Library/Application Support/JarvisVersions.noindex"
main="$apps/贾维斯.app"
remote="$apps/贾维斯远控.app"
core="$remote/Contents/MacOS/JarvisRemote"
installer="$PWD/native/install-mac.sh"
echo "演练目录 $work"

# Build a harmless executable. It has no permissions, service, UI or network.
cc -x c - -o "$work/fixture" <<'C'
#include <unistd.h>
int main(void) { sleep(2); return 0; }
C
bundle() {
  local base="$1" id="com.jarvis.personal.$2" version="$3" proto="$4" path bin
  if [ "$2" = mac ]; then path="$base/贾维斯.app"; bin=Jarvis
  else path="$base/贾维斯远控.app"; bin=JarvisRemote; fi
  mkdir -p "$path/Contents/MacOS" "$path/Contents/Resources"
  cp "$work/fixture" "$path/Contents/MacOS/$bin"
  cat >"$path/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleExecutable</key><string>$bin</string>
<key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>1</string>
$proto
</dict></plist>
PLIST
  echo "$version" >"$path/Contents/Resources/revision"
  codesign --force --sign - "$path"
}
reject() {
  if sh "$installer" "$@" >"$work/last.log" 2>&1; then
    echo "拒绝测试失败 $*"; exit 1
  fi
}
core_snapshot() {
  stat -f '%i %m' "$remote" "$core"
  shasum -a 256 "$core"
}
unchanged() {
  [ "$(core_snapshot)" = "$expected" ]
  diff -qr "$remote" "$packed/贾维斯远控.app"
  cmp "$state/devices.json" "$work/devices-before"
}

v1='<key>JarvisRemoteProtocol</key><integer>1</integer>'
. native/release-dir.sh
packed=$(JARVIS_BUILD_DIR="$work/one" release_dir)
[ "$packed" = "$work/one/Jarvis.noindex" ]
[ "$(JARVIS_BUILD_DIR="$packed" release_dir)" = "$packed" ]
bundle "$apps" mac 0.7.1 ''
bundle "$packed" mac 0.8.0 "$v1"
bundle "$packed" remote 1.0.0 "$v1"
bundle "$work/two" mac 0.8.1 "$v1"
bundle "$work/two" remote 1.0.1 "$v1"
bundle "$work/ui-only" mac 0.8.2 "$v1"
mkdir "$work/fresh user"
HOME="$work/fresh user" sh "$installer" "$packed"
diff -qr "$work/fresh user/Applications/贾维斯.app" "$packed/贾维斯.app"
[ -z "$(ls -A "$work/fresh user/Library/Application Support/JarvisVersions.noindex")" ]
state="$HOME/Library/Application Support/JarvisControl"
mkdir -p "$state"
echo '{"devices":[{"id":"test-only"}]}' >"$state/devices.json"
cp "$state/devices.json" "$work/devices-before"
reject "$work/ui-only"
[ ! -e "$remote" ]
old="$apps/.jarvis-update.MIGR01"
ditto "$main" "$old/贾维斯.app.backup"
ditto "$main" "$apps/.jarvis-upgrade.MIGR02/贾维斯-0.7.1.app.backup"
ln -s "$old" "$apps/.jarvis-update.ALIASX"
mkdir "$apps/.jarvis-update.EXTRA1"
touch "$apps/.jarvis-update.EXTRA1/unrelated"
ditto "$main" "$apps/.jarvis-update.EXTRA1/贾维斯.app.backup"
legacy=$(stat -f %i "$main")
output=$(sh "$installer" "$work/one")
backup=$(printf '%s\n' "$output" | sed -n 's/^backup=//p')
[ "$(dirname "$backup")" = "$versions" ]
[ "$(stat -f %Lp "$versions")" = 700 ]
[ "$(printf '%s\n' "$output" | grep -c '^migrated=')" = 2 ]
[ ! -e "$old" ]
[ ! -e "$apps/.jarvis-upgrade.MIGR02" ]
[ -L "$apps/.jarvis-update.ALIASX" ]
[ -d "$apps/.jarvis-update.EXTRA1/贾维斯.app.backup" ]
[ "$(stat -f %i "$backup/贾维斯.app.backup")" = "$legacy" ]
expected=$(core_snapshot)
for release in two ui-only; do
  sh "$installer" "$work/$release" "$apps"
  diff -qr "$main" "$work/$release/贾维斯.app"
  unchanged
done
inode=$(stat -f %i "$main")
before=$(ls -1 "$versions")
sh "$installer" "$work/ui-only"
[ "$(stat -f %i "$main")" = "$inode" ]
[ "$before" = "$(ls -1 "$versions")" ]
# Simulate an error just after the new main app reaches its final location.
awk '{ print } /^mv .*main[.]pending.*[$]app/ { print "exit 88" }' "$installer" >"$work/fault.sh"
if sh "$work/fault.sh" "$work/one"; then exit 1; else [ "$?" = 88 ]; fi
[ "$(stat -f %i "$main")" = "$inode" ]
unchanged
sh "$installer" --rollback "$backup"
grep -qx '0.7.1' "$main/Contents/Resources/revision"
[ -z "$(find "$versions" -name '*.app' -print)" ]
[ "$(find "$apps" -name '*.app' -print | wc -l | tr -d ' ')" = 2 ]
unchanged
echo "旧备份迁移、两次更新、重复安装、失败恢复及回退通过。"

bundle "$work/v2" mac 0.9.1 '<key>JarvisRemoteProtocol</key><integer>2</integer>'
bundle "$work/string" mac 0.9.2 '<key>JarvisRemoteProtocol</key><string>1</string>'
reject "$work/v2"
reject "$work/string"
reject "$work/ui-only" "$work/no-core"
mkdir "$work/redirected"
ln -s "$versions" "$work/.redirected-JarvisVersions.noindex"
reject "$work/one" "$work/redirected"
[ ! -e "$work/redirected/贾维斯.app" ]
ln -s "$apps" "$work/alias"
reject "$work/one" "$work/alias"
ln -s "$work/one" "$work/build-link"
reject "$work/build-link"
mkdir "$work/unsafe"
ln -s "$remote" "$work/unsafe/贾维斯远控.app"
reject "$work/two" "$work/unsafe"
ln -s "$core" "$work/ui-only/贾维斯.app/Contents/Resources/link"
reject "$work/ui-only"
echo tampered >>"$work/two/贾维斯.app/Contents/Resources/revision"
reject "$work/two"
bundle "$work/mismatch" remote 1.1.0 '<key>JarvisRemoteProtocol</key><integer>2</integer>'
reject "$work/one" "$work/mismatch"
ditto "$remote" "$work/corrupt/贾维斯远控.app"
echo tampered >>"$work/corrupt/贾维斯远控.app/Contents/Resources/revision"
reject "$work/one" "$work/corrupt"
for bin in "$main/Contents/MacOS/Jarvis" "$core"; do
  "$bin" &
  pid=$!
  reject "$work/one"
  grep -q '正在运行' "$work/last.log"
  wait "$pid"
done
(
  exec 8<"$apps"
  lockf -s -t 0 8
  reject "$work/one"
  grep -q '无法锁定' "$work/last.log"
)
grep -qx '0.7.1' "$main/Contents/Resources/revision"
unchanged
echo "协议、链接、签名、运行状态和模拟配对记录检查通过。"

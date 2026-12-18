#!/bin/bash
# Exercise the lifecycle in an isolated fake home. No SDK or device is used.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/jarvis-phone-test.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export HOME="$work/fake user"
sdk="$HOME/Library/Android/sdk"
root="$work/测试项目"
tools="$root/build/android-install"
mkdir -p "$root/android" "$tools/apps" "$tools/jdk/Contents/Home/bin" "$tools/tools" "$tools/platform"
image="$sdk/system-images/android-36/default/arm64-v8a"
mkdir -p "$sdk/emulator" "$sdk/platform-tools" "$image" "$sdk/system-images/android-34/default/arm64-v8a"
cp android/{setup.sh,phone.sh,config.ini} "$root/android/"
cp '安装安卓手机.command' "$root/"
cd "$root"
# All commands target the fixture. Never contact a real ADB server or download files.
sed -i '' '/^set -euo pipefail/a\
lsof(){ if [[ -e "$HOME/pid" ]]; then cat "$HOME/pid"; else [[ -e "$HOME/occupied" ]]; fi; }\
launchctl(){ echo "$*" >> "$HOME/jobs"; }\
test_open(){ echo "$*" >> "$HOME/windows"; }\
curl(){ touch "$HOME/download-attempt"; return 1; }
' android/phone.sh android/setup.sh
sed -i '' 's|/usr/bin/open |test_open |g' android/phone.sh
reject(){
  if "$@" >/dev/null 2>&1; then echo "意外通过 $*" >&2; exit 1; fi
}
# Declining terms must not create any AVD or download files.
printf 'NO\n' | bash '安装安卓手机.command' >/dev/null
[[ ! -e "$HOME/.android" ]]
if bash android/setup.sh >/dev/null 2>&1; then exit 1; fi
touch "$image/system.img" "$sdk/system-images/android-34/default/arm64-v8a/system.img" "$tools/platform/android.jar"
printf '#!/bin/bash\nexit 0\n' >"$tools/jdk/Contents/Home/bin/javac"
cp "$tools/jdk/Contents/Home/bin/javac" "$tools/tools/apksigner"
cp "$tools/jdk/Contents/Home/bin/javac" android/build-input.sh
chmod +x "$tools/jdk/Contents/Home/bin/javac" "$tools/tools/apksigner"
cat >"$sdk/emulator/emulator" <<'EMU'
#!/bin/bash
echo "$*" > "$HOME/flags"
echo "$2" > "$HOME/online"
for i in {1..150}; do [[ -f "$HOME/online" ]] || exit 0; sleep 0.1; done
EMU
cat >"$sdk/platform-tools/adb" <<'ADB'
#!/bin/bash
set -eu
if [[ "$*" == start-server ]]; then exit 0; fi
[[ "$1 $2" == '-s emulator-5580' ]] || exit 50
shift 2
echo "$*" >> "$HOME/calls"
case "$*" in
  'emu avd name') [[ -f "$HOME/online" ]] || exit 1; printf '%s\r\nOK\r\n' "$(cat "$HOME/online")";;
  'shell getprop ro.build.version.sdk')
    if [[ -f "$HOME/wrong-api" || "$(cat "$HOME/online")" == JarvisPhone ]]; then echo 34; else echo 36; fi;;
  'shell getprop sys.boot_completed') [[ -f "$HOME/online" ]] && echo 1;;
  'shell settings put '*|'install --no-incremental -r -t '*|'shell sync') :;;
  'shell pm path '*) echo 'package:fixture.apk';;
  'shell cmd package set-home-activity --user 0 local.jarvis.phone/.Home'|'shell input keyevent HOME') :;;
  'emu kill') unlink "$HOME/online";;
  *) exit 51;;
esac
ADB
chmod +x "$sdk/emulator/emulator" "$sdk/platform-tools/adb"
avds="$HOME/.android/avd"
new="$avds/JarvisPhone16.avd"
ini="$avds/JarvisPhone16.ini"
old="$avds/JarvisPhone.avd"
mkdir -p "$old"
sed 's/JarvisPhone16/JarvisPhone/g;s/android-36/android-34/g' android/config.ini > "$old/config.ini"
printf 'path=%s\npath.rel=avd/JarvisPhone.avd\ntarget=android-34\n' "$old" > "$avds/JarvisPhone.ini"
touch "$old/.jarvis-created"
echo 'preserve user data' > "$old/userdata.img"

# Existing installations can still launch 14 until 16 is explicitly provisioned.
bash android/phone.sh start
grep -q '^-avd JarvisPhone -port 5580 -cores 2 -memory 2560 .* -no-window$' "$HOME/flags"
touch "$HOME/occupied"
reject bash android/setup.sh --accepted
[[ ! -e "$new" && ! -e "$ini" && "$(cat "$HOME/online")" == JarvisPhone ]]
unlink "$HOME/occupied"
bash android/phone.sh stop
cp -R "$old" "$work/legacy"
cp "$avds/JarvisPhone.ini" "$work/legacy.ini"

# An unrelated namesake must not be adopted or overwritten.
mkdir "$new"
echo untouched > "$new/config.ini"
reject bash android/setup.sh --accepted
[[ "$(cat "$new/config.ini")" == untouched && ! -e "$ini" ]]
mv "$new" "$work/unmanaged"
bash android/setup.sh --accepted --runtime-only
[[ ! -f "$HOME/online" && -f "$new/.jarvis-created" ]]
grep -Fxq "path=$new" "$ini"
grep -Fxq 'target=android-36' "$ini"
cp "$ini" "$work/good.ini"
printf 'path=%s\n' "$old" >> "$ini"
reject bash android/phone.sh start
reject bash android/setup.sh --accepted --runtime-only
cp "$work/good.ini" "$ini"
sed 's/android-36/android-34/g' android/config.ini > "$new/config.ini"
reject bash android/phone.sh start
cp android/config.ini "$new/config.ini"
mv "$image/system.img" "$work/missing.img"
reject bash android/phone.sh start
mv "$work/missing.img" "$image/system.img"

# Never install, configure or stop a different AVD on the same serial.
echo JarvisPhone > "$HOME/online"
: > "$HOME/calls"
reject bash android/phone.sh stop
reject bash android/phone.sh status
reject bash android/setup.sh --accepted
[[ "$(cat "$HOME/online")" == JarvisPhone ]]
echo JarvisPhone16 > "$HOME/online"
touch "$HOME/wrong-api"
reject bash android/phone.sh stop
reject bash android/phone.sh status
reject bash android/setup.sh --accepted
if grep -Eq '^(shell settings|install|shell sync|emu kill)' "$HOME/calls"; then exit 1; fi
unlink "$HOME/wrong-api"
unlink "$HOME/online"

bash android/setup.sh --accepted
grep -q '^-avd JarvisPhone16 -port 5580 -cores 2 -memory 2560 .* -no-window$' "$HOME/flags"
grep -Fxq 'shell pm path com.xiaomi.smarthome' "$HOME/calls"
grep -Fxq 'shell pm path com.taobao.taobao' "$HOME/calls"
grep -Fxq 'shell pm path com.xingin.xhs' "$HOME/calls"
grep -Fxq 'shell pm path com.qinlin.edoor' "$HOME/calls"
grep -Fxq 'shell pm path me.ele' "$HOME/calls"
[[ "$(grep -c '^shell pm path ' "$HOME/calls")" == 5 ]]
grep -Fxq 'shell cmd package set-home-activity --user 0 local.jarvis.phone/.Home' "$HOME/calls"
bash android/phone.sh status
bash android/phone.sh stop
[[ ! -f "$HOME/online" ]]
reject bash android/phone.sh stop
reject bash android/phone.sh unknown
bash android/phone.sh window
grep -q '^-avd JarvisPhone16 -port 5580 -cores 2 -memory 2560 ' "$HOME/flags"
if grep -q -- '-no-window' "$HOME/flags"; then exit 1; fi
bash android/phone.sh stop
diff -qr "$work/legacy" "$old"
cmp "$work/legacy.ini" "$avds/JarvisPhone.ini"
[[ ! -e "$HOME/download-attempt" ]]
# Local login agent: no real launchctl, Finder, ADB or emulator commands.
app="$HOME/Applications/贾维斯安卓.app"
mkdir -p "$app/Contents/MacOS" "$HOME/Library/LaunchAgents"
touch "$HOME/Library/LaunchAgents/com.jarvis.personal.phone.plist"
cp "$tools/tools/apksigner" "$app/Contents/MacOS/JarvisPhone"
reject bash android/phone.sh ensure
reject bash android/phone.sh reveal
reject bash android/phone.sh stop
[[ ! -d "$new/.jarvis-paused" ]]
start=$(bash android/phone.sh ensure --require-16)
[[ "$start" == "started "* ]]
for i in {1..20}; do [[ ! -f "$HOME/online" ]] || break; sleep 0.1; done
grep -q '^-avd JarvisPhone16 -ports 5580,5581 -cores 2 -memory 2560 ' "$HOME/flags"
if grep -Eq -- '-no-window|-grpc|-qt-hide-window' "$HOME/flags"; then exit 1; fi
echo 9023 > "$HOME/pid"
[[ "$(bash android/phone.sh ensure --require-16)" == "running 9023" ]]
[[ "$(bash android/phone.sh reveal --require-16)" == "running 9023" ]]
echo 9024 >> "$HOME/pid"
reject bash android/phone.sh ensure --require-16
unlink "$HOME/pid"
bash android/phone.sh window
[[ "$(cat "$HOME/windows")" == "$app" && -f "$HOME/online" ]]
bash android/phone.sh stop
[[ -d "$new/.jarvis-paused" && ! -f "$HOME/online" ]]
: > "$HOME/calls"
[[ "$(bash android/phone.sh ensure --require-16)" == paused && ! -s "$HOME/calls" ]]
touch "$HOME/occupied"
reject bash android/phone.sh reveal --require-16
[[ -d "$new/.jarvis-paused" ]]
unlink "$HOME/occupied"
bash android/phone.sh start
grep -Fxq "kickstart gui/$(id -u)/com.jarvis.personal.phone" "$HOME/jobs"
[[ ! -e "$new/.jarvis-paused" && ! -f "$HOME/online" && "$(cat "$HOME/windows")" == "$app" ]]
echo '已通过 Android 16 安装、无窗口与窗口启动、身份校验、旧版兼容及数据保留测试。'

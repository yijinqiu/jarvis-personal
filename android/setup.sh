#!/bin/bash
# Install only the 3 runtime packages. Build dependencies stay in the project.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export ANDROID_HOME="$HOME/Library/Android/sdk" ANDROID_SDK_ROOT="$HOME/Library/Android/sdk" ANDROID_USER_HOME="$HOME/.android"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
unset ANDROID_SERIAL ADB_SERVER_SOCKET ANDROID_ADB_SERVER_PORT ANDROID_ADB_SERVER_ADDRESS
sdk=$ANDROID_HOME
base="$PWD/build/android-install"
export JAVA_HOME="$base/jdk/Contents/Home"
mkdir -p "$base"
die(){ echo "$*" >&2; exit 1; }
[[ "$(uname -sm)" == "Darwin arm64" ]] || die '本配置仅适用于 Apple 芯片的 Mac。'
[[ "${1:-}" == --accepted ]] || die '请先通过「安装安卓手机.command」阅读并同意 Android SDK 许可。'
# URL and checksum pairs from the stable channel of Google's repository2-3.xml
# and sys-img/android/sys-img2-3.xml. Never accept a substituted archive.
fetch(){
  local url=$1 archive=$2 hash=$3 algorithm=1
  [[ ${#hash} == 64 ]] && algorithm=256
  if [[ ! -s "$archive" ]]; then
    curl -q --proto '=https' --proto-redir '=https' --fail --show-error --location --retry 3 --connect-timeout 25 --max-time 1800 --progress-bar "$url" -o "$archive.part"
    mv "$archive.part" "$archive"
  fi
  [[ "$(shasum -a "$algorithm" "$archive" | cut -d' ' -f1)" == "$hash" ]] || die "文件校验失败，未解压 $archive。"
}
component(){
  local file=$1 hash=$2 dest=$3 bin=$4 tmp folder
  if [[ -f "$dest/$bin" ]]; then echo "已存在 $dest"; return; fi
  [[ ! -e "$dest" && ! -L "$dest" ]] || die "目录已存在且不完整，未覆盖 $dest。"
  echo "准备 ${file##*/}…"
  fetch "https://dl.google.com/android/repository/$file" "$base/${file##*/}" "$hash"
  mkdir -p "$(dirname "$dest")"
  tmp="$(mktemp -d "$(dirname "$dest")/.jarvis-android.XXXXXX")"
  unzip -q "$base/${file##*/}" -d "$tmp"
  for folder in "$tmp"/*; do
    if [[ -f "$folder/$bin" ]]; then
      mv "$folder" "$dest"
      rmdir "$tmp" 2>/dev/null || true
      return
    fi
  done
  die "未找到 $bin，未安装。"
}
component platform-tools_r37.0.3-darwin.zip d48920e2650321710b4d15d3acd9e277d59cd55b "$sdk/platform-tools" adb
component emulator-darwin_aarch64-16970787.zip 3ec739595d44092e835f006d806dd380bc8d6dd7 "$sdk/emulator" emulator
component sys-img/android/arm64-v8a-36_r02.zip 62ad6714df790f89c8a8ad32552ffe20bb16fe87 "$sdk/system-images/android-36/default/arm64-v8a" system.img
name=JarvisPhone16
avd="$ANDROID_AVD_HOME/$name.avd"
ini="$ANDROID_AVD_HOME/$name.ini"
if [[ ! -e "$ini" && ! -L "$ini" && ! -e "$avd" && ! -L "$avd" ]]; then
  if lsof -t -nP -iTCP:5580 -sTCP:LISTEN >/dev/null || lsof -t -nP -iTCP:5581 -sTCP:LISTEN >/dev/null; then
    die '5580/5581 端口已占用。请先手动关闭旧手机或占用端口的程序。'
  fi
  mkdir -p "$ANDROID_AVD_HOME"
  mkdir "$avd"
  cp android/config.ini "$avd/config.ini"
  (set -C; printf 'avd.ini.encoding=UTF-8\npath=%s\npath.rel=avd/%s.avd\ntarget=android-36\n' "$avd" "$name" > "$ini")
  touch "$avd/.jarvis-created"
fi
[[ -f "$avd/.jarvis-created" && -f "$avd/config.ini" && -f "$ini" ]] || die '同名虚拟机已存在或安装不完整，已停止，未覆盖原设备。'
bash android/phone.sh check-16
[[ "${2:-}" != --runtime-only ]] || exit 0
if [[ ! -x "$JAVA_HOME/bin/javac" ]]; then
  fetch 'https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_aarch64_mac_hotspot_17.0.21.1_2.tar.gz' "$base/jdk.tar.gz" 2a88ccb044a8fb00957be93245da6357c11b55717511509d147cbcc5d93b2109
  mkdir -p "$base/jdk"
  tar xzf "$base/jdk.tar.gz" -C "$base/jdk" --strip-components=1
fi
component platform-35_r02.zip 0bb560a90a7a2cbd0dd8348224d518b638fe7949 "$base/platform" android.jar
component build-tools_r35_macosx.zip 93ab8ce91230e067b5add4bfa79919c52b27f072 "$base/tools" apksigner
[[ "${2:-}" != --build-tools-only ]] || exit 0
bash android/build-input.sh
bash android/phone.sh start --require-16
adb="$sdk/platform-tools/adb"
device(){ "$adb" -s emulator-5580 "$@"; }
verify(){
  local reported
  reported="$(device emu avd name | tr -d '\r')" || die '未连接贾维斯 Android 16 手机。'
  [[ "$reported" == "$name" || "$reported" == "$name"$'\nOK' ]] || die '设备身份不符，已停止。'
  [[ "$(device shell getprop ro.build.version.sdk | tr -d '\r')" == 36 ]] || die '需要 Android 16（API 36），已停止。'
}
# Re-check after downloads and before each device change, including installs.
phone(){ verify; device "$@"; }
ready=false
for i in {1..120}; do
  if [[ "$(device shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; then ready=true; break; fi
  sleep 1
done
[[ $ready == true ]] || die "请查看 $avd/launch.log，手机未完成启动。"
verify
if [[ ! -f "$avd/.jarvis-configured" ]]; then
  phone shell settings put global stay_on_while_plugged_in 3
  phone shell settings put secure show_ime_with_hard_keyboard 1
  phone shell settings put system screen_off_timeout 1800000
  phone shell settings put global transition_animation_scale 0.5
  phone shell settings put global window_animation_scale 0.5
  phone shell settings put global animator_duration_scale 0.5
  phone shell settings put system system_locales zh-CN
  phone shell settings put system time_12_24 24
  touch "$avd/.jarvis-configured"
fi
verify
phone install --no-incremental -r -t "$base/input.apk"
mkdir -p "$base/apps"
for app in taobao xhs mihome qinlin eleme; do
  apk="$base/apps/$app.apk"
  case "$app" in
    mihome) expected=com.xiaomi.smarthome
      url=https://fga1.market.xiaomi.com/download/AppStore/05349b9f53d9445119fbd529cb8cd46e9923a3c32/com.xiaomi.smarthome.apk
      digest=682541eb1ac2addb477899bdd210021c2809af5bfeabe683f4c83899540becdd;;
    xhs) expected=com.xingin.xhs
      url='https://imtt.dd.qq.com/sjy.00022/sjy.00004/16891/apk/F089A869FAF563DBCCED35A112A343E4.apk?fsname=com.xingin.xhs_9.59.0.apk'
      digest=eb54051551348fe5aed09551ef79077b5c718e75b18faa68f8f5d5704c24b65d;;
    qinlin) expected=com.qinlin.edoor
      url='https://imtt.dd.qq.com/sjy.00022/sjy.00004/16891/apk/FAC589667779D3AF9DF035D0CF849680.apk?fsname=com.qinlin.edoor_5.3.5.apk'
      digest=61be770bd37bbd180f8dacdf00342d3a083e426dabf0eab8bb669d1cbba081c4;;
    eleme) expected=me.ele
      url='https://imtt.dd.qq.com/sjy.00022/sjy.00004/16891/apk/3701E93446C41764914C5375AF87F084.apk?fsname=me.ele_12.12.8.apk'
      digest=d0ad4e8bd70d5ba5afdd7dc7dfe887757d888fe921272ea011b431a9c0bee0ae;;
    taobao) expected=com.taobao.taobao
      url=https://download.alicdn.com/wireless/taobao4android/latest/taobao4android_703248.apk
      digest=6d3325636ae81b84fdaf381be10dcd77b9eafee5a0882ab9ada37ce57e15d2f3;;
  esac
  verify
  if phone shell pm path "$expected" | grep -q '^package:'; then continue; fi
  fetch "$url" "$apk" "$digest"
  "$base/tools/apksigner" verify "$apk"
  actual="$("$base/tools/aapt2" dump badging "$apk" | sed -n "s/^package: name='\([^']*\)'.*/\1/p")"
  [[ "$actual" == "$expected" ]] || die "包名不符，已拒绝安装 $app。"
  verify
  echo "安装 $expected"
  phone install --no-incremental "$apk"
  phone shell pm path "$expected" | grep -q '^package:' || die "安卓没有保留 $expected，请重新检查。"
  phone shell cmd locale set-app-locales "$expected" --user 0 --locales zh-CN || true
done
verify
if [[ ! -e "$avd/.jarvis-home" ]]; then
  phone shell cmd package set-home-activity --user 0 local.jarvis.phone/.Home
  phone shell input keyevent HOME
  touch "$avd/.jarvis-home"
fi
phone shell sync
bash android/phone.sh status

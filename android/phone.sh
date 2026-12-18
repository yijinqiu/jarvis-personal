#!/bin/bash
# One AVD, always on localhost. Never select another attached device.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export ANDROID_HOME="$HOME/Library/Android/sdk" ANDROID_SDK_ROOT="$HOME/Library/Android/sdk"
export ANDROID_AVD_HOME="$HOME/.android/avd" ANDROID_USER_HOME="$HOME/.android"
unset ANDROID_SERIAL ADB_SERVER_SOCKET ANDROID_ADB_SERVER_PORT ANDROID_ADB_SERVER_ADDRESS
adb="$ANDROID_HOME/platform-tools/adb"
emulator="$ANDROID_HOME/emulator/emulator"
serial=emulator-5580
die(){ echo "$*" >&2; exit 1; }
name=JarvisPhone
api=34
marker="$ANDROID_AVD_HOME/JarvisPhone16.avd/.jarvis-created"
if [[ -e "$marker" || -L "$marker" ]]; then
  [[ -f "$marker" && ! -L "$marker" ]] || die 'Android 16 安装标记无效。'
  name=JarvisPhone16
  api=36
elif [[ ${1:-} == check-16 || ${2:-} == --require-16 ]]; then
  die '未注册贾维斯 Android 16 手机，已停止安装。'
fi
avd="$ANDROID_AVD_HOME/$name.avd"
ini="$ANDROID_AVD_HOME/$name.ini"
[[ -x "$adb" && -x "$emulator" && -f "$avd/config.ini" ]] || die '未安装安卓手机，请先运行「安装安卓手机.command」。'
if [[ $api == 36 ]]; then
  # The emulator can normalize spaces around "=". Reject duplicate fields
  # and registrations pointing to the previous phone or another image.
  field(){
    awk -v key="$2" -v want="$3" '
      { line=$0; sub(/^[ \t]+/,"",line); i=index(line,"="); if (!i) next
        k=substr(line,1,i-1); sub(/[ \t]+$/,"",k); if (k!=key) next
        v=substr(line,i+1); sub(/^[ \t]+/,"",v); sub(/[ \t\r]+$/,"",v); n++ }
      END { exit !(n==1 && v==want) }' "$1"
  }
  image=system-images/android-36/default/arm64-v8a
  [[ -f "$ini" && ! -L "$ini" && ! -L "$avd" && ! -L "$avd/config.ini" && -f "$ANDROID_HOME/$image/system.img" ]] &&
    field "$ini" path "$avd" && field "$ini" path.rel "avd/$name.avd" &&
    field "$ini" target android-36 && field "$avd/config.ini" AvdId "$name" &&
    field "$avd/config.ini" image.sysdir.1 "$image/" ||
    die 'Android 16 手机注册路径或系统镜像不符，请检查安装。'
fi
on_phone(){ "$adb" -s "$serial" "$@"; }
is_ours(){
  local reported version
  reported="$(on_phone emu avd name 2>/dev/null | tr -d '\r')" || return 1
  [[ -n "$reported" ]] || return 1
  [[ "$reported" == "$name" || "$reported" == "$name"$'\nOK' ]] ||
    die "5580 端口正在运行其他设备。请先手动关闭它，再启动 $name。"
  version="$(on_phone shell getprop ro.build.version.sdk 2>/dev/null | tr -d '\r')" || return 1
  [[ "$version" == "$api" ]] || die "无法确认 $name 的系统版本，已停止操作。"
}
cmd=${1:-}
case "$cmd" in
  check-16) exit 0;;
  status)
    is_ours || die '安卓手机未运行。'
    if [[ "$(on_phone shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]; then
      echo '安卓手机已就绪。'
    else echo '安卓手机正在启动。'; fi
    exit 0;;
  start|window|stop) ;;
  ensure|reveal) [[ $api == 36 && ${2:-} == --require-16 ]] || die '常驻服务仅支持 Android 16。';;
  *) die '用法：phone.sh start | window | status | stop';;
esac

# The independently installed menu-bar app and Jarvis may start concurrently.
# Serialise lifecycle changes without passing this lock to the long-lived VM.
exec 9<"$avd"
lockf -s -t 4 9 || die '安卓手机正在切换状态，请稍后重试。'
app="$HOME/Applications/贾维斯安卓.app"
label=com.jarvis.personal.phone
job="gui/$(id -u)/$label"
paused="$avd/.jarvis-paused"
installed(){
  [[ $api == 36 && -x "$app/Contents/MacOS/JarvisPhone" && ! -L "$app" &&
     -f "$HOME/Library/LaunchAgents/$label.plist" ]]
}
resume(){
  if [[ -e "$paused" || -L "$paused" ]]; then
    [[ -d "$paused" && ! -L "$paused" ]] && rmdir "$paused" || die '无法核对安卓停机状态。'
  fi
}
if [[ $cmd == stop ]]; then
  is_ours || die '指定的安卓手机未就绪或未运行。'
  on_phone shell sync >/dev/null
  if installed && [[ ! -d "$paused" ]]; then mkdir "$paused"; fi
  on_phone emu kill >/dev/null
  echo '已请求关闭安卓手机，应用和登录数据会保留。'
  exit 0
fi
if [[ $cmd == ensure && ( -e "$paused" || -L "$paused" ) ]]; then echo paused; exit 0; fi
"$adb" start-server >/dev/null 2>&1 9<&-
running=no
if is_ours; then
  running=yes
elif lsof -t -nP -iTCP:5580 -sTCP:LISTEN >/dev/null || lsof -t -nP -iTCP:5581 -sTCP:LISTEN >/dev/null; then
  die '安卓手机正在启动，或 5580/5581 端口被占用。请稍后重试。'
fi

if [[ $cmd == start || $cmd == window ]]; then
  if installed && launchctl print "$job" >/dev/null 2>&1; then
    # Only an explicit, local window request may bring the emulator forward.
    # A remote start just wakes the already registered user service.
    resume
    if [[ $cmd == window ]]; then /usr/bin/open "$app" 9<&-
    else launchctl kickstart "$job" 9<&-; fi
    echo '已通知贾维斯安卓。'
    exit 0
  fi
  if [[ $running == yes ]]; then
    if [[ $cmd == window ]] && installed; then die '请从菜单栏打开贾维斯安卓。'; fi
    echo '安卓手机已启动。'
    exit 0
  fi
  if [[ $api == 36 ]]; then resume; fi
else
  # These commands are called only by the native app, never over HTTP.
  if [[ $cmd == reveal ]]; then resume; fi
  if [[ $running == yes ]]; then
    pid=$(lsof -t -nP -iTCP:5580 -sTCP:LISTEN)
    [[ "$pid" =~ ^[1-9][0-9]+$ ]] || die '无法核对模拟器进程。'
    echo "running $pid"
    exit 0
  fi
fi

opts=(-avd "$name" -port 5580 -cores 2 -memory 2560 -gpu auto -no-audio -no-metrics -no-boot-anim -no-snapshot -camera-back none -camera-front none -timezone Asia/Shanghai)
if [[ $cmd == start ]]; then opts+=(-no-window); fi
if [[ $cmd == ensure || $cmd == reveal ]]; then
  # An ordinary SDK window can be hidden and re-shown without rebooting.
  # Explicit paired ports disable the SDK's optional gRPC control service.
  opts[2]=-ports
  opts[3]=5580,5581
fi
nohup "$emulator" "${opts[@]}" >"$avd/launch.log" 2>&1 </dev/null 9<&- &
pid=$!
if [[ $cmd == ensure || $cmd == reveal ]]; then
  echo "started $pid"
  exit 0
fi
sleep 1
kill -0 "$pid" 2>/dev/null || die "安卓手机启动失败，请查看 $avd/launch.log。"
echo '安卓手机正在启动。'

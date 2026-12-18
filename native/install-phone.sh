#!/bin/bash
# Install only this user's local phone app and its matching Aqua login job.
# This is deliberately separate from a regular Jarvis upgrade.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset CDPATH
die(){ echo "$*" >&2; exit 1; }
exists(){ [[ -e "$1" || -L "$1" ]]; }
safe_dir(){
  [[ -d "$1" && ! -L "$1" && "$(cd "$1" && pwd -P)" == "$1" && "$(stat -f %u "$1")" == "$(id -u)" ]] ||
    die "目录不属于当前用户或存在符号链接：$1"
}
verify(){
  local bundle="$1" plist="$1/Contents/Info.plist"
  [[ -d "$bundle" && ! -L "$bundle" &&
     -z "$(find -P "$bundle" ! -type d \( ! -type f -o -links +1 \) -print)" &&
     -x "$bundle/Contents/MacOS/JarvisPhone" &&
     -f "$bundle/Contents/Resources/phone.sh" &&
     -f "$bundle/Contents/Resources/PhoneAgent.plist" &&
     "$(plutil -extract CFBundleExecutable raw -expect string "$plist")" == JarvisPhone &&
     "$(plutil -extract CFBundleIdentifier raw -expect string "$plist")" == "$label" ]] &&
    codesign --verify --strict --deep -R="identifier \"$label\"" "$bundle" ||
    die '贾维斯安卓应用不完整或签名无效。'
}
[[ $# == 1 && "$(id -u)" != 0 ]] || die '请以当前 Mac 用户执行 bash native/install-phone.sh 构建目录'
label=com.jarvis.personal.phone
domain="gui/$(id -u)"
source_dir=$(cd "$1" && pwd -P)
if exists "$source_dir/Jarvis.noindex"; then
  source_dir="$source_dir/Jarvis.noindex"
  safe_dir "$source_dir"
fi
src="$source_dir/贾维斯安卓.app"
apps="$HOME/Applications"
agents="$HOME/Library/LaunchAgents"
app="$apps/贾维斯安卓.app"
plist="$agents/$label.plist"
[[ "$source_dir" != "$apps" && "$source_dir" != "$apps/"* ]] || die '请使用独立构建目录。'
safe_dir "$HOME"
safe_dir "$HOME/Library"
verify "$src"
/bin/bash "$src/Contents/Resources/phone.sh" check-16
for dir in "$apps" "$agents"; do
  if ! exists "$dir"; then mkdir "$dir"; fi
  safe_dir "$dir"
done
exec 9<"$apps"
lockf -s -t 0 9 || die '应用目录正在更新。'
work=$(mktemp -d "$apps/.jarvis-phone.XXXXXX")
cp "$src/Contents/Resources/PhoneAgent.plist" "$work/agent.plist"
plutil -remove ProgramArguments.0 "$work/agent.plist"
plutil -insert ProgramArguments.0 -string "$app/Contents/MacOS/JarvisPhone" "$work/agent.plist"
plutil -lint "$work/agent.plist" >/dev/null
[[ "$(plutil -extract ProgramArguments.0 raw "$work/agent.plist")" == "$app/Contents/MacOS/JarvisPhone" &&
   "$(plutil -extract ProgramArguments.1 raw "$work/agent.plist")" == --background ]] || die '登录项参数无效。'
if exists "$plist"; then
  [[ -f "$plist" && ! -L "$plist" && "$(stat -f %u "$plist")" == "$(id -u)" ]] &&
    cmp -s "$work/agent.plist" "$plist" || die '已有其他同名登录项，已保留。'
elif launchctl print "$domain/$label" >/dev/null 2>&1; then
  die '已有其他同名服务，已保留。'
fi
if exists "$app"; then
  verify "$app"
  diff -qr "$src" "$app" >/dev/null || die '同名应用版本不同，已保留原应用。'
else
  ditto "$src" "$work/phone.pending"
  verify "$work/phone.pending"
  mv "$work/phone.pending" "$app"
fi
verify "$app"
if exists "$plist"; then
  cmp -s "$work/agent.plist" "$plist" || die '登录项发生变化，请检查。'
  unlink "$work/agent.plist"
else
  mv "$work/agent.plist" "$plist"
fi
rmdir "$work"
if ! launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootstrap "$domain" "$plist" 9<&-
fi
launchctl print "$domain/$label" >/dev/null
printf '已安装 %s，登录 Mac 后自动运行。可从菜单栏手机图标打开窗口、隐藏或暂停。\n' "$app"

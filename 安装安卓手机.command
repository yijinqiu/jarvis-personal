#!/bin/bash
set -eu
cd "$(dirname "$0")"
echo '为贾维斯安装独立的 Android 16 手机及中文输入组件。原 Android 14 手机和数据会保留，请先将旧手机关机。'
echo '请先阅读 Google 的 Android SDK 许可协议 https://developer.android.com/studio/terms'
echo '下载开发工具和系统镜像，安装淘宝、小红书、米家、亲邻开门和淘宝闪购。新手机需要重新登录应用。'
echo '完成后更新本机贾维斯，保留原来的远控核心和配对。不会自动退出正在运行的程序。'
printf '如果你同意 Android SDK 许可协议并继续安装，请输入 YES：'
read -r consent
[[ "$consent" == YES ]] || { echo '已取消。'; exit 0; }
/bin/bash android/setup.sh --accepted
version=$(/usr/bin/plutil -extract CFBundleShortVersionString raw native/MacInfo.plist)
release="$PWD/build/$version"
target="$HOME/Applications/贾维斯.app"
if [[ ! -d "$release/Jarvis.noindex/贾维斯.app" ]]; then
  JARVIS_BUILD_DIR="$release" /bin/sh native/package-mac.sh
fi
if [[ -f "$target/Contents/Resources/service/android/phone.sh" ]] &&
   [[ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw "$target/Contents/Info.plist")" == "$version" ]]; then
  /usr/bin/open "$target"
  echo '安卓手机已就绪，在贾维斯首页点击「安卓手机」。'
  exit 0
fi
while /usr/sbin/lsof -a -d txt -t -- "$target/Contents/MacOS/Jarvis" >/dev/null 2>&1; do
  echo '请在远控和临时任务结束后，按 ⌘Q 退出旧版贾维斯。'
  printf '退出后按回车继续更新，按 Control+C 保留旧版：'
  read -r _
done
exec /bin/zsh "$PWD/更新贾维斯.command"

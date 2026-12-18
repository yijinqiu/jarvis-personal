#!/bin/zsh
# Double-click after quitting the old main application. The core exits with it.
set -eu
umask 077
cd "${0:A:h}"
version=$(/usr/bin/plutil -extract CFBundleShortVersionString raw native/MacInfo.plist)
release="${JARVIS_BUILD_DIR:-$PWD/build/$version}"
if [[ ! -d "$release/Jarvis.noindex" && ! -d "$release/贾维斯.app" && -z "${JARVIS_BUILD_DIR:-}" ]]; then
  release="$PWD/build"
fi
if [[ -d "$release/Jarvis.noindex" ]]; then
  release="$release/Jarvis.noindex"
fi
target="$HOME/Applications/贾维斯.app"
if [[ "${1:-}" == --rehearse ]]; then
  exec /bin/sh test/install-mac.sh
fi
if [[ -n "${1:-}" || ! -d "$release/贾维斯.app" || "$(/usr/bin/plutil -extract CFBundleShortVersionString raw "$release/贾维斯.app/Contents/Info.plist")" != "$version" ]]; then
  echo "请先完成当前版本打包。"; exit 1
fi
echo "请先等远控和临时任务结束，按 ⌘Q 退出贾维斯。更新时会自动归档旧主程序，独立远控保持原样。"
/bin/sh native/install-mac.sh "$release"
/usr/bin/open "$target"
for attempt in {1..25}; do
  if /usr/bin/curl -q --noproxy '*' -fsS --max-time 2 http://127.0.0.1:47832/app.js 2>/dev/null |
    /usr/bin/cmp -s - "$target/Contents/Resources/service/public/app.js"; then
    echo "贾维斯 $version 已启动。首次安装独立核心时，请检查「远程桌面」中的两项系统权限。"
    exit 0
  fi
  /bin/sleep 1
done
echo "已安装，请在贾维斯主窗口核对启动状态。"
exit 1

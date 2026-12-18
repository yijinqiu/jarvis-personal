#!/bin/sh
# Install a trusted local build. Only the main app participates in upgrades.
set -eu
umask 077
PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset CDPATH

fail() { printf '%s\n' "$*" >&2; exit 1; }
exists() { [ -e "$1" ] || [ -L "$1" ]; }
directory() (
  [ -n "$1" ] && [ -d "$1" ] && [ ! -L "$1" ] || fail "无效目录或符号链接 $1"
  cd -- "$1"
  [ "$(pwd -L)" = "$(pwd -P)" ] || fail "路径中不能有符号链接 $1"
  pwd -P
)

# A previous, integrated main app can be backed up and restored. A new release
# and the separate remote app must both declare the supported integer protocol.
verify() {
  local app="$1" id="$2" binary="$3" plist bad
  plist="$app/Contents/Info.plist"
  [ -d "$app" ] && [ ! -L "$app" ] || fail "应用缺失或为符号链接 $app"
  bad=$(find -P "$app" ! -type d \( ! -type f -o -links +1 \) -print) ||
    fail "无法完整核对应用 $app"
  [ -z "$bad" ] || fail "应用中有链接或特殊文件 $app"
  [ -x "$app/Contents/MacOS/$binary" ] && [ -f "$app/Contents/MacOS/$binary" ] &&
    [ "$(plutil -extract CFBundleExecutable raw -expect string "$plist")" = "$binary" ] &&
    [ "$(plutil -extract CFBundleIdentifier raw -expect string "$plist")" = "$id" ] &&
    codesign --verify --strict --deep -R="identifier \"$id\"" "$app" ||
    fail "应用标识、可执行文件或签名校验失败 $app"
  if [ "$4" = legacy ] && ! plutil -type JarvisRemoteProtocol "$plist" >/dev/null 2>&1; then
    return 0
  fi
  [ "$(plutil -extract JarvisRemoteProtocol raw -expect integer "$plist")" = 1 ] ||
    fail "远控协议不兼容，已停止安装 $app"
}
verify_main() { verify "$1" com.jarvis.personal.mac Jarvis "$2"; }
verify_remote() { verify "$1" com.jarvis.personal.remote JarvisRemote current; }

stopped() {
  local result
  # Match the installed executable by file identity, not by process name.
  if result=$(lsof -a -d txt -t -- "$1" 2>&1); then
    fail "应用正在运行，请正常退出贾维斯及远控后再安装。"
  else
    [ "$?" = 1 ] && [ -z "$result" ] || fail "无法确认应用是否正在运行 $1"
  fi
}

# Archive on the same filesystem for reversible renames. Never stage signed
# .app bundles in Applications or re-sign a backup to make it installable.
new_archive() {
  local version
  version=$(plutil -extract CFBundleShortVersionString raw -expect string "$1/Contents/Info.plist" 2>/dev/null || :)
  case "$version" in ''|*[!0-9.]*) version=unknown ;; esac
  mktemp -d "$versions/Jarvis-$(printf '%.32s' "$version")-$(date +%Y%m%d-%H%M%S).XXXXXX"
}

# Pre-archive installers left one private backup per hidden update directory.
# Don't touch failed installs, extra files, links, other apps or open binaries.
migrate_backups() {
  local old previous archive
  for old in "$dest"/.jarvis-update.?????? "$dest"/.jarvis-upgrade.??????; do
    [ -d "$old" ] && [ ! -L "$old" ] && [ "$(stat -f %u "$old")" = "$(id -u)" ] || continue
    previous=$(find -P "$old" -mindepth 1 -maxdepth 1 -print) || continue
    case "$previous" in
      "$old"/贾维斯.app.backup|"$old"/贾维斯-[0-9]*.app.backup) ;;
      *) continue ;;
    esac
    [ "$(dirname "$previous")" = "$old" ] && [ -d "$previous" ] && [ ! -L "$previous" ] || continue
    if ! (verify_main "$previous" legacy && stopped "$previous/Contents/MacOS/Jarvis"); then
      echo "旧备份未通过检查，已保留原位置 $old" >&2
      continue
    fi
    archive=$(new_archive "$previous") || continue
    if mv "$previous" "$archive/贾维斯.app.backup"; then
      rmdir "$old" 2>/dev/null || :
      printf 'migrated=%s\n' "$archive"
    else
      rmdir "$archive" 2>/dev/null || :
      echo "未迁移旧备份 $old" >&2
    fi
  done
}

mode=current
if [ "${1:-}" = --rollback ]; then mode=legacy; shift; fi
[ "$#" -ge 1 ] && [ "$#" -le 2 ] ||
  fail "用法：sh native/install-mac.sh [--rollback] 构建或备份目录 [安装目录]"
source_dir=$(directory "$1")
target=${2-"$HOME/Applications"}
if ! exists "$target"; then
  directory "$(dirname "$target")" >/dev/null
  mkdir -- "$target"
fi
dest=$(directory "$target")
[ "$(stat -f %u "$dest")" = "$(id -u)" ] || fail "安装目录须属于当前用户。"
app="$dest/贾维斯.app"
remote="$dest/贾维斯远控.app"
if [ "$dest" = "$HOME/Applications" ]; then
  versions="$HOME/Library/Application Support/JarvisVersions.noindex"
else
  # A custom installation (including a rehearsal) keeps its archives local.
  versions="$(dirname "$dest")/.$(basename "$dest")-JarvisVersions.noindex"
fi
if [ "$mode" = legacy ]; then
  case "$source_dir" in
    "$dest"/.jarvis-update.??????) source_app="$source_dir/贾维斯.app.backup" ;;
    "$versions"/Jarvis-*.??????)
      [ "$(dirname "$source_dir")" = "$versions" ] || fail "无效的回退目录。"
      source_app="$source_dir/贾维斯.app.backup" ;;
    *) fail "只能从当前安装的贾维斯归档回退。" ;;
  esac
else
  case "$source_dir/" in "$dest/"*) fail "请使用独立构建目录。" ;; esac
  case "$dest/" in "$source_dir/"*) fail "安装目录不能位于构建目录中。" ;; esac
  if exists "$source_dir/Jarvis.noindex"; then source_dir=$(directory "$source_dir/Jarvis.noindex"); fi
  source_app="$source_dir/贾维斯.app"
fi

# Hold the advisory lock across validation, staging and the final renames.
exec 9<"$dest"
lockf -s -t 0 9 || fail "安装目录正在更新，或无法锁定目录。"
lsof -a -p "$$" -d txt -t >/dev/null || fail "无法核对运行状态，已停止安装。"
verify_main "$source_app" "$mode"
if exists "$app"; then
  verify_main "$app" legacy
  stopped "$app/Contents/MacOS/Jarvis"
fi
install_remote=no
if exists "$remote"; then
  verify_remote "$remote"
  stopped "$remote/Contents/MacOS/JarvisRemote"
  echo "保留已安装的贾维斯远控。"
else
  [ "$mode" = current ] || fail "远控核心缺失，回退不会安装远控核心。"
  verify_remote "$source_dir/贾维斯远控.app"
  install_remote=yes
fi
if [ "$dest" = "$HOME/Applications" ]; then
  for parent in "$HOME/Library" "$HOME/Library/Application Support"; do
    if ! exists "$parent"; then mkdir -m 700 "$parent"; fi
    directory "$parent" >/dev/null
  done
fi
if ! exists "$versions"; then mkdir -m 700 "$versions"; fi
directory "$versions" >/dev/null
[ "$(stat -f '%u %Lp %d' "$versions")" = "$(id -u) 700 $(stat -f %d "$dest")" ] ||
  fail "归档目录必须为本用户的私有目录，且与安装目录同卷。"
if [ "$install_remote" = no ] && [ -d "$app" ] && diff -qr "$source_app" "$app" >/dev/null; then
  migrate_backups
  echo "主程序与目标版本相同，无需更新。"
  exit 0
fi

work=$(new_archive "$app")
backup="$work/贾维斯.app.backup"
ditto "$source_app" "$work/main.pending"
verify_main "$work/main.pending" "$mode"
if [ "$install_remote" = yes ]; then
  ditto "$source_dir/贾维斯远控.app" "$work/remote.pending"
  verify_remote "$work/remote.pending"
  ! exists "$remote" || fail "安装时发现新的远控核心，已停止。"
  mv "$work/remote.pending" "$remote"
  verify_remote "$remote"
  echo "首次安装贾维斯远控。"
fi

# Keep a verified backup even on rollback. Never remove a remote app here.
restore() {
  if [ ! -d "$work/main.pending" ] && [ -d "$app" ]; then
    mv "$app" "$work/failed.app.backup"
  fi
  if [ -d "$backup" ] && ! exists "$app"; then
    mv "$backup" "$app"
    echo "安装未完成，已恢复原主程序。" >&2
  fi
}
stopped "$remote/Contents/MacOS/JarvisRemote"
trap restore EXIT
trap 'exit 1' HUP INT TERM
if exists "$app"; then
  verify_main "$app" legacy
  stopped "$app/Contents/MacOS/Jarvis"
  mv "$app" "$backup"
fi
mv "$work/main.pending" "$app"
verify_main "$app" "$mode"
trap - EXIT HUP INT TERM
if [ -d "$backup" ]; then printf 'backup=%s\n' "$work"; else rmdir "$work"; fi
migrate_backups
printf '贾维斯主程序已安装至 %s\n' "$app"

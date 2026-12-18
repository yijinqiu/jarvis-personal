#!/bin/sh
# Sourced by the packagers from the project root. Keep the installer's input
# a plain directory while excluding all the bundles inside it from Spotlight.
release_dir() {
  local base="${JARVIS_BUILD_DIR:-$PWD/build}"
  if [ "${1:-}" = mac ] && [ -z "${JARVIS_BUILD_DIR:-}" ]; then
    base="$base/$(plutil -extract CFBundleShortVersionString raw native/MacInfo.plist)"
  fi
  mkdir -p "$base"
  base=$(cd "$base" && pwd -P)
  case "$base/" in
    "$HOME/Applications/"*|/Applications/*) echo "请使用独立构建目录。" >&2; return 1 ;;
  esac
  case "$base" in */Jarvis.noindex) ;; *) base="$base/Jarvis.noindex" ;; esac
  [ ! -L "$base" ] || { echo "构建目录不能是符号链接。" >&2; return 1; }
  mkdir -p "$base"
  printf '%s\n' "$base"
}

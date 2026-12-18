#!/bin/zsh
set -eu
app="$HOME/Applications/贾维斯.app"
# 从源码运行时，工作台会排除服务自身所在的项目。
if [[ -d "$app" && "${1:-}" != --dev ]]; then
  exec /usr/bin/open "$app"
fi
cd "${0:A:h}"
export PATH="$HOME/.local/node-current/bin:/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ ! -d node_modules/ws || ! -d node_modules/qrcode-terminal ]]; then
  npm ci --ignore-scripts --no-audit --no-fund
fi
if [[ ! -x build/Jarvis.noindex/JarvisHost.app/Contents/MacOS/JarvisHost ]]; then
  sh native/build.sh
fi
exec node server/start.mjs

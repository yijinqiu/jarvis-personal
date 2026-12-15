#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="$HOME/.local/node-current/bin:/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ ! -d node_modules/ws || ! -d node_modules/qrcode-terminal ]]; then
  npm ci --ignore-scripts --no-audit --no-fund
fi
if [[ ! -x build/JarvisHost.app/Contents/MacOS/JarvisHost ]]; then
  sh native/build.sh
fi
exec node server/start.mjs

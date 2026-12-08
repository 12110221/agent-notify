#!/bin/bash
# 构建通知程序并打包 VSIX：bash scripts/package.sh
set -euo pipefail
cd "$(dirname "$0")/.."
command -v swiftc >/dev/null || { echo "需要 Xcode Command Line Tools：xcode-select --install"; exit 1; }
bash notifier/build.sh
npx -y @vscode/vsce@3 package --allow-missing-repository --no-rewrite-relative-links
ls -1 *.vsix

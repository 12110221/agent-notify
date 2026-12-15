#!/bin/bash
# 构建 AgentNotify.app（arm64 + x86_64 通用二进制，ad-hoc 签名）
set -euo pipefail
cd "$(dirname "$0")"
OUT=AgentNotify.app

# 绕过 Command Line Tools 中重复的 SwiftBridging modulemap（不修改系统文件）
SWIFTFLAGS=()
CLT_MAP=/Library/Developer/CommandLineTools/usr/include/swift/module.modulemap
if [ -f "$CLT_MAP" ]; then
  VFS=$(mktemp -d)
  : > "$VFS/empty.modulemap"
  cat > "$VFS/overlay.yaml" <<EOV
{ "version": 0, "roots": [ { "name": "$(dirname "$CLT_MAP")", "type": "directory",
  "contents": [ { "name": "module.modulemap", "type": "file", "external-contents": "$VFS/empty.modulemap" } ] } ] }
EOV
  SWIFTFLAGS=(-vfsoverlay "$VFS/overlay.yaml")
fi

rm -rf "$OUT" build && mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources" build
for arch in arm64 x86_64; do
  swiftc ${SWIFTFLAGS[@]+"${SWIFTFLAGS[@]}"} -O -target $arch-apple-macos11 -o build/AgentNotify-$arch main.swift
done
lipo -create build/AgentNotify-arm64 build/AgentNotify-x86_64 -output "$OUT/Contents/MacOS/AgentNotify"

cat > "$OUT/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.agent-notify.notifier</string>
  <key>CFBundleName</key><string>Agent Notify</string>
  <key>CFBundleDisplayName</key><string>Agent Notify</string>
  <key>CFBundleExecutable</key><string>AgentNotify</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
  <key>NSUserNotificationAlertStyle</key><string>banner</string>
</dict></plist>
EOF

# 图标（失败不影响功能）
if swiftc ${SWIFTFLAGS[@]+"${SWIFTFLAGS[@]}"} -o build/mkicon mkicon.swift 2>/dev/null; then
  build/mkicon "$OUT/Contents/Resources" || true
fi

# 自带提示音也放进 app（NSSound 按名字查找时会搜索 app 的 Resources）
cp ../sounds/*.aiff "$OUT/Contents/Resources/" 2>/dev/null || true

codesign --force --deep -s - "$OUT"
rm -rf build
echo "built $(pwd)/$OUT"

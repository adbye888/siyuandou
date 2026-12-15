#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js，请先安装 Node.js 20+"
  read -r -p "按回车键退出..."
  exit 1
fi

if [ ! -f "apps/server/dist/index.js" ] || [ ! -f "apps/workbench/dist/index.html" ]; then
  echo "首次启动，正在安装/构建工作台..."
  pnpm build
fi

echo "正在启动抖音直播中控本地工作台: http://127.0.0.1:3880"
(
  sleep 1.2
  open "http://127.0.0.1:3880" >/dev/null 2>&1 || true
) &

exec node apps/server/dist/index.js

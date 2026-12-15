#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$ROOT_DIR"

echo "[1/4] 检查 Node 与 pnpm 环境..."
node -v
if ! command -v pnpm >/dev/null 2>&1; then
  npm install -g pnpm
fi

echo "[2/4] 安装工作区依赖..."
pnpm install --frozen-lockfile || pnpm install

echo "[3/4] 同步版本号并构建 shared / extension / cloud-admin / cloud-server..."
pnpm build:shared
pnpm build:ext
pnpm build:cloud-admin
pnpm build:cloud-server

echo "[4/4] 启动云端服务..."
export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-3900}"
export CLOUD_DATA_DIR="${CLOUD_DATA_DIR:-$ROOT_DIR/cloud-data}"

if command -v pm2 >/dev/null 2>&1; then
  pm2 delete jjzl-douyin-cloud >/dev/null 2>&1 || true
  HOST="$HOST" PORT="$PORT" CLOUD_DATA_DIR="$CLOUD_DATA_DIR" pm2 start apps/cloud-server/dist/index.js --name jjzl-douyin-cloud
  pm2 save
  echo "已通过 PM2 启动: http://$HOST:$PORT"
else
  echo "未检测到 pm2，直接前台启动: http://$HOST:$PORT"
  exec node apps/cloud-server/dist/index.js
fi

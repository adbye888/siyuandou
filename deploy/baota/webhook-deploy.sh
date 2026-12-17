#!/usr/bin/env bash
set -Eeuo pipefail

if [ -n "${DEPLOY_NODE_BIN_DIR:-}" ]; then
  export PATH="$DEPLOY_NODE_BIN_DIR:$PATH"
fi
if command -v npm >/dev/null 2>&1; then
  NPM_BIN_DIR="$(npm prefix -g 2>/dev/null || true)/bin"
  if [ -d "$NPM_BIN_DIR" ]; then
    export PATH="$NPM_BIN_DIR:$PATH"
  fi
fi
export PATH="/usr/local/bin:/usr/local/sbin:$PATH"
hash -r

run_with_timeout() {
  local sec="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "$sec" "$@"
  else
    "$@"
  fi
}

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="${DEPLOY_REPO_DIR:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
BRANCH="${DEPLOY_BRANCH:-main}"
DATA_DIR="${CLOUD_DATA_DIR:-$REPO_DIR/cloud-data}"
STATUS_FILE="${DEPLOY_STATUS_FILE:-$DATA_DIR/deploy-status.json}"
LOG_FILE="${DEPLOY_LOG_FILE:-$DATA_DIR/deploy.log}"
TASK_ID="${DEPLOY_TASK_ID:-manual_$(date +%s)}"
STARTED_AT="$(node -e 'process.stdout.write(String(Date.now()))')"
COMMIT_BEFORE=""
COMMIT_AFTER=""
CURRENT_STEP="初始化"

mkdir -p "$DATA_DIR"
touch "$LOG_FILE"
exec >>"$LOG_FILE" 2>&1

LOCK_DIR="$DATA_DIR/.webhook-deploy.lock"
if [ -d "$LOCK_DIR" ]; then
  STALE_LOCK="$(LOCK_PATH="$LOCK_DIR" node -e 'try{const fs=require("node:fs");const age=Date.now()-fs.statSync(process.env.LOCK_PATH).mtimeMs;process.stdout.write(age>20*60*1000?"1":"0")}catch{process.stdout.write("0")}')"
  if [ "$STALE_LOCK" = "1" ]; then
    echo "[$(date '+%F %T')] 检测到超过 20 分钟的残留部署锁，自动清理并继续"
    rm -rf "$LOCK_DIR"
  fi
fi
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "[$(date '+%F %T')] 已有部署任务正在执行，跳过本次触发 ($TASK_ID)"
  exit 0
fi

cleanup() {
  rm -rf "$LOCK_DIR"
}
trap cleanup EXIT

write_status() {
  local status="$1"
  local message="$2"
  local finished_at
  finished_at="$(node -e 'process.stdout.write(String(Date.now()))')"
  STATUS_VALUE="$status" \
  MESSAGE_VALUE="$message" \
  TASK_ID_VALUE="$TASK_ID" \
  BRANCH_VALUE="$BRANCH" \
  STARTED_AT_VALUE="$STARTED_AT" \
  FINISHED_AT_VALUE="$finished_at" \
  COMMIT_BEFORE_VALUE="$COMMIT_BEFORE" \
  COMMIT_AFTER_VALUE="$COMMIT_AFTER" \
  STATUS_PATH="$STATUS_FILE" \
  node - <<'NODE'
const fs = require('node:fs');
const payload = {
  status: process.env.STATUS_VALUE,
  taskId: process.env.TASK_ID_VALUE,
  branch: process.env.BRANCH_VALUE,
  startedAt: Number(process.env.STARTED_AT_VALUE),
  finishedAt: Number(process.env.FINISHED_AT_VALUE),
  commitBefore: process.env.COMMIT_BEFORE_VALUE || undefined,
  commitAfter: process.env.COMMIT_AFTER_VALUE || undefined,
  message: process.env.MESSAGE_VALUE || '',
};
const tmp = `${process.env.STATUS_PATH}.tmp-${process.pid}`;
fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
fs.renameSync(tmp, process.env.STATUS_PATH);
NODE
}

on_error() {
  local code=$?
  trap - ERR
  echo "[$(date '+%F %T')] 部署失败于步骤：$CURRENT_STEP (exit=$code)"
  write_status "failed" "自动部署失败于步骤：$CURRENT_STEP (exit=$code)"
  exit "$code"
}
trap on_error ERR

echo "============================================================"
echo "[$(date '+%F %T')] 开始自动部署 task=$TASK_ID branch=$BRANCH"
echo "仓库目录：$REPO_DIR"

write_status "running" "正在拉取代码"

CURRENT_STEP="检查 Git 仓库"
cd "$REPO_DIR"
if [ ! -d .git ]; then
  echo "当前目录不是 Git 仓库，无法 Webhook 自动更新"
  write_status "failed" "当前目录不是 Git 仓库，请改用 Git/PM2 部署模式"
  exit 1
fi

CURRENT_STEP="探测最快 GitHub 线路"
ORIGIN_URL="$(git remote get-url origin 2>/dev/null || true)"
if [ -n "${DEPLOY_GIT_CANDIDATES:-}" ]; then
  read -r -a CANDIDATES <<< "$DEPLOY_GIT_CANDIDATES"
elif [[ "$ORIGIN_URL" =~ (https://github\.com/.+)$ ]]; then
  CANONICAL_GH_URL="${BASH_REMATCH[1]}"
  CANDIDATES=(
    "https://edgeone.gh-proxy.org/$CANONICAL_GH_URL"
    "https://hk.gh-proxy.org/$CANONICAL_GH_URL"
    "https://cdn.gh-proxy.org/$CANONICAL_GH_URL"
    "https://gh-proxy.org/$CANONICAL_GH_URL"
    "https://gh-proxy.com/$CANONICAL_GH_URL"
    "$CANONICAL_GH_URL"
  )
else
  CANDIDATES=()
fi

if [ "${#CANDIDATES[@]}" -gt 0 ]; then
  SELECTED_URL=""
  for CANDIDATE in "${CANDIDATES[@]}"; do
    echo "测试线路: $CANDIDATE"
    if run_with_timeout 12 git -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=8 ls-remote --exit-code "$CANDIDATE" HEAD >/dev/null 2>&1; then
      SELECTED_URL="$CANDIDATE"
      break
    fi
  done
  if [ -z "$SELECTED_URL" ]; then
    echo "所有 GitHub 线路均无法连通（12s 超时或连接失败）"
    write_status "failed" "所有 GitHub 线路均无法连通，请检查服务器 DNS 或网络出口"
    exit 1
  fi
  if [ "$SELECTED_URL" != "$ORIGIN_URL" ]; then
    echo "切换 origin 为: $SELECTED_URL"
    git remote set-url origin "$SELECTED_URL"
  fi
fi

CURRENT_STEP="拉取远程代码"
COMMIT_BEFORE="$(git rev-parse HEAD 2>/dev/null || true)"
run_with_timeout 90 git -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=15 fetch origin "$BRANCH" --prune
git checkout -- apps/extension/public/icons/ 2>/dev/null || true
git checkout "$BRANCH"
run_with_timeout 90 git -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=15 pull --ff-only origin "$BRANCH"
COMMIT_AFTER="$(git rev-parse HEAD)"

echo "Commit: $COMMIT_BEFORE -> $COMMIT_AFTER"

if [ "$COMMIT_BEFORE" = "$COMMIT_AFTER" ]; then
  echo "代码已是最新，无需重新构建"
  write_status "success" "代码已是最新，无需重新构建或重启"
  exit 0
fi

write_status "running" "代码已更新，正在安装依赖并构建"

CURRENT_STEP="安装依赖"
pnpm install --frozen-lockfile || pnpm install

CURRENT_STEP="构建共享包、插件、后台与云服务"
pnpm build:shared
pnpm build:ext
pnpm build:cloud-admin
pnpm build:cloud-server

CURRENT_STEP="重启云服务"
if [ -n "${DEPLOY_RESTART_CMD:-}" ]; then
  echo "执行自定义重启命令：$DEPLOY_RESTART_CMD"
  bash -lc "$DEPLOY_RESTART_CMD"
  write_status "success" "自动拉取、构建和自定义重启命令全部完成"
elif command -v pm2 >/dev/null 2>&1; then
  echo "通过 PM2 重启 jjzl-douyin-cloud"
  pm2 restart jjzl-douyin-cloud --update-env || {
    pm2 start apps/cloud-server/dist/index.js --name jjzl-douyin-cloud --time
  }
  pm2 save || true
  write_status "success" "自动拉取、构建和 PM2 重启全部完成"
else
  echo "未检测到 PM2 或 DEPLOY_RESTART_CMD，构建已完成但需要手动重启服务"
  write_status "restart_required" "代码与构建已完成，请手动重启宝塔 Node 项目"
fi

echo "[$(date '+%F %T')] 自动部署完成 task=$TASK_ID"

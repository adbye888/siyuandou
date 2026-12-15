import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import type { IncomingHttpHeaders } from 'node:http';
import type { CloudDeployStatus } from '@douyin-assistant/shared';

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function verifyDeployWebhookSecret(
  rawBody: Buffer,
  headers: IncomingHttpHeaders,
  secret: string,
): boolean {
  if (!secret || secret.trim().length < 12) return false;
  const direct =
    (Array.isArray(headers['x-webhook-secret'])
      ? headers['x-webhook-secret'][0]
      : headers['x-webhook-secret']) ||
    (Array.isArray(headers['x-gitee-token']) ? headers['x-gitee-token'][0] : headers['x-gitee-token']);
  if (direct && safeEqual(String(direct).trim(), secret.trim())) return true;

  const signatureRaw = headers['x-hub-signature-256'];
  const signature = Array.isArray(signatureRaw) ? signatureRaw[0] : signatureRaw;
  if (!signature || !signature.startsWith('sha256=')) return false;
  const expected = `sha256=${createHmac('sha256', secret.trim()).update(rawBody).digest('hex')}`;
  return safeEqual(signature, expected);
}

export function readDeployStatus(dataDir: string): CloudDeployStatus {
  const statusPath = resolve(dataDir, 'deploy-status.json');
  const logPath = resolve(dataDir, 'deploy.log');
  let status: CloudDeployStatus = {
    status: 'idle',
    message: '尚未执行过 Webhook 自动部署',
  };
  if (existsSync(statusPath)) {
    try {
      status = JSON.parse(readFileSync(statusPath, 'utf8')) as CloudDeployStatus;
    } catch {
      status = { status: 'failed', message: '部署状态文件损坏' };
    }
  }
  if (existsSync(logPath)) {
    try {
      const lines = readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
      status.logTail = lines.slice(-80).join('\n');
    } catch {
      // ignore unreadable log
    }
  }
  return status;
}

export function triggerWebhookDeploy(options: {
  repoRoot: string;
  dataDir: string;
  branch: string;
  restartCommand?: string;
}): { taskId: string; scriptPath: string; logPath: string } {
  const scriptPath = resolve(options.repoRoot, 'deploy/baota/webhook-deploy.sh');
  if (!existsSync(scriptPath)) {
    throw new Error('服务器缺少 deploy/baota/webhook-deploy.sh，无法自动部署');
  }
  if (!existsSync(resolve(options.repoRoot, '.git'))) {
    throw new Error('当前服务端不是 Git 工作目录，Webhook 自动拉取仅在宝塔 Node/PM2 Git 部署模式可用');
  }

  const taskId = `deploy_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
  const statusFile = resolve(options.dataDir, 'deploy-status.json');
  const logFile = resolve(options.dataDir, 'deploy.log');
  const child = spawn('bash', [scriptPath], {
    cwd: options.repoRoot,
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      DEPLOY_TASK_ID: taskId,
      DEPLOY_BRANCH: options.branch,
      DEPLOY_REPO_DIR: options.repoRoot,
      DEPLOY_STATUS_FILE: statusFile,
      DEPLOY_LOG_FILE: logFile,
      DEPLOY_NODE_BIN_DIR: dirname(process.execPath),
      ...(options.restartCommand ? { DEPLOY_RESTART_CMD: options.restartCommand } : {}),
    },
  });
  child.unref();
  return { taskId, scriptPath, logPath: logFile };
}

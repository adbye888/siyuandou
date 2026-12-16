import React, { useCallback, useEffect, useState } from 'react';
import type { CloudDeployStatus, CloudStorageSummary } from '@douyin-assistant/shared';
import { cloudAdminApi } from '../api';

const STATUS_LABEL: Record<CloudDeployStatus['status'], string> = {
  idle: '尚未执行',
  running: '正在拉取与构建',
  success: '部署成功',
  failed: '部署失败',
  restart_required: '构建完成，等待手动重启',
};

const SERVER_COMMAND = [
  'cd /www/wwwroot/siyuandou',
  "export DEPLOY_WEBHOOK_SECRET='请换成至少12位的随机密钥'",
  "export DEPLOY_BRANCH='main'",
  "export PUBLIC_SERVER_URL='https://你的域名'",
  "# 可选：自定义重启命令",
  "# export DEPLOY_RESTART_CMD='pm2 restart jjzl-douyin-cloud --update-env'",
  'pm2 restart jjzl-douyin-cloud --update-env',
].join('\n');

const BACKUP_CRON_COMMAND = [
  'mkdir -p /www/backup/siyuandou',
  'tar -czf /www/backup/siyuandou/cloud-data-$(date +%F).tar.gz -C /www/wwwroot/siyuandou cloud-data',
  'find /www/backup/siyuandou -name "cloud-data-*.tar.gz" -mtime +30 -delete',
].join('\n');

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDateSpan(dates: string[]): string {
  if (dates.length === 0) return '暂无归档记录';
  if (dates.length === 1) return dates[0];
  return `${dates[dates.length - 1]} ~ ${dates[0]}`;
}

export function HelpView() {
  const [status, setStatus] = useState<CloudDeployStatus>({ status: 'idle' });
  const [webhookEnabled, setWebhookEnabled] = useState(false);
  const [branch, setBranch] = useState('main');
  const [loading, setLoading] = useState(false);
  const [backupSummary, setBackupSummary] = useState<CloudStorageSummary | null>(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupError, setBackupError] = useState('');
  const [copiedCron, setCopiedCron] = useState(false);

  const loadBackupSummary = useCallback(async () => {
    setBackupLoading(true);
    setBackupError('');
    try {
      const res = await cloudAdminApi.getBackupSummary();
      if (res.ok && res.summary) {
        setBackupSummary(res.summary);
      } else {
        setBackupError(res.error || '读取服务器存储统计失败');
      }
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : '读取服务器存储统计失败');
    } finally {
      setBackupLoading(false);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await cloudAdminApi.getDeployStatus();
      if (res.ok) {
        setStatus(res.status);
        setWebhookEnabled(res.webhookEnabled);
        setBranch(res.branch);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadBackupSummary();
  }, [loadStatus, loadBackupSummary]);

  const handleCopyCron = () => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(BACKUP_CRON_COMMAND).then(() => {
        setCopiedCron(true);
        window.setTimeout(() => setCopiedCron(false), 2000);
      });
    }
  };

  useEffect(() => {
    if (status.status !== 'running') return;
    const timer = window.setInterval(() => void loadStatus(), 3000);
    return () => window.clearInterval(timer);
  }, [status.status, loadStatus]);

  const webhookUrl = `${location.origin}/api/deploy/webhook`;
  const webhookTestCommand = [
    `curl -X POST '${webhookUrl}'`,
    "  -H 'Content-Type: application/json'",
    "  -H 'X-Webhook-Secret: 你的DEPLOY_WEBHOOK_SECRET'",
    "  -d '{\"ref\":\"refs/heads/main\"}'",
  ].join(' \\\n');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="grid-2">
        <div className="card">
          <strong>一、后台日常操作顺序</strong>
          <div className="help-step">
            <b>1</b>
            <span>在“员工账号管理”创建中控账号，填写真实姓名并绑定默认店铺。</span>
          </div>
          <div className="help-step">
            <b>2</b>
            <span>
              在“远程配置与提示词下发”填写默认模型通道、兜底通道、失败重试次数/间隔、API Key、模型和提示词，维护 FAQ、商品资料与暖场话术；可点击“开始测速”查看平均首字延迟、平均完整输出耗时和平均输出速度，再保存并下发。
            </span>
          </div>
          <div className="help-step">
            <b>3</b>
            <span>
              在“预配置插件与登录包”选择员工和店铺，点击“一键生成并下载预登录插件包”，把 ZIP 私发给中控。
            </span>
          </div>
          <div className="help-step">
            <b>4</b>
            <span>
              中控电脑解压 ZIP，在 Chrome/Edge 扩展管理页开启开发者模式并“加载已解压的扩展程序”，打开 douyin.com 页面后插件会自动激活登录、同步配置，并在开始前选择管理员答疑、暖场提问或双模式。
            </span>
          </div>
          <div className="help-step">
            <b>5</b>
            <span>
              在“实时监控”查看在线中控与考核；需要督导时选择目标人和提醒方式，可选醒目通知卡或顶部弹幕强提醒。
            </span>
          </div>
          <div className="help-step">
            <b>6</b>
            <span>
              在“问题分析与 AI 话术优化”查看插件自动同步的全部弹幕：可按日期、精确时间段、店铺、中控管理员、发言身份、消息分类和关键词筛选，查看时间、直播间、店铺、自动识别结果，并调用 AI 生成话术优化。
            </span>
          </div>
        </div>

        <div className="card">
          <strong>二、中控端每日使用说明</strong>
          <div className="help-step">
            <b>1</b>
            <span>先打开 <code>https://douyin.com</code> 或任意 <code>*.douyin.com</code> 子域名页面，选择本次模式后进入对应界面；双模式会分区展示答疑与暖场，填入按钮分别标注用途。</span>
          </div>
          <div className="help-step">
            <b>2</b>
            <span>确认顶部云端状态显示“在线”，店铺会自动匹配或使用后台绑定店铺。</span>
          </div>
          <div className="help-step">
            <b>3</b>
            <span>
              “管理员·答疑”模式下处理观众提问；“暖场·提问”模式处理冷场，所有填入均需人工确认后发送。
            </span>
          </div>
          <div className="help-step">
            <b>4</b>
            <span>后台下发新配置后插件会弹窗提示并自动生效，无需重新安装。</span>
          </div>
          <div className="help-step">
            <b>5</b>
            <span>收到后台强提醒时会显示非阻塞通知卡和顶部弹幕条，不会覆盖直播画面或阻断中控操作，需点击“我已知悉”关闭。</span>
          </div>
          <div className="help-step">
            <b>6</b>
            <span>插件会自动把观众提问同步给后台用于话术优化，不需要中控手动导出。</span>
          </div>
          <div className="help-step">
            <b>7</b>
            <span>
              服务器发布新版插件后，插件会自动检测并提示；点击“下载更新包”，解压覆盖原插件文件夹，再到扩展页点击“重新加载”。
            </span>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div>
            <strong>三、宝塔服务器 Webhook 自动拉取更新</strong>
            <div className="muted">
              适用于宝塔 Node 项目或 PM2 的 Git 工作目录部署：收到推送后自动 git pull、安装依赖、构建插件/后台/服务端并重启云服务。
            </div>
          </div>
          <div className="row wrap">
            <span className={`tag ${webhookEnabled ? 'ok' : 'amber'}`}>
              {webhookEnabled ? 'Webhook 已启用' : 'Webhook 未启用'}
            </span>
            <span className="tag q">监听分支：{branch}</span>
            <button className="btn" onClick={() => void loadStatus()} disabled={loading}>
              {loading ? '刷新中...' : '刷新部署状态'}
            </button>
          </div>
        </div>

        <div className="subbox">
          <strong>1. 在服务器项目目录设置环境变量并重启一次服务</strong>
          <pre className="code-block">{SERVER_COMMAND}</pre>
          <div className="muted">
            宝塔 Node 项目管理器项目请把以上变量写入项目“环境变量”配置；若使用 PM2，建议写入 ecosystem 配置或 shell 启动脚本。
          </div>
        </div>

        <div className="subbox">
          <strong>2. 在 GitHub / Gitee 仓库配置 Webhook</strong>
          <div className="muted">Payload URL：</div>
          <pre className="code-block">{webhookUrl}</pre>
          <div className="muted">
            Content type 选择 <code>application/json</code>；Secret 填写与服务器{' '}
            <code>DEPLOY_WEBHOOK_SECRET</code> 相同的值。Gitee 可把相同密钥配置到 WebHook
            密码/Token 请求头。
          </div>
          <div className="muted">
            仅推送 <code>refs/heads/{branch}</code> 会触发部署；其他分支自动忽略。脚本文件为{' '}
            <code>deploy/baota/webhook-deploy.sh</code>。
          </div>
          <div className="muted">手动测试（会真实触发一次拉取构建）：</div>
          <pre className="code-block">{webhookTestCommand}</pre>
        </div>

        <div className="subbox">
          <div className="between">
            <strong>当前部署任务状态</strong>
            <span
              className={`tag ${
                status.status === 'success'
                  ? 'ok'
                  : status.status === 'failed'
                    ? 'danger'
                    : status.status === 'running'
                      ? 'q'
                      : 'amber'
              }`}
            >
              {STATUS_LABEL[status.status]}
            </span>
          </div>
          <div className="muted">
            任务：{status.taskId || '-'} · 分支：{status.branch || branch}
            {status.startedAt ? ` · 开始：${new Date(status.startedAt).toLocaleString('zh-CN')}` : ''}
          </div>
          {status.message && <div>{status.message}</div>}
          {status.commitBefore && (
            <div className="muted">
              Commit：{status.commitBefore.slice(0, 10)}
              {status.commitAfter && status.commitAfter !== status.commitBefore
                ? ` → ${status.commitAfter.slice(0, 10)}`
                : ''}
            </div>
          )}
          {status.logTail && <pre className="code-block deploy-log">{status.logTail}</pre>}
          <div className="muted">
            Docker 部署模式不包含可拉取的 Git 工作目录，请在宿主机执行 <code>git pull</code> 后重新{' '}
            <code>docker compose up -d --build</code>。
          </div>
        </div>
      </div>

      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div>
            <strong>四、服务器永久数据归档监控与一键全量备份</strong>
            <div className="muted">
              弹幕问答、商品成交（含同日多场次累加历史）、运营大屏指标（无限追加 JSONL）、AI 话术分析及团队配置均永久留存在服务器，不再做数量裁剪。
            </div>
          </div>
          <div className="row wrap">
            <button
              className="btn"
              onClick={() => void loadBackupSummary()}
              disabled={backupLoading}
            >
              {backupLoading ? '刷新中...' : '刷新统计'}
            </button>
            <a className="btn primary" href={cloudAdminApi.getBackupDownloadUrl()} download>
              一键下载全量数据备份 (.zip)
            </a>
          </div>
        </div>

        {backupError && (
          <div className="subbox" style={{ borderColor: 'var(--tag-danger-border)' }}>
            <span style={{ color: 'var(--tag-danger-fg)' }}>{backupError}</span>
          </div>
        )}

        {backupSummary && (
          <>
            <div className="kpi-grid">
              <div className="kpi-card">
                <div className="kpi-num">{backupSummary.totalFiles}</div>
                <div>总归档文件数</div>
                <div className="muted">磁盘占用 {formatBytes(backupSummary.totalBytes)}</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-num">{backupSummary.topicsDays} 天</div>
                <div>弹幕与问答归档</div>
                <div className="muted">{formatDateSpan(backupSummary.topicsDates)}</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-num">{backupSummary.liveProductsDays} 天</div>
                <div>商品成交归档</div>
                <div className="muted">
                  多场次累加历史 {backupSummary.liveProductHistoryDays} 天 · {formatDateSpan(backupSummary.liveProductsDates)}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-num">{backupSummary.liveMetricsDays} 天</div>
                <div>运营大屏指标归档</div>
                <div className="muted">JSONL 无限追加 · {formatDateSpan(backupSummary.liveMetricsDates)}</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-num">{backupSummary.eventsDays} 天</div>
                <div>中控考核流水</div>
                <div className="muted">{formatDateSpan(backupSummary.eventsDates)}</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-num">{backupSummary.aiAnalysesCount} 份</div>
                <div>AI 分析报告</div>
                <div className="muted">永久保存 · 支持全量展开</div>
              </div>
            </div>

            <div className="subbox">
              <div className="between" style={{ flexWrap: 'wrap' }}>
                <span>
                  服务器数据目录：<code>{backupSummary.dataDir}</code>
                </span>
                <span className="muted">
                  账号 {backupSummary.usersCount} 个 · 团队配置版本 v{backupSummary.configVersion}
                </span>
              </div>
              <div className="muted">
                一键下载的 ZIP 备份包已自动排除 <code>secret.key</code>（JWT 签名密钥）与{' '}
                <code>*.tmp-*</code> 临时写入文件，包含完整恢复说明 <code>BACKUP_README.txt</code>。
              </div>
            </div>
          </>
        )}

        <div className="subbox">
          <div className="between" style={{ flexWrap: 'wrap' }}>
            <strong>宝塔计划任务每日自动备份脚本（建议每日凌晨 03:30 执行，保留近 30 天）</strong>
            <button className="btn" onClick={handleCopyCron}>
              {copiedCron ? '已复制' : '复制脚本'}
            </button>
          </div>
          <pre className="code-block">{BACKUP_CRON_COMMAND}</pre>
        </div>

        <div className="help-step">
          <b>1</b>
          <span>
            定期下载全量备份 ZIP 或配合宝塔定时任务把 <code>cloud-data/</code> 归档到对象存储/异地磁盘。
          </span>
        </div>
        <div className="help-step">
          <b>2</b>
          <span>
            首次登录后立即修改默认管理员密码；生产环境设置强随机 CLOUD_SECRET 和
            DEPLOY_WEBHOOK_SECRET。
          </span>
        </div>
        <div className="help-step">
          <b>3</b>
          <span>建议域名开启 HTTPS，这样插件使用 wss、下载包和云端消息传输都会加密。</span>
        </div>
      </div>
    </div>
  );
}

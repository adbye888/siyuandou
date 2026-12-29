import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  compareExtensionVersions,
  formatDateKey,
  formatStatusLabel,
  normalizeAdminPermissions,
  type CloudOnlineOperator,
  type CloudUserPublic,
  type ExtensionLatestInfo,
  type KpiStatusLevel,
  type KpiTargetsConfig,
  type OperatorActionEvent,
  type OperatorInspectMode,
  type OperatorInspectResult,
  type OperatorKpiReportRow,
  type OperatorKpiSummary,
  type RemoteNoticeDisplayMode,
} from '@douyin-assistant/shared';
import { cloudAdminApi } from '../api';
import { readStoredJson, writeStoredJson } from '../theme';
import { HourlyActivityChart } from './HourlyActivityChart';

type OnlineSortMode = 'stable_name' | 'idle_desc' | 'ops_desc';
const ONLINE_SORT_STORAGE_KEY = 'douyin_admin_online_sort_v1';

interface DashboardViewProps {
  currentUser: CloudUserPublic;
  users: CloudUserPublic[];
  onlineOperators: CloudOnlineOperator[];
  latestExtensionAppVersion?: string;
  latestExtensionBuildId?: string;
  latestExtension?: ExtensionLatestInfo | null;
  onOpenUserOverride: (userId: string) => void;
  onNotify: (msg: string, err?: boolean) => void;
}

const STATUS_TAG_CLASS: Record<KpiStatusLevel, string> = {
  excellent: 'ok',
  normal: 'q',
  warning: 'amber',
  slacking: 'danger',
};

function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function DashboardView({
  currentUser,
  users,
  onlineOperators,
  latestExtensionAppVersion,
  latestExtensionBuildId,
  latestExtension,
  onOpenUserOverride,
  onNotify,
}: DashboardViewProps) {
  const [date, setDate] = useState(formatDateKey);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [filterOperatorId, setFilterOperatorId] = useState('');
  const [dates, setDates] = useState<string[]>([formatDateKey()]);
  const [summary, setSummary] = useState<OperatorKpiSummary | null>(null);
  const [targets, setTargets] = useState<KpiTargetsConfig | null>(null);
  const [events, setEvents] = useState<OperatorActionEvent[]>([]);
  const [selectedRow, setSelectedRow] = useState<OperatorKpiReportRow | null>(null);
  const [noticeText, setNoticeText] = useState('');
  const [noticeTargetId, setNoticeTargetId] = useState('');
  const [noticeMode, setNoticeMode] = useState<RemoteNoticeDisplayMode>('modal');
  const [sendingNotice, setSendingNotice] = useState(false);
  const [exportingKind, setExportingKind] = useState<'kpi' | 'events' | null>(null);
  const [loading, setLoading] = useState(false);
  const [inspectLoadingKey, setInspectLoadingKey] = useState('');
  const [inspectResult, setInspectResult] = useState<OperatorInspectResult | null>(null);
  const [remindingUpgrade, setRemindingUpgrade] = useState(false);
  const [onlineSortMode, setOnlineSortMode] = useState<OnlineSortMode>(() =>
    readStoredJson<OnlineSortMode>(ONLINE_SORT_STORAGE_KEY, 'stable_name'),
  );
  const reqSeqRef = useRef(0);

  useEffect(() => {
    writeStoredJson(ONLINE_SORT_STORAGE_KEY, onlineSortMode);
  }, [onlineSortMode]);

  useEffect(() => {
    if (noticeTargetId && !onlineOperators.some((op) => op.userId === noticeTargetId)) {
      setNoticeTargetId('');
    }
  }, [onlineOperators, noticeTargetId]);

  const loadData = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const params =
        startDate || endDate
          ? { startDate: startDate || undefined, endDate: endDate || undefined, operatorId: filterOperatorId || undefined }
          : { date, operatorId: filterOperatorId || undefined };
      const [kpiRes, evRes] = await Promise.all([
        cloudAdminApi.getKpiReport(params),
        cloudAdminApi.getEvents(params),
      ]);
      if (seq !== reqSeqRef.current) return;
      if (kpiRes.ok) {
        setSummary(kpiRes.summary);
        setTargets(kpiRes.targets);
        if (kpiRes.dates?.length) setDates(kpiRes.dates);
        setSelectedRow((prev) =>
          prev ? kpiRes.summary.rows.find((r) => r.operatorId === prev.operatorId) || null : null,
        );
      } else {
        onNotify('加载业绩考核报表失败', true);
      }
      if (evRes.ok) {
        setEvents(evRes.events);
      }
    } catch (err) {
      if (seq === reqSeqRef.current) {
        onNotify(err instanceof Error ? err.message : '加载仪表盘报表失败', true);
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [date, startDate, endDate, filterOperatorId, onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleExportCsv = async (kind: 'kpi' | 'events') => {
    if (exportingKind) return;
    setExportingKind(kind);
    try {
      const res = await cloudAdminApi.downloadReportsCsv({
        kind,
        date,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        operatorId: filterOperatorId || undefined,
      });
      if (!res.ok) {
        onNotify(res.error || '导出 CSV 失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导出 CSV 失败', true);
    } finally {
      setExportingKind(null);
    }
  };

  const handleSendNotice = async () => {
    if (sendingNotice || !noticeText.trim()) return;
    setSendingNotice(true);
    try {
      const res = await cloudAdminApi.sendNotice({
        targetUserIds: noticeTargetId ? [noticeTargetId] : undefined,
        message: noticeText.trim(),
        level: 'warning',
        displayMode: noticeMode,
      });
      if (res.ok) {
        setNoticeText('');
        onNotify(`已向 ${res.sentCount} 个在线客户端弹窗督导提醒`);
      } else {
        onNotify(res.error || '发送失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '发送实时提醒失败', true);
    } finally {
      setSendingNotice(false);
    }
  };

  const handleInspectOperator = async (
    op: { userId: string; displayName: string },
    mode: OperatorInspectMode,
  ) => {
    const key = `${op.userId}:${mode}`;
    setInspectLoadingKey(key);
    try {
      const res = await cloudAdminApi.inspectOnlineOperator(op.userId, mode);
      if (res.ok && res.result) {
        setInspectResult(res.result);
      } else {
        onNotify(res.error || `获取「${op.displayName}」画面/标签失败`, true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `获取「${op.displayName}」画面/标签失败`, true);
    } finally {
      setInspectLoadingKey('');
    }
  };

  const sortedOnlineOperators = useMemo(() => {
    const list = [...onlineOperators];
    if (onlineSortMode === 'idle_desc') {
      return list.sort(
        (a, b) =>
          b.idleSeconds - a.idleSeconds ||
          a.displayName.localeCompare(b.displayName, 'zh-CN'),
      );
    }
    if (onlineSortMode === 'ops_desc') {
      return list.sort(
        (a, b) =>
          b.sessionOps - a.sessionOps ||
          a.displayName.localeCompare(b.displayName, 'zh-CN'),
      );
    }
    return list.sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, 'zh-CN') ||
        a.username.localeCompare(b.username) ||
        a.userId.localeCompare(b.userId),
    );
  }, [onlineOperators, onlineSortMode]);

  const slackingLimitSec = Math.max(120, (targets?.slackingIdleMinutes || 10) * 60);
  const callerPerms = normalizeAdminPermissions(currentUser.adminPermissions, currentUser.isSuperAdmin);
  const effectiveLatestAppVersion = latestExtension?.appVersion || latestExtensionAppVersion || '';
  const effectiveLatestBuildId = latestExtension?.buildId || latestExtensionBuildId || '';
  const extensionOperators = onlineOperators.filter((op) => op.clientType !== 'workbench');
  const outdatedExtensionOperators = extensionOperators.filter(
    (op) =>
      compareExtensionVersions({
        clientType: op.clientType,
        clientAppVersion: op.appVersion,
        clientBuildId: op.buildId,
        latest: latestExtension,
        latestAppVersion: effectiveLatestAppVersion,
        latestBuildId: effectiveLatestBuildId,
      }).isOutdated,
  );
  const extensionOutdatedCount = outdatedExtensionOperators.length;
  const extensionUpToDateCount = extensionOperators.length - extensionOutdatedCount;

  const handleRemindUpgrade = async (targets: CloudOnlineOperator[]) => {
    const targetUserIds = [...new Set(targets.map((item) => item.userId).filter(Boolean))];
    if (targetUserIds.length === 0) return;
    setRemindingUpgrade(true);
    try {
      const versionLabel = effectiveLatestAppVersion ? `v${effectiveLatestAppVersion}` : '最新版';
      const revLabel = latestExtension ? ` #${latestExtension.revision}` : '';
      const res = await cloudAdminApi.sendNotice({
        targetUserIds,
        level: 'warning',
        displayMode: 'modal',
        message: `检测到您的中控插件不是最新版（服务器最新 ${versionLabel}${revLabel}），请向管理员领取最新预配置插件 ZIP，解压覆盖原目录并在 chrome://extensions 点击“重新加载”。`,
      });
      if (res.ok) {
        onNotify(`已向 ${res.sentCount} 个在线客户端发送升级弹窗提醒`);
      } else {
        onNotify(res.error || '发送升级提醒失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '发送升级提醒失败', true);
    } finally {
      setRemindingUpgrade(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top KPI Cards */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-num tone-emerald">
            {onlineOperators.length}
          </div>
          <div className="muted">当前在线中控人数</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{summary?.totalOps ?? 0}</div>
          <div className="muted">筛选时段总有效操作</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num tone-amber">
            {summary?.totalWarmups ?? 0}
          </div>
          <div className="muted">暖场发言次数</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num tone-blue">{summary?.totalReplies ?? 0}</div>
          <div className="muted">答疑回复次数</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">
            {summary?.avgResponseSec ? `${summary.avgResponseSec}s` : '-'}
          </div>
          <div className="muted">平均回答响应速度</div>
        </div>
        <div className="kpi-card">
          <div
            className={`kpi-num ${(summary?.slackingOperators ?? 0) > 0 ? 'tone-danger' : 'tone-emerald'}`}
          >
            {summary?.slackingOperators ?? 0}
          </div>
          <div className="muted">偷懒 / 空窗预警人数</div>
        </div>
      </div>

      {/* Live Online Monitor + Quick Notice */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div className="row wrap">
            <strong>实时在线中控监控墙（自动监测是否长时间未操作 / 偷懒）</strong>
            {effectiveLatestAppVersion && (
              <span className="tag q">
                服务器最新插件 v{effectiveLatestAppVersion}
                {latestExtension ? ` · 构建 #${latestExtension.revision}` : ''}
                {effectiveLatestBuildId ? ` (${effectiveLatestBuildId.slice(0, 8)})` : ''}
                {latestExtension
                  ? ` · ${new Date(latestExtension.builtAt).toLocaleString('zh-CN', { hour12: false })}`
                  : ''}
              </span>
            )}
            {extensionOperators.length > 0 && (
              <span className={`tag ${extensionOutdatedCount > 0 ? 'amber' : 'ok'}`}>
                在线插件：最新 {extensionUpToDateCount} 人 / 待更新 {extensionOutdatedCount} 人
              </span>
            )}
            {outdatedExtensionOperators.length > 0 && (
              <button
                type="button"
                className="btn amber"
                disabled={remindingUpgrade}
                onClick={() => void handleRemindUpgrade(outdatedExtensionOperators)}
              >
                {remindingUpgrade
                  ? '发送中...'
                  : `一键弹窗提醒待更新员工升级 (${outdatedExtensionOperators.length}人)`}
              </button>
            )}
          </div>
          <div className="row wrap">
            <select
              className="select"
              style={{ width: 175 }}
              value={onlineSortMode}
              onChange={(e) => setOnlineSortMode(e.target.value as OnlineSortMode)}
              title="默认按姓名固定排序，避免心跳刷新导致人员位置上下跳动"
            >
              <option value="stable_name">排序：按姓名固定(不跳动)</option>
              <option value="idle_desc">排序：按空闲从长到短</option>
              <option value="ops_desc">排序：按本场操作最多</option>
            </select>
            <select
              className="select"
              style={{ width: 150 }}
              value={noticeTargetId}
              onChange={(e) => setNoticeTargetId(e.target.value)}
            >
              <option value="">发给全部在线中控</option>
              {sortedOnlineOperators.map((o) => (
                <option key={o.userId} value={o.userId}>
                  只发给：{o.displayName}
                </option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 145 }}
              value={noticeMode}
              onChange={(e) => setNoticeMode(e.target.value as RemoteNoticeDisplayMode)}
              title="在线中控收到提醒时的展示方式"
            >
              <option value="modal">醒目弹窗提醒</option>
              <option value="fullscreen_danmaku">顶部弹幕强提醒（不遮挡操作）</option>
              <option value="toast">普通顶部提示</option>
            </select>
            <input
              className="input"
              style={{ width: 240 }}
              placeholder="输入督导提醒（如：公屏静默了请及时暖场）"
              value={noticeText}
              onChange={(e) => setNoticeText(e.target.value)}
            />
            <button
              type="button"
              className="btn amber"
              disabled={sendingNotice || !noticeText.trim()}
              onClick={() => void handleSendNotice()}
            >
              {sendingNotice ? '发送中...' : '发送实时提醒'}
            </button>
          </div>
        </div>

        {onlineOperators.length === 0 ? (
          <div className="muted">暂无员工客户端在线。员工在插件或本地工作台登录云端账号后会立即出现在此处。</div>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="实时在线中控监控表">
            <table className="tbl">
              <thead>
              <tr>
                <th>员工</th>
                <th>客户端</th>
                <th>客户端版本</th>
                <th>所在直播间 & 店铺</th>
                <th>当前模式</th>
                <th>本场操作 (暖场 / 答疑)</th>
                <th>已空闲时长</th>
                <th>活跃状态</th>
                <th>远程操控</th>
              </tr>
            </thead>
            <tbody>
              {sortedOnlineOperators.map((op) => {
                const isIdleAlert = op.idleSeconds >= slackingLimitSec;
                const versionComp = compareExtensionVersions({
                  clientType: op.clientType,
                  clientAppVersion: op.appVersion,
                  clientBuildId: op.buildId,
                  latest: latestExtension,
                  latestAppVersion: effectiveLatestAppVersion,
                  latestBuildId: effectiveLatestBuildId,
                });
                const versionTagClass =
                  versionComp.status === 'latest'
                    ? 'ok'
                    : versionComp.status === 'legacy'
                      ? 'danger'
                      : versionComp.status === 'outdated'
                        ? 'amber'
                        : '';
                return (
                  <tr key={`${op.userId}_${op.clientType}`}>
                    <td>
                      <strong>{op.displayName}</strong>
                      <div className="muted">{op.username}</div>
                    </td>
                    <td>
                      <span className="tag">
                        {op.clientType === 'extension' ? 'Chrome 插件' : '本地工作台'}
                      </span>
                    </td>
                    <td>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <strong>
                          {op.appVersion && op.appVersion !== 'unknown'
                            ? `v${op.appVersion.replace(/^v/i, '')}`
                            : op.clientType === 'workbench'
                              ? '工作台'
                              : '旧版插件'}
                        </strong>
                        <span className={`tag ${versionTagClass}`}>{versionComp.label}</span>
                      </div>
                      <div className="muted">
                        {op.clientType === 'workbench'
                          ? '桌面工作台'
                          : op.buildId && op.buildId !== 'dev'
                            ? `构建 ${op.buildId.slice(0, 8)} · ${versionComp.gapText}`
                            : versionComp.gapText}
                      </div>
                    </td>
                    <td>
                      <div>{op.roomTitle || '待连直播间'}</div>
                      <div className="muted">{op.storeName}</div>
                    </td>
                    <td>
                      <span
                        className={`tag ${
                          op.roleMode === 'warmup'
                            ? 'amber'
                            : op.roleMode === 'dual'
                              ? 'ok'
                              : 'q'
                        }`}
                      >
                        {op.roleMode === 'warmup'
                          ? '暖场 · 提问'
                          : op.roleMode === 'dual'
                            ? '双模式'
                            : '管理员 · 答疑'}
                      </span>
                    </td>
                    <td>
                      <strong>{op.sessionOps}</strong> 次（暖场 {op.sessionWarmups} · 答疑{' '}
                      {op.sessionReplies}）
                      {op.lastActionText && (
                        <div className="muted">最近：{op.lastActionText.slice(0, 22)}</div>
                      )}
                    </td>
                    <td>
                      <strong className={`tabular-nums ${isIdleAlert ? 'tone-danger' : 'tone-emerald'}`}>
                        {Math.floor(op.idleSeconds / 60)}分{op.idleSeconds % 60}秒
                      </strong>
                    </td>
                    <td>
                      <span className={`tag ${isIdleAlert ? 'danger' : 'ok'}`}>
                        {isIdleAlert ? '疑似空闲超时' : '活跃值班中'}
                      </span>
                    </td>
                    <td>
                      <div className="row wrap">
                        {op.clientType === 'extension' && (
                          <>
                            {callerPerms.canInspectScreen && callerPerms.canInspectTabs && (
                              <button
                                type="button"
                                className="btn amber"
                                disabled={Boolean(inspectLoadingKey)}
                                onClick={() => void handleInspectOperator(op, 'both')}
                                title="获取员工浏览器抖音页面截图与抖音标签页"
                              >
                                {inspectLoadingKey === `${op.userId}:both`
                                  ? '抓屏中...'
                                  : '看画面/标签'}
                              </button>
                            )}
                            {callerPerms.canInspectScreen && !callerPerms.canInspectTabs && (
                              <button
                                type="button"
                                className="btn amber"
                                disabled={Boolean(inspectLoadingKey)}
                                onClick={() => void handleInspectOperator(op, 'screen')}
                                title="仅获取员工抖音页面当前可见画面"
                              >
                                {inspectLoadingKey === `${op.userId}:screen`
                                  ? '抓屏中...'
                                  : '看抖音画面'}
                              </button>
                            )}
                            {callerPerms.canInspectTabs && (
                              <button
                                type="button"
                                className="btn"
                                disabled={Boolean(inspectLoadingKey)}
                                onClick={() => void handleInspectOperator(op, 'tabs')}
                                title="仅读取员工浏览器打开的抖音网页标签"
                              >
                                {inspectLoadingKey === `${op.userId}:tabs` ? '获取中...' : '仅看标签'}
                              </button>
                            )}
                            {!callerPerms.canInspectScreen && !callerPerms.canInspectTabs && (
                              <span
                                className="muted"
                                title="请联系超级管理员在“员工账号管理”中开通巡检权限"
                              >
                                未授权巡检
                              </span>
                            )}
                          </>
                        )}
                        <button
                          className="btn primary"
                          onClick={() => onOpenUserOverride(op.userId)}
                        >
                          远程调配置
                        </button>
                        {versionComp.isOutdated && (
                          <button
                            type="button"
                            className="btn amber"
                            disabled={remindingUpgrade}
                            onClick={() => void handleRemindUpgrade([op])}
                          >
                            提醒升级
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {/* Filters & KPI Table */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <strong>中控员工业绩与偷懒考核报表</strong>
          <div className="row wrap">
            <select
              className="select"
              style={{ width: 135 }}
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                setStartDate('');
                setEndDate('');
              }}
            >
              {dates.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <input
              className="input"
              style={{ width: 130 }}
              type="date"
              title="开始日期(可选范围查询)"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
            <span className="muted">至</span>
            <input
              className="input"
              style={{ width: 130 }}
              type="date"
              title="结束日期"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
            <select
              className="select"
              style={{ width: 145 }}
              value={filterOperatorId}
              onChange={(e) => setFilterOperatorId(e.target.value)}
            >
              <option value="">全部中控员工</option>
              {users
                .filter((u) => u.role === 'operator' || u.id === filterOperatorId)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName} ({u.username})
                  </option>
                ))}
            </select>
            <button className="btn" onClick={() => void loadData()} disabled={loading}>
              {loading ? '刷新中...' : '刷新报表'}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={exportingKind !== null}
              onClick={() => void handleExportCsv('kpi')}
            >
              {exportingKind === 'kpi' ? '导出中...' : '导出考核 CSV'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={exportingKind !== null}
              onClick={() => void handleExportCsv('events')}
            >
              {exportingKind === 'events' ? '导出中...' : '导出操作流水 CSV'}
            </button>
          </div>
        </div>

        <div className="table-scroll" tabIndex={0} role="region" aria-label="中控业绩考核报表">
          <table className="tbl">
            <thead>
              <tr>
                <th>员工姓名</th>
              <th>场次数</th>
              <th>在线时长</th>
              <th>总操作</th>
              <th>暖场提问</th>
              <th>观众答疑</th>
              <th>AI 辅助</th>
              <th>每小时频率</th>
              <th>平均响应</th>
              <th>最长空窗</th>
              <th>考核结论</th>
              <th>明细</th>
            </tr>
          </thead>
          <tbody>
            {(summary?.rows || []).length === 0 ? (
              <tr>
                <td colSpan={12} className="muted">
                  该日期/筛选条件下暂无中控操作流水。
                </td>
              </tr>
            ) : (
              summary!.rows.map((r) => (
                <tr key={r.operatorId}>
                  <td>
                    <strong>{r.operatorName}</strong>
                  </td>
                  <td>{r.sessionCount} 场</td>
                  <td>{r.onlineMinutes} 分钟</td>
                  <td>
                    <strong>{r.totalOps}</strong>
                  </td>
                  <td className="tone-amber tabular-nums">{r.warmupCount}</td>
                  <td className="tone-blue tabular-nums">{r.replyCount}</td>
                  <td>{r.aiAssistCount}</td>
                  <td>{r.opsPerHour}/h</td>
                  <td>{r.avgResponseSec ? `${r.avgResponseSec}s` : '-'}</td>
                  <td>
                    {r.maxIdleGapMinutes} 分钟
                    {r.slackingAlertCount > 0 && (
                      <div className="muted tone-danger">
                        超时 {r.slackingAlertCount} 次
                      </div>
                    )}
                  </td>
                  <td>
                    <span className={`tag ${STATUS_TAG_CLASS[r.status]}`}>
                      {formatStatusLabel(r.status)}
                    </span>
                  </td>
                    <td>
                      <button className="btn" onClick={() => setSelectedRow(r)}>
                        查看场次
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected operator session breakdown */}
      {selectedRow && (
        <div className="card">
          <div className="between">
            <strong>
              「{selectedRow.operatorName}」单场直播与考核明细 ({selectedRow.sessions.length} 场)
            </strong>
            <button className="btn" onClick={() => setSelectedRow(null)}>
              关闭明细
            </button>
          </div>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="员工单场考核明细">
            <table className="tbl">
              <thead>
                <tr>
                  <th>直播间 & 店铺</th>
                <th>时段</th>
                <th>在线</th>
                <th>总操作</th>
                <th>暖场 / 答疑 / 快捷</th>
                <th>每小时</th>
                <th>最长空窗</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {selectedRow.sessions.map((s) => (
                <tr key={s.sessionId}>
                  <td>
                    <div>{s.roomTitle}</div>
                    <div className="muted">{s.storeName}</div>
                  </td>
                  <td className="muted">
                    {formatClock(s.startedAt)} ~ {formatClock(s.endedAt)}
                  </td>
                  <td>{s.onlineMinutes}m</td>
                  <td>
                    <strong>{s.totalOps}</strong>
                  </td>
                  <td>
                    暖 {s.warmupCount} / 答 {s.replyCount} / 捷 {s.scriptCount}
                  </td>
                  <td>{s.opsPerHour}/h</td>
                  <td>{s.maxIdleGapMinutes}m</td>
                    <td>
                      <span className={`tag ${STATUS_TAG_CLASS[s.status]}`}>
                        {formatStatusLabel(s.status)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Hourly Activity Distribution & Recent Event Stream */}
      <div className="grid-2">
        <div className="card">
          <HourlyActivityChart hourly={summary?.hourlyBreakdown || []} />
        </div>

        <div className="card">
          <div className="between">
            <strong>最近操作流水 ({events.length} 条)</strong>
          </div>
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label="最近操作流水"
            style={{ maxHeight: 240, overflow: 'auto' }}
          >
            <table className="tbl">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>员工</th>
                  <th>动作</th>
                  <th>内容摘要</th>
                </tr>
              </thead>
              <tbody>
                {events.slice(0, 40).map((ev) => (
                  <tr key={ev.id}>
                    <td className="muted">{formatClock(ev.timestamp)}</td>
                    <td>{ev.operatorName}</td>
                    <td>
                      <span className="tag">{ev.actionType}</span>
                    </td>
                    <td>
                      {ev.textPreview || ev.commentText || '-'}
                      {typeof ev.responseLatencyMs === 'number' && ev.responseLatencyMs > 0 && (
                        <span className="muted"> ({Math.round(ev.responseLatencyMs / 1000)}s响应)</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {inspectResult && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.currentTarget === e.target) setInspectResult(null);
          }}
        >
          <div className="modal-card inspect-modal" role="dialog" aria-modal="true">
            <div className="modal-head">
              <div>
                <strong>
                  「{inspectResult.displayName || inspectResult.userId}」浏览器画面与标签巡检
                </strong>
                <div className="muted">
                  采集时间：{new Date(inspectResult.capturedAt).toLocaleString('zh-CN', { hour12: false })}
                </div>
              </div>
              <div className="row wrap">
                {callerPerms.canInspectScreen && (
                  <button
                    type="button"
                    className="btn amber"
                    disabled={Boolean(inspectLoadingKey)}
                    onClick={() =>
                      void handleInspectOperator(
                        {
                          userId: inspectResult.userId,
                          displayName: inspectResult.displayName || inspectResult.userId,
                        },
                        callerPerms.canInspectTabs ? 'both' : 'screen',
                      )
                    }
                  >
                    {inspectLoadingKey === `${inspectResult.userId}:both` ||
                    inspectLoadingKey === `${inspectResult.userId}:screen`
                      ? '刷新中...'
                      : callerPerms.canInspectTabs
                        ? '刷新画面与标签'
                        : '刷新抖音画面'}
                  </button>
                )}
                {callerPerms.canInspectTabs && (
                  <button
                    type="button"
                    className="btn"
                    disabled={Boolean(inspectLoadingKey)}
                    onClick={() =>
                      void handleInspectOperator(
                        {
                          userId: inspectResult.userId,
                          displayName: inspectResult.displayName || inspectResult.userId,
                        },
                        'tabs',
                      )
                    }
                  >
                    {inspectLoadingKey === `${inspectResult.userId}:tabs` ? '获取中...' : '仅刷新标签'}
                  </button>
                )}
                <button type="button" className="btn" onClick={() => setInspectResult(null)}>
                  关闭
                </button>
              </div>
            </div>

            <div className="row wrap">
              <span className="tag q">打开标签 {inspectResult.totalTabCount} 个</span>
              <span className="tag ok">抖音相关 {inspectResult.douyinTabCount} 个</span>
              <span className={`tag ${inspectResult.nonWorkTabCount > 0 ? 'amber' : 'ok'}`}>
                非工作网页 {inspectResult.nonWorkTabCount} 个
              </span>
              {inspectResult.douyinOnly && (
                <span className="tag ok">
                  🔒 仅限抖音页面（已自动屏蔽 {inspectResult.maskedTabCount ?? 0} 个非抖音标签）
                </span>
              )}
              {inspectResult.activeTabTitle && (
                <span className="tag">当前窗口激活：{inspectResult.activeTabTitle}</span>
              )}
            </div>

            {inspectResult.note && <div className="muted">{inspectResult.note}</div>}

            {inspectResult.screenshotBlocked && (
              <div className="subbox editing">
                🚫 已自动屏蔽非抖音页面画面：
                {inspectResult.screenshotError || '非抖音网页禁止查看'}
              </div>
            )}

            {inspectResult.screenshotDataUrl && (
              <div className="inspect-screenshot-wrap">
                <div className="between" style={{ flexWrap: 'wrap' }}>
                  <strong>当前可见网页画面</strong>
                  <a
                    className="btn"
                    href={inspectResult.screenshotDataUrl}
                    download={`inspect-${inspectResult.displayName || inspectResult.userId}.jpg`}
                  >
                    下载原图
                  </a>
                </div>
                <img
                  className="inspect-screenshot-img"
                  src={inspectResult.screenshotDataUrl}
                  alt="员工当前浏览器可见标签页截图"
                />
              </div>
            )}

            {!inspectResult.screenshotBlocked && inspectResult.screenshotError && (
              <div className="banner-toast err" style={{ margin: 0 }}>
                <span>{inspectResult.screenshotError}</span>
              </div>
            )}

            <div
              className="table-scroll"
              tabIndex={0}
              role="region"
              aria-label="员工网页标签明细"
              style={{ maxHeight: 300, overflow: 'auto' }}
            >
              <table className="tbl">
                <thead>
                  <tr>
                    <th>状态</th>
                    <th>网页标题</th>
                    <th>域名</th>
                    <th>完整地址（已脱敏）</th>
                  </tr>
                </thead>
                <tbody>
                  {inspectResult.tabs.map((tab, idx) => (
                    <tr key={`${tab.id ?? idx}_${tab.url}`}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div className="row wrap" style={{ gap: 4 }}>
                          {tab.active && <span className="tag q">当前激活</span>}
                          <span className={`tag ${tab.isWorkRelated ? 'ok' : 'amber'}`}>
                            {tab.isDouyin ? '抖音' : tab.isWorkRelated ? '工作' : '非工作网页'}
                          </span>
                          {tab.audible && <span className="tag danger">播放声音</span>}
                        </div>
                      </td>
                      <td>{tab.title}</td>
                      <td className="muted">{tab.domain}</td>
                      <td className="muted" style={{ wordBreak: 'break-all' }}>
                        {tab.url}
                      </td>
                    </tr>
                  ))}
                  {inspectResult.tabs.length === 0 && (
                    <tr>
                      <td colSpan={4} className="muted">
                        未读取到打开的浏览器标签。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatDateKey,
  formatStatusLabel,
  type AssistantStateBundle,
  type CloudClientStatus,
  type KpiStatusLevel,
  type OperatorActionEvent,
  type OperatorKpiSummary,
} from '@douyin-assistant/shared';
import { api } from '../api';

interface KpiViewProps {
  state: AssistantStateBundle;
  cloudStatus: CloudClientStatus | null;
  liveEventsCount: number;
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

export function KpiView({ state, cloudStatus, liveEventsCount, onNotify }: KpiViewProps) {
  const [date, setDate] = useState(formatDateKey);
  const [dates, setDates] = useState<string[]>([formatDateKey()]);
  const [summary, setSummary] = useState<OperatorKpiSummary | null>(null);
  const [events, setEvents] = useState<OperatorActionEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const reqSeqRef = useRef(0);
  const prevLiveEventsRef = useRef(liveEventsCount);

  const loadKpi = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const res = await api.getKpiSummary({ date });
      if (seq !== reqSeqRef.current) return;
      if (res.ok) {
        setSummary(res.summary);
        setEvents(res.events || []);
        if (res.dates?.length) setDates(res.dates);
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      onNotify(err instanceof Error ? `读取考核数据失败：${err.message}` : '读取考核数据失败', true);
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [date, onNotify]);

  useEffect(() => {
    void loadKpi();
  }, [loadKpi]);

  useEffect(() => {
    if (liveEventsCount === prevLiveEventsRef.current) return;
    prevLiveEventsRef.current = liveEventsCount;
    if (date !== formatDateKey()) return;
    const timer = window.setTimeout(() => {
      void loadKpi();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [liveEventsCount, date, loadKpi]);

  const firstRow = summary?.rows[0];
  const maxHourlyTotal = Math.max(1, ...(summary?.hourlyBreakdown || []).map((h) => h.total));

  return (
    <div className="page-scroll">
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <div className="row wrap">
          <select
            className="select"
            style={{ width: 150 }}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          >
            {dates.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <button className="btn" onClick={() => void loadKpi()} disabled={loading}>
            {loading ? '刷新中...' : '刷新考核数据'}
          </button>
          <a className="btn primary" href={`/api/kpi/export?date=${encodeURIComponent(date)}&kind=kpi`} download>
            导出考核汇总 CSV
          </a>
          <a className="btn" href={`/api/kpi/export?date=${encodeURIComponent(date)}&kind=events`} download>
            导出操作流水 CSV
          </a>
        </div>

        <div className="row wrap">
          <span className="tag q">
            当前操作人：{cloudStatus?.user?.displayName || state.cloudConfig?.displayName || '本地中控'}
          </span>
          {cloudStatus?.loggedIn ? (
            <>
              <span className={`tag ${cloudStatus.connected ? 'ok' : 'amber'}`}>
                {cloudStatus.connected ? '● 已实时同步至老板后台' : '○ 离线缓存待传'}
              </span>
              {cloudStatus.user?.role === 'admin' && (
                <a
                  className="btn amber"
                  href={cloudStatus.serverUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  打开老板云端后台 ↗
                </a>
              )}
            </>
          ) : (
            <span className="muted">在【设置 → 团队云端与登录】绑定员工账号即可自动上报老板后台</span>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-num">{summary?.totalOps ?? 0}</div>
          <div className="muted">今日总有效操作</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num" style={{ color: '#fbbf24' }}>
            {summary?.totalWarmups ?? 0}
          </div>
          <div className="muted">暖场发言次数</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num" style={{ color: '#4ade80' }}>
            {summary?.totalReplies ?? 0}
          </div>
          <div className="muted">观众答疑次数</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{summary?.totalAiAssists ?? 0}</div>
          <div className="muted">AI 智能起草次数</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{firstRow ? `${firstRow.opsPerHour}/h` : '0/h'}</div>
          <div className="muted">平均每小时互动频率</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">
            {summary?.avgResponseSec ? `${summary.avgResponseSec}s` : '-'}
          </div>
          <div className="muted">答疑平均响应耗时</div>
        </div>
      </div>

      {/* Per-operator / session summary */}
      <div className="card">
        <strong>中控业绩与防偷懒状态明细（含多账号/单场直播统计）</strong>
        <table className="tbl">
          <thead>
            <tr>
              <th>员工姓名</th>
              <th>场次</th>
              <th>在线时长</th>
              <th>总操作</th>
              <th>暖场</th>
              <th>答疑</th>
              <th>快捷话术</th>
              <th>AI辅助</th>
              <th>每小时频率</th>
              <th>最长无操作空窗</th>
              <th>考核结论</th>
            </tr>
          </thead>
          <tbody>
            {(summary?.rows || []).length === 0 ? (
              <tr>
                <td colSpan={11} className="muted">
                  今日尚无操作统计（填入直播间话术、答疑或触发 AI 起草后会自动记录并同步）。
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
                  <td style={{ color: '#fbbf24' }}>{r.warmupCount}</td>
                  <td style={{ color: '#4ade80' }}>{r.replyCount}</td>
                  <td>{r.scriptCount}</td>
                  <td>{r.aiAssistCount}</td>
                  <td>{r.opsPerHour}/h</td>
                  <td>
                    {r.maxIdleGapMinutes} 分钟
                    {r.slackingAlertCount > 0 && (
                      <span className="tag amber" style={{ marginLeft: 6 }}>
                        超时 {r.slackingAlertCount} 次
                      </span>
                    )}
                  </td>
                  <td>
                    <span className={`tag ${STATUS_TAG_CLASS[r.status]}`}>
                      {formatStatusLabel(r.status)}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Hourly breakdown & recent action logs */}
      <div className="grid-3" style={{ flex: 'none', gridTemplateColumns: '1fr 1fr' }}>
        <div className="card">
          <strong>24 小时互动节奏分布</strong>
          <div className="hourly-chart">
            {(summary?.hourlyBreakdown || []).map((b, idx) => {
              const pct = Math.round((b.total / maxHourlyTotal) * 100);
              return (
                <div
                  key={b.hour}
                  className="hourly-col"
                  title={`${b.hour}：共 ${b.total}（暖场 ${b.warmups} · 答疑 ${b.replies}）`}
                >
                  <div
                    className="hourly-bar"
                    style={{ height: `${Math.max(4, pct)}%`, opacity: b.total > 0 ? 1 : 0.18 }}
                  />
                  <span className="hourly-lbl">{idx % 3 === 0 ? idx : ''}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="card">
          <strong>本机操作审计流水 ({events.length} 条)</strong>
          <div style={{ maxHeight: 210, overflowY: 'auto' }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>动作</th>
                  <th>直播间</th>
                  <th>内容摘要</th>
                </tr>
              </thead>
              <tbody>
                {events.slice(0, 60).map((e) => (
                  <tr key={e.id}>
                    <td className="muted">{formatClock(e.timestamp)}</td>
                    <td>
                      <span className="tag">{e.actionType}</span>
                    </td>
                    <td className="muted">{e.roomTitle || e.roomId}</td>
                    <td>{e.textPreview || e.commentText || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

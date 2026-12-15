import React, { useMemo } from 'react';
import { summarizeLlmMetrics, type LlmLogEntry } from '@douyin-assistant/shared';

interface LogsViewProps {
  logs: LlmLogEntry[];
  onRefresh: () => void;
  onClear: () => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function LogsView({ logs, onRefresh, onClear }: LogsViewProps) {
  const metrics = useMemo(() => summarizeLlmMetrics(logs), [logs]);

  return (
    <div className="page-scroll">
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-num">{metrics.avgTtftMs ? `${metrics.avgTtftMs}ms` : '-'}</div>
          <div className="muted">平均首字耗时 (TTFT)</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num" style={{ color: '#4ade80' }}>
            {metrics.avgTokensPerSec ? `${metrics.avgTokensPerSec}` : '-'}
          </div>
          <div className="muted">平均输出速度 (tok/s)</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{metrics.successRate}%</div>
          <div className="muted">
            请求成功率 ({metrics.successCount}/{metrics.totalRequests})
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{metrics.avgLatencyMs ? `${metrics.avgLatencyMs}ms` : '-'}</div>
          <div className="muted">平均总耗时</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{metrics.totalCompletionTokens}</div>
          <div className="muted">累计输出 Tokens</div>
        </div>
      </div>

      <div className="card">
        <div className="between">
          <strong>AI 请求测速与协议头排错日志（最近 50 条 · API Key 已脱敏）</strong>
          <div className="row">
            <button className="btn" onClick={onRefresh}>
              刷新
            </button>
            <button className="btn danger" onClick={onClear}>
              清空日志
            </button>
          </div>
        </div>
        <table className="tbl">
          <thead>
            <tr>
              <th>时间</th>
              <th>类型</th>
              <th>模型 & 接口</th>
              <th>状态 / 总耗时</th>
              <th>首字 / 输出速度</th>
              <th>思考模式</th>
              <th>请求头（脱敏）</th>
              <th>返回预览 / 思考摘录 / 错误详情</th>
            </tr>
          </thead>
          <tbody>
            {logs.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  暂无请求日志
                </td>
              </tr>
            )}
            {logs.map((l) => (
              <tr key={l.id}>
                <td>{formatTime(l.timestamp)}</td>
                <td>
                  <span className="tag">{l.kind}</span>
                </td>
                <td>
                  <div>{l.model}</div>
                  <div className="muted">{l.url}</div>
                </td>
                <td>
                  <span className={`tag ${l.ok ? 'ok' : ''}`}>
                    {l.ok ? 'OK' : 'FAIL'} · {l.status || 'ERR'} · {l.latencyMs}ms
                  </span>
                </td>
                <td>
                  <div>
                    {l.ttftMs ? `首字 ${l.ttftMs}ms` : '首字 -'} ·{' '}
                    {l.tokensPerSec ? `${l.tokensPerSec} tok/s` : '- tok/s'}
                  </div>
                  <div className="muted">
                    {l.completionTokens ?? 0} tok{l.tokensEstimated ? '(估)' : ''} ·{' '}
                    {l.streamed ? 'SSE' : 'JSON'}
                  </div>
                </td>
                <td>
                  <span className={`tag ${l.thinkingEnabled ? 'amber' : ''}`}>
                    {l.thinkingEnabled ? '思考开' : '思考关'}
                  </span>
                  {l.finishReason && <div className="muted">{l.finishReason}</div>}
                </td>
                <td>
                  <pre className="pre-diag" style={{ maxHeight: 90 }}>
                    {JSON.stringify(l.redactedHeaders, null, 2)}
                  </pre>
                </td>
                <td>
                  {l.error ? (
                    <span style={{ color: '#fca5a5' }}>{l.error}</span>
                  ) : (
                    <span>{l.preview || '-'}</span>
                  )}
                  {l.reasoningPreview && (
                    <div className="muted" style={{ marginTop: 4 }}>
                      思考摘录：{l.reasoningPreview}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import { readStoredJson, writeStoredJson } from '../theme';

export interface HourlyActivityBucket {
  hour: string;
  total: number;
  warmups: number;
  replies: number;
}

type HourlyChartMode = 'stacked' | 'warmups' | 'replies';

interface HourlyChartPrefs {
  mode: HourlyChartMode;
  showValues: boolean;
}

const DASHBOARD_HOURLY_PREFS_KEY = 'douyin_admin_dashboard_chart_prefs_v1';

interface HourlyActivityChartProps {
  hourly: HourlyActivityBucket[];
}

export function HourlyActivityChart({ hourly }: HourlyActivityChartProps) {
  const [prefs, setPrefs] = useState<HourlyChartPrefs>(() =>
    readStoredJson<HourlyChartPrefs>(DASHBOARD_HOURLY_PREFS_KEY, {
      mode: 'stacked',
      showValues: true,
    }),
  );
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    writeStoredJson(DASHBOARD_HOURLY_PREFS_KEY, prefs);
  }, [prefs]);

  const normalized = useMemo(() => {
    if (hourly.length > 0) return hourly;
    return Array.from({ length: 24 }, (_, idx) => ({
      hour: `${String(idx).padStart(2, '0')}:00`,
      total: 0,
      warmups: 0,
      replies: 0,
    }));
  }, [hourly]);

  const metrics = useMemo(() => {
    const getVal = (b: HourlyActivityBucket) =>
      prefs.mode === 'warmups'
        ? b.warmups
        : prefs.mode === 'replies'
          ? b.replies
          : b.total;
    const maxVal = Math.max(1, ...normalized.map(getVal));
    const totalSum = normalized.reduce((sum, b) => sum + getVal(b), 0);
    let peak = normalized[0];
    for (const b of normalized) {
      if (getVal(b) > getVal(peak)) peak = b;
    }
    return { getVal, maxVal, totalSum, peak };
  }, [normalized, prefs.mode]);

  const hoveredItem = hoverIdx !== null ? normalized[hoverIdx] : null;
  const hoveredOther = hoveredItem
    ? Math.max(0, hoveredItem.total - hoveredItem.warmups - hoveredItem.replies)
    : 0;

  return (
    <div className="hourly-chart-wrap">
      <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <BarChart3 size={15} className="tone-blue" />
          <strong>24 小时中控互动分布</strong>
          <span className="tag q tabular-nums">
            合计 {metrics.totalSum} 次 · 高峰 {metrics.peak?.hour || '00:00'} ({metrics.getVal(metrics.peak || { hour: '00:00', total: 0, warmups: 0, replies: 0 })})
          </span>
        </div>

        <div className="row wrap" style={{ gap: 6 }}>
          <div className="war-segmented compact">
            <button
              type="button"
              className={prefs.mode === 'stacked' ? 'active' : ''}
              onClick={() => setPrefs((p) => ({ ...p, mode: 'stacked' }))}
            >
              总操作(堆叠)
            </button>
            <button
              type="button"
              className={prefs.mode === 'warmups' ? 'active' : ''}
              onClick={() => setPrefs((p) => ({ ...p, mode: 'warmups' }))}
            >
              暖场提问
            </button>
            <button
              type="button"
              className={prefs.mode === 'replies' ? 'active' : ''}
              onClick={() => setPrefs((p) => ({ ...p, mode: 'replies' }))}
            >
              观众答疑
            </button>
          </div>
          <button
            type="button"
            className={`war-filter-chip ${prefs.showValues ? 'active-blue' : ''}`}
            onClick={() => setPrefs((p) => ({ ...p, showValues: !p.showValues }))}
            title="切换柱顶直接显示数字"
          >
            <span>柱顶标数</span>
          </button>
        </div>
      </div>

      <div className="war-chart-legend-row">
        {prefs.mode === 'stacked' && (
          <>
            <span>
              <i style={{ background: '#f59e0b' }} /> 暖场提问
            </span>
            <span>
              <i style={{ background: '#3b82f6' }} /> 观众答疑
            </span>
            <span>
              <i style={{ background: 'var(--primary)' }} /> AI / 快捷填充等
            </span>
          </>
        )}
        {prefs.mode === 'warmups' && (
          <span>
            <i style={{ background: '#f59e0b' }} /> 暖场提问次数
          </span>
        )}
        {prefs.mode === 'replies' && (
          <span>
            <i style={{ background: '#3b82f6' }} /> 观众答疑回复次数
          </span>
        )}
      </div>

      <div className="hourly-chart-box" onMouseLeave={() => setHoverIdx(null)}>
        {hoveredItem && hoverIdx !== null && (
          <div
            className="hourly-tooltip tabular-nums"
            style={
              hoverIdx >= 15
                ? { right: `${Math.max(2, ((23 - hoverIdx) / 24) * 100 + 2)}%` }
                : { left: `${Math.max(2, (hoverIdx / 24) * 100 + 2)}%` }
            }
          >
            <div className="hourly-tooltip-title">
              {hoveredItem.hour} - {String(hoverIdx).padStart(2, '0')}:59
            </div>
            <div className="hourly-tooltip-row">
              <span>总有效操作</span>
              <strong>{hoveredItem.total} 次</strong>
            </div>
            <div className="hourly-tooltip-row">
              <span>暖场提问</span>
              <strong>{hoveredItem.warmups} 次</strong>
            </div>
            <div className="hourly-tooltip-row">
              <span>观众答疑</span>
              <strong>{hoveredItem.replies} 次</strong>
            </div>
            <div className="hourly-tooltip-row">
              <span>AI / 快捷辅助</span>
              <strong>{hoveredOther} 次</strong>
            </div>
          </div>
        )}

        <div className="hourly-gridlines">
          {normalized.map((b, idx) => {
            const val = metrics.getVal(b);
            const pct = val > 0 ? Math.max(4, Math.round((val / metrics.maxVal) * 100)) : 0;
            const warmupH = val > 0 ? Math.round((b.warmups / Math.max(1, b.total)) * 100) : 0;
            const replyH = val > 0 ? Math.round((b.replies / Math.max(1, b.total)) * 100) : 0;
            const otherH = Math.max(0, 100 - warmupH - replyH);

            return (
              <div
                key={b.hour}
                className={`hourly-col ${hoverIdx === idx ? 'hovered' : ''}`}
                onMouseEnter={() => setHoverIdx(idx)}
                onClick={() => setHoverIdx((cur) => (cur === idx ? null : idx))}
              >
                <span
                  className="hourly-val-label tabular-nums"
                  style={{ opacity: prefs.showValues && val > 0 ? 1 : 0 }}
                >
                  {val > 0 ? val : '0'}
                </span>
                <div className="hourly-bar-track">
                  <div
                    className="hourly-bar-stack"
                    style={{
                      height: `${val > 0 ? pct : 3}%`,
                      opacity: val > 0 ? 1 : 0.16,
                    }}
                  >
                    {prefs.mode === 'stacked' ? (
                      <>
                        {otherH > 0 && (
                          <div className="hourly-seg-other" style={{ height: `${otherH}%` }} />
                        )}
                        {replyH > 0 && (
                          <div className="hourly-seg-reply" style={{ height: `${replyH}%` }} />
                        )}
                        {warmupH > 0 && (
                          <div className="hourly-seg-warmup" style={{ height: `${warmupH}%` }} />
                        )}
                      </>
                    ) : prefs.mode === 'warmups' ? (
                      <div className="hourly-seg-warmup" style={{ height: '100%' }} />
                    ) : (
                      <div className="hourly-seg-reply" style={{ height: '100%' }} />
                    )}
                  </div>
                </div>
                <span className="hourly-lbl tabular-nums">{idx % 3 === 0 ? idx : ''}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

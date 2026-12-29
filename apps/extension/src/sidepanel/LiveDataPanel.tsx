import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_LIVE_DATA_ALERT_CONFIG,
  LIVE_DATA_METRIC_GROUPS,
  LIVE_DATA_METRIC_META,
  MAX_SECONDARY_METRICS,
  SECONDARY_METRIC_PRESETS,
  formatLiveDataMetricValue,
  isPlaceholderRoomId,
  type LiveAggregatedScreenData,
  type LiveConsoleProductItem,
  type LiveDataAlertConfig,
  type LiveDataAlertItem,
  type LiveDataMetricKey,
  type LiveDataOnlinePoint,
  type LiveDataPanelDefaults,
  type LiveDataQianchuanTrendPoint,
  type LiveDataTrafficChannel,
} from '@douyin-assistant/shared';

export type LiveDataPanelDeepPatch = Omit<Partial<LiveDataPanelDefaults>, 'alerts'> & {
  alerts?: Partial<LiveDataAlertConfig>;
};

export interface LiveDataPanelProps {
  data: LiveAggregatedScreenData | null;
  products: LiveConsoleProductItem[];
  config: LiveDataPanelDefaults;
  roomId: string;
  refreshing?: boolean;
  alerts?: LiveDataAlertItem[];
  productHistoryRef?: React.MutableRefObject<
    Map<string, Array<{ ts: number; orders: number; gmv: number }>>
  >;
  productHistoryRoomRef?: React.MutableRefObject<string>;
  onUpdateDataPanelConfig: (patch: LiveDataPanelDeepPatch) => void;
  onOpenScreen: (target: 'compass' | 'qianchuan') => void;
  onRefreshNow: () => void;
  onManualExplain: (linkIndex: number) => void;
}

type DetailTabKey = LiveDataPanelDefaults['defaultDetailTab'];

const METRICS_EXPANDED_STORAGE_KEY = 'jjzl_sp_metrics_expanded_v1';

const ROI2_FALLBACK_TOOLTIP =
  '千川全域投放期口径（停投后保持投放期数值）；点击底部「后台挂罗盘大屏」可切换全场实时数据';

const COMPASS_ONLY_HINT_METRICS = new Set<LiveDataMetricKey>(['refund_amt', 'refund_rate']);

interface AlertDraftState {
  minRoi1h: string;
  minOnlineUsers: string;
  minLuckyBagRemaining: string;
  maxQcCostYuan: string;
}

function buildCommittedAlertConfig(
  draft: AlertDraftState,
  base: LiveDataAlertConfig,
  patch?: Partial<LiveDataAlertConfig>,
): LiveDataAlertConfig {
  const parseNonNeg = (raw: string, fallback: number, decimals = 0) => {
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return fallback;
    return decimals > 0 ? Number(n.toFixed(decimals)) : Math.round(n);
  };
  return {
    ...base,
    minRoi1h: Math.min(100, parseNonNeg(draft.minRoi1h, base.minRoi1h, 2)),
    minOnlineUsers: Math.min(
      100000,
      parseNonNeg(draft.minOnlineUsers, base.minOnlineUsers, 0),
    ),
    minLuckyBagRemaining: Math.min(
      500,
      parseNonNeg(draft.minLuckyBagRemaining, base.minLuckyBagRemaining, 0),
    ),
    maxQcCostYuan: Math.min(
      1000000,
      parseNonNeg(draft.maxQcCostYuan, base.maxQcCostYuan, 2),
    ),
    ...(patch || {}),
  };
}

function isSameMetricList(
  a: readonly LiveDataMetricKey[],
  b: readonly LiveDataMetricKey[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const FALLBACK_CHANNEL_COLORS = [
  '#8b5cf6',
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#06b6d4',
  '#a78bfa',
];

function formatClock(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '暂未更新';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '暂未更新';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function formatShortCurrency(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '--';
  if (value >= 10_000) return `¥${(value / 10_000).toFixed(2)}万`;
  const whole = Number.isInteger(value);
  return `¥${value.toLocaleString('zh-CN', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCount(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '--';
  if (value >= 10_000) return `${(value / 10_000).toFixed(2)}万`;
  return Math.round(value).toLocaleString('zh-CN');
}

function formatPct(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '--';
  return `${value.toFixed(2)}%`;
}

function isLiveRecommendChannel(ch: LiveDataTrafficChannel): boolean {
  return ch.name.includes('直播推荐') || Boolean(ch.children?.length);
}

function resolveChannelEfficiency(ch: LiveDataTrafficChannel): {
  text: string;
  tone: 'high' | 'mid' | 'low' | 'none';
} {
  if (!(ch.trafficRatioPct >= 0.5 && ch.gmvRatioPct > 0)) {
    return { text: '--', tone: 'none' };
  }
  const eff = ch.gmvRatioPct / ch.trafficRatioPct;
  const text = `${eff.toFixed(1)}×`;
  if (eff >= 1.5) return { text, tone: 'high' };
  if (eff < 0.8 && ch.trafficRatioPct >= 10) return { text, tone: 'low' };
  return { text, tone: 'mid' };
}

type TrendChartMode = 'online' | 'qc_trend';

interface OnlineSparklineProps {
  points: LiveDataOnlinePoint[];
  latestFallback?: number;
  chartMode: TrendChartMode;
  onChangeChartMode: (mode: TrendChartMode) => void;
}

const OnlineSparkline = React.memo(function OnlineSparkline({
  points,
  latestFallback,
  chartMode,
  onChangeChartMode,
}: OnlineSparklineProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradId = useId().replace(/:/g, '_');

  const stats = useMemo(() => {
    if (points.length === 0) {
      return {
        min: latestFallback,
        max: latestFallback,
        latest: latestFallback,
      };
    }
    let min = Infinity;
    let max = -Infinity;
    for (const p of points) {
      if (p.onlineUsers < min) min = p.onlineUsers;
      if (p.onlineUsers > max) max = p.onlineUsers;
    }
    return {
      min,
      max,
      latest: points[points.length - 1].onlineUsers,
    };
  }, [points, latestFallback]);

  const width = 320;
  const height = 92;
  const padL = 6;
  const padR = 6;
  const padT = 10;
  const padB = 8;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const geometry = useMemo(() => {
    if (points.length === 0) return null;
    const vals = points.map((p) => p.onlineUsers);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const range = maxV - minV;
    const safeMin = range === 0 ? Math.max(0, minV - 1) : minV;
    const safeMax = range === 0 ? maxV + 1 : maxV;
    const span = Math.max(1, safeMax - safeMin);

    const coords = points.map((p, idx) => {
      const x =
        points.length === 1
          ? padL + innerW / 2
          : padL + (idx / (points.length - 1)) * innerW;
      const y = padT + innerH - ((p.onlineUsers - safeMin) / span) * innerH;
      return { x, y, point: p };
    });

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const baseY = padT + innerH;
    const areaPath =
      coords.length === 1
        ? `M ${coords[0].x.toFixed(1)} ${baseY} L ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)} Z`
        : `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baseY} L ${coords[0].x.toFixed(1)} ${baseY} Z`;

    return { coords, linePath, areaPath, baseY };
  }, [points, innerW, innerH]);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geometry || geometry.coords.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < geometry.coords.length; i += 1) {
      const dist = Math.abs(geometry.coords[i].x - relX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  const active =
    hoverIdx !== null && geometry && geometry.coords[hoverIdx]
      ? geometry.coords[hoverIdx]
      : null;

  const tooltipLeftPct = active ? Math.min(82, Math.max(18, (active.x / width) * 100)) : 50;

  return (
    <div className="zkb-card zkb-spark-card">
      <div className="zkb-spark-header">
        <div className="zkb-chart-switch" role="tablist" aria-label="趋势图切换">
          <button
            type="button"
            role="tab"
            aria-selected={chartMode === 'online'}
            className={`zkb-chart-pill ${chartMode === 'online' ? 'active' : ''}`}
            onClick={() => onChangeChartMode('online')}
          >
            在线人数
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={chartMode === 'qc_trend'}
            className={`zkb-chart-pill ${chartMode === 'qc_trend' ? 'active' : ''}`}
            onClick={() => onChangeChartMode('qc_trend')}
          >
            ROI·成交
          </button>
        </div>
        <div className="zkb-spark-readout zkb-tabular">
          <span>
            最低 <strong>{formatCount(stats.min)}</strong>
          </span>
          <span>
            最高 <strong>{formatCount(stats.max)}</strong>
          </span>
          <span className="latest">
            当前 <strong>{formatCount(stats.latest)}</strong>
          </span>
        </div>
      </div>

      {geometry ? (
        <div className="zkb-spark-stage">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="zkb-spark-svg"
            preserveAspectRatio="none"
            role="img"
            aria-label="实时在线人数趋势图"
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverIdx(null)}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.42" />
                <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            <line
              x1={padL}
              y1={padT}
              x2={width - padR}
              y2={padT}
              className="zkb-spark-grid"
            />
            <line
              x1={padL}
              y1={padT + innerH / 2}
              x2={width - padR}
              y2={padT + innerH / 2}
              className="zkb-spark-grid"
            />
            <line
              x1={padL}
              y1={geometry.baseY}
              x2={width - padR}
              y2={geometry.baseY}
              className="zkb-spark-grid"
            />

            <path d={geometry.areaPath} fill={`url(#${gradId})`} />
            <path
              d={geometry.linePath}
              className="zkb-spark-line"
              vectorEffect="non-scaling-stroke"
            />

            {active ? (
              <>
                <line
                  x1={active.x}
                  y1={padT - 2}
                  x2={active.x}
                  y2={geometry.baseY}
                  className="zkb-spark-cursor"
                  vectorEffect="non-scaling-stroke"
                />
                <circle
                  cx={active.x}
                  cy={active.y}
                  r={4}
                  className="zkb-spark-dot active"
                />
              </>
            ) : (
              geometry.coords.length > 0 && (
                <circle
                  cx={geometry.coords[geometry.coords.length - 1].x}
                  cy={geometry.coords[geometry.coords.length - 1].y}
                  r={3.2}
                  className="zkb-spark-dot"
                />
              )
            )}
          </svg>

          <div className="zkb-spark-axis-row zkb-tabular">
            <span>{geometry.coords[0].point.label || '--:--'}</span>
            {geometry.coords.length > 1 && (
              <span>{geometry.coords[geometry.coords.length - 1].point.label || '--:--'}</span>
            )}
          </div>

          {active && (
            <div
              className="zkb-spark-tooltip zkb-tabular"
              style={{ left: `${tooltipLeftPct}%` }}
            >
              <span className="time">{active.point.label || '--:--'}</span>
              <strong>{Math.round(active.point.onlineUsers).toLocaleString('zh-CN')}人</strong>
              {typeof active.point.newPayAmtYuan === 'number' &&
                Number.isFinite(active.point.newPayAmtYuan) &&
                active.point.newPayAmtYuan > 0 && (
                  <span className="gmv">+{formatShortCurrency(active.point.newPayAmtYuan)}</span>
                )}
            </div>
          )}
        </div>
      ) : (
        <div className="zkb-empty-inline">等待罗盘在线趋势数据同步...</div>
      )}
    </div>
  );
});

interface QianchuanTrendChartProps {
  points: LiveDataQianchuanTrendPoint[];
  minRoiThreshold?: number;
  chartMode: TrendChartMode;
  onChangeChartMode: (mode: TrendChartMode) => void;
}

const QianchuanTrendChart = React.memo(function QianchuanTrendChart({
  points,
  minRoiThreshold,
  chartMode,
  onChangeChartMode,
}: QianchuanTrendChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const stats = useMemo(() => {
    if (points.length === 0) {
      return {
        maxRoi: undefined as number | undefined,
        latestRoi: undefined as number | undefined,
        latestPayAmt: undefined as number | undefined,
      };
    }
    let maxRoi = -Infinity;
    for (const p of points) {
      if (p.roi1h > maxRoi) maxRoi = p.roi1h;
    }
    const last = points[points.length - 1];
    return {
      maxRoi: Number.isFinite(maxRoi) ? maxRoi : undefined,
      latestRoi: last.roi1h,
      latestPayAmt: last.payAmt1hYuan,
    };
  }, [points]);

  const width = 320;
  const height = 96;
  const padL = 6;
  const padR = 6;
  const padT = 10;
  const padB = 8;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const baseY = padT + innerH;

  const hasThreshold =
    typeof minRoiThreshold === 'number' &&
    Number.isFinite(minRoiThreshold) &&
    minRoiThreshold > 0;

  const geometry = useMemo(() => {
    if (points.length === 0) return null;
    const rois = points.map((p) => (Number.isFinite(p.roi1h) ? p.roi1h : 0));
    const pays = points.map((p) => (Number.isFinite(p.payAmt1hYuan) ? Math.max(0, p.payAmt1hYuan) : 0));
    const maxPay = Math.max(1, ...pays);

    let minRoi = Math.min(...rois);
    let maxRoi = Math.max(...rois);
    if (hasThreshold && minRoiThreshold !== undefined) {
      minRoi = Math.min(minRoi, minRoiThreshold);
      maxRoi = Math.max(maxRoi, minRoiThreshold);
    }
    const range = maxRoi - minRoi;
    const safeMin = range === 0 ? Math.max(0, minRoi - 0.5) : Math.max(0, minRoi - range * 0.12);
    const safeMax = range === 0 ? maxRoi + 0.5 : maxRoi + range * 0.12;
    const span = Math.max(0.01, safeMax - safeMin);

    const barW = Math.min(18, Math.max(3, (innerW / Math.max(points.length, 1)) * 0.54));

    const coords = points.map((p, idx) => {
      const x =
        points.length === 1
          ? padL + innerW / 2
          : padL + (idx / (points.length - 1)) * innerW;
      const roiVal = Number.isFinite(p.roi1h) ? p.roi1h : 0;
      const payVal = Number.isFinite(p.payAmt1hYuan) ? Math.max(0, p.payAmt1hYuan) : 0;
      const y = padT + innerH - ((roiVal - safeMin) / span) * innerH;
      const barH = (payVal / maxPay) * innerH * 0.82;
      const barX = Math.max(padL, Math.min(width - padR - barW, x - barW / 2));
      const barY = baseY - barH;
      return { x, y, barX, barY, barW, barH, point: p };
    });

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');

    const thresholdY =
      hasThreshold && minRoiThreshold !== undefined
        ? padT + innerH - ((minRoiThreshold - safeMin) / span) * innerH
        : null;

    return { coords, linePath, thresholdY };
  }, [points, hasThreshold, minRoiThreshold, innerW, innerH, baseY]);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geometry || geometry.coords.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < geometry.coords.length; i += 1) {
      const dist = Math.abs(geometry.coords[i].x - relX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  const active =
    hoverIdx !== null && geometry && geometry.coords[hoverIdx]
      ? geometry.coords[hoverIdx]
      : null;

  const isLatestLow =
    hasThreshold &&
    minRoiThreshold !== undefined &&
    stats.latestRoi !== undefined &&
    stats.latestRoi < minRoiThreshold;

  const tooltipStyle: React.CSSProperties | undefined = active
    ? active.x / width < 0.34
      ? { left: '6px', transform: 'none' }
      : active.x / width > 0.66
        ? { right: '6px', left: 'auto', transform: 'none' }
        : { left: `${(active.x / width) * 100}%`, transform: 'translateX(-50%)' }
    : undefined;

  return (
    <div className="zkb-card zkb-spark-card">
      <div className="zkb-spark-header">
        <div className="zkb-chart-switch" role="tablist" aria-label="趋势图切换">
          <button
            type="button"
            role="tab"
            aria-selected={chartMode === 'online'}
            className={`zkb-chart-pill ${chartMode === 'online' ? 'active' : ''}`}
            onClick={() => onChangeChartMode('online')}
          >
            在线人数
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={chartMode === 'qc_trend'}
            className={`zkb-chart-pill ${chartMode === 'qc_trend' ? 'active' : ''}`}
            onClick={() => onChangeChartMode('qc_trend')}
          >
            ROI·成交
          </button>
        </div>
        <div className="zkb-spark-readout zkb-tabular">
          <span>
            最高ROI{' '}
            <strong>{stats.maxRoi !== undefined ? stats.maxRoi.toFixed(2) : '--'}</strong>
          </span>
          <span className={isLatestLow ? 'warn' : 'latest'}>
            当前ROI{' '}
            <strong>{stats.latestRoi !== undefined ? stats.latestRoi.toFixed(2) : '--'}</strong>
          </span>
          <span>
            1h净成交 <strong>{formatShortCurrency(stats.latestPayAmt)}</strong>
          </span>
        </div>
      </div>

      {geometry ? (
        <div className="zkb-spark-stage">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="zkb-spark-svg qc-trend"
            preserveAspectRatio="none"
            role="img"
            aria-label="千川 5 分钟 ROI 与 1h 净成交趋势图"
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverIdx(null)}
          >
            <line
              x1={padL}
              y1={padT}
              x2={width - padR}
              y2={padT}
              className="zkb-spark-grid"
            />
            <line
              x1={padL}
              y1={padT + innerH / 2}
              x2={width - padR}
              y2={padT + innerH / 2}
              className="zkb-spark-grid"
            />
            <line
              x1={padL}
              y1={baseY}
              x2={width - padR}
              y2={baseY}
              className="zkb-spark-grid"
            />

            {geometry.coords.map((c, idx) => (
              <rect
                key={`${c.point.ts}-${idx}`}
                x={c.barX}
                y={c.barY}
                width={c.barW}
                height={Math.max(0, c.barH)}
                rx={1.5}
                className={`zkb-qc-bar ${hoverIdx === idx ? 'active' : ''}`}
              />
            ))}

            {geometry.thresholdY !== null && (
              <line
                x1={padL}
                y1={geometry.thresholdY}
                x2={width - padR}
                y2={geometry.thresholdY}
                className="zkb-qc-threshold"
                vectorEffect="non-scaling-stroke"
              />
            )}

            <path
              d={geometry.linePath}
              className={`zkb-qc-roi-line ${isLatestLow ? 'warn' : ''}`}
              vectorEffect="non-scaling-stroke"
            />

            {active ? (
              <>
                <line
                  x1={active.x}
                  y1={padT - 2}
                  x2={active.x}
                  y2={baseY}
                  className="zkb-spark-cursor"
                  vectorEffect="non-scaling-stroke"
                />
                <circle
                  cx={active.x}
                  cy={active.y}
                  r={4}
                  className={`zkb-qc-roi-dot active ${isLatestLow ? 'warn' : ''}`}
                />
              </>
            ) : (
              geometry.coords.length > 0 && (
                <circle
                  cx={geometry.coords[geometry.coords.length - 1].x}
                  cy={geometry.coords[geometry.coords.length - 1].y}
                  r={3.2}
                  className={`zkb-qc-roi-dot ${isLatestLow ? 'warn' : ''}`}
                />
              )
            )}
          </svg>

          <div className="zkb-spark-axis-row zkb-tabular">
            <span>{geometry.coords[0].point.label || '--:--'}</span>
            {hasThreshold && minRoiThreshold !== undefined && (
              <span className="zkb-qc-threshold-label">
                预警线 ROI {minRoiThreshold.toFixed(2)}
              </span>
            )}
            {geometry.coords.length > 1 && (
              <span>{geometry.coords[geometry.coords.length - 1].point.label || '--:--'}</span>
            )}
          </div>

          {active && (
            <div className="zkb-spark-tooltip zkb-tabular" style={tooltipStyle}>
              <span className="time">{active.point.label || '--:--'}</span>
              <strong>ROI {active.point.roi1h.toFixed(2)}</strong>
              <span className="gmv">1h净成交 {formatShortCurrency(active.point.payAmt1hYuan)}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="zkb-empty-inline">等待千川 5 分钟 ROI / 净成交趋势同步...</div>
      )}
    </div>
  );
});

interface FreshnessBadgeProps {
  refreshing: boolean;
  updatedAt?: number;
  refreshIntervalSec: number;
  justUpdated: boolean;
  title: string;
}

const FreshnessBadge = React.memo(function FreshnessBadge({
  refreshing,
  updatedAt,
  refreshIntervalSec,
  justUpdated,
  title,
}: FreshnessBadgeProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (refreshing || !updatedAt || !Number.isFinite(updatedAt)) return;
    setNowMs(Date.now());
    let timerId: number | null = null;
    const scheduleNext = () => {
      const ageSec = Math.max(0, Math.floor((Date.now() - updatedAt) / 1000));
      const delay = ageSec < 60 ? 1000 : 15_000;
      timerId = window.setTimeout(() => {
        setNowMs(Date.now());
        scheduleNext();
      }, delay);
    };
    scheduleNext();
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [refreshing, updatedAt]);

  let tone: 'syncing' | 'idle' | 'fresh' | 'stale';
  let text: string;
  if (refreshing) {
    tone = 'syncing';
    text = '↻ 同步中...';
  } else if (!updatedAt || !Number.isFinite(updatedAt)) {
    tone = 'idle';
    text = '等待同步';
  } else {
    const ageSec = Math.max(0, Math.floor((nowMs - updatedAt) / 1000));
    if (ageSec <= 5) {
      tone = 'fresh';
      text = '● 刚刚更新';
    } else if (ageSec < 60) {
      const freshLimit = Math.max(refreshIntervalSec + 15, 45);
      tone = ageSec <= freshLimit ? 'fresh' : 'stale';
      text = `● ${ageSec}秒前`;
    } else {
      tone = 'stale';
      text = `● ${Math.floor(ageSec / 60)}分前`;
    }
  }

  return (
    <span
      className={`zkb-fresh-badge tone-${tone} ${justUpdated ? 'updated' : ''}`}
      title={title}
    >
      {text}
    </span>
  );
});

function shallowEqualNumberMap(
  a: Record<string, number>,
  b: Record<string, number>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

export const LiveDataPanel = React.memo(function LiveDataPanel({
  data,
  products,
  config,
  roomId,
  refreshing = false,
  alerts = [],
  productHistoryRef: productHistoryRefProp,
  productHistoryRoomRef: productHistoryRoomRefProp,
  onUpdateDataPanelConfig,
  onOpenScreen,
  onRefreshNow,
  onManualExplain,
}: LiveDataPanelProps) {
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [alertEditorOpen, setAlertEditorOpen] = useState(false);
  const [metricsExpanded, setMetricsExpanded] = useState<boolean>(() => {
    try {
      const raw = window.localStorage.getItem(METRICS_EXPANDED_STORAGE_KEY);
      if (raw === '0' || raw === 'false') return false;
      if (raw === '1' || raw === 'true') return true;
    } catch {
      // ignore storage errors
    }
    return true;
  });
  const [chartMode, setChartMode] = useState<TrendChartMode>('online');
  const [channelSortBy, setChannelSortBy] = useState<'traffic' | 'gmv'>('traffic');
  const [detailTab, setDetailTab] = useState<DetailTabKey>(config.defaultDetailTab || 'traffic');
  const [expandedChannels, setExpandedChannels] = useState<Record<string, boolean>>({});
  const [justUpdated, setJustUpdated] = useState(false);
  const prevUpdatedAtRef = useRef<number | undefined>(data?.updatedAt);

  const alertConfig = useMemo<LiveDataAlertConfig>(
    () => ({
      ...DEFAULT_LIVE_DATA_ALERT_CONFIG,
      ...(config.alerts || {}),
    }),
    [config.alerts],
  );

  const [alertDraft, setAlertDraft] = useState<AlertDraftState>({
    minRoi1h: String(alertConfig.minRoi1h),
    minOnlineUsers: String(alertConfig.minOnlineUsers),
    minLuckyBagRemaining: String(alertConfig.minLuckyBagRemaining),
    maxQcCostYuan: String(alertConfig.maxQcCostYuan),
  });

  useEffect(() => {
    setAlertDraft({
      minRoi1h: String(alertConfig.minRoi1h),
      minOnlineUsers: String(alertConfig.minOnlineUsers),
      minLuckyBagRemaining: String(alertConfig.minLuckyBagRemaining),
      maxQcCostYuan: String(alertConfig.maxQcCostYuan),
    });
  }, [
    alertConfig.minRoi1h,
    alertConfig.minOnlineUsers,
    alertConfig.minLuckyBagRemaining,
    alertConfig.maxQcCostYuan,
    alertEditorOpen,
  ]);

  const commitAlertPatch = (patch: Partial<LiveDataAlertConfig>) => {
    onUpdateDataPanelConfig({
      alerts: buildCommittedAlertConfig(alertDraft, alertConfig, patch),
    });
  };

  const commitAlertDraftNumbers = () => {
    const nextAlerts = buildCommittedAlertConfig(alertDraft, alertConfig);
    setAlertDraft({
      minRoi1h: String(nextAlerts.minRoi1h),
      minOnlineUsers: String(nextAlerts.minOnlineUsers),
      minLuckyBagRemaining: String(nextAlerts.minLuckyBagRemaining),
      maxQcCostYuan: String(nextAlerts.maxQcCostYuan),
    });
    onUpdateDataPanelConfig({
      alerts: nextAlerts,
    });
  };

  const hasActiveAlertRule =
    alertConfig.enabled &&
    (alertConfig.minRoi1h > 0 ||
      alertConfig.minOnlineUsers > 0 ||
      alertConfig.minLuckyBagRemaining > 0 ||
      alertConfig.maxQcCostYuan > 0);

  const fallbackProductHistoryRef = useRef<
    Map<string, Array<{ ts: number; orders: number; gmv: number }>>
  >(new Map());
  const fallbackProductHistoryRoomRef = useRef<string>('');
  const productHistoryRef = productHistoryRefProp ?? fallbackProductHistoryRef;
  const productHistoryRoomRef = productHistoryRoomRefProp ?? fallbackProductHistoryRoomRef;
  const [productDelta5m, setProductDelta5m] = useState<Record<string, number>>({});

  useEffect(() => {
    const nextTs = data?.updatedAt;
    if (
      typeof nextTs === 'number' &&
      Number.isFinite(nextTs) &&
      (prevUpdatedAtRef.current === undefined || nextTs > prevUpdatedAtRef.current)
    ) {
      prevUpdatedAtRef.current = nextTs;
      setJustUpdated(true);
      const timer = window.setTimeout(() => setJustUpdated(false), 700);
      return () => window.clearTimeout(timer);
    }
    if (typeof nextTs === 'number' && Number.isFinite(nextTs)) {
      prevUpdatedAtRef.current = nextTs;
    }
  }, [data?.updatedAt]);

  useEffect(() => {
    setDetailTab(config.defaultDetailTab || 'traffic');
  }, [config.defaultDetailTab]);

  const effectiveRoomId =
    (!isPlaceholderRoomId(roomId) ? roomId : '') ||
    (!isPlaceholderRoomId(data?.roomId) ? data?.roomId || '' : '') ||
    roomId ||
    data?.roomId ||
    '';
  const payUsersSource = data?.sources.payUsersSource;
  const isPayUsersEstimated =
    payUsersSource === 'qianchuan_est' || payUsersSource === 'live_control_est';
  const payUsersEstTooltip =
    payUsersSource === 'live_control_est'
      ? '由中控台累计 GMV ÷ UV价值 × 观看成交率实时推算（随中控台自动更新）；点击底部「后台挂罗盘大屏」可获取罗盘精确值'
      : '由千川观看人数 × 观转率推算（全域停投时可能暂停更新）；点击底部「后台挂罗盘大屏」可获取罗盘精确值';
  const roi2FallbackSet = useMemo(
    () => new Set<LiveDataMetricKey>(data?.sources.roi2FallbackMetrics || []),
    [data?.sources.roi2FallbackMetrics],
  );

  useEffect(() => {
    const computeDeltas = () => {
      const validRoomId = !isPlaceholderRoomId(effectiveRoomId) ? effectiveRoomId : '';
      if (
        validRoomId &&
        productHistoryRoomRef.current &&
        productHistoryRoomRef.current !== validRoomId
      ) {
        productHistoryRef.current.clear();
      }
      if (validRoomId) {
        productHistoryRoomRef.current = validRoomId;
      }

      const now = Date.now();
      const cutoff = now - 5 * 60 * 1000;
      const nextDeltas: Record<string, number> = {};

      for (const p of products) {
        const key = p.productId || p.linkNo || String(p.linkIndex);
        const prevSamples = productHistoryRef.current.get(key) || [];
        let latestBeforeOrAtCutoff: { ts: number; orders: number; gmv: number } | undefined;
        const inWindow: Array<{ ts: number; orders: number; gmv: number }> = [];
        for (const s of prevSamples) {
          if (s.ts <= cutoff) {
            if (!latestBeforeOrAtCutoff || s.ts >= latestBeforeOrAtCutoff.ts) {
              latestBeforeOrAtCutoff = s;
            }
          } else {
            inWindow.push(s);
          }
        }
        const pruned = latestBeforeOrAtCutoff ? [latestBeforeOrAtCutoff, ...inWindow] : inWindow;
        const last = pruned[pruned.length - 1];
        if (!last || last.orders !== p.payOrderNum || last.gmv !== p.payOrderGmvYuan) {
          pruned.push({ ts: now, orders: p.payOrderNum, gmv: p.payOrderGmvYuan });
        }
        productHistoryRef.current.set(key, pruned);
        const baseline = pruned[0];
        if (baseline) {
          const delta = p.payOrderNum - baseline.orders;
          if (delta > 0) {
            nextDeltas[key] = delta;
          }
        }
      }
      setProductDelta5m((prev) => (shallowEqualNumberMap(prev, nextDeltas) ? prev : nextDeltas));
    };

    computeDeltas();
    if (products.length === 0) return;
    const timer = window.setInterval(computeDeltas, 5000);
    return () => window.clearInterval(timer);
  }, [products, effectiveRoomId, productHistoryRef, productHistoryRoomRef]);
  const selectedSecondaryMetrics = useMemo<LiveDataMetricKey[]>(() => {
    const seen = new Set<LiveDataMetricKey>();
    const result: LiveDataMetricKey[] = [];
    for (const raw of config.secondaryMetrics || []) {
      if (!raw || !(raw in LIVE_DATA_METRIC_META) || seen.has(raw)) continue;
      seen.add(raw);
      result.push(raw);
      if (result.length >= MAX_SECONDARY_METRICS) break;
    }
    return result;
  }, [config.secondaryMetrics]);

  const canCollapseMetrics = selectedSecondaryMetrics.length > 6;
  const visibleSecondaryMetrics =
    canCollapseMetrics && !metricsExpanded
      ? selectedSecondaryMetrics.slice(0, 6)
      : selectedSecondaryMetrics;

  const handleToggleMetricsExpanded = () => {
    setMetricsExpanded((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(METRICS_EXPANDED_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const primaryKey: LiveDataMetricKey =
    config.primaryMetric in LIVE_DATA_METRIC_META ? config.primaryMetric : 'gmv';
  const primaryMeta = LIVE_DATA_METRIC_META[primaryKey];
  const primaryValText = formatLiveDataMetricValue(primaryKey, data?.metrics[primaryKey]);

  const rankedProducts = useMemo(() => {
    return [...products].sort((a, b) => {
      if (b.payOrderGmvYuan !== a.payOrderGmvYuan) {
        return b.payOrderGmvYuan - a.payOrderGmvYuan;
      }
      if (b.payOrderNum !== a.payOrderNum) {
        return b.payOrderNum - a.payOrderNum;
      }
      return a.linkIndex - b.linkIndex;
    });
  }, [products]);

  const handleSelectDetailTab = (next: DetailTabKey) => {
    setDetailTab(next);
  };

  const handleToggleSecondaryMetric = (key: LiveDataMetricKey) => {
    const existsIdx = selectedSecondaryMetrics.indexOf(key);
    if (existsIdx >= 0) {
      const next = selectedSecondaryMetrics.filter((k) => k !== key);
      onUpdateDataPanelConfig({ secondaryMetrics: next });
      return;
    }
    if (selectedSecondaryMetrics.length >= MAX_SECONDARY_METRICS) return;
    onUpdateDataPanelConfig({
      secondaryMetrics: [...selectedSecondaryMetrics, key],
    });
  };

  const handleMoveSecondaryMetricLeft = (idx: number) => {
    if (idx <= 0 || idx >= selectedSecondaryMetrics.length) return;
    const next = [...selectedSecondaryMetrics];
    [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
    onUpdateDataPanelConfig({ secondaryMetrics: next });
  };

  const handleApplySecondaryPreset = (keys: readonly LiveDataMetricKey[]) => {
    onUpdateDataPanelConfig({ secondaryMetrics: [...keys] });
  };

  const toggleChannelExpand = (channelKey: string, defaultExpanded: boolean) => {
    setExpandedChannels((prev) => ({
      ...prev,
      [channelKey]: !(prev[channelKey] ?? defaultExpanded),
    }));
  };

  const funnel = data?.qianchuanFunnel;
  const qcCost = funnel?.costYuan ?? data?.metrics.qc_cost;
  const qcRoi1h = funnel?.roi1h ?? data?.metrics.qc_roi_1h;
  const qcPayAmt1h = funnel?.payAmt1hYuan ?? data?.metrics.qc_pay_amt_1h;
  const qcOrderCost = funnel?.orderCostYuan ?? data?.metrics.qc_order_cost;

  const funnelStages = useMemo(() => {
    if (!funnel) return [];
    const exp = Math.max(0, funnel.exposureCount || 0);
    const watch = Math.max(0, funnel.watchCount || 0);
    const orders = Math.max(0, funnel.payOrderCount || 0);
    const expToWatch =
      Number.isFinite(funnel.exposureWatchRatePct) && funnel.exposureWatchRatePct > 0
        ? funnel.exposureWatchRatePct
        : exp > 0
          ? (watch / exp) * 100
          : 0;
    const clickRate =
      typeof funnel.productClickRatePct === 'number' && Number.isFinite(funnel.productClickRatePct)
        ? funnel.productClickRatePct
        : undefined;
    const clickPayRate =
      typeof funnel.clickPayRatePct === 'number' && Number.isFinite(funnel.clickPayRatePct)
        ? funnel.clickPayRatePct
        : undefined;
    const exactClicks =
      typeof funnel.productClickCount === 'number' && Number.isFinite(funnel.productClickCount)
        ? Math.max(0, Math.round(funnel.productClickCount))
        : undefined;
    const estimatedClicks =
      exactClicks === undefined && clickRate !== undefined && watch > 0
        ? Math.round((watch * clickRate) / 100)
        : undefined;
    const clickStageBarPct =
      clickRate !== undefined
        ? Math.min(100, Math.max(8, expToWatch > 0 ? ((expToWatch * clickRate) / 100) * 3 : clickRate))
        : 28;
    const orderBarPct =
      exp > 0
        ? Math.min(100, Math.max(6, (orders / exp) * 100 * 12))
        : watch > 0
          ? Math.min(100, Math.max(6, (orders / watch) * 100 * 4))
          : 8;

    return [
      {
        label: '直播曝光',
        value: formatCount(funnel.exposureCount),
        sub: '展示基数',
        barPct: exp > 0 ? 100 : 12,
        tone: 's1',
      },
      {
        label: '观看人数',
        value: formatCount(funnel.watchCount),
        sub: `曝光观看率 ${formatPct(expToWatch)}`,
        barPct: exp > 0 ? Math.min(100, Math.max(12, expToWatch * 2.5)) : 58,
        tone: 's2',
      },
      {
        label: clickRate !== undefined && clickRate > 100 ? '点击/观看比' : '商品点击转化',
        value:
          clickRate !== undefined
            ? formatPct(clickRate)
            : clickPayRate !== undefined
              ? formatPct(clickPayRate)
              : '--',
        sub:
          exactClicks !== undefined
            ? `${formatCount(exactClicks)} 次点击`
            : estimatedClicks !== undefined
              ? `约 ${formatCount(estimatedClicks)} 次点击`
              : clickPayRate !== undefined
                ? `点击成交率 ${formatPct(clickPayRate)}`
                : '等待漏斗明细',
        barPct: clickStageBarPct,
        tone: 's3',
      },
      {
        label: '成交订单',
        value: `${formatCount(funnel.payOrderCount)}单`,
        sub: clickPayRate !== undefined ? `点转 ${formatPct(clickPayRate)}` : `订单成本 ${formatShortCurrency(qcOrderCost)}`,
        barPct: orderBarPct,
        tone: 's4',
      },
    ];
  }, [funnel, qcOrderCost]);

  const channels = data?.trafficChannels || [];
  const sortedChannels = useMemo(() => {
    const sortList = (list: LiveDataTrafficChannel[]): LiveDataTrafficChannel[] =>
      [...list]
        .map((ch) =>
          ch.children && ch.children.length > 0
            ? { ...ch, children: sortList(ch.children) }
            : ch,
        )
        .sort((a, b) => {
          const primaryA = channelSortBy === 'gmv' ? a.gmvRatioPct : a.trafficRatioPct;
          const primaryB = channelSortBy === 'gmv' ? b.gmvRatioPct : b.trafficRatioPct;
          if (primaryB !== primaryA) return primaryB - primaryA;
          const secondaryA = channelSortBy === 'gmv' ? a.trafficRatioPct : a.gmvRatioPct;
          const secondaryB = channelSortBy === 'gmv' ? b.trafficRatioPct : b.gmvRatioPct;
          return secondaryB - secondaryA;
        });
    return sortList(channels);
  }, [channels, channelSortBy]);
  const channelSource = data?.channelSource || 'none';
  const liveStatusText = data?.liveStatus || '';
  const autoRefreshEnabled = config.autoRefreshEnabled !== false;
  const refreshIntervalSec = config.refreshIntervalSec || 30;
  const refreshPresetOptions = useMemo(() => {
    const base = [10, 15, 30, 60];
    if (!base.includes(refreshIntervalSec)) {
      return [...base, refreshIntervalSec].sort((a, b) => a - b);
    }
    return base;
  }, [refreshIntervalSec]);

  const sourceClockTooltip = `中控台: ${formatClock(data?.sources.liveControlUpdatedAt)} · 千川: ${formatClock(data?.sources.qianchuanUpdatedAt)} · 罗盘: ${data?.sources.compassTabOpen ? formatClock(data?.sources.compassUpdatedAt) : '未连接'}`;

  return (
    <div className="zkb-data-panel">
      {/* Hero Primary Metric Card */}
      <div className={`zkb-hero-card ${justUpdated ? 'updated' : ''}`}>
        <div className="zkb-hero-top">
          <div className="zkb-hero-label-wrap">
            <span className="zkb-hero-label">{primaryMeta.label}</span>
            {primaryKey === 'pay_users' && isPayUsersEstimated && (
              <span className="zkb-est-tag hero" title={payUsersEstTooltip}>
                估
              </span>
            )}
            {roi2FallbackSet.has(primaryKey) && (
              <span className="zkb-roi2-tag hero" title={ROI2_FALLBACK_TOOLTIP}>
                投
              </span>
            )}
            {liveStatusText && (
              <span
                className={`zkb-live-chip ${liveStatusText.includes('直播中') ? 'live' : ''}`}
              >
                {liveStatusText}
              </span>
            )}
          </div>
          <div className="zkb-hero-actions">
            <button
              type="button"
              className={`zkb-metric-picker-btn ${alertEditorOpen ? 'open' : ''} ${
                alerts.length > 0 ? 'has-alert' : ''
              }`}
              title="配置经营异常预警阈值与提示音"
              onClick={() => {
                setAlertEditorOpen((prev) => {
                  const next = !prev;
                  if (next) setSelectorOpen(false);
                  return next;
                });
              }}
            >
              {(hasActiveAlertRule || alerts.length > 0) && (
                <span
                  className={`zkb-btn-dot ${alerts.length > 0 ? 'danger' : 'active'}`}
                  aria-hidden="true"
                />
              )}
              {alertEditorOpen ? '收起预警' : '预警'}
            </button>
            <button
              type="button"
              className={`zkb-metric-picker-btn ${selectorOpen ? 'open' : ''}`}
              onClick={() => {
                setSelectorOpen((prev) => {
                  const next = !prev;
                  if (next) setAlertEditorOpen(false);
                  return next;
                });
              }}
            >
              {selectorOpen ? '收起指标' : '选择指标'}
            </button>
          </div>
        </div>

        <div className="zkb-hero-value zkb-tabular">{primaryValText}</div>

        <div className="zkb-hero-meta">
          <div className="zkb-hero-meta-left">
            <span className="zkb-hero-room">
              {effectiveRoomId ? `房号 ${effectiveRoomId.slice(-8)}` : '等待连接直播间'}
            </span>
            <FreshnessBadge
              refreshing={Boolean(refreshing)}
              updatedAt={data?.updatedAt}
              refreshIntervalSec={refreshIntervalSec}
              justUpdated={justUpdated}
              title={sourceClockTooltip}
            />
          </div>
          <span className="zkb-hero-sources" title={sourceClockTooltip}>
            <span className={data?.sources.compassTabOpen ? 'on' : ''}>
              罗盘{data?.sources.compassTabOpen ? '✓' : '·'}
            </span>
            <span className={data?.sources.qianchuanConnected ? 'on' : ''}>
              千川{data?.sources.qianchuanConnected ? '✓' : '·'}
            </span>
          </span>
        </div>

        {selectorOpen && (
          <div className="zkb-metric-selector">
            <div className="zkb-metric-selector-row">
              <label htmlFor="zkb-primary-metric-select">主指标</label>
              <select
                id="zkb-primary-metric-select"
                className="zkb-select"
                value={primaryKey}
                onChange={(e) =>
                  onUpdateDataPanelConfig({
                    primaryMetric: e.target.value as LiveDataMetricKey,
                  })
                }
              >
                {LIVE_DATA_METRIC_GROUPS.map((group) => (
                  <optgroup key={group.id} label={group.label}>
                    {group.keys.map((key) => (
                      <option key={key} value={key}>
                        {LIVE_DATA_METRIC_META[key].label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <div className="zkb-metric-sec-head">
              <span className="zkb-metric-sec-count zkb-tabular">
                副指标（已选 {selectedSecondaryMetrics.length} / {MAX_SECONDARY_METRICS} 项）
              </span>
              <div className="zkb-metric-presets">
                <button
                  type="button"
                  className={`zkb-metric-preset-btn ${
                    isSameMetricList(selectedSecondaryMetrics, SECONDARY_METRIC_PRESETS.default6)
                      ? 'active'
                      : ''
                  }`}
                  onClick={() => handleApplySecondaryPreset(SECONDARY_METRIC_PRESETS.default6)}
                >
                  默认6项
                </button>
                <button
                  type="button"
                  className={`zkb-metric-preset-btn ${
                    isSameMetricList(selectedSecondaryMetrics, SECONDARY_METRIC_PRESETS.balanced12)
                      ? 'active'
                      : ''
                  }`}
                  onClick={() => handleApplySecondaryPreset(SECONDARY_METRIC_PRESETS.balanced12)}
                >
                  精选12项
                </button>
                <button
                  type="button"
                  className={`zkb-metric-preset-btn ${
                    isSameMetricList(selectedSecondaryMetrics, SECONDARY_METRIC_PRESETS.full18)
                      ? 'active'
                      : ''
                  }`}
                  onClick={() => handleApplySecondaryPreset(SECONDARY_METRIC_PRESETS.full18)}
                >
                  全量18项
                </button>
                <button
                  type="button"
                  className={`zkb-metric-preset-btn ${
                    selectedSecondaryMetrics.length === 0 ? 'active' : ''
                  }`}
                  onClick={() => handleApplySecondaryPreset([])}
                >
                  清空
                </button>
              </div>
            </div>

            {selectedSecondaryMetrics.length > 0 && (
              <div className="zkb-metric-selected-strip" aria-label="已选副指标顺序">
                {selectedSecondaryMetrics.map((key, idx) => {
                  const meta = LIVE_DATA_METRIC_META[key];
                  return (
                    <span
                      key={`sel-${key}`}
                      className={`zkb-metric-selected-chip ${idx < 6 ? 'pinned' : ''}`}
                      title={
                        idx < 6
                          ? `第 ${idx + 1} 项：${meta.label}（折叠时常驻前 6 项）`
                          : `第 ${idx + 1} 项：${meta.label}`
                      }
                    >
                      <span className="zkb-metric-order-badge zkb-tabular">{idx + 1}</span>
                      <span className="zkb-metric-selected-text">{meta.shortLabel}</span>
                      {idx > 0 && (
                        <button
                          type="button"
                          className="zkb-metric-selected-move"
                          aria-label={`前移 ${meta.label}`}
                          title="前移一位"
                          onClick={() => handleMoveSecondaryMetricLeft(idx)}
                        >
                          ‹
                        </button>
                      )}
                      <button
                        type="button"
                        className="zkb-metric-selected-rm"
                        aria-label={`移除 ${meta.label}`}
                        title="移除"
                        onClick={() => handleToggleSecondaryMetric(key)}
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            <div className="zkb-metric-groups">
              {LIVE_DATA_METRIC_GROUPS.map((group) => (
                <div key={group.id} className="zkb-metric-group">
                  <div className="zkb-metric-group-title">{group.label}</div>
                  <div className="zkb-metric-chip-grid">
                    {group.keys.map((key) => {
                      const meta = LIVE_DATA_METRIC_META[key];
                      const orderIdx = selectedSecondaryMetrics.indexOf(key);
                      const isSelected = orderIdx >= 0;
                      const isMaxReached =
                        !isSelected && selectedSecondaryMetrics.length >= MAX_SECONDARY_METRICS;
                      const hasLiveValue = data?.metrics[key] !== undefined;
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={isMaxReached}
                          className={`zkb-metric-chip ${isSelected ? 'selected' : ''}`}
                          title={
                            isMaxReached
                              ? `最多选择 ${MAX_SECONDARY_METRICS} 项副指标`
                              : `${meta.label}${hasLiveValue ? '（已有实时数据）' : ''}`
                          }
                          onClick={() => handleToggleSecondaryMetric(key)}
                        >
                          {isSelected && (
                            <span className="zkb-metric-order-badge zkb-tabular">
                              {orderIdx + 1}
                            </span>
                          )}
                          <span className="zkb-ellipsis">{meta.shortLabel}</span>
                          {hasLiveValue && (
                            <span
                              className="zkb-metric-live-dot"
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="zkb-metric-selector-foot">
              <button
                type="button"
                className="zkb-btn xs"
                onClick={() =>
                  onUpdateDataPanelConfig({
                    primaryMetric: 'gmv',
                    secondaryMetrics: [...SECONDARY_METRIC_PRESETS.default6],
                  })
                }
              >
                恢复默认
              </button>
              <button
                type="button"
                className="zkb-btn xs primary"
                onClick={() => setSelectorOpen(false)}
              >
                完成
              </button>
            </div>
          </div>
        )}

        {alertEditorOpen && (
          <div className="zkb-alert-editor">
            <div className="zkb-alert-editor-toggles">
              <label className="zkb-alert-check">
                <input
                  type="checkbox"
                  checked={alertConfig.enabled}
                  onChange={(e) => commitAlertPatch({ enabled: e.target.checked })}
                />
                <span>开启经营预警</span>
              </label>
              <label className="zkb-alert-check">
                <input
                  type="checkbox"
                  checked={alertConfig.soundEnabled}
                  disabled={!alertConfig.enabled}
                  onChange={(e) => commitAlertPatch({ soundEnabled: e.target.checked })}
                />
                <span>异常提示音</span>
              </label>
            </div>

            <div className="zkb-alert-editor-grid">
              <div className="zkb-alert-field">
                <label htmlFor="zkb-alert-min-roi">1h ROI 下限</label>
                <input
                  id="zkb-alert-min-roi"
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  className="zkb-select zkb-tabular"
                  value={alertDraft.minRoi1h}
                  onChange={(e) =>
                    setAlertDraft((prev) => ({ ...prev, minRoi1h: e.target.value }))
                  }
                  onBlur={commitAlertDraftNumbers}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitAlertDraftNumbers();
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                />
              </div>
              <div className="zkb-alert-field">
                <label htmlFor="zkb-alert-min-online">在线人数下限</label>
                <input
                  id="zkb-alert-min-online"
                  type="number"
                  min={0}
                  max={100000}
                  step="1"
                  className="zkb-select zkb-tabular"
                  value={alertDraft.minOnlineUsers}
                  onChange={(e) =>
                    setAlertDraft((prev) => ({ ...prev, minOnlineUsers: e.target.value }))
                  }
                  onBlur={commitAlertDraftNumbers}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitAlertDraftNumbers();
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                />
              </div>
              <div className="zkb-alert-field">
                <label htmlFor="zkb-alert-min-bag">福袋余量下限</label>
                <input
                  id="zkb-alert-min-bag"
                  type="number"
                  min={0}
                  max={500}
                  step="1"
                  className="zkb-select zkb-tabular"
                  value={alertDraft.minLuckyBagRemaining}
                  onChange={(e) =>
                    setAlertDraft((prev) => ({ ...prev, minLuckyBagRemaining: e.target.value }))
                  }
                  onBlur={commitAlertDraftNumbers}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitAlertDraftNumbers();
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                />
              </div>
              <div className="zkb-alert-field">
                <label htmlFor="zkb-alert-max-cost">千川消耗上限(¥)</label>
                <input
                  id="zkb-alert-max-cost"
                  type="number"
                  min={0}
                  max={1000000}
                  step="10"
                  className="zkb-select zkb-tabular"
                  value={alertDraft.maxQcCostYuan}
                  onChange={(e) =>
                    setAlertDraft((prev) => ({ ...prev, maxQcCostYuan: e.target.value }))
                  }
                  onBlur={commitAlertDraftNumbers}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitAlertDraftNumbers();
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                />
              </div>
            </div>

            <div className="zkb-metric-selector-foot">
              <span className="zkb-alert-hint">填 0 表示关闭该项</span>
              <div className="zkb-hero-actions">
                <button
                  type="button"
                  className="zkb-btn xs"
                  onClick={() =>
                    onUpdateDataPanelConfig({
                      alerts: { ...DEFAULT_LIVE_DATA_ALERT_CONFIG },
                    })
                  }
                >
                  恢复默认
                </button>
                <button
                  type="button"
                  className="zkb-btn xs primary"
                  onClick={() => {
                    commitAlertDraftNumbers();
                    setAlertEditorOpen(false);
                  }}
                >
                  完成
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Anomaly Alerts Strip */}
      {alerts.length > 0 && (
        <div className="zkb-alert-strip" role="alert">
          {alerts.map((alert) => (
            <div key={alert.id} className={`zkb-alert-item severity-${alert.severity}`}>
              <span className={`zkb-alert-dot severity-${alert.severity}`} aria-hidden="true" />
              <div className="zkb-alert-copy">
                <strong>{alert.title}</strong>
                <span>{alert.detail}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Customizable 0–18 Secondary Metric Grid */}
      {selectedSecondaryMetrics.length === 0 ? (
        <button
          type="button"
          className="zkb-sec-empty-hint"
          onClick={() => setSelectorOpen(true)}
        >
          未选择副指标，点右上角「选择指标」自定义最多 {MAX_SECONDARY_METRICS} 项
        </button>
      ) : (
        <div className="zkb-sec-section">
          <div
            className={`zkb-sec-grid ${visibleSecondaryMetrics.length > 6 ? 'dense' : ''}`}
          >
            {visibleSecondaryMetrics.map((slotKey) => {
              const meta = LIVE_DATA_METRIC_META[slotKey];
              const valText = formatLiveDataMetricValue(slotKey, data?.metrics[slotKey]);
              const isRoi2Fallback = roi2FallbackSet.has(slotKey);
              const needsCompassUnlock =
                valText === '--' &&
                !data?.sources.compassTabOpen &&
                COMPASS_ONLY_HINT_METRICS.has(slotKey);
              const tileTitle = needsCompassUnlock
                ? '退款金额/退款率需后台挂罗盘大屏签名采集，点击「挂罗盘」一键开启'
                : meta.label;
              return (
                <div key={slotKey} className="zkb-sec-tile" title={tileTitle}>
                  <span className="zkb-sec-label">
                    <span className="zkb-ellipsis">{meta.shortLabel}</span>
                    {slotKey === 'pay_users' && isPayUsersEstimated && (
                      <span className="zkb-est-tag" title={payUsersEstTooltip}>
                        估
                      </span>
                    )}
                    {isRoi2Fallback && (
                      <span className="zkb-roi2-tag" title={ROI2_FALLBACK_TOOLTIP}>
                        投
                      </span>
                    )}
                    {needsCompassUnlock && (
                      <button
                        type="button"
                        className="zkb-compass-unlock-btn"
                        title="退款金额/退款率受抖店罗盘签名保护，点击一键后台挂罗盘大屏即可实时显示"
                        onClick={() => onOpenScreen('compass')}
                      >
                        挂罗盘
                      </button>
                    )}
                  </span>
                  <strong className="zkb-sec-val zkb-tabular">{valText}</strong>
                </div>
              );
            })}
          </div>
          {canCollapseMetrics && (
            <button
              type="button"
              className="zkb-sec-toggle-bar"
              aria-expanded={metricsExpanded}
              onClick={handleToggleMetricsExpanded}
            >
              {metricsExpanded
                ? `收起（当前显示全部 ${selectedSecondaryMetrics.length} 项）▴`
                : `展开其余 ${selectedSecondaryMetrics.length - 6} 项（共 ${selectedSecondaryMetrics.length} 项）▾`}
            </button>
          )}
        </div>
      )}

      {/* Trend Chart (Online Users / 5m Qianchuan ROI & PayAmt) */}
      {chartMode === 'online' ? (
        <OnlineSparkline
          points={data?.onlineTrend || []}
          latestFallback={data?.metrics.online_users}
          chartMode={chartMode}
          onChangeChartMode={setChartMode}
        />
      ) : (
        <QianchuanTrendChart
          points={data?.qianchuanTrend || []}
          minRoiThreshold={alertConfig.enabled ? alertConfig.minRoi1h : undefined}
          chartMode={chartMode}
          onChangeChartMode={setChartMode}
        />
      )}

      {/* Detail Sub-tabs */}
      <div className="zkb-card zkb-detail-card">
        <div className="zkb-subtabs" role="tablist" aria-label="实时数据明细">
          {(
            [
              { key: 'traffic', label: '流量渠道' },
              { key: 'sales', label: `销售量 (${products.length})` },
              { key: 'qianchuan', label: '千川投放' },
            ] as Array<{ key: DetailTabKey; label: string }>
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={detailTab === tab.key}
              className={`zkb-subtab ${detailTab === tab.key ? 'active' : ''}`}
              onClick={() => handleSelectDetailTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {detailTab === 'traffic' && (
          <div className="zkb-traffic-section">
            {channelSource !== 'compass_full' && (
              <div className="zkb-connect-banner">
                <span>
                  {channelSource === 'qianchuan_primary'
                    ? data?.sources.compassTabOpen
                      ? '已连罗盘 · 正在同步罗盘二级细分渠道，点右侧刷新或查看罗盘页可立即获取'
                      : '当前为千川一级渠道降级视图，挂罗盘大屏可看二级细分'
                    : '尚未连接罗盘大屏或千川渠道数据'}
                </span>
                <button
                  type="button"
                  className="zkb-btn xs accent"
                  onClick={() => onOpenScreen('compass')}
                >
                  {channelSource === 'qianchuan_primary' && data?.sources.compassTabOpen
                    ? '查看罗盘页'
                    : '挂罗盘大屏'}
                </button>
              </div>
            )}

            {sortedChannels.length > 0 ? (
              <div className="zkb-traffic-table">
                <div className="zkb-traffic-head">
                  <span>渠道来源</span>
                  <button
                    type="button"
                    className={`zkb-sort-head-btn num ${channelSortBy === 'traffic' ? 'active' : ''}`}
                    onClick={() => setChannelSortBy('traffic')}
                  >
                    流量占比{channelSortBy === 'traffic' ? ' ↓' : ''}
                  </button>
                  <button
                    type="button"
                    className={`zkb-sort-head-btn num ${channelSortBy === 'gmv' ? 'active' : ''}`}
                    onClick={() => setChannelSortBy('gmv')}
                  >
                    成交占比{channelSortBy === 'gmv' ? ' ↓' : ''}
                  </button>
                  <span className="num" title="成交转化效率 = 成交占比 ÷ 流量占比">
                    效率
                  </span>
                </div>
                {sortedChannels.map((ch, idx) => {
                  const color =
                    ch.color || FALLBACK_CHANNEL_COLORS[idx % FALLBACK_CHANNEL_COLORS.length];
                  const hasChildren = Boolean(ch.children && ch.children.length > 0);
                  const channelKey = ch.id || ch.name;
                  const defaultExpanded = isLiveRecommendChannel(ch);
                  const isExpanded = expandedChannels[channelKey] ?? defaultExpanded;
                  const eff = resolveChannelEfficiency(ch);

                  return (
                    <React.Fragment key={channelKey || `${idx}`}>
                      <div
                        className={`zkb-traffic-row ${hasChildren ? 'expandable' : ''}`}
                        title={hasChildren ? '点击展开/收起二级细分' : undefined}
                        onClick={
                          hasChildren
                            ? () => toggleChannelExpand(channelKey, defaultExpanded)
                            : undefined
                        }
                        role={hasChildren ? 'button' : undefined}
                        tabIndex={hasChildren ? 0 : undefined}
                        onKeyDown={
                          hasChildren
                            ? (e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  toggleChannelExpand(channelKey, defaultExpanded);
                                }
                              }
                            : undefined
                        }
                      >
                        <div className="zkb-channel-name">
                          <span
                            className="zkb-channel-dot"
                            style={{ backgroundColor: color }}
                          />
                          <span className="zkb-ellipsis" title={ch.name}>
                            {ch.name}
                          </span>
                          {hasChildren && (
                            <span
                              className="zkb-chevron"
                              aria-hidden="true"
                              title="点击展开/收起二级细分"
                            >
                              {isExpanded ? '▾' : '▸'}
                            </span>
                          )}
                        </div>
                        <div className="zkb-ratio-cell zkb-tabular">
                          <span>{formatPct(ch.trafficRatioPct)}</span>
                          <div className="zkb-ratio-track">
                            <div
                              className="zkb-ratio-fill traffic"
                              style={{
                                width: `${Math.min(100, Math.max(0, ch.trafficRatioPct))}%`,
                              }}
                            />
                          </div>
                        </div>
                        <div className="zkb-ratio-cell zkb-tabular">
                          <span>{formatPct(ch.gmvRatioPct)}</span>
                          <div className="zkb-ratio-track">
                            <div
                              className="zkb-ratio-fill gmv"
                              style={{
                                width: `${Math.min(100, Math.max(0, ch.gmvRatioPct))}%`,
                              }}
                            />
                          </div>
                        </div>
                        <div className="zkb-eff-cell zkb-tabular">
                          <span
                            className={`zkb-eff-badge tone-${eff.tone}`}
                            title="成交转化效率 = 成交占比 ÷ 流量占比"
                          >
                            {eff.text}
                          </span>
                        </div>
                      </div>

                      {hasChildren && isExpanded && (
                        <div className="zkb-subchannel-group">
                          {ch.children!.map((sub, subIdx) => {
                            const subEff = resolveChannelEfficiency(sub);
                            return (
                              <div
                                key={sub.id || `${ch.id}-sub-${subIdx}`}
                                className="zkb-traffic-row sub"
                              >
                                <div className="zkb-channel-name">
                                  <span
                                    className="zkb-channel-dot sub"
                                    style={{ backgroundColor: sub.color || color }}
                                  />
                                  <span className="zkb-ellipsis" title={sub.name}>
                                    {sub.name}
                                  </span>
                                </div>
                                <div className="zkb-ratio-cell zkb-tabular">
                                  <span>{formatPct(sub.trafficRatioPct)}</span>
                                  <div className="zkb-ratio-track thin">
                                    <div
                                      className="zkb-ratio-fill traffic"
                                      style={{
                                        width: `${Math.min(100, Math.max(0, sub.trafficRatioPct))}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                                <div className="zkb-ratio-cell zkb-tabular">
                                  <span>{formatPct(sub.gmvRatioPct)}</span>
                                  <div className="zkb-ratio-track thin">
                                    <div
                                      className="zkb-ratio-fill gmv"
                                      style={{
                                        width: `${Math.min(100, Math.max(0, sub.gmvRatioPct))}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                                <div className="zkb-eff-cell zkb-tabular">
                                  <span
                                    className={`zkb-eff-badge sub tone-${subEff.tone}`}
                                    title="成交转化效率 = 成交占比 ÷ 流量占比"
                                  >
                                    {subEff.text}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            ) : (
              <div className="zkb-empty-inline">
                暂无流量渠道分布，点击「后台挂罗盘大屏」或「打开千川大屏」接入。
              </div>
            )}
          </div>
        )}

        {detailTab === 'sales' && (
          <div className="zkb-sales-section">
            {rankedProducts.length > 0 ? (
              <div className="zkb-sales-list">
                {rankedProducts.map((p, idx) => {
                  const prodKey = p.productId || p.linkNo || String(p.linkIndex);
                  const deltaOrders5m = productDelta5m[prodKey] || 0;
                  const highClickNoPay = (p.clickUcnt ?? 0) >= 30 && p.payOrderNum === 0;
                  const ctrPct =
                    p.exposureUcnt && p.exposureUcnt > 0 && p.clickUcnt !== undefined
                      ? (p.clickUcnt / p.exposureUcnt) * 100
                      : undefined;
                  const cvrPct =
                    p.clickUcnt && p.clickUcnt > 0 && p.payUcnt !== undefined
                      ? (p.payUcnt / p.clickUcnt) * 100
                      : p.conversionRatePct;
                  const hasFunnel = p.exposureUcnt !== undefined || p.clickUcnt !== undefined;

                  return (
                    <div
                      key={`${p.productId || p.linkNo}_${p.linkIndex}`}
                      className={`zkb-sales-row ${p.isExplaining ? 'explaining' : ''}`}
                    >
                      <div className={`zkb-rank-badge ${idx < 3 ? `top-${idx + 1}` : ''}`}>
                        {idx + 1}
                      </div>
                      <div className="zkb-sales-main">
                        <div className="zkb-sales-title-line">
                          <span className="zkb-link-chip">{p.linkNo || `${p.linkIndex}号`}</span>
                          <span className="zkb-sales-title" title={p.title}>
                            {p.title}
                          </span>
                        </div>
                        <div className="zkb-sales-meta zkb-tabular">
                          <span>售 {p.payOrderNum}</span>
                          {p.stockNum !== undefined && <span>库 {p.stockNum}</span>}
                          <strong className="gmv">{formatShortCurrency(p.payOrderGmvYuan)}</strong>
                          {deltaOrders5m > 0 ? (
                            <span
                              className="zkb-sales-badge spike"
                              title="近5分钟新增成交单数"
                            >
                              🔥 +{deltaOrders5m}单
                            </span>
                          ) : highClickNoPay ? (
                            <span
                              className="zkb-sales-badge warn"
                              title="点击较高但暂未成交，建议关注讲解或价格"
                            >
                              高点未转
                            </span>
                          ) : null}
                        </div>
                        {hasFunnel && (
                          <div className="zkb-sales-funnel zkb-tabular">
                            曝 {formatCount(p.exposureUcnt)} · 点 {formatCount(p.clickUcnt)}
                            {ctrPct !== undefined ? ` (${ctrPct.toFixed(1)}%)` : ''}
                            {cvrPct !== undefined ? ` · 转 ${cvrPct.toFixed(1)}%` : ''}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className={`zkb-btn xs ${p.isExplaining ? 'active' : 'accent'}`}
                        disabled={Boolean(p.isExplaining)}
                        onClick={() => onManualExplain(p.linkIndex)}
                      >
                        {p.isExplaining ? '讲解中' : '讲解'}
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="zkb-empty-inline">尚未读取到中控台挂车商品列表</div>
            )}
          </div>
        )}

        {detailTab === 'qianchuan' && (
          <div className="zkb-qc-section">
            <div className="zkb-qc-kpis">
              <div className="zkb-qc-kpi">
                <span>综合成本</span>
                <strong className="zkb-tabular">{formatShortCurrency(qcCost)}</strong>
              </div>
              <div className="zkb-qc-kpi">
                <span>1h ROI</span>
                <strong className="zkb-tabular accent">
                  {formatLiveDataMetricValue('qc_roi_1h', qcRoi1h)}
                </strong>
              </div>
              <div className="zkb-qc-kpi">
                <span>1h 净成交</span>
                <strong className="zkb-tabular">{formatShortCurrency(qcPayAmt1h)}</strong>
              </div>
              <div className="zkb-qc-kpi">
                <span>订单成本</span>
                <strong className="zkb-tabular">{formatShortCurrency(qcOrderCost)}</strong>
              </div>
            </div>

            {funnelStages.length > 0 ? (
              <>
                {data?.sources.roi2Diverged && (
                  <div className="zkb-qc-scope-note">
                    千川全域投放期漏斗 · 停投后保持投放期统计（与上方全场数据口径不同）
                  </div>
                )}
                <div className="zkb-funnel">
                  {funnelStages.map((stage) => (
                    <div key={stage.label} className="zkb-funnel-row">
                      <div className="zkb-funnel-labels">
                        <span className="name">{stage.label}</span>
                        <span className="sub">{stage.sub}</span>
                      </div>
                      <div className="zkb-funnel-bar-wrap">
                        <div
                          className={`zkb-funnel-bar ${stage.tone}`}
                          style={{ width: `${stage.barPct}%` }}
                        />
                        <strong className="zkb-funnel-val zkb-tabular">{stage.value}</strong>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="zkb-connect-banner">
                <span>尚未绑定千川账户，点击「打开千川大屏」识别一次账户后即可后台自动同步</span>
                <button
                  type="button"
                  className="zkb-btn xs accent"
                  onClick={() => onOpenScreen('qianchuan')}
                >
                  打开千川大屏
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {data?.lastError && (
        <div className="zkb-error-strip" title={data.lastError}>
          ⚠ {data.lastError}
        </div>
      )}

      {/* Connection Actions Footer Strip */}
      <div className="zkb-conn-strip">
        <div className="zkb-conn-actions">
          <button
            type="button"
            className={`zkb-btn xs ${data?.sources.compassTabOpen ? 'connected' : ''}`}
            title={
              data?.sources.compassTabOpen
                ? `罗盘大屏已连接（${formatClock(data?.sources.compassUpdatedAt)}）`
                : '后台打开罗盘大屏，解锁二级渠道与核心指标'
            }
            onClick={() => onOpenScreen('compass')}
          >
            {data?.sources.compassTabOpen ? '罗盘已连 ✓' : '后台挂罗盘大屏'}
          </button>
          <button
            type="button"
            className="zkb-btn xs"
            onClick={() => onOpenScreen('qianchuan')}
          >
            打开千川大屏
          </button>
          <button
            type="button"
            className="zkb-btn xs primary"
            disabled={Boolean(refreshing)}
            onClick={onRefreshNow}
          >
            {refreshing ? '刷新中...' : '刷新'}
          </button>
        </div>
        <div className="zkb-auto-refresh-row">
          <div className="zkb-auto-refresh-controls">
            <button
              type="button"
              className={`zkb-auto-refresh-toggle ${autoRefreshEnabled ? 'active' : ''}`}
              aria-pressed={autoRefreshEnabled}
              onClick={() =>
                onUpdateDataPanelConfig({ autoRefreshEnabled: !autoRefreshEnabled })
              }
            >
              <span className="zkb-auto-refresh-dot" aria-hidden="true" />
              <span>自动刷新</span>
            </button>
            <select
              className="zkb-auto-refresh-select"
              aria-label="自动刷新频率"
              value={refreshIntervalSec}
              onChange={(e) =>
                onUpdateDataPanelConfig({
                  refreshIntervalSec: Number(e.target.value),
                  autoRefreshEnabled: true,
                })
              }
            >
              {refreshPresetOptions.map((sec) => (
                <option key={sec} value={sec}>
                  {sec}秒
                </option>
              ))}
            </select>
          </div>
          <div className="zkb-conn-time zkb-tabular">
            {autoRefreshEnabled ? `每 ${refreshIntervalSec}s 自动 · ` : '自动已暂停 · '}
            更新于 {formatClock(data?.updatedAt)}
          </div>
        </div>
      </div>
    </div>
  );
});

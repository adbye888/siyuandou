import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  LIVE_DATA_METRIC_META,
  formatLiveDataMetricValue,
  type LiveAggregatedScreenData,
  type LiveConsoleProductItem,
  type LiveDataMetricKey,
  type LiveDataOnlinePoint,
  type LiveDataPanelDefaults,
  type LiveDataTrafficChannel,
} from '@douyin-assistant/shared';

export interface LiveDataPanelProps {
  data: LiveAggregatedScreenData | null;
  products: LiveConsoleProductItem[];
  config: LiveDataPanelDefaults;
  roomId: string;
  refreshing?: boolean;
  onUpdateDataPanelConfig: (patch: Partial<LiveDataPanelDefaults>) => void;
  onOpenScreen: (target: 'compass' | 'qianchuan') => void;
  onRefreshNow: () => void;
  onManualExplain: (linkIndex: number) => void;
}

type DetailTabKey = LiveDataPanelDefaults['defaultDetailTab'];

const ALL_METRIC_KEYS = Object.keys(LIVE_DATA_METRIC_META) as LiveDataMetricKey[];

const DEFAULT_SECONDARY_SLOTS: Array<LiveDataMetricKey | null> = [
  'avg_watch_duration',
  'new_fans',
  'pay_users',
  'gpm',
  'qc_cost',
  'qc_roi_1h',
];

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

interface OnlineSparklineProps {
  points: LiveDataOnlinePoint[];
  latestFallback?: number;
}

function OnlineSparkline({ points, latestFallback }: OnlineSparklineProps) {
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
        <span className="zkb-card-title">在线人数</span>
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
}

export function LiveDataPanel({
  data,
  products,
  config,
  roomId,
  refreshing = false,
  onUpdateDataPanelConfig,
  onOpenScreen,
  onRefreshNow,
  onManualExplain,
}: LiveDataPanelProps) {
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTabKey>(config.defaultDetailTab || 'traffic');
  const [expandedChannels, setExpandedChannels] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [justUpdated, setJustUpdated] = useState(false);
  const prevUpdatedAtRef = useRef<number | undefined>(data?.updatedAt);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const nextTs = data?.updatedAt;
    if (
      typeof nextTs === 'number' &&
      Number.isFinite(nextTs) &&
      (prevUpdatedAtRef.current === undefined || nextTs > prevUpdatedAtRef.current)
    ) {
      prevUpdatedAtRef.current = nextTs;
      setNowMs(Date.now());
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

  const effectiveRoomId = roomId || data?.roomId || '';
  const secondarySlots = useMemo<Array<LiveDataMetricKey | null>>(
    () =>
      Array.from({ length: 6 }, (_, idx) => {
        const raw = config.secondaryMetrics?.[idx];
        return raw && raw in LIVE_DATA_METRIC_META ? raw : null;
      }),
    [config.secondaryMetrics],
  );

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

  const handleSecondarySlotChange = (slotIdx: number, rawValue: string) => {
    const nextSlots = [...secondarySlots];
    nextSlots[slotIdx] = rawValue ? (rawValue as LiveDataMetricKey) : null;
    onUpdateDataPanelConfig({ secondaryMetrics: nextSlots });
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

  const freshnessBadge = useMemo<{
    tone: 'syncing' | 'idle' | 'fresh' | 'stale';
    text: string;
  }>(() => {
    if (refreshing) {
      return { tone: 'syncing', text: '↻ 同步中...' };
    }
    if (!data?.updatedAt || !Number.isFinite(data.updatedAt)) {
      return { tone: 'idle', text: '等待同步' };
    }
    const ageSec = Math.max(0, Math.floor((nowMs - data.updatedAt) / 1000));
    if (ageSec <= 5) {
      return { tone: 'fresh', text: '● 刚刚更新' };
    }
    if (ageSec < 60) {
      const freshLimit = Math.max(refreshIntervalSec + 15, 45);
      return {
        tone: ageSec <= freshLimit ? 'fresh' : 'stale',
        text: `● ${ageSec}秒前`,
      };
    }
    return {
      tone: 'stale',
      text: `● ${Math.floor(ageSec / 60)}分前`,
    };
  }, [refreshing, data?.updatedAt, nowMs, refreshIntervalSec]);

  return (
    <div className="zkb-data-panel">
      {/* Hero Primary Metric Card */}
      <div className={`zkb-hero-card ${justUpdated ? 'updated' : ''}`}>
        <div className="zkb-hero-top">
          <div className="zkb-hero-label-wrap">
            <span className="zkb-hero-label">{primaryMeta.label}</span>
            {liveStatusText && (
              <span
                className={`zkb-live-chip ${liveStatusText.includes('直播中') ? 'live' : ''}`}
              >
                {liveStatusText}
              </span>
            )}
          </div>
          <button
            type="button"
            className={`zkb-metric-picker-btn ${selectorOpen ? 'open' : ''}`}
            onClick={() => setSelectorOpen((v) => !v)}
          >
            {selectorOpen ? '收起指标' : '选择指标'}
          </button>
        </div>

        <div className="zkb-hero-value zkb-tabular">{primaryValText}</div>

        <div className="zkb-hero-meta">
          <div className="zkb-hero-meta-left">
            <span className="zkb-hero-room">
              {effectiveRoomId ? `房号 ${effectiveRoomId.slice(-8)}` : '等待连接直播间'}
            </span>
            <span
              className={`zkb-fresh-badge tone-${freshnessBadge.tone} ${justUpdated ? 'updated' : ''}`}
              title={sourceClockTooltip}
            >
              {freshnessBadge.text}
            </span>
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
                {ALL_METRIC_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {LIVE_DATA_METRIC_META[key].label}
                  </option>
                ))}
              </select>
            </div>

            <div className="zkb-metric-selector-grid">
              {secondarySlots.map((slotKey, idx) => (
                <div key={idx} className="zkb-metric-slot-editor">
                  <label htmlFor={`zkb-sec-metric-${idx}`}>副指标 {idx + 1}</label>
                  <select
                    id={`zkb-sec-metric-${idx}`}
                    className="zkb-select"
                    value={slotKey || ''}
                    onChange={(e) => handleSecondarySlotChange(idx, e.target.value)}
                  >
                    <option value="">（留空）</option>
                    {ALL_METRIC_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {LIVE_DATA_METRIC_META[key].label}
                      </option>
                    ))}
                  </select>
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
                    secondaryMetrics: [...DEFAULT_SECONDARY_SLOTS],
                  })
                }
              >
                恢复默认指标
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
      </div>

      {/* 2x3 Secondary Metric Grid */}
      <div className="zkb-sec-grid">
        {secondarySlots.map((slotKey, idx) => {
          if (!slotKey) {
            return (
              <button
                key={`empty-${idx}`}
                type="button"
                className="zkb-sec-tile empty"
                onClick={() => setSelectorOpen(true)}
                title="点击配置副指标"
              >
                <span className="zkb-sec-label">副指标 {idx + 1}</span>
                <strong className="zkb-sec-val">+ 设置</strong>
              </button>
            );
          }
          const meta = LIVE_DATA_METRIC_META[slotKey];
          const valText = formatLiveDataMetricValue(slotKey, data?.metrics[slotKey]);
          return (
            <div key={`${slotKey}-${idx}`} className="zkb-sec-tile" title={meta.label}>
              <span className="zkb-sec-label">{meta.shortLabel}</span>
              <strong className="zkb-sec-val zkb-tabular">{valText}</strong>
            </div>
          );
        })}
      </div>

      {/* Online Users Sparkline */}
      <OnlineSparkline
        points={data?.onlineTrend || []}
        latestFallback={data?.metrics.online_users}
      />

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
                    ? '当前为千川一级渠道降级视图，挂罗盘大屏可看二级细分'
                    : '尚未连接罗盘大屏或千川渠道数据'}
                </span>
                <button
                  type="button"
                  className="zkb-btn xs accent"
                  onClick={() => onOpenScreen('compass')}
                >
                  挂罗盘大屏
                </button>
              </div>
            )}

            {channels.length > 0 ? (
              <div className="zkb-traffic-table">
                <div className="zkb-traffic-head">
                  <span>渠道来源</span>
                  <span className="num">流量占比</span>
                  <span className="num">成交占比</span>
                </div>
                {channels.map((ch, idx) => {
                  const color =
                    ch.color || FALLBACK_CHANNEL_COLORS[idx % FALLBACK_CHANNEL_COLORS.length];
                  const hasChildren = Boolean(ch.children && ch.children.length > 0);
                  const channelKey = ch.id || ch.name;
                  const defaultExpanded = isLiveRecommendChannel(ch);
                  const isExpanded = expandedChannels[channelKey] ?? defaultExpanded;

                  return (
                    <React.Fragment key={channelKey || `${idx}`}>
                      <div
                        className={`zkb-traffic-row ${hasChildren ? 'expandable' : ''}`}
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
                            <span className="zkb-chevron" aria-hidden="true">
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
                      </div>

                      {hasChildren && isExpanded && (
                        <div className="zkb-subchannel-group">
                          {ch.children!.map((sub, subIdx) => (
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
                            </div>
                          ))}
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
                {rankedProducts.map((p, idx) => (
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
                      </div>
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
                ))}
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
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  classifyAnchorMessageRole,
  classifyTopicMessage,
  extractMentionedLinkNumbers,
  getBuyerTagMeta,
  hasHighIntentTag,
  isLikelyUnmaskedNickname,
  type CloudLiveTimelineAnalytics,
  type CloudTopicRecord,
  type LiveTimelineBucket,
} from '@douyin-assistant/shared';
import {
  Activity,
  CheckCircle2,
  Clock,
  Filter,
  MessageSquare,
  Radio,
  Search,
  Sparkles,
  TrendingUp,
  UserCheck,
  X,
} from 'lucide-react';
import { cloudAdminApi } from '../../api';
import { readStoredJson, writeStoredJson } from '../../theme';

export type ChartViewMode = 'gmv_conversion' | 'comments_reply' | 'traffic_retention';

export interface ChartScriptFilters {
  excludeAnchorBroadcast: boolean;
  excludeAnchorReplies: boolean;
  excludeAdminFills: boolean;
  excludeLuckyBag: boolean;
  questionsOnly: boolean;
  highIntentOnly: boolean;
}

type DrilldownFilterTab =
  | 'buyer_questions'
  | 'buyer_normal'
  | 'high_intent'
  | 'unreplied'
  | 'anchor_targeted'
  | 'anchor_broadcast'
  | 'all';

type BucketTableSortMode = 'time' | 'gmv' | 'online' | 'comments' | 'conversion';

interface LiveTimelineChartProps {
  analytics: CloudLiveTimelineAnalytics | null;
  storeId: string;
  roomId: string;
  selectedBucketStart: number | null;
  onSelectBucket: (bucketStart: number | null) => void;
  onLocateLink?: (linkNo: string) => void;
  onMarkWarmupAccount?: (author: string) => Promise<void> | void;
  onNotify?: (msg: string, err?: boolean) => void;
  reloadNonce?: number;
}

function formatYuan(val: number): string {
  const num = Number(val) || 0;
  if (num >= 10_000) return `¥${(num / 10_000).toFixed(2)}万`;
  return `¥${num.toFixed(2).replace(/\.00$/, '')}`;
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function buildAreaPath(linePath: string, points: Array<{ x: number; y: number }>, baseY: number): string {
  if (!linePath || points.length === 0) return '';
  const first = points[0];
  const last = points[points.length - 1];
  return `${linePath} L ${last.x.toFixed(1)} ${baseY.toFixed(1)} L ${first.x.toFixed(1)} ${baseY.toFixed(1)} Z`;
}

function computeFilteredBucketStats(bucket: LiveTimelineBucket, filters: ChartScriptFilters) {
  let buyerPrimary = bucket.buyerNormalCommentCount;
  if (filters.highIntentOnly) {
    buyerPrimary = bucket.highIntentBuyerCount;
  } else if (filters.questionsOnly) {
    buyerPrimary = bucket.buyerQuestionCount;
  } else if (!filters.excludeLuckyBag) {
    buyerPrimary = bucket.buyerCommentCount;
  }

  const anchorBroadcast = filters.excludeAnchorBroadcast ? 0 : bucket.anchorBroadcastCount;
  const adminFills = filters.excludeAdminFills ? 0 : bucket.repliedCount;
  const anchorReplies = filters.excludeAnchorReplies ? 0 : bucket.anchorTargetedReplyCount;
  const combinedReplies = adminFills + anchorReplies;
  const denominator = filters.questionsOnly ? bucket.buyerQuestionCount : buyerPrimary;
  const rateDenominator = Math.max(denominator, combinedReplies > 0 ? 1 : 0);
  const replyRatePct =
    denominator > 0
      ? Math.min(100, Math.round((combinedReplies / denominator) * 100))
      : rateDenominator > 0
        ? Math.min(100, Math.round((combinedReplies / rateDenominator) * 100))
        : 0;

  return {
    buyerPrimary,
    anchorBroadcast,
    adminFills,
    anchorReplies,
    combinedReplies,
    replyRatePct,
  };
}

const WAR_CHART_PREFS_KEY = 'douyin_admin_war_chart_prefs_v1';

interface StoredWarChartPrefs {
  chartView: ChartViewMode;
  filters: ChartScriptFilters;
  showValueLabels: boolean;
}

const DEFAULT_WAR_CHART_PREFS: StoredWarChartPrefs = {
  chartView: 'comments_reply',
  filters: {
    excludeAnchorBroadcast: true,
    excludeAnchorReplies: false,
    excludeAdminFills: false,
    excludeLuckyBag: true,
    questionsOnly: false,
    highIntentOnly: false,
  },
  showValueLabels: true,
};

export function LiveTimelineChart({
  analytics,
  storeId,
  roomId,
  selectedBucketStart,
  onSelectBucket,
  onLocateLink,
  onMarkWarmupAccount,
  onNotify,
  reloadNonce = 0,
}: LiveTimelineChartProps) {
  const [initialPrefs] = useState<StoredWarChartPrefs>(() => {
    const saved = readStoredJson<Partial<StoredWarChartPrefs>>(
      WAR_CHART_PREFS_KEY,
      DEFAULT_WAR_CHART_PREFS,
    );
    return {
      chartView:
        saved.chartView === 'gmv_conversion' ||
        saved.chartView === 'comments_reply' ||
        saved.chartView === 'traffic_retention'
          ? saved.chartView
          : DEFAULT_WAR_CHART_PREFS.chartView,
      filters: {
        ...DEFAULT_WAR_CHART_PREFS.filters,
        ...(saved.filters || {}),
      },
      showValueLabels:
        typeof saved.showValueLabels === 'boolean'
          ? saved.showValueLabels
          : DEFAULT_WAR_CHART_PREFS.showValueLabels,
    };
  });
  const [chartView, setChartView] = useState<ChartViewMode>(initialPrefs.chartView);
  const [filters, setFilters] = useState<ChartScriptFilters>(initialPrefs.filters);
  const [showValueLabels, setShowValueLabels] = useState<boolean>(initialPrefs.showValueLabels);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [tableSort, setTableSort] = useState<BucketTableSortMode>('time');

  useEffect(() => {
    writeStoredJson<StoredWarChartPrefs>(WAR_CHART_PREFS_KEY, {
      chartView,
      filters,
      showValueLabels,
    });
  }, [chartView, filters, showValueLabels]);

  // Drilldown panel state
  const [drillTab, setDrillTab] = useState<DrilldownFilterTab>('buyer_questions');
  const [drillExcludeStaff, setDrillExcludeStaff] = useState(true);
  const [drillKeyword, setDrillKeyword] = useState('');
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState<string | null>(null);
  const [drillRecords, setDrillRecords] = useState<CloudTopicRecord[]>([]);
  const drillReqSeqRef = useRef(0);

  const buckets = analytics?.buckets || [];
  const breakdown = analytics?.messageBreakdown;

  const computedSeries = useMemo(
    () =>
      buckets.map((bucket) => ({
        bucket,
        ...computeFilteredBucketStats(bucket, filters),
      })),
    [buckets, filters],
  );

  const lockedItem = useMemo(() => {
    if (selectedBucketStart === null) return null;
    return computedSeries.find((x) => x.bucket.bucketStart === selectedBucketStart) || null;
  }, [computedSeries, selectedBucketStart]);

  const activeItem = useMemo(() => {
    if (hoverIdx !== null && computedSeries[hoverIdx]) return computedSeries[hoverIdx];
    if (lockedItem) return lockedItem;
    return computedSeries.length > 0 ? computedSeries[computedSeries.length - 1] : null;
  }, [computedSeries, hoverIdx, lockedItem]);

  const sortedTableSeries = useMemo(() => {
    const list = [...computedSeries];
    if (tableSort === 'gmv') {
      list.sort(
        (a, b) =>
          b.bucket.deltaGmvYuan - a.bucket.deltaGmvYuan ||
          b.bucket.deltaOrders - a.bucket.deltaOrders,
      );
    } else if (tableSort === 'online') {
      list.sort(
        (a, b) =>
          b.bucket.maxOnlineUsers - a.bucket.maxOnlineUsers ||
          b.bucket.avgOnlineUsers - a.bucket.avgOnlineUsers,
      );
    } else if (tableSort === 'comments') {
      list.sort(
        (a, b) =>
          b.buyerPrimary - a.buyerPrimary ||
          b.bucket.buyerQuestionCount - a.bucket.buyerQuestionCount,
      );
    } else if (tableSort === 'conversion') {
      list.sort(
        (a, b) =>
          b.bucket.avgWatchPayRatePct - a.bucket.avgWatchPayRatePct ||
          b.bucket.avgUvValueYuan - a.bucket.avgUvValueYuan,
      );
    }
    return list;
  }, [computedSeries, tableSort]);

  const maxTableDeltaGmv = useMemo(
    () => Math.max(1, ...computedSeries.map((s) => s.bucket.deltaGmvYuan)),
    [computedSeries],
  );

  useEffect(() => {
    const seq = ++drillReqSeqRef.current;
    if (!lockedItem) {
      setDrillRecords([]);
      setDrillError(null);
      setDrillLoading(false);
      return;
    }
    let cancelled = false;
    setDrillLoading(true);
    setDrillError(null);
    void (async () => {
      try {
        const res = await cloudAdminApi.getTopicInsights({
          startTime: lockedItem.bucket.bucketStart,
          endTime: lockedItem.bucket.bucketEnd,
          storeId: storeId || undefined,
          roomId: roomId || undefined,
          dedupe: true,
        });
        if (cancelled || seq !== drillReqSeqRef.current) return;
        if (res.ok && Array.isArray(res.records)) {
          setDrillRecords(res.records);
        } else {
          setDrillRecords([]);
          const errMsg = '加载该时段弹幕明细失败';
          setDrillError(errMsg);
          onNotify?.(errMsg, true);
        }
      } catch (err) {
        if (cancelled || seq !== drillReqSeqRef.current) return;
        const errMsg = err instanceof Error ? err.message : '加载该时段弹幕明细失败';
        setDrillRecords([]);
        setDrillError(errMsg);
        onNotify?.(errMsg, true);
      } finally {
        if (!cancelled && seq === drillReqSeqRef.current) {
          setDrillLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    lockedItem?.bucket.bucketStart,
    lockedItem?.bucket.bucketEnd,
    storeId,
    roomId,
    reloadNonce,
    onNotify,
  ]);

  const geom = useMemo(() => {
    const plotW = 800;
    const plotH = 220;
    const padT = 16;
    const padB = 12;
    const innerH = plotH - padT - padB;
    const n = Math.max(1, computedSeries.length);
    const step = plotW / n;
    const barW = Math.min(34, Math.max(8, step * 0.44));

    const maxGmv = Math.max(100, ...computedSeries.map((s) => s.bucket.deltaGmvYuan));
    const maxConv = Math.max(1, ...computedSeries.map((s) => s.bucket.avgWatchPayRatePct));
    const maxOnline = Math.max(10, ...computedSeries.map((s) => s.bucket.avgOnlineUsers));
    const maxUv = Math.max(5, ...computedSeries.map((s) => s.bucket.avgUvValueYuan));
    const maxComments = Math.max(
      5,
      ...computedSeries.map((s) =>
        Math.max(s.buyerPrimary, s.combinedReplies, s.anchorBroadcast),
      ),
    );

    const gmvPoints: Array<{ x: number; y: number }> = [];
    const convPoints: Array<{ x: number; y: number }> = [];
    const onlinePoints: Array<{ x: number; y: number }> = [];
    const replyRatePoints: Array<{ x: number; y: number }> = [];
    const uvPoints: Array<{ x: number; y: number }> = [];

    const nodes = computedSeries.map((s, idx) => {
      const cx = idx * step + step / 2;
      const gmvH = (s.bucket.deltaGmvYuan / maxGmv) * innerH;
      const gmvY = padT + innerH - gmvH;

      const primaryH = (s.buyerPrimary / maxComments) * innerH;
      const primaryY = padT + innerH - primaryH;

      const adminFillH = (s.adminFills / maxComments) * innerH;
      const anchorReplyH = (s.anchorReplies / maxComments) * innerH;
      const broadcastH = (s.anchorBroadcast / maxComments) * innerH;

      const convY = padT + innerH - (s.bucket.avgWatchPayRatePct / maxConv) * innerH;
      const onlineY = padT + innerH - (s.bucket.avgOnlineUsers / maxOnline) * innerH;
      const onlineBarH = (s.bucket.avgOnlineUsers / maxOnline) * innerH;
      const onlineBarY = padT + innerH - onlineBarH;
      const replyRateY = padT + innerH - (s.replyRatePct / 100) * innerH;
      const uvY = padT + innerH - (s.bucket.avgUvValueYuan / maxUv) * innerH;

      gmvPoints.push({ x: cx, y: gmvY });
      convPoints.push({ x: cx, y: convY });
      onlinePoints.push({ x: cx, y: onlineY });
      replyRatePoints.push({ x: cx, y: replyRateY });
      uvPoints.push({ x: cx, y: uvY });

      return {
        ...s,
        idx,
        cx,
        leftPct: (cx / plotW) * 100,
        barW,
        gmvH,
        gmvY,
        primaryH,
        primaryY,
        adminFillH,
        anchorReplyH,
        broadcastH,
        convY,
        onlineY,
        onlineBarH,
        onlineBarY,
        replyRateY,
        uvY,
      };
    });

    const baseY = padT + innerH;
    const convPath = buildSmoothPath(convPoints);
    const convAreaPath = buildAreaPath(convPath, convPoints, baseY);
    const onlinePath = buildSmoothPath(onlinePoints);
    const replyRatePath = buildSmoothPath(replyRatePoints);
    const replyRateAreaPath = buildAreaPath(replyRatePath, replyRatePoints, baseY);
    const uvPath = buildSmoothPath(uvPoints);
    const uvAreaPath = buildAreaPath(uvPath, uvPoints, baseY);

    return {
      plotW,
      plotH,
      padT,
      innerH,
      baseY,
      maxGmv,
      maxConv,
      maxOnline,
      maxUv,
      maxComments,
      nodes,
      convPath,
      convAreaPath,
      onlinePath,
      replyRatePath,
      replyRateAreaPath,
      uvPath,
      uvAreaPath,
    };
  }, [computedSeries]);

  const drillFilteredRecords = useMemo(() => {
    const kw = drillKeyword.trim().toLowerCase();
    return drillRecords.filter((rec) => {
      const kind = rec.messageKind || classifyTopicMessage(rec);
      const isWarmup = Boolean(rec.isWarmupAccount) || kind === 'warmup_account';
      if (
        drillExcludeStaff &&
        (rec.isAnchor || isWarmup) &&
        drillTab !== 'anchor_targeted' &&
        drillTab !== 'anchor_broadcast'
      ) {
        return false;
      }
      if (drillTab === 'buyer_questions') {
        if (rec.isSystem || rec.isAnchor || isWarmup || !rec.isQuestion) return false;
      } else if (drillTab === 'buyer_normal') {
        if (rec.isSystem || rec.isAnchor || isWarmup) return false;
        if (kind === 'lucky_bag_spam') return false;
      } else if (drillTab === 'high_intent') {
        if (rec.isSystem || rec.isAnchor || isWarmup || !hasHighIntentTag(rec.userTags)) return false;
      } else if (drillTab === 'unreplied') {
        if (rec.isSystem || rec.isAnchor || isWarmup || !rec.isQuestion || rec.filledText) return false;
      } else if (drillTab === 'anchor_targeted') {
        if (!rec.isAnchor || classifyAnchorMessageRole(rec) !== 'targeted_reply') return false;
      } else if (drillTab === 'anchor_broadcast') {
        if (!rec.isAnchor || classifyAnchorMessageRole(rec) !== 'broadcast') return false;
      }

      if (kw) {
        const hit = [
          rec.text,
          rec.author,
          rec.matchedFaqQuestion,
          rec.filledText,
          ...(rec.userTags || []),
        ]
          .filter(Boolean)
          .some((s) => String(s).toLowerCase().includes(kw));
        if (!hit) return false;
      }
      return true;
    });
  }, [drillRecords, drillTab, drillExcludeStaff, drillKeyword]);

  const toggleFilter = (key: keyof ChartScriptFilters) => {
    setFilters((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <section id="war-chart-anchor" className="war-panel">
      <div className="war-panel-head">
        <div>
          <div className="war-panel-title-row">
            <TrendingUp size={17} />
            <strong>全时段趋势组合大盘 &amp; 话术交互过滤</strong>
            <span className="war-pill-subtle">点击任意柱子可下钻查看该时段话术与转化明细</span>
          </div>
          <p className="war-panel-sub">
            将成交增量、观看成交率、公屏评论回复率、主播循环话术与中控值班事件同步叠加，点击下方胶囊可实时重算图表。
          </p>
        </div>

        <div className="war-segmented">
          <button
            type="button"
            className={chartView === 'comments_reply' ? 'active' : ''}
            onClick={() => setChartView('comments_reply')}
          >
            <MessageSquare size={14} />
            <span>评论回复与话术</span>
          </button>
          <button
            type="button"
            className={chartView === 'gmv_conversion' ? 'active' : ''}
            onClick={() => setChartView('gmv_conversion')}
          >
            <TrendingUp size={14} />
            <span>成交增量与转化</span>
          </button>
          <button
            type="button"
            className={chartView === 'traffic_retention' ? 'active' : ''}
            onClick={() => setChartView('traffic_retention')}
          >
            <Activity size={14} />
            <span>在线流量与 UV</span>
          </button>
        </div>
      </div>

      {/* Clickable Anchor / Admin Script Filters */}
      <div className="war-filter-ribbon">
        <span className="war-filter-label">
          <Filter size={13} />
          <span>话术与身份过滤：</span>
        </span>
        <button
          type="button"
          className={`war-filter-chip ${filters.excludeAnchorBroadcast ? 'active' : ''}`}
          onClick={() => toggleFilter('excludeAnchorBroadcast')}
          title="排除主播及自动发评的循环广播/暖场刷屏，点击可切换叠加对比显示"
        >
          <span>过滤主播广播刷屏</span>
          {breakdown && <b>{breakdown.anchorBroadcastCount}</b>}
        </button>
        <button
          type="button"
          className={`war-filter-chip ${filters.excludeAnchorReplies ? 'active-amber' : ''}`}
          onClick={() => toggleFilter('excludeAnchorReplies')}
          title="排除主播/管理员在公屏直接 @买家 的回复，纯看中控助手填回表现"
        >
          <span>过滤主播/管理员 @回复</span>
          {breakdown && <b>{breakdown.anchorTargetedReplyCount}</b>}
        </button>
        <button
          type="button"
          className={`war-filter-chip ${filters.excludeAdminFills ? 'active-amber' : ''}`}
          onClick={() => toggleFilter('excludeAdminFills')}
          title="排除中控助手填入回复，单独观察主播公屏回复或纯买家互动"
        >
          <span>过滤中控助手填回</span>
          {breakdown && <b>{breakdown.adminFilledCount}</b>}
        </button>
        <button
          type="button"
          className={`war-filter-chip ${filters.excludeLuckyBag ? 'active' : ''}`}
          onClick={() => toggleFilter('excludeLuckyBag')}
          title="排除扣1/福袋/来了等低价值刷屏弹幕"
        >
          <span>过滤福袋刷屏</span>
          {breakdown && <b>{breakdown.luckyBagSpamCount}</b>}
        </button>
        <button
          type="button"
          className={`war-filter-chip ${filters.questionsOnly ? 'active-blue' : ''}`}
          onClick={() => toggleFilter('questionsOnly')}
          title="仅以买家提问数作为统计基准并计算提问回复率"
        >
          <span>仅看买家提问</span>
          {breakdown && <b>{breakdown.buyerQuestionCount}</b>}
        </button>
        <button
          type="button"
          className={`war-filter-chip ${filters.highIntentOnly ? 'active-blue' : ''}`}
          onClick={() => toggleFilter('highIntentOnly')}
          title="仅统计带有待支付/已加购/求讲解/求补货/问询等高意向标签买家"
        >
          <span>仅高意向买家</span>
          {breakdown && <b>{breakdown.highIntentBuyerCount}</b>}
        </button>
      </div>

      {computedSeries.length === 0 ? (
        <div className="war-empty-box">
          当前筛选条件下暂无时段快照或弹幕数据。请确认中控插件已打开抖音直播中控台并保持在线采样。
        </div>
      ) : (
        <div className="war-chart-shell">
          <div className="war-chart-legend-head">
            <div className="war-chart-legend-row">
              {chartView === 'comments_reply' && (
                <>
                  <span>
                    <i style={{ background: '#6366f1' }} />
                    {filters.highIntentOnly
                      ? '高意向买家弹幕(柱)'
                      : filters.questionsOnly
                        ? '买家提问数(柱)'
                        : '正常买家弹幕(柱)'}
                  </span>
                  {!filters.excludeAdminFills && (
                    <span>
                      <i style={{ background: '#10b981' }} /> 中控已填回(绿柱)
                    </span>
                  )}
                  {!filters.excludeAnchorReplies && (
                    <span>
                      <i style={{ background: '#0ea5e9' }} /> 主播/管理员 @回复(青柱)
                    </span>
                  )}
                  {!filters.excludeAnchorBroadcast && (
                    <span>
                      <i style={{ background: '#a78bfa' }} /> 主播广播刷屏(紫柱)
                    </span>
                  )}
                  <span>
                    <i style={{ background: '#f59e0b' }} /> 动态回复率%(平滑曲线)
                  </span>
                </>
              )}
              {chartView === 'gmv_conversion' && (
                <>
                  <span>
                    <i style={{ background: '#3b82f6' }} /> 时段新增成交(柱)
                  </span>
                  <span>
                    <i style={{ background: '#10b981' }} /> 观看成交率%(绿线)
                  </span>
                  <span>
                    <i style={{ background: '#f59e0b' }} /> 平均在线人数(琥珀虚线)
                  </span>
                </>
              )}
              {chartView === 'traffic_retention' && (
                <>
                  <span>
                    <i style={{ background: '#0ea5e9' }} /> 平均在线人数(柱)
                  </span>
                  <span>
                    <i style={{ background: '#10b981' }} /> UV 价值 ¥(曲线)
                  </span>
                </>
              )}
            </div>
            <button
              type="button"
              className={`war-filter-chip ${showValueLabels ? 'active-blue' : ''}`}
              onClick={() => setShowValueLabels((v) => !v)}
              title="切换是否在柱顶与曲线节点直接显示数值"
            >
              <span>显示数值</span>
            </button>
          </div>

          {/* Axis + Fluid SVG Geometry (text lives in DOM, geometry scales cleanly without font distortion) */}
          <div className="war-chart-stage">
            <div className="war-y-axis war-y-left tabular-nums">
              <span>
                {chartView === 'comments_reply'
                  ? `${geom.maxComments}条`
                  : chartView === 'gmv_conversion'
                    ? formatYuan(geom.maxGmv)
                    : `${geom.maxOnline}人`}
              </span>
              <span>
                {chartView === 'comments_reply'
                  ? `${Math.round(geom.maxComments / 2)}条`
                  : chartView === 'gmv_conversion'
                    ? formatYuan(geom.maxGmv / 2)
                    : `${Math.round(geom.maxOnline / 2)}人`}
              </span>
              <span>0</span>
            </div>

            <div className="war-svg-viewport">
              <div className="war-svg-stage-wrap" onMouseLeave={() => setHoverIdx(null)}>
                <svg
                  className="war-svg-canvas"
                  viewBox={`0 0 ${geom.plotW} ${geom.plotH}`}
                  preserveAspectRatio="none"
                >
                <defs>
                  <linearGradient id="warGradBlue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#60a5fa" stopOpacity="0.95" />
                    <stop offset="100%" stopColor="#2563eb" stopOpacity="0.45" />
                  </linearGradient>
                  <linearGradient id="warGradIndigo" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#818cf8" stopOpacity="0.95" />
                    <stop offset="100%" stopColor="#4f46e5" stopOpacity="0.42" />
                  </linearGradient>
                  <linearGradient id="warGradGreen" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#34d399" stopOpacity="0.92" />
                    <stop offset="100%" stopColor="#059669" stopOpacity="0.48" />
                  </linearGradient>
                  <linearGradient id="warGradSky" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.92" />
                    <stop offset="100%" stopColor="#0284c7" stopOpacity="0.48" />
                  </linearGradient>
                  <linearGradient id="warGradAreaAmber" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.01" />
                  </linearGradient>
                  <linearGradient id="warGradAreaEmerald" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#10b981" stopOpacity="0.24" />
                    <stop offset="100%" stopColor="#10b981" stopOpacity="0.01" />
                  </linearGradient>
                </defs>

                {[0.25, 0.5, 0.75, 1].map((r) => {
                  const y = geom.padT + geom.innerH * (1 - r);
                  return (
                    <line
                      key={r}
                      x1={0}
                      x2={geom.plotW}
                      y1={y}
                      y2={y}
                      stroke="var(--chart-grid)"
                      strokeDasharray="4 4"
                    />
                  );
                })}
                <line
                  x1={0}
                  x2={geom.plotW}
                  y1={geom.baseY}
                  y2={geom.baseY}
                  stroke="var(--chart-axis)"
                />

                {geom.nodes.map((node) => {
                  const isLocked = selectedBucketStart === node.bucket.bucketStart;
                  const isHovered = hoverIdx === node.idx;
                  const slotW = geom.plotW / Math.max(1, geom.nodes.length);

                  return (
                    <g
                      key={node.bucket.bucketStart}
                      style={{ cursor: 'pointer' }}
                      onMouseEnter={() => setHoverIdx(node.idx)}
                      onClick={() =>
                        onSelectBucket(isLocked ? null : node.bucket.bucketStart)
                      }
                    >
                      <rect
                        x={node.idx * slotW}
                        y={0}
                        width={slotW}
                        height={geom.plotH}
                        fill={
                          isLocked
                            ? 'rgba(79, 140, 255, 0.13)'
                            : isHovered
                              ? 'rgba(148, 163, 184, 0.06)'
                              : 'transparent'
                        }
                      />
                      {(isLocked || isHovered) && (
                        <line
                          x1={node.cx}
                          x2={node.cx}
                          y1={geom.padT}
                          y2={geom.baseY}
                          stroke={isLocked ? 'rgba(96, 165, 250, 0.5)' : 'rgba(148, 163, 184, 0.3)'}
                          strokeDasharray="3 3"
                        />
                      )}

                      {chartView === 'gmv_conversion' && (
                        <rect
                          x={node.cx - node.barW / 2}
                          y={node.gmvY}
                          width={node.barW}
                          height={Math.max(3, node.gmvH)}
                          rx="4"
                          fill={
                            node.bucket.deltaGmvYuan > 0
                              ? 'url(#warGradBlue)'
                              : 'rgba(79, 140, 255, 0.18)'
                          }
                        />
                      )}

                      {chartView === 'traffic_retention' && (
                        <rect
                          x={node.cx - node.barW / 2}
                          y={node.onlineBarY}
                          width={node.barW}
                          height={Math.max(3, node.onlineBarH)}
                          rx="4"
                          fill="url(#warGradSky)"
                        />
                      )}

                      {chartView === 'comments_reply' && (
                        <>
                          <rect
                            x={node.cx - node.barW * 0.56}
                            y={node.primaryY}
                            width={node.barW * 0.48}
                            height={Math.max(3, node.primaryH)}
                            rx="3"
                            fill="url(#warGradIndigo)"
                          />
                          {!filters.excludeAdminFills && node.adminFillH > 0 && (
                            <rect
                              x={node.cx - node.barW * 0.02}
                              y={geom.baseY - node.adminFillH}
                              width={node.barW * 0.44}
                              height={Math.max(2, node.adminFillH)}
                              rx="2.5"
                              fill="url(#warGradGreen)"
                            />
                          )}
                          {!filters.excludeAnchorReplies && node.anchorReplyH > 0 && (
                            <rect
                              x={node.cx - node.barW * 0.02}
                              y={Math.max(
                                geom.padT,
                                geom.baseY - node.adminFillH - node.anchorReplyH,
                              )}
                              width={node.barW * 0.44}
                              height={Math.max(2, node.anchorReplyH)}
                              rx="2.5"
                              fill="url(#warGradSky)"
                            />
                          )}
                          {!filters.excludeAnchorBroadcast && node.broadcastH > 0 && (
                            <rect
                              x={node.cx + node.barW * 0.46}
                              y={geom.baseY - node.broadcastH}
                              width={Math.max(4, node.barW * 0.24)}
                              height={Math.max(2, node.broadcastH)}
                              rx="2"
                              fill="rgba(167, 139, 250, 0.55)"
                            />
                          )}
                        </>
                      )}
                    </g>
                  );
                })}

                {chartView === 'gmv_conversion' && (
                  <>
                    {geom.convAreaPath && (
                      <path d={geom.convAreaPath} fill="url(#warGradAreaEmerald)" />
                    )}
                    <path
                      d={geom.convPath}
                      fill="none"
                      stroke="#10b981"
                      strokeWidth="2.4"
                      vectorEffect="non-scaling-stroke"
                    />
                    <path
                      d={geom.onlinePath}
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="1.8"
                      strokeDasharray="5 3"
                      vectorEffect="non-scaling-stroke"
                    />
                  </>
                )}

                {chartView === 'comments_reply' && (
                  <>
                    {geom.replyRateAreaPath && (
                      <path d={geom.replyRateAreaPath} fill="url(#warGradAreaAmber)" />
                    )}
                    <path
                      d={geom.replyRatePath}
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="2.4"
                      vectorEffect="non-scaling-stroke"
                    />
                  </>
                )}

                {chartView === 'traffic_retention' && (
                  <>
                    {geom.uvAreaPath && (
                      <path d={geom.uvAreaPath} fill="url(#warGradAreaEmerald)" />
                    )}
                    <path
                      d={geom.uvPath}
                      fill="none"
                      stroke="#10b981"
                      strokeWidth="2.4"
                      vectorEffect="non-scaling-stroke"
                    />
                  </>
                )}
              </svg>

              {/* Non-distorting HTML overlay: bar value labels, dot markers & floating hover tooltip */}
              <div className="chart-overlay-layer tabular-nums" aria-hidden="true">
                {geom.nodes.map((node) => {
                  const isFocus =
                    hoverIdx === node.idx ||
                    selectedBucketStart === node.bucket.bucketStart;
                  const primaryNumeric =
                    chartView === 'comments_reply'
                      ? node.buyerPrimary
                      : chartView === 'gmv_conversion'
                        ? node.bucket.deltaGmvYuan
                        : node.bucket.avgOnlineUsers;
                  const primaryTopPct =
                    ((chartView === 'comments_reply'
                      ? node.primaryY
                      : chartView === 'gmv_conversion'
                        ? node.gmvY
                        : node.onlineBarY) /
                      geom.plotH) *
                    100;
                  const curveTopPct =
                    ((chartView === 'comments_reply'
                      ? node.replyRateY
                      : chartView === 'gmv_conversion'
                        ? node.convY
                        : node.uvY) /
                      geom.plotH) *
                    100;
                  const curveColor =
                    chartView === 'comments_reply' ? '#f59e0b' : '#10b981';
                  const curveLabel =
                    chartView === 'comments_reply'
                      ? `${node.replyRatePct}%`
                      : chartView === 'gmv_conversion'
                        ? `${node.bucket.avgWatchPayRatePct}%`
                        : `¥${node.bucket.avgUvValueYuan}`;
                  const barLabel =
                    chartView === 'comments_reply'
                      ? `${node.buyerPrimary}`
                      : chartView === 'gmv_conversion'
                        ? formatYuan(node.bucket.deltaGmvYuan)
                        : `${node.bucket.avgOnlineUsers}`;

                  const shouldShowBarLabel =
                    showValueLabels &&
                    primaryNumeric > 0 &&
                    (isFocus || geom.nodes.length <= 18 || node.idx % 2 === 0);

                  return (
                    <React.Fragment key={`ov_${node.bucket.bucketStart}`}>
                      {shouldShowBarLabel && (
                        <span
                          className="chart-bar-value-label"
                          style={{
                            left: `${node.leftPct}%`,
                            top: `${Math.max(8, primaryTopPct - 1.5)}%`,
                          }}
                        >
                          {barLabel}
                        </span>
                      )}
                      {isFocus && (
                        <>
                          <span
                            className="chart-dot-marker"
                            style={{
                              left: `${node.leftPct}%`,
                              top: `${curveTopPct}%`,
                              background: curveColor,
                            }}
                          />
                          {showValueLabels && (
                            <span
                              className="chart-curve-badge"
                              style={{
                                left: `${node.leftPct}%`,
                                top: `${Math.max(12, curveTopPct)}%`,
                                background: curveColor,
                              }}
                            >
                              {curveLabel}
                            </span>
                          )}
                        </>
                      )}
                    </React.Fragment>
                  );
                })}

                {hoverIdx !== null && geom.nodes[hoverIdx] && (() => {
                  const hNode = geom.nodes[hoverIdx];
                  const flipRight = hNode.leftPct > 56;
                  return (
                    <div
                      className="chart-floating-tooltip"
                      style={
                        flipRight
                          ? { right: `${Math.max(2, 100 - hNode.leftPct + 2)}%` }
                          : { left: `${Math.min(70, hNode.leftPct + 2)}%` }
                      }
                    >
                      <div className="chart-floating-tooltip-head">
                        <strong>{hNode.bucket.label}</strong>
                        <span>点击下钻明细</span>
                      </div>
                      {chartView === 'comments_reply' && (
                        <>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#818cf8' }} />
                              {filters.highIntentOnly
                                ? '高意向买家'
                                : filters.questionsOnly
                                  ? '买家提问'
                                  : '正常买家弹幕'}
                            </span>
                            <strong>{hNode.buyerPrimary} 条</strong>
                          </div>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#34d399' }} />
                              中控填回 / 主播@
                            </span>
                            <strong>
                              {hNode.adminFills} / {hNode.anchorReplies}
                            </strong>
                          </div>
                          {!filters.excludeAnchorBroadcast && (
                            <div className="chart-floating-tooltip-row">
                              <span className="chart-floating-tooltip-label">
                                <i style={{ background: '#a78bfa' }} />
                                主播广播刷屏
                              </span>
                              <strong>{hNode.anchorBroadcast} 条</strong>
                            </div>
                          )}
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#f59e0b' }} />
                              动态回复率
                            </span>
                            <strong>{hNode.replyRatePct}%</strong>
                          </div>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#60a5fa' }} />
                              时段新增成交
                            </span>
                            <strong>
                              {formatYuan(hNode.bucket.deltaGmvYuan)} (+{hNode.bucket.deltaOrders}单)
                            </strong>
                          </div>
                        </>
                      )}
                      {chartView === 'gmv_conversion' && (
                        <>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#60a5fa' }} />
                              时段新增成交
                            </span>
                            <strong>
                              {formatYuan(hNode.bucket.deltaGmvYuan)} (+{hNode.bucket.deltaOrders}单)
                            </strong>
                          </div>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#34d399' }} />
                              观看成交率
                            </span>
                            <strong>{hNode.bucket.avgWatchPayRatePct}%</strong>
                          </div>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#f59e0b' }} />
                              在线均 / 峰
                            </span>
                            <strong>
                              {hNode.bucket.avgOnlineUsers} / {hNode.bucket.maxOnlineUsers} 人
                            </strong>
                          </div>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#818cf8' }} />
                              UV 价值
                            </span>
                            <strong>¥{hNode.bucket.avgUvValueYuan}</strong>
                          </div>
                        </>
                      )}
                      {chartView === 'traffic_retention' && (
                        <>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#38bdf8' }} />
                              在线均 / 峰
                            </span>
                            <strong>
                              {hNode.bucket.avgOnlineUsers} / {hNode.bucket.maxOnlineUsers} 人
                            </strong>
                          </div>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#34d399' }} />
                              UV 价值
                            </span>
                            <strong>¥{hNode.bucket.avgUvValueYuan}</strong>
                          </div>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#f59e0b' }} />
                              观看成交率
                            </span>
                            <strong>{hNode.bucket.avgWatchPayRatePct}%</strong>
                          </div>
                          <div className="chart-floating-tooltip-row">
                            <span className="chart-floating-tooltip-label">
                              <i style={{ background: '#818cf8' }} />
                              时段新增成交
                            </span>
                            <strong>{formatYuan(hNode.bucket.deltaGmvYuan)}</strong>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}
              </div>
              </div>

              <div className="war-x-axis tabular-nums">
                {geom.nodes.map((node) => {
                  const show =
                    geom.nodes.length <= 14 ||
                    node.idx % Math.ceil(geom.nodes.length / 10) === 0 ||
                    selectedBucketStart === node.bucket.bucketStart ||
                    hoverIdx === node.idx;
                  return (
                    <button
                      key={`x_${node.bucket.bucketStart}`}
                      type="button"
                      className={`war-x-tick ${selectedBucketStart === node.bucket.bucketStart ? 'active' : ''}`}
                      onClick={() =>
                        onSelectBucket(
                          selectedBucketStart === node.bucket.bucketStart
                            ? null
                            : node.bucket.bucketStart,
                        )
                      }
                    >
                      {show ? node.bucket.label.split('-')[0] : ''}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="war-y-axis war-y-right tabular-nums">
              <span>
                {chartView === 'comments_reply'
                  ? '100%'
                  : chartView === 'gmv_conversion'
                    ? `${geom.maxConv.toFixed(1)}%`
                    : `¥${geom.maxUv.toFixed(1)}`}
              </span>
              <span>
                {chartView === 'comments_reply'
                  ? '50%'
                  : chartView === 'gmv_conversion'
                    ? `${(geom.maxConv / 2).toFixed(1)}%`
                    : `¥${(geom.maxUv / 2).toFixed(1)}`}
              </span>
              <span>0</span>
            </div>
          </div>

          {activeItem && (
            <div className="war-chart-summary-bar tabular-nums">
              <div className="war-chart-summary-left">
                <span className="tag q">{activeItem.bucket.label}</span>
                <span>
                  新增成交 <strong>{formatYuan(activeItem.bucket.deltaGmvYuan)}</strong> (+{activeItem.bucket.deltaOrders}单)
                </span>
                <span>
                  在线均/峰 <strong>{activeItem.bucket.avgOnlineUsers} / {activeItem.bucket.maxOnlineUsers}</strong>
                </span>
                <span>
                  转化/UV <strong>{activeItem.bucket.avgWatchPayRatePct}% · ¥{activeItem.bucket.avgUvValueYuan}</strong>
                </span>
                <span>
                  当前口径弹幕 <strong>{activeItem.buyerPrimary}</strong> 条 · 有效回复 <strong>{activeItem.combinedReplies}</strong>（中控 {activeItem.adminFills} + 主播@ {activeItem.anchorReplies}） · 回复率 <strong>{activeItem.replyRatePct}%</strong>
                </span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  onSelectBucket(
                    selectedBucketStart === activeItem.bucket.bucketStart
                      ? null
                      : activeItem.bucket.bucketStart,
                  )
                }
              >
                {selectedBucketStart === activeItem.bucket.bucketStart
                  ? '收起时段下钻'
                  : '点击下钻此时段话术'}
              </button>
            </div>
          )}
        </div>
      )}

      {buckets.length > 0 && (
        <div className="war-bucket-section">
          <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <strong>分时段核心经营对比表</strong>
              <span className="muted">点击任意时段行即可在下方下钻查看该时段话术与转化明细</span>
            </div>
            <div className="war-pill-group">
              {(
                [
                  ['time', '按时间'],
                  ['gmv', '成交最多 ↓'],
                  ['online', '人数最多 ↓'],
                  ['comments', '评论最多 ↓'],
                  ['conversion', '转化最高 ↓'],
                ] as Array<[BucketTableSortMode, string]>
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  className={`war-filter-chip ${tableSort === mode ? 'active-blue' : ''}`}
                  onClick={() => setTableSort(mode)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="war-bucket-table-wrap tabular-nums">
            <table className="war-bucket-table">
              <thead>
                <tr>
                  <th>时段</th>
                  <th>新增成交 / 单量</th>
                  <th>累计成交</th>
                  <th>在线均 / 峰</th>
                  <th>买家弹幕 / 提问</th>
                  <th>有效回复 / 回复率</th>
                  <th>转化率 / UV</th>
                </tr>
              </thead>
              <tbody>
                {sortedTableSeries.map((row) => {
                  const b = row.bucket;
                  const isSel = selectedBucketStart === b.bucketStart;
                  const isPeakGmv = analytics?.peakGmvBucket?.bucketStart === b.bucketStart;
                  const isPeakOnline = analytics?.peakOnlineBucket?.bucketStart === b.bucketStart;
                  const isPeakComment = analytics?.peakCommentBucket?.bucketStart === b.bucketStart;
                  const isPeakConv = analytics?.peakConversionBucket?.bucketStart === b.bucketStart;
                  const gmvPct =
                    b.deltaGmvYuan > 0
                      ? Math.max(6, Math.min(100, Math.round((b.deltaGmvYuan / maxTableDeltaGmv) * 100)))
                      : 0;
                  return (
                    <tr
                      key={`tbl_${b.bucketStart}`}
                      className={isSel ? 'selected' : ''}
                      onClick={() => onSelectBucket(isSel ? null : b.bucketStart)}
                    >
                      <td>
                        <div className="row wrap" style={{ gap: 4 }}>
                          <strong>{b.label}</strong>
                          {isPeakGmv && <span className="tag ok">成交最多</span>}
                          {isPeakOnline && <span className="tag">人数最多</span>}
                          {isPeakComment && <span className="tag q">评论最热</span>}
                          {isPeakConv && <span className="tag amber">转化最佳</span>}
                        </div>
                      </td>
                      <td>
                        <div>
                          <strong>{formatYuan(b.deltaGmvYuan)}</strong>
                          <span className="muted"> ({b.deltaOrders}单)</span>
                        </div>
                        <div className="war-gmv-bar-track">
                          <div className="war-gmv-bar-fill" style={{ width: `${gmvPct}%` }} />
                        </div>
                      </td>
                      <td>{formatYuan(b.cumulativeGmvYuan)}</td>
                      <td>
                        {b.avgOnlineUsers} / <strong>{b.maxOnlineUsers}</strong>
                      </td>
                      <td>
                        <strong>{row.buyerPrimary}</strong>
                        <span className="muted"> ({b.buyerQuestionCount}问)</span>
                      </td>
                      <td>
                        {row.combinedReplies}
                        <span className="muted"> ({row.replyRatePct}%)</span>
                      </td>
                      <td>
                        <strong>{b.avgWatchPayRatePct}%</strong>
                        <span className="muted"> · ¥{b.avgUvValueYuan}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Bucket Drilldown Panel */}
      {lockedItem && (
        <div className="war-drilldown-card">
          <div className="between" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <Clock size={15} />
              <strong>时段话术与转化下钻 · {lockedItem.bucket.label}</strong>
              <span className="tag ok">
                新增 {formatYuan(lockedItem.bucket.deltaGmvYuan)} ({lockedItem.bucket.deltaOrders} 单)
              </span>
              {lockedItem.bucket.explainingLinks.length > 0 && (
                <span className="tag q">
                  在讲：{lockedItem.bucket.explainingLinks.join('、')}
                </span>
              )}
              {lockedItem.bucket.mentionedLinks.slice(0, 3).map((m) => (
                <button
                  key={m.linkNo}
                  type="button"
                  className="war-link-pill"
                  onClick={() => onLocateLink?.(m.linkNo)}
                  title="点击定位到下方商品列表对应链接"
                >
                  提{m.linkNo} ×{m.count}
                  {m.lookCount > 0 ? ` (求看${m.lookCount})` : ''}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => onSelectBucket(null)}
            >
              <X size={14} />
              <span>关闭下钻</span>
            </button>
          </div>

          {lockedItem.bucket.activeOperators.length > 0 && (
            <div className="war-op-strip">
              <span className="muted">该时段值班中控：</span>
              {lockedItem.bucket.activeOperators.map((op) => (
                <span key={op.operatorId} className="tag">
                  <UserCheck size={12} />
                  {op.operatorName}：填回 {op.replyCount} · 暖场 {op.warmupCount} · AI {op.aiCount}
                </span>
              ))}
            </div>
          )}

          <div className="war-drill-toolbar">
            <div className="war-pill-group">
              {(
                [
                  ['buyer_questions', '仅买家提问'],
                  ['buyer_normal', '正常买家弹幕'],
                  ['high_intent', '高意向买家'],
                  ['unreplied', '未回复漏答'],
                  ['anchor_targeted', '主播/管理员 @回复'],
                  ['anchor_broadcast', '主播广播刷屏'],
                  ['all', '全部去重弹幕'],
                ] as Array<[DrilldownFilterTab, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`war-filter-chip ${drillTab === key ? 'active-blue' : ''}`}
                  onClick={() => setDrillTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="row wrap" style={{ gap: 8 }}>
              <label className="check-row muted">
                <input
                  type="checkbox"
                  checked={drillExcludeStaff}
                  onChange={(e) => setDrillExcludeStaff(e.target.checked)}
                />
                <span>隐藏主播与自动回复话术</span>
              </label>
              <div className="war-search-box">
                <Search size={13} />
                <input
                  placeholder="搜话术/昵称/链接..."
                  value={drillKeyword}
                  onChange={(e) => setDrillKeyword(e.target.value)}
                />
              </div>
            </div>
          </div>

          {drillLoading ? (
            <div className="muted" style={{ padding: '16px 4px' }}>
              正在加载该时段去重后的完整弹幕明细...
            </div>
          ) : drillError ? (
            <div className="tone-danger" style={{ padding: '14px 4px' }}>
              {drillError}
            </div>
          ) : drillFilteredRecords.length === 0 ? (
            <div className="muted" style={{ padding: '14px 4px' }}>
              当前过滤条件在该时段暂无匹配弹幕（已同步总数 {drillRecords.length} 条）。
            </div>
          ) : (
            <div className="war-drill-list">
              {drillFilteredRecords.slice(0, 120).map((rec) => {
                const role = classifyAnchorMessageRole(rec);
                const isWarmup =
                  Boolean(rec.isWarmupAccount) ||
                  (rec.messageKind || classifyTopicMessage(rec)) === 'warmup_account';
                const mentioned =
                  !rec.isAnchor && !rec.isSystem && !isWarmup
                    ? extractMentionedLinkNumbers(rec.text)
                    : [];
                return (
                  <div key={rec.id} className="war-drill-row">
                    <span className="war-drill-time tabular-nums">
                      {formatClock(rec.timestamp)}
                    </span>
                    <div className="war-drill-badges">
                      {rec.isAnchor ? (
                        <span className={`tag ${role === 'targeted_reply' ? 'q' : 'amber'}`}>
                          <Radio size={11} />
                          {role === 'targeted_reply' ? '主播/管理员 @回复' : '主播广播'}
                        </span>
                      ) : rec.isSystem ? (
                        <span className="tag">系统</span>
                      ) : isWarmup ? (
                        <span className="tag amber">暖场自发</span>
                      ) : (
                        <>
                          {rec.userTags?.map((t) => {
                            const meta = getBuyerTagMeta(t);
                            return (
                              <span key={t} className={`tag war-tone-${meta.tone}`}>
                                {t}
                              </span>
                            );
                          })}
                          {rec.isQuestion && <span className="tag q">提问</span>}
                        </>
                      )}
                    </div>
                    <span className="war-drill-author">
                      <span>{rec.author}</span>
                      {!rec.isAnchor &&
                        !rec.isSystem &&
                        !isWarmup &&
                        onMarkWarmupAccount &&
                        isLikelyUnmaskedNickname(rec.author) && (
                          <button
                            type="button"
                            className="btn"
                            onClick={() => void onMarkWarmupAccount(rec.author)}
                            style={{ marginLeft: 5, padding: '1px 6px', fontSize: 10.5, lineHeight: '15px' }}
                            title="将该账号标为己方小号并从大屏统计中剔除"
                          >
                            标为小号
                          </button>
                        )}
                    </span>
                    <div className="war-drill-content">
                      <div>{rec.text}</div>
                      {(rec.matchedFaqQuestion || rec.filledText || mentioned.length > 0) && (
                        <div className="war-drill-meta">
                          {mentioned.map((num) => (
                            <button
                              key={num}
                              type="button"
                              className="war-link-pill"
                              onClick={() => onLocateLink?.(`${num}号`)}
                            >
                              {num}号链接
                            </button>
                          ))}
                          {rec.matchedFaqQuestion && (
                            <span className="tag ok">
                              <Sparkles size={11} />
                              FAQ：{rec.matchedFaqQuestion}
                            </span>
                          )}
                          {rec.filledText && (
                            <span className="tag ok">
                              <CheckCircle2 size={11} />
                              中控填回：{rec.filledText.slice(0, 60)}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

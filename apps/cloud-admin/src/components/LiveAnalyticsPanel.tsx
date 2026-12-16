import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  formatDateKey,
  type CloudLiveProductSummary,
  type CloudLiveTimelineAnalytics,
  type LiveConsoleProductItem,
  type LiveProductAnalyticsItem,
  type StoreProfile,
} from '@douyin-assistant/shared';
import { cloudAdminApi } from '../api';

interface LiveAnalyticsPanelProps {
  date: string;
  storeId: string;
  stores: StoreProfile[];
  onNotify: (msg: string, err?: boolean) => void;
}

function formatDurationText(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    return `${h}小时${m}分${rem}秒`;
  }
  if (s >= 60) {
    return `${Math.floor(s / 60)}分${s % 60}秒`;
  }
  return `${s}秒`;
}

function formatYuan(val: number): string {
  const num = Number(val) || 0;
  if (num >= 10_000) {
    return `¥${(num / 10_000).toFixed(2)}万`;
  }
  return `¥${num.toFixed(2).replace(/\.00$/, '')}`;
}

export function LiveAnalyticsPanel({
  date,
  storeId,
  stores,
  onNotify,
}: LiveAnalyticsPanelProps) {
  const effectiveDate = date || formatDateKey();
  const [bucketMinutes, setBucketMinutes] = useState<15 | 30 | 60>(30);
  const [productSort, setProductSort] = useState<'mentions' | 'potential' | 'gmv' | 'index'>(
    'mentions',
  );
  const [productKeyword, setProductKeyword] = useState('');
  const [importStoreId, setImportStoreId] = useState(
    () => storeId || stores[0]?.id || '',
  );
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [timeline, setTimeline] = useState<CloudLiveTimelineAnalytics | null>(null);
  const [productSummary, setProductSummary] = useState<CloudLiveProductSummary | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [chartView, setChartView] = useState<'gmv_conversion' | 'comments_reply'>(
    'gmv_conversion',
  );

  useEffect(() => {
    if (storeId) {
      setImportStoreId(storeId);
    } else if (!importStoreId && stores[0]?.id) {
      setImportStoreId(stores[0].id);
    }
  }, [storeId, stores, importStoreId]);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const [metricsRes, productsRes] = await Promise.all([
        cloudAdminApi.getLiveMetrics({
          date: effectiveDate,
          storeId: storeId || undefined,
          bucketMinutes,
        }),
        cloudAdminApi.getLiveProducts({
          date: effectiveDate,
          storeId: storeId || undefined,
          keyword: productKeyword.trim() || undefined,
          sortBy: productSort,
        }),
      ]);
      if (metricsRes.ok) {
        setTimeline(metricsRes.analytics);
      }
      if (productsRes.ok) {
        setProductSummary(productsRes.summary);
      }
    } finally {
      setLoading(false);
    }
  }, [effectiveDate, storeId, bucketMinutes, productKeyword, productSort]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const handleImportProducts = async (items: LiveConsoleProductItem[]) => {
    const targetStoreId = storeId || importStoreId || stores[0]?.id;
    if (!targetStoreId) {
      onNotify('请先在右侧选择一个要导入的店铺', true);
      return;
    }
    if (items.length === 0) {
      onNotify('当前没有可导入的直播商品', true);
      return;
    }
    setImporting(true);
    try {
      const res = await cloudAdminApi.importLiveProductsToLibrary({
        storeId: targetStoreId,
        items,
        pushToClients: true,
      });
      if (res.ok) {
        onNotify(
          `已同步到店铺知识库：新增 ${res.addedCount || 0} 条、补全 ${res.updatedCount || 0} 条，并下发到 ${res.pushedClients || 0} 个在线中控`,
        );
        await loadAnalytics();
      } else {
        onNotify(res.error || '导入商品库失败', true);
      }
    } finally {
      setImporting(false);
    }
  };

  const latestSnap = timeline?.latestSnapshot;
  const buckets = timeline?.buckets || [];
  const activeBucket =
    hoverIdx !== null && buckets[hoverIdx]
      ? buckets[hoverIdx]
      : buckets.length > 0
        ? buckets[buckets.length - 1]
        : null;

  const chartGeometry = useMemo(() => {
    const width = 760;
    const height = 220;
    const padL = 44;
    const padR = 44;
    const padT = 18;
    const padB = 34;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const n = Math.max(1, buckets.length);
    const step = plotW / n;
    const barW = Math.min(28, Math.max(8, step * 0.48));

    const maxGmv = Math.max(100, ...buckets.map((b) => b.deltaGmvYuan));
    const maxComments = Math.max(5, ...buckets.map((b) => b.buyerCommentCount));
    const maxOnline = Math.max(10, ...buckets.map((b) => b.avgOnlineUsers));
    const maxConv = Math.max(1, ...buckets.map((b) => b.avgWatchPayRatePct));

    const gmvLinePoints: string[] = [];
    const convLinePoints: string[] = [];
    const onlineLinePoints: string[] = [];
    const replyRateLinePoints: string[] = [];

    const bars = buckets.map((b, idx) => {
      const cx = padL + idx * step + step / 2;
      const gmvH = (b.deltaGmvYuan / maxGmv) * plotH;
      const commentH = (b.buyerCommentCount / maxComments) * plotH;
      const repliedH = (b.repliedCount / maxComments) * plotH;
      const onlineY = padT + plotH - (b.avgOnlineUsers / maxOnline) * plotH;
      const convY = padT + plotH - (b.avgWatchPayRatePct / maxConv) * plotH;
      const replyRateY = padT + plotH - (b.replyRatePct / 100) * plotH;

      gmvLinePoints.push(`${cx.toFixed(1)},${(padT + plotH - gmvH).toFixed(1)}`);
      onlineLinePoints.push(`${cx.toFixed(1)},${onlineY.toFixed(1)}`);
      convLinePoints.push(`${cx.toFixed(1)},${convY.toFixed(1)}`);
      replyRateLinePoints.push(`${cx.toFixed(1)},${replyRateY.toFixed(1)}`);

      return {
        idx,
        cx,
        barW,
        gmvH,
        gmvY: padT + plotH - gmvH,
        commentH,
        commentY: padT + plotH - commentH,
        repliedH,
        repliedY: padT + plotH - repliedH,
        onlineY,
        convY,
        replyRateY,
        bucket: b,
      };
    });

    return {
      width,
      height,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      maxGmv,
      maxComments,
      maxOnline,
      maxConv,
      bars,
      gmvLinePoints: gmvLinePoints.join(' '),
      onlineLinePoints: onlineLinePoints.join(' '),
      convLinePoints: convLinePoints.join(' '),
      replyRateLinePoints: replyRateLinePoints.join(' '),
    };
  }, [buckets]);

  const notInLibraryItems = useMemo(
    () => (productSummary?.items || []).filter((item) => !item.inKnowledgeBase),
    [productSummary],
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Block A: Live Control Cumulative Metrics & Timeline Combo Charts */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap', marginBottom: 10 }}>
          <div>
            <div className="row wrap" style={{ gap: 8 }}>
              <strong>直播中控 · 累计经营监控与时段转化曲线柱状图</strong>
              {latestSnap && (
                <span className="tag ok">
                  {latestSnap.liveStatus || '直播监控中'} ·{' '}
                  {latestSnap.granularity === 'cumulative' ? '累计口径' : latestSnap.granularity}
                  {latestSnap.sourceUpdateTime ? ` · ${latestSnap.sourceUpdateTime}更新` : ''}
                </span>
              )}
              {timeline && (
                <span className="tag q">今日快照 {timeline.snapshotCount} 次</span>
              )}
            </div>
            <div className="muted">
              插件进入中控台后自动勾选「累计」，结合商品新增订单、公屏买家评论与场控回复率分析各时段爆发原因。
            </div>
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            {([15, 30, 60] as const).map((min) => (
              <button
                key={min}
                type="button"
                className={`btn ${bucketMinutes === min ? 'primary' : ''}`}
                onClick={() => setBucketMinutes(min)}
              >
                按 {min} 分钟
              </button>
            ))}
            <button
              type="button"
              className="btn"
              disabled={loading}
              onClick={() => void loadAnalytics()}
            >
              {loading ? '刷新中...' : '刷新经营数据'}
            </button>
          </div>
        </div>

        <div className="kpi-grid live-metrics-kpi-grid">
          <div className="kpi-card">
            <div className="kpi-num" style={{ color: '#4ade80' }}>
              {latestSnap ? formatYuan(latestSnap.cumulativeGmvYuan) : '-'}
            </div>
            <div className="muted">累计成交金额</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-num">{latestSnap ? latestSnap.onlineUserCount : '-'}</div>
            <div className="muted">实时在线人数</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-num" style={{ color: '#60a5fa' }}>
              {latestSnap ? `${latestSnap.watchPayRatePct.toFixed(2)}%` : '-'}
            </div>
            <div className="muted">观看成交率</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-num" style={{ color: '#fbbf24' }}>
              {latestSnap ? `¥${latestSnap.uvValueYuan.toFixed(2)}` : '-'}
            </div>
            <div className="muted">UV 价值</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-num">{latestSnap ? latestSnap.newFansCount : '-'}</div>
            <div className="muted">新增粉丝数</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-num">
              {latestSnap ? formatDurationText(latestSnap.avgWatchDurationSec) : '-'}
            </div>
            <div className="muted">人均看播时长</div>
          </div>
        </div>

        {(timeline?.peakGmvBucket || timeline?.peakCommentBucket || timeline?.peakConversionBucket) && (
          <div className="live-champion-grid">
            <div className="live-champion-card">
              <span className="tag ok">成交最多时段</span>
              <strong>{timeline?.peakGmvBucket?.label || '暂无新增成交'}</strong>
              <span className="muted">
                {timeline?.peakGmvBucket
                  ? `新增 ${formatYuan(timeline.peakGmvBucket.deltaGmvYuan)} · ${timeline.peakGmvBucket.deltaOrders} 单`
                  : '等待新订单采样'}
              </span>
            </div>
            <div className="live-champion-card">
              <span className="tag q">评论最热时段</span>
              <strong>{timeline?.peakCommentBucket?.label || '暂无评论'}</strong>
              <span className="muted">
                {timeline?.peakCommentBucket
                  ? `${timeline.peakCommentBucket.buyerCommentCount} 条弹幕（${timeline.peakCommentBucket.buyerQuestionCount} 问 · 回复率 ${timeline.peakCommentBucket.replyRatePct}%）`
                  : '等待买家互动'}
              </span>
            </div>
            <div className="live-champion-card">
              <span className="tag amber">转化最佳时段</span>
              <strong>{timeline?.peakConversionBucket?.label || '暂无指标'}</strong>
              <span className="muted">
                {timeline?.peakConversionBucket
                  ? `观看成交率 ${timeline.peakConversionBucket.avgWatchPayRatePct}% · UV ¥${timeline.peakConversionBucket.avgUvValueYuan} · 在线 ${timeline.peakConversionBucket.avgOnlineUsers}`
                  : '等待经营指标采样'}
              </span>
            </div>
          </div>
        )}

        <div className="live-chart-panel">
          <div className="between" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
            <div className="row wrap" style={{ gap: 6 }}>
              <button
                type="button"
                className={`btn ${chartView === 'gmv_conversion' ? 'primary' : ''}`}
                onClick={() => setChartView('gmv_conversion')}
              >
                成交增量柱状 + 在线/转化率曲线
              </button>
              <button
                type="button"
                className={`btn ${chartView === 'comments_reply' ? 'primary' : ''}`}
                onClick={() => setChartView('comments_reply')}
              >
                评论互动/回复柱状 + 回复率曲线
              </button>
            </div>
            <div className="live-chart-legend">
              {chartView === 'gmv_conversion' ? (
                <>
                  <span><i style={{ background: '#4f8cff' }} /> 时段新增成交(柱)</span>
                  <span><i style={{ background: '#2ebd74' }} /> 观看成交率%(绿线)</span>
                  <span><i style={{ background: '#f59e0b' }} /> 平均在线人数(黄线)</span>
                </>
              ) : (
                <>
                  <span><i style={{ background: '#6366f1' }} /> 买家弹幕数(蓝柱)</span>
                  <span><i style={{ background: '#2ebd74' }} /> 场控已回复(绿柱)</span>
                  <span><i style={{ background: '#f59e0b' }} /> 提问回复率%(黄线)</span>
                </>
              )}
            </div>
          </div>

          {buckets.length === 0 ? (
            <div className="muted" style={{ padding: '18px 8px', textAlign: 'center' }}>
              当前日期暂无时段快照。在中控台保持开启数分钟后，系统将自动绘出成交、评论与转化走势对比图。
            </div>
          ) : (
            <div className="live-chart-scroll">
              <svg
                className="live-combo-svg"
                viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
                preserveAspectRatio="none"
              >
                {[0.25, 0.5, 0.75, 1].map((ratio) => {
                  const y = chartGeometry.padT + chartGeometry.plotH * (1 - ratio);
                  return (
                    <line
                      key={ratio}
                      x1={chartGeometry.padL}
                      x2={chartGeometry.width - chartGeometry.padR}
                      y1={y}
                      y2={y}
                      stroke="rgba(148, 163, 184, 0.14)"
                      strokeDasharray="3 3"
                    />
                  );
                })}
                <text
                  x={6}
                  y={chartGeometry.padT + 8}
                  fill="#8190a3"
                  fontSize="10"
                >
                  {chartView === 'gmv_conversion'
                    ? formatYuan(chartGeometry.maxGmv)
                    : `${chartGeometry.maxComments}条`}
                </text>
                <text
                  x={chartGeometry.width - chartGeometry.padR + 4}
                  y={chartGeometry.padT + 8}
                  fill="#4ade80"
                  fontSize="10"
                >
                  {chartView === 'gmv_conversion'
                    ? `${chartGeometry.maxConv.toFixed(1)}%`
                    : '100%'}
                </text>

                {chartGeometry.bars.map((item) => {
                  const isActive = activeBucket?.bucketStart === item.bucket.bucketStart;
                  return (
                    <g
                      key={item.bucket.bucketStart}
                      onMouseEnter={() => setHoverIdx(item.idx)}
                      style={{ cursor: 'pointer' }}
                    >
                      {isActive && (
                        <rect
                          x={item.cx - item.barW * 0.9}
                          y={chartGeometry.padT}
                          width={item.barW * 1.8}
                          height={chartGeometry.plotH}
                          fill="rgba(79, 140, 255, 0.08)"
                          rx="4"
                        />
                      )}
                      {chartView === 'gmv_conversion' ? (
                        <rect
                          x={item.cx - item.barW / 2}
                          y={item.gmvY}
                          width={item.barW}
                          height={Math.max(2, item.gmvH)}
                          fill={item.bucket.deltaGmvYuan > 0 ? '#4f8cff' : 'rgba(79, 140, 255, 0.25)'}
                          rx="3"
                        />
                      ) : (
                        <>
                          <rect
                            x={item.cx - item.barW / 2}
                            y={item.commentY}
                            width={item.barW * 0.56}
                            height={Math.max(2, item.commentH)}
                            fill="#6366f1"
                            rx="2"
                          />
                          <rect
                            x={item.cx + item.barW * 0.08}
                            y={item.repliedY}
                            width={item.barW * 0.44}
                            height={Math.max(2, item.repliedH)}
                            fill="#2ebd74"
                            rx="2"
                          />
                        </>
                      )}
                      {(buckets.length <= 12 || item.idx % Math.ceil(buckets.length / 10) === 0 || isActive) && (
                        <text
                          x={item.cx}
                          y={chartGeometry.height - 10}
                          textAnchor="middle"
                          fill={isActive ? '#f8fafc' : '#8190a3'}
                          fontSize="9.5"
                        >
                          {item.bucket.label.split('-')[0]}
                        </text>
                      )}
                    </g>
                  );
                })}

                {chartView === 'gmv_conversion' ? (
                  <>
                    <polyline
                      fill="none"
                      stroke="#2ebd74"
                      strokeWidth="2.2"
                      points={chartGeometry.convLinePoints}
                    />
                    <polyline
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="1.8"
                      strokeDasharray="4 2"
                      points={chartGeometry.onlineLinePoints}
                    />
                    {chartGeometry.bars.map((item) => (
                      <g key={`pt_${item.bucket.bucketStart}`}>
                        <circle cx={item.cx} cy={item.convY} r="3.2" fill="#2ebd74" />
                        <circle cx={item.cx} cy={item.onlineY} r="2.6" fill="#f59e0b" />
                      </g>
                    ))}
                  </>
                ) : (
                  <>
                    <polyline
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="2.2"
                      points={chartGeometry.replyRateLinePoints}
                    />
                    {chartGeometry.bars.map((item) => (
                      <circle
                        key={`rp_${item.bucket.bucketStart}`}
                        cx={item.cx}
                        cy={item.replyRateY}
                        r="3.2"
                        fill="#f59e0b"
                      />
                    ))}
                  </>
                )}
              </svg>

              {activeBucket && (
                <div className="live-chart-tooltip">
                  <strong>时段 {activeBucket.label}</strong>
                  <span>新增成交：{formatYuan(activeBucket.deltaGmvYuan)}（+{activeBucket.deltaOrders}单）</span>
                  <span>累计成交：{formatYuan(activeBucket.cumulativeGmvYuan)}</span>
                  <span>平均/峰值在线：{activeBucket.avgOnlineUsers} / {activeBucket.maxOnlineUsers}人</span>
                  <span>观看成交率：{activeBucket.avgWatchPayRatePct}% · UV ¥{activeBucket.avgUvValueYuan}</span>
                  <span>买家弹幕：{activeBucket.buyerCommentCount} 条（提问 {activeBucket.buyerQuestionCount} · 回复 {activeBucket.repliedCount} / {activeBucket.replyRatePct}%）</span>
                  {activeBucket.orderedLinks.length > 0 && (
                    <span className="tag ok">
                      出单链接：{activeBucket.orderedLinks.map((l) => `${l.linkNo}(+${l.orders}单)`).join('、')}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {(timeline?.orderSpikes?.length || 0) > 0 && (
          <div style={{ marginTop: 10 }}>
            <div className="between" style={{ marginBottom: 6 }}>
              <strong>新增订单与评论关联时间轴 ({timeline!.orderSpikes.length} 次出单增量)</strong>
              <span className="muted">展示每次检测到商品订单增加时的前 5 分钟评论及回复情况</span>
            </div>
            <div className="live-spike-list">
              {timeline!.orderSpikes.slice(0, 12).map((spike) => (
                <div key={spike.timestamp} className="live-spike-item">
                  <div className="between" style={{ flexWrap: 'wrap' }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <span className="tag ok">{spike.timeLabel}</span>
                      <strong>
                        +{spike.deltaOrders} 单 / +{formatYuan(spike.deltaGmvYuan)}
                      </strong>
                      {spike.links.map((l) => (
                        <span key={`${spike.timestamp}_${l.productId}`} className="tag q">
                          {l.linkNo} (+{l.deltaOrders}单 · {formatYuan(l.deltaGmvYuan)})
                        </span>
                      ))}
                    </div>
                    <span className="muted">
                      出单前5分钟：评论 {spike.nearbyCommentCount} 条 · 已回复 {spike.nearbyRepliedCount} 条
                    </span>
                  </div>
                  {spike.nearbySampleQuestions.length > 0 && (
                    <div className="muted" style={{ marginTop: 4 }}>
                      同期买家提问：{spike.nearbySampleQuestions.join(' ｜ ')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Block B: Live Console Products Monitor & Hot / Potential Link Analysis */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap', marginBottom: 10 }}>
          <div>
            <div className="row wrap" style={{ gap: 8 }}>
              <strong>直播商品监控与热门 / 潜力链接分析</strong>
              {productSummary && (
                <>
                  <span className="tag q">共 {productSummary.totalProducts} 款</span>
                  <span className="tag ok">爆款 {productSummary.hotCount}</span>
                  <span className="tag amber">高潜待推 {productSummary.potentialCount}</span>
                  <span className="tag">已入知识库 {productSummary.inLibraryCount}</span>
                </>
              )}
            </div>
            <div className="muted">
              自动同步中控台链接编号、标题、商品 ID、到手价、缩略图与实时成交额，并统计评论区被点名求看次数，支持一键导入店铺商品资料库。
            </div>
          </div>

          <div className="row wrap" style={{ gap: 6 }}>
            <select
              className="select"
              style={{ width: 140 }}
              value={productSort}
              onChange={(e) =>
                setProductSort(e.target.value as 'mentions' | 'potential' | 'gmv' | 'index')
              }
            >
              <option value="mentions">按评论提及排序</option>
              <option value="potential">按潜力分排序</option>
              <option value="gmv">按成交金额排序</option>
              <option value="index">按链接编号排序</option>
            </select>
            <input
              className="input"
              style={{ width: 170 }}
              placeholder="搜链接号/商品名/ID..."
              value={productKeyword}
              onChange={(e) => setProductKeyword(e.target.value)}
            />
            {!storeId && stores.length > 0 && (
              <select
                className="select"
                style={{ width: 165 }}
                value={importStoreId}
                onChange={(e) => setImportStoreId(e.target.value)}
                title="选择批量导入的目标店铺"
              >
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    导入到：{s.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="btn primary"
              disabled={importing || notInLibraryItems.length === 0}
              onClick={() => void handleImportProducts(notInLibraryItems)}
            >
              {importing
                ? '导入中...'
                : `批量导入未入库商品 (${notInLibraryItems.length})`}
            </button>
          </div>
        </div>

        <div style={{ maxHeight: 480, overflow: 'auto' }}>
          <table className="tbl live-products-table">
            <thead>
              <tr>
                <th style={{ width: 76 }}>链接</th>
                <th style={{ width: 64 }}>主图</th>
                <th>商品标题 / ID</th>
                <th style={{ width: 100 }}>到手价</th>
                <th style={{ width: 120 }}>售出 / 库存</th>
                <th style={{ width: 110 }}>成交金额</th>
                <th style={{ width: 145 }}>评论提及 / 求看</th>
                <th style={{ width: 205 }}>热度与潜力评估</th>
                <th style={{ width: 112 }}>资料库操作</th>
              </tr>
            </thead>
            <tbody>
              {(productSummary?.items || []).map((item: LiveProductAnalyticsItem) => {
                const heatCls =
                  item.heatLevel === 'hot'
                    ? 'ok'
                    : item.heatLevel === 'potential'
                      ? 'amber'
                      : item.heatLevel === 'rising'
                        ? 'q'
                        : '';
                return (
                  <tr key={`${item.roomId}_${item.productId}_${item.linkIndex}`}>
                    <td>
                      <strong>{item.linkNo}</strong>
                      {item.isExplaining && (
                        <div>
                          <span className="tag ok">讲解中</span>
                        </div>
                      )}
                    </td>
                    <td>
                      {item.thumbnailUrl ? (
                        <img
                          className="live-product-thumb"
                          src={item.thumbnailUrl}
                          alt={item.title}
                        />
                      ) : (
                        <div className="live-product-thumb empty">无图</div>
                      )}
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{item.title}</div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        ID: {item.productId}
                        {item.storeName ? ` · ${item.storeName}` : ''}
                      </div>
                      {item.sampleQuestions.length > 0 && (
                        <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                          买家原话：{item.sampleQuestions.slice(0, 2).join(' ｜ ')}
                        </div>
                      )}
                    </td>
                    <td>
                      <strong>
                        {item.minPriceYuan > 0 ? `¥${item.minPriceYuan}` : '-'}
                      </strong>
                      {item.maxPriceYuan && item.maxPriceYuan > item.minPriceYuan && (
                        <div className="muted" style={{ fontSize: 11 }}>
                          最高 ¥{item.maxPriceYuan}
                        </div>
                      )}
                    </td>
                    <td>
                      <div>
                        <strong>{item.payOrderNum}</strong> / {item.stockNum ?? '-'}
                      </div>
                      {item.clickUcnt !== undefined && (
                        <div className="muted" style={{ fontSize: 11 }}>
                          曝 {item.exposureUcnt ?? 0} · 点 {item.clickUcnt}
                        </div>
                      )}
                    </td>
                    <td>
                      <strong style={{ color: item.payOrderGmvYuan > 0 ? '#4ade80' : undefined }}>
                        {formatYuan(item.payOrderGmvYuan)}
                      </strong>
                      {item.conversionRatePct !== undefined && (
                        <div className="muted" style={{ fontSize: 11 }}>
                          转化 {item.conversionRatePct}%
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="row wrap" style={{ gap: 4 }}>
                        <span className={`tag ${item.mentionCount > 0 ? 'q' : ''}`}>
                          提 {item.mentionCount} 次
                        </span>
                        {item.lookRequestCount > 0 && (
                          <span className="tag amber">求看 {item.lookRequestCount}</span>
                        )}
                      </div>
                      <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                        潜力分 {item.potentialScore}
                      </div>
                    </td>
                    <td>
                      <span className={`tag ${heatCls}`}>{item.heatLabel}</span>
                      <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                        {item.heatReason}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span className={`tag ${item.inKnowledgeBase ? 'ok' : ''}`}>
                          {item.inKnowledgeBase ? '已在知识库' : '待补充资料'}
                        </span>
                        <button
                          type="button"
                          className="btn"
                          disabled={importing}
                          onClick={() => void handleImportProducts([item])}
                        >
                          {item.inKnowledgeBase ? '同步价格/ID' : '一键转知识库'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {(!productSummary || productSummary.items.length === 0) && (
                <tr>
                  <td colSpan={9} className="muted">
                    暂无当前日期的中控台直播商品同步数据。在中控台保持插件在线即可自动抓拍并分析每条商品链接。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

import React, { useMemo, useState } from 'react';
import type {
  CloudLiveProductSummary,
  LiveConsoleProductItem,
  LiveProductAnalyticsItem,
  LiveProductFunnelDiagnosis,
  StoreProfile,
} from '@douyin-assistant/shared';
import {
  AlertTriangle,
  BookCheck,
  Flame,
  PackageSearch,
  Search,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';

type ProductDiagnosisFilter =
  | 'all'
  | 'explaining'
  | 'hot'
  | 'potential'
  | 'checkout_drop'
  | 'low_cvr'
  | 'low_ctr'
  | 'missing_kb';

interface LiveProductFunnelTableProps {
  summary: CloudLiveProductSummary | null;
  storeId: string;
  stores: StoreProfile[];
  sortBy: 'mentions' | 'potential' | 'gmv' | 'index' | 'unmatched';
  onSortChange: (sort: 'mentions' | 'potential' | 'gmv' | 'index' | 'unmatched') => void;
  keyword: string;
  onKeywordChange: (val: string) => void;
  importing: boolean;
  onImportProducts: (items: LiveConsoleProductItem[], targetStoreId: string) => Promise<void>;
}

function formatYuan(val: number): string {
  const num = Number(val) || 0;
  if (num >= 10_000) return `¥${(num / 10_000).toFixed(2)}万`;
  return `¥${num.toFixed(2).replace(/\.00$/, '')}`;
}

function getDiagnosisBadgeClass(diag: LiveProductFunnelDiagnosis): string {
  switch (diag) {
    case 'star':
      return 'ok';
    case 'potential':
      return 'amber';
    case 'checkout_drop':
      return 'danger';
    case 'low_cvr':
    case 'low_ctr':
      return 'q';
    default:
      return '';
  }
}

export function LiveProductFunnelTable({
  summary,
  storeId,
  stores,
  sortBy,
  onSortChange,
  keyword,
  onKeywordChange,
  importing,
  onImportProducts,
}: LiveProductFunnelTableProps) {
  const [diagFilter, setDiagFilter] = useState<ProductDiagnosisFilter>('all');
  const [targetImportStoreId, setTargetImportStoreId] = useState(
    () => storeId || stores[0]?.id || '',
  );

  const effectiveImportStoreId = storeId || targetImportStoreId || stores[0]?.id || '';
  const allItems = summary?.items || [];

  const counts = useMemo(() => {
    return {
      explaining: allItems.filter((i) => i.isExplaining).length,
      hot: allItems.filter((i) => i.heatLevel === 'hot').length,
      potential: allItems.filter((i) => i.heatLevel === 'potential').length,
      checkout_drop: allItems.filter((i) => i.funnelDiagnosis === 'checkout_drop').length,
      low_cvr: allItems.filter((i) => i.funnelDiagnosis === 'low_cvr').length,
      low_ctr: allItems.filter((i) => i.funnelDiagnosis === 'low_ctr').length,
      missing_kb: allItems.filter((i) => !i.inKnowledgeBase).length,
    };
  }, [allItems]);

  const filteredItems = useMemo(() => {
    return allItems.filter((item) => {
      if (diagFilter === 'explaining') return Boolean(item.isExplaining);
      if (diagFilter === 'hot') return item.heatLevel === 'hot';
      if (diagFilter === 'potential') return item.heatLevel === 'potential';
      if (diagFilter === 'checkout_drop') return item.funnelDiagnosis === 'checkout_drop';
      if (diagFilter === 'low_cvr') return item.funnelDiagnosis === 'low_cvr';
      if (diagFilter === 'low_ctr') return item.funnelDiagnosis === 'low_ctr';
      if (diagFilter === 'missing_kb') return !item.inKnowledgeBase;
      return true;
    });
  }, [allItems, diagFilter]);

  const notInLibraryItems = useMemo(
    () => allItems.filter((item) => !item.inKnowledgeBase),
    [allItems],
  );

  const kbCoveragePct =
    allItems.length > 0
      ? Math.round(((summary?.inLibraryCount || 0) / allItems.length) * 100)
      : 0;

  return (
    <section id="war-products-anchor" className="war-panel">
      <div className="war-panel-head">
        <div>
          <div className="war-panel-title-row">
            <PackageSearch size={17} />
            <strong>直播商品 4 步转化漏斗 &amp; 评论需求热度监控</strong>
            <span className="war-pill-safe">
              <ShieldCheck size={12} />
              <span>已自动过滤主播 / 管理员 / 自动回复(“我”)及福袋刷屏</span>
            </span>
          </div>
          <p className="war-panel-sub">
            将中控台挂车商品（曝光→点击→下单→支付）与真实买家公屏点名求看次数串联，精准识别“下单未付流失”与“高潜待推链接”，支持一键同步进店铺知识库。
          </p>
        </div>

        <div className="row wrap" style={{ gap: 8 }}>
          <select
            className="select"
            style={{ width: 155 }}
            value={sortBy}
            onChange={(e) =>
              onSortChange(
                e.target.value as 'mentions' | 'potential' | 'gmv' | 'index' | 'unmatched',
              )
            }
          >
            <option value="mentions">按真实买家提及排序</option>
            <option value="potential">按潜力分排序</option>
            <option value="unmatched">按未命中提问排序</option>
            <option value="gmv">按成交金额排序</option>
            <option value="index">按链接编号排序</option>
          </select>

          <div className="war-search-box">
            <Search size={13} />
            <input
              placeholder="搜链接号/商品名/ID..."
              value={keyword}
              onChange={(e) => onKeywordChange(e.target.value)}
            />
          </div>

          {!storeId && stores.length > 0 && (
            <select
              className="select"
              style={{ width: 165 }}
              value={effectiveImportStoreId}
              onChange={(e) => setTargetImportStoreId(e.target.value)}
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
            onClick={() => void onImportProducts(notInLibraryItems, effectiveImportStoreId)}
          >
            <BookCheck size={14} />
            <span>
              {importing
                ? '导入中...'
                : `批量导入未入库 (${notInLibraryItems.length})`}
            </span>
          </button>
        </div>
      </div>

      {/* Product Macro Summary + KB Coverage */}
      <div className="war-product-kpi-strip tabular-nums">
        <div className="war-mini-stat">
          <span>挂车商品数</span>
          <strong>{summary?.totalProducts || 0} 款</strong>
        </div>
        <div className="war-mini-stat">
          <span>商品累计成交</span>
          <strong style={{ color: '#4ade80' }}>{formatYuan(summary?.totalGmvYuan || 0)}</strong>
        </div>
        <div className="war-mini-stat">
          <span>支付总单量</span>
          <strong>{summary?.totalOrders || 0} 单</strong>
        </div>
        <div className="war-mini-stat">
          <span>真实买家提及</span>
          <strong style={{ color: '#93c5fd' }}>{summary?.totalMentions || 0} 次</strong>
        </div>
        <div className="war-mini-stat war-mini-coverage">
          <div className="between" style={{ width: '100%' }}>
            <span>知识库覆盖率</span>
            <strong>
              {summary?.inLibraryCount || 0}/{summary?.totalProducts || 0} ({kbCoveragePct}%)
            </strong>
          </div>
          <div className="war-progress-track">
            <div className="war-progress-fill" style={{ width: `${kbCoveragePct}%` }} />
          </div>
        </div>
      </div>

      {/* Diagnosis Filter Pills */}
      <div className="war-filter-ribbon">
        {(
          [
            ['all', '全部商品', allItems.length],
            ['explaining', '正在讲解', counts.explaining],
            ['hot', '爆款热门', counts.hot],
            ['potential', '高潜待推', counts.potential],
            ['checkout_drop', '下单未付流失', counts.checkout_drop],
            ['low_cvr', '高点低转', counts.low_cvr],
            ['low_ctr', '高曝低点', counts.low_ctr],
            ['missing_kb', '待补充资料库', counts.missing_kb],
          ] as Array<[ProductDiagnosisFilter, string, number]>
        ).map(([key, label, cnt]) => (
          <button
            key={key}
            type="button"
            className={`war-filter-chip ${diagFilter === key ? 'active-blue' : ''}`}
            onClick={() => setDiagFilter(key)}
          >
            <span>{label}</span>
            <b>{cnt}</b>
          </button>
        ))}
      </div>

      <div className="war-table-scroll">
        <table className="tbl war-products-table tabular-nums">
          <thead>
            <tr>
              <th style={{ width: 82 }}>链接</th>
              <th style={{ width: 64 }}>主图</th>
              <th style={{ minWidth: 240 }}>商品标题 / 真实买家原话</th>
              <th style={{ width: 92 }}>到手价</th>
              <th style={{ minWidth: 190 }}>4 步转化漏斗（曝→点→单→付）</th>
              <th style={{ width: 108 }}>成交额</th>
              <th style={{ width: 155 }}>评论需求（已去噪）</th>
              <th style={{ width: 185 }}>漏斗诊断</th>
              <th style={{ width: 118 }}>资料库操作</th>
            </tr>
          </thead>
          <tbody>
            {filteredItems.map((item: LiveProductAnalyticsItem) => {
              const heatCls =
                item.heatLevel === 'hot'
                  ? 'ok'
                  : item.heatLevel === 'potential'
                    ? 'amber'
                    : item.heatLevel === 'rising'
                      ? 'q'
                      : '';
              const diagCls = getDiagnosisBadgeClass(item.funnelDiagnosis);

              return (
                <tr key={`${item.roomId}_${item.productId}_${item.linkIndex}`}>
                  <td>
                    <div className="war-link-cell">
                      <strong>{item.linkNo}</strong>
                      {item.isExplaining && (
                        <span className="war-live-explain-badge">
                          <i /> 讲解中
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    {item.thumbnailUrl ? (
                      <img
                        className="war-product-thumb"
                        src={item.thumbnailUrl}
                        alt={item.title}
                      />
                    ) : (
                      <div className="war-product-thumb empty">无图</div>
                    )}
                  </td>
                  <td>
                    <div style={{ fontWeight: 600, color: '#f1f5f9' }}>{item.title}</div>
                    <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                      ID: {item.productId}
                      {item.storeName ? ` · ${item.storeName}` : ''}
                      {item.stockNum !== undefined ? ` · 库存 ${item.stockNum}` : ''}
                    </div>
                    {item.sampleQuestions.length > 0 && (
                      <div className="war-sample-quote">
                        买家：{item.sampleQuestions.slice(0, 2).join(' ｜ ')}
                      </div>
                    )}
                  </td>
                  <td>
                    <strong>{item.minPriceYuan > 0 ? `¥${item.minPriceYuan}` : '-'}</strong>
                    {item.maxPriceYuan && item.maxPriceYuan > item.minPriceYuan && (
                      <div className="muted" style={{ fontSize: 10.5 }}>
                        最高 ¥{item.maxPriceYuan}
                      </div>
                    )}
                  </td>
                  <td>
                    <div className="war-funnel-grid">
                      <div>
                        <span>曝 {item.exposureUcnt ?? '-'}</span>
                        <span>点 {item.clickUcnt ?? '-'}</span>
                      </div>
                      <div className="war-funnel-rates">
                        {item.exposeClickRatePct !== undefined && (
                          <span className="tag">CTR {item.exposeClickRatePct}%</span>
                        )}
                        {item.createUcnt !== undefined && (
                          <span className="tag">单 {item.createUcnt}</span>
                        )}
                        <span className="tag ok">付 {item.payOrderNum}</span>
                        {item.createToPayRatePct !== undefined && (
                          <span className={`tag ${item.createToPayRatePct < 55 ? 'danger' : ''}`}>
                            成单 {item.createToPayRatePct}%
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td>
                    <strong style={{ color: item.payOrderGmvYuan > 0 ? '#4ade80' : undefined }}>
                      {formatYuan(item.payOrderGmvYuan)}
                    </strong>
                    {item.clickPayRatePct !== undefined && (
                      <div className="muted" style={{ fontSize: 10.5 }}>
                        点击转 {item.clickPayRatePct}%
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
                      {item.highIntentMentionCount > 0 && (
                        <span className="tag ok">高意向 {item.highIntentMentionCount}</span>
                      )}
                      {item.unmatchedQuestionCount > 0 && (
                        <span className="tag danger">未命中 {item.unmatchedQuestionCount}</span>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: 10.5, marginTop: 3 }}>
                      潜力分 {item.potentialScore}
                    </div>
                  </td>
                  <td>
                    <div className="row wrap" style={{ gap: 4 }}>
                      <span className={`tag ${heatCls}`}>
                        {item.heatLevel === 'hot' ? <Flame size={11} /> : <TrendingUp size={11} />}
                        {item.heatLabel}
                      </span>
                      {item.funnelDiagnosis !== 'star' && item.funnelDiagnosis !== 'normal' && (
                        <span className={`tag ${diagCls}`}>
                          <AlertTriangle size={11} />
                          {item.funnelDiagnosisLabel}
                        </span>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: 10.5, marginTop: 3 }}>
                      {item.heatReason}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <span className={`tag ${item.inKnowledgeBase ? 'ok' : ''}`}>
                        {item.inKnowledgeBase ? '已在知识库' : '待入库'}
                      </span>
                      <button
                        type="button"
                        className="btn"
                        disabled={importing}
                        onClick={() => void onImportProducts([item], effectiveImportStoreId)}
                      >
                        <Sparkles size={12} />
                        <span>{item.inKnowledgeBase ? '同步价格/ID' : '一键转知识库'}</span>
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {filteredItems.length === 0 && (
              <tr>
                <td colSpan={9} className="muted" style={{ padding: '18px 8px', textAlign: 'center' }}>
                  当前筛选条件下暂无直播商品数据。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

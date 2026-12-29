import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collectAllWarmupAccountNicknames,
  formatDateKey,
  getBuyerTagMeta,
  isLikelyUnmaskedNickname,
  sanitizeWarmupAccountNicknames,
  type CloudLiveProductSummary,
  type CloudLiveTimelineAnalytics,
  type CloudOnlineOperator,
  type LiveConsoleProductItem,
  type StoreProfile,
} from '@douyin-assistant/shared';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Award,
  BarChart3,
  Clock,
  DollarSign,
  Flame,
  HeartHandshake,
  Layers,
  MessageCircle,
  Plus,
  Radio,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Target,
  TrendingUp,
  UserCheck,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { cloudAdminApi } from '../../api';
import { readStoredJson, writeStoredJson } from '../../theme';
import { LiveProductFunnelTable } from './LiveProductFunnelTable';
import { LiveTimelineChart } from './LiveTimelineChart';

const WAR_ROOM_PREFS_KEY = 'douyin_admin_war_room_prefs_v1';

interface StoredWarRoomPrefs {
  storeId: string;
  bucketMinutes: 15 | 30 | 60;
  autoRefresh: boolean;
  productSort: 'mentions' | 'potential' | 'gmv' | 'index' | 'unmatched';
  rightTab: 'operators' | 'spikes';
}

interface LiveWarRoomViewProps {
  stores: StoreProfile[];
  onlineOperators: CloudOnlineOperator[];
  onNotify: (msg: string, err?: boolean) => void;
  onOpenInsights?: () => void;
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

function formatClockText(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function renderMiniSparkline(values: number[], color: string, gradId: string) {
  if (values.length < 2) {
    return <div className="war-spark-placeholder" />;
  }
  const w = 140;
  const h = 34;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(0.0001, max - min);
  const pts = values.map((v, i) => {
    const x = (i / Math.max(1, values.length - 1)) * w;
    const y = h - 4 - ((v - min) / span) * (h - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const linePts = pts.join(' ');
  const areaPts = `${linePts} ${w},${h} 0,${h}`;
  return (
    <svg className="war-spark-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.32" />
          <stop offset="100%" stopColor={color} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <polygon points={areaPts} fill={`url(#${gradId})`} />
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.9"
        points={linePts}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function LiveWarRoomView({
  stores,
  onlineOperators,
  onNotify,
  onOpenInsights,
}: LiveWarRoomViewProps) {
  const [initialPrefs] = useState<StoredWarRoomPrefs>(() => {
    const saved = readStoredJson<Partial<StoredWarRoomPrefs>>(WAR_ROOM_PREFS_KEY, {});
    const validStoreId =
      saved.storeId && stores.some((s) => s.id === saved.storeId) ? saved.storeId : '';
    return {
      storeId: validStoreId,
      bucketMinutes:
        saved.bucketMinutes === 15 || saved.bucketMinutes === 30 || saved.bucketMinutes === 60
          ? saved.bucketMinutes
          : 30,
      autoRefresh: typeof saved.autoRefresh === 'boolean' ? saved.autoRefresh : true,
      productSort:
        saved.productSort === 'mentions' ||
        saved.productSort === 'potential' ||
        saved.productSort === 'gmv' ||
        saved.productSort === 'index' ||
        saved.productSort === 'unmatched'
          ? saved.productSort
          : 'mentions',
      rightTab: saved.rightTab === 'spikes' ? 'spikes' : 'operators',
    };
  });

  const [date, setDate] = useState(formatDateKey);
  const [dates, setDates] = useState<string[]>([formatDateKey()]);
  const [storeId, setStoreId] = useState(initialPrefs.storeId);
  const [roomId, setRoomId] = useState('');
  const [bucketMinutes, setBucketMinutes] = useState<15 | 30 | 60>(initialPrefs.bucketMinutes);
  const [autoRefresh, setAutoRefresh] = useState(initialPrefs.autoRefresh);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);

  const [productSort, setProductSort] = useState<
    'mentions' | 'potential' | 'gmv' | 'index' | 'unmatched'
  >(initialPrefs.productSort);
  const [productKeyword, setProductKeyword] = useState('');
  const [debouncedProductKeyword, setDebouncedProductKeyword] = useState('');
  const debouncedKeywordRef = useRef('');
  const lastFetchedKeywordRef = useRef('');
  const metricsReqSeqRef = useRef(0);
  const productsReqSeqRef = useRef(0);

  const [analytics, setAnalytics] = useState<CloudLiveTimelineAnalytics | null>(null);
  const [productSummary, setProductSummary] = useState<CloudLiveProductSummary | null>(null);
  const [selectedBucketStart, setSelectedBucketStart] = useState<number | null>(null);
  const [rightTab, setRightTab] = useState<'operators' | 'spikes'>(initialPrefs.rightTab);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [warmupNicknames, setWarmupNicknames] = useState<string[]>([]);
  const [showWarmupEditor, setShowWarmupEditor] = useState(false);
  const [warmupInput, setWarmupInput] = useState('');
  const [savingWarmup, setSavingWarmup] = useState(false);
  const [drillReloadNonce, setDrillReloadNonce] = useState(0);

  useEffect(() => {
    writeStoredJson<StoredWarRoomPrefs>(WAR_ROOM_PREFS_KEY, {
      storeId,
      bucketMinutes,
      autoRefresh,
      productSort,
      rightTab,
    });
  }, [storeId, bucketMinutes, autoRefresh, productSort, rightTab]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const trimmed = productKeyword.trim();
      debouncedKeywordRef.current = trimmed;
      setDebouncedProductKeyword(trimmed);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [productKeyword]);

  const loadProductsOnly = useCallback(
    async (keyword: string) => {
      const pSeq = ++productsReqSeqRef.current;
      try {
        const productsRes = await cloudAdminApi.getLiveProducts({
          date,
          storeId: storeId || undefined,
          roomId: roomId || undefined,
          keyword: keyword || undefined,
          sortBy: productSort,
        });
        if (pSeq !== productsReqSeqRef.current) return;
        if (productsRes.ok) {
          setProductSummary(productsRes.summary);
        } else {
          onNotify('加载直播商品列表失败', true);
        }
      } catch (err) {
        if (pSeq === productsReqSeqRef.current) {
          onNotify(err instanceof Error ? err.message : '加载直播商品列表失败', true);
        }
      }
    },
    [date, storeId, roomId, productSort, onNotify],
  );

  const loadData = useCallback(
    async (silent = false) => {
      const mSeq = ++metricsReqSeqRef.current;
      const pSeq = ++productsReqSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const [metricsRes, productsRes] = await Promise.all([
          cloudAdminApi.getLiveMetrics({
            date,
            storeId: storeId || undefined,
            roomId: roomId || undefined,
            bucketMinutes,
          }),
          cloudAdminApi.getLiveProducts({
            date,
            storeId: storeId || undefined,
            roomId: roomId || undefined,
            keyword: debouncedKeywordRef.current || undefined,
            sortBy: productSort,
          }),
        ]);
        if (mSeq === metricsReqSeqRef.current && metricsRes.ok) {
          setAnalytics(metricsRes.analytics);
          if (metricsRes.dates?.length) {
            setDates(
              [...new Set([formatDateKey(), ...metricsRes.dates])].sort((a, b) =>
                b.localeCompare(a),
              ),
            );
          }
        }
        if (pSeq === productsReqSeqRef.current && productsRes.ok) {
          setProductSummary(productsRes.summary);
        }
        if (
          (mSeq === metricsReqSeqRef.current && metricsRes.ok) ||
          (pSeq === productsReqSeqRef.current && productsRes.ok)
        ) {
          setLastSyncedAt(Date.now());
        }
      } catch (err) {
        if (!silent && mSeq === metricsReqSeqRef.current) {
          onNotify(err instanceof Error ? err.message : '加载运营大屏数据失败', true);
        }
      } finally {
        if (!silent && mSeq === metricsReqSeqRef.current) setLoading(false);
      }
    },
    [date, storeId, roomId, bucketMinutes, productSort, onNotify],
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    if (debouncedProductKeyword === lastFetchedKeywordRef.current) return;
    lastFetchedKeywordRef.current = debouncedProductKeyword;
    void loadProductsOnly(debouncedProductKeyword);
  }, [debouncedProductKeyword, loadProductsOnly]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await cloudAdminApi.getTeamConfig();
        if (res.ok && res.state) {
          setWarmupNicknames(collectAllWarmupAccountNicknames(res.state));
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : '读取小号过滤名单失败', true);
      }
    })();
  }, [onNotify]);

  const handleSaveWarmupNicknames = async (listToSave?: string[]) => {
    const cleaned = sanitizeWarmupAccountNicknames(listToSave ?? warmupNicknames);
    setSavingWarmup(true);
    try {
      const res = await cloudAdminApi.saveWarmupAccounts(cleaned, true);
      if (res.ok) {
        setWarmupNicknames(res.nicknames);
        setDrillReloadNonce((n) => n + 1);
        onNotify(
          `已更新 ${res.nicknames.length} 个己方小号过滤名单（同步至 ${res.pushedClients} 台在线中控，大屏指标已重算）`,
        );
        await loadData(false);
      } else {
        onNotify(res.error || '保存小号过滤名单失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存小号过滤名单失败', true);
    } finally {
      setSavingWarmup(false);
    }
  };

  const handleQuickMarkWarmupAccount = async (author: string) => {
    const clean = author.trim();
    if (!clean) return;
    await handleSaveWarmupNicknames([...warmupNicknames, clean]);
  };

  const addWarmupFromInput = () => {
    const next = sanitizeWarmupAccountNicknames([...warmupNicknames, warmupInput]);
    if (next.length === warmupNicknames.length && !warmupInput.trim()) return;
    setWarmupNicknames(next);
    setWarmupInput('');
  };

  useEffect(() => {
    if (!autoRefresh) return undefined;
    let cancelled = false;
    let timer: number | undefined;

    const scheduleNext = () => {
      if (cancelled) return;
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        if (typeof document === 'undefined' || !document.hidden) {
          await loadData(true);
        }
        scheduleNext();
      }, 15_000);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [autoRefresh, loadData]);

  const handleImportProducts = async (
    items: LiveConsoleProductItem[],
    targetStoreId: string,
  ) => {
    const resolvedStoreId = storeId || targetStoreId || stores[0]?.id;
    if (!resolvedStoreId) {
      onNotify('请先选择目标店铺后再导入商品库', true);
      return;
    }
    if (items.length === 0) {
      onNotify('暂无可导入的直播商品', true);
      return;
    }
    setImporting(true);
    try {
      const res = await cloudAdminApi.importLiveProductsToLibrary({
        storeId: resolvedStoreId,
        items,
        pushToClients: true,
      });
      if (res.ok) {
        onNotify(
          `已同步至商品知识库：新增 ${res.addedCount || 0} 条、补全 ${res.updatedCount || 0} 条，并实时下发到 ${res.pushedClients || 0} 台在线中控`,
        );
        await loadData(false);
      } else {
        onNotify(res.error || '导入商品库失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入商品库失败', true);
    } finally {
      setImporting(false);
    }
  };

  const jumpToBucket = (bucketStart?: number) => {
    if (bucketStart === undefined) return;
    setSelectedBucketStart(bucketStart);
    document.getElementById('war-chart-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const jumpToLink = (linkNo?: string) => {
    if (!linkNo) return;
    setProductKeyword(linkNo.replace(/链接$/, ''));
    document.getElementById('war-products-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const latestSnap = analytics?.latestSnapshot;
  const buckets = analytics?.buckets || [];
  const breakdown = analytics?.messageBreakdown;
  const activeConsoleOperators = useMemo(
    () =>
      onlineOperators.filter(
        (op) =>
          (!storeId ||
            stores.find((s) => s.id === storeId)?.name === op.storeName) &&
          (!roomId || op.roomId === roomId),
      ),
    [onlineOperators, storeId, roomId, stores],
  );

  const gmvSpark = useMemo(() => buckets.map((b) => b.cumulativeGmvYuan), [buckets]);
  const onlineSpark = useMemo(() => buckets.map((b) => b.avgOnlineUsers), [buckets]);
  const convSpark = useMemo(() => buckets.map((b) => b.avgWatchPayRatePct), [buckets]);
  const uvSpark = useMemo(() => buckets.map((b) => b.avgUvValueYuan), [buckets]);

  const maxTagCount = useMemo(
    () => Math.max(1, ...(analytics?.buyerTagSummary || []).map((t) => t.totalCount)),
    [analytics],
  );

  const filteredAlertCount = analytics?.unrepliedHighIntentAlerts?.length || 0;

  return (
    <div className="war-shell">
      {/* Top Command Bar */}
      <div className="war-command-bar">
        <div className="war-command-left">
          <div className="war-command-badge">
            <Radio size={14} />
            <span>
              {latestSnap?.liveStatus || (activeConsoleOperators.length > 0 ? '直播中控在线' : '监控待机')}
              {latestSnap?.sourceUpdateTime ? ` · ${latestSnap.sourceUpdateTime}更新` : ''}
              {lastSyncedAt ? ` · ${formatClockText(lastSyncedAt)}同步` : ''}
            </span>
          </div>
          {(analytics?.aggregatedRoomCount || 0) > 1 && !roomId && (
            <span className="tag q">已汇总 {analytics!.aggregatedRoomCount} 个直播间</span>
          )}
          {latestSnap?.explainingLinkNo && (
            <button
              type="button"
              className="war-explain-now-pill"
              onClick={() => jumpToLink(latestSnap.explainingLinkNo)}
              title={latestSnap.explainingTitle || '点击定位正在讲解的商品'}
            >
              <Sparkles size={13} />
              <span>
                正在讲解：{latestSnap.explainingLinkNo}
                {latestSnap.explainingTitle ? ` · ${latestSnap.explainingTitle.slice(0, 14)}` : ''}
              </span>
            </button>
          )}
          <span className="muted tabular-nums">
            累计采样 {analytics?.snapshotCount || 0} 次 · 去重有效弹幕 {breakdown?.dedupedTotal || 0} 条（已剥离主播广播 {breakdown?.anchorBroadcastCount || 0} 条
            {(breakdown?.warmupAccountCount || 0) > 0
              ? `、自发暖场 ${breakdown!.warmupAccountCount} 条`
              : ''}
            ）
          </span>
        </div>

        <div className="war-command-controls">
          <select
            className="select"
            style={{ width: 132 }}
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setRoomId('');
              setSelectedBucketStart(null);
            }}
          >
            {dates.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="btn"
            onClick={() => {
              setDate(formatDateKey());
              setRoomId('');
              setSelectedBucketStart(null);
            }}
          >
            今天
          </button>

          <select
            className="select"
            style={{ width: 155 }}
            value={storeId}
            onChange={(e) => {
              setStoreId(e.target.value);
              setRoomId('');
              setSelectedBucketStart(null);
            }}
          >
            <option value="">全部店铺</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            className="select"
            style={{ width: 185 }}
            value={roomId}
            onChange={(e) => {
              setRoomId(e.target.value);
              setSelectedBucketStart(null);
            }}
          >
            <option value="">全部直播间 ({analytics?.rooms?.length || 0})</option>
            {(analytics?.rooms || []).map((rm) => (
              <option key={rm.roomId} value={rm.roomId}>
                {rm.roomTitle || rm.roomId}
              </option>
            ))}
          </select>

          <div className="war-segmented compact">
            {([15, 30, 60] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={bucketMinutes === m ? 'active' : ''}
                onClick={() => {
                  setBucketMinutes(m);
                  setSelectedBucketStart(null);
                }}
              >
                {m}分
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`btn ${autoRefresh ? 'primary' : ''}`}
            onClick={() => setAutoRefresh((v) => !v)}
            title="开启后每 15 秒自动拉取中控台最新成交额与评论"
          >
            <Activity size={13} />
            <span>{autoRefresh ? '自动巡检 15s' : '手动刷新'}</span>
          </button>

          <button
            type="button"
            className="btn primary"
            disabled={loading}
            onClick={() => void loadData(false)}
          >
            <RefreshCw size={13} className={loading ? 'war-spin' : ''} />
            <span>{loading ? '同步中...' : '刷新大屏'}</span>
          </button>

          <button
            type="button"
            className={`btn ${warmupNicknames.length > 0 ? 'amber' : ''}`}
            onClick={() => setShowWarmupEditor((v) => !v)}
            title="管理己方小号/暖场自发账号过滤名单，从全大屏数据与时序图中剔除"
          >
            <ShieldAlert size={13} />
            <span>小号过滤 ({warmupNicknames.length})</span>
          </button>

          {onOpenInsights && (
            <button type="button" className="btn" onClick={onOpenInsights}>
              <span>AI 话术分析</span>
              <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      </div>

      {showWarmupEditor && (
        <div className="card">
          <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <strong>己方小号过滤名单（实时剔除大屏统计、下钻弹幕、商品提及与 AI 分析）</strong>
              <span className="tag q">共 {warmupNicknames.length} 个账号</span>
            </div>
            <button
              type="button"
              className="btn primary"
              disabled={savingWarmup}
              onClick={() => void handleSaveWarmupNicknames()}
            >
              {savingWarmup ? '保存重算中...' : '保存并立即下发/重算大屏'}
            </button>
          </div>
          <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
            <input
              className="input"
              style={{ maxWidth: 320 }}
              value={warmupInput}
              onChange={(e) => setWarmupInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addWarmupFromInput();
                }
              }}
              placeholder="输入己方小号昵称（多个可用逗号分隔），如 芷萱家具"
            />
            <button type="button" className="btn" onClick={addWarmupFromInput}>
              <Plus size={13} />
              <span>添加账号</span>
            </button>
          </div>
          <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
            {warmupNicknames.length === 0 ? (
              <span className="muted">暂未登记己方小号（直播间发暖场话术或未脱敏自发发言会自动录入）。</span>
            ) : (
              warmupNicknames.map((nick) => (
                <span key={nick} className="tag amber" style={{ gap: 4 }}>
                  <span>{nick}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setWarmupNicknames((prev) => prev.filter((item) => item !== nick))
                    }
                    aria-label={`移除 ${nick}`}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'inherit',
                      cursor: 'pointer',
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                    }}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      )}

      {(analytics?.roomSnapshots?.length || 0) > 0 && (
        <div className="war-room-strip tabular-nums">
          {(analytics?.roomSnapshots?.length || 0) > 1 && (
            <button
              type="button"
              className={`war-room-pill ${!roomId ? 'active' : ''}`}
              onClick={() => {
                setRoomId('');
                setSelectedBucketStart(null);
              }}
            >
              <span className="war-room-dot live" />
              <strong>全部汇总 ({analytics!.roomSnapshots!.length}间)</strong>
              <span className="muted">
                {latestSnap ? `${formatYuan(latestSnap.cumulativeGmvYuan)} · ${latestSnap.onlineUserCount}人` : '-'}
              </span>
            </button>
          )}
          {analytics!.roomSnapshots!.map((rs) => {
            const active = roomId === rs.roomId;
            return (
              <button
                key={rs.roomKey}
                type="button"
                className={`war-room-pill ${active ? 'active' : ''}`}
                onClick={() => {
                  setRoomId(active ? '' : rs.roomId);
                  setSelectedBucketStart(null);
                }}
                title={`${rs.storeName || rs.roomTitle} · 点此${active ? '返回汇总' : '单独查看该房数据'}`}
              >
                <span className={`war-room-dot ${rs.isRecentLive ? 'live' : ''}`} />
                <strong>{rs.storeName || rs.roomTitle || rs.roomId}</strong>
                <span className="muted">
                  {formatYuan(rs.cumulativeGmvYuan)} · {rs.onlineUserCount}人 · {rs.watchPayRatePct.toFixed(2)}%
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 6 Hero KPI Cards with Micro Sparklines */}
      <div className="war-hero-grid tabular-nums">
        <div className="war-kpi-card hero">
          <div className="war-kpi-top">
            <span className="war-kpi-label">
              <DollarSign size={14} /> 累计成交金额
            </span>
            <div className="row" style={{ gap: 6 }}>
              {(analytics?.aggregatedRoomCount || 0) > 1 && !roomId && (
                <span className="tag">汇总{analytics!.aggregatedRoomCount}房</span>
              )}
              {(analytics?.totalDeltaGmvYuan || 0) > 0 && (
                <span className="tag ok">
                  采样新增 +{formatYuan(analytics!.totalDeltaGmvYuan)} · {analytics!.totalDeltaOrders} 单
                </span>
              )}
            </div>
          </div>
          <div className="war-kpi-value emerald">
            {latestSnap ? formatYuan(latestSnap.cumulativeGmvYuan) : '-'}
          </div>
          <div className="war-kpi-foot">
            <span className="muted">
              商品累计 {productSummary ? `${formatYuan(productSummary.totalGmvYuan)} / ${productSummary.totalOrders}单` : '同步中'}
            </span>
            {renderMiniSparkline(gmvSpark, '#10b981', 'sparkGmv')}
          </div>
        </div>

        <div className="war-kpi-card">
          <div className="war-kpi-top">
            <span className="war-kpi-label">
              <Users size={14} /> 实时在线人数
            </span>
            <span className="tag">
              在播中控 {activeConsoleOperators.length} 人
            </span>
          </div>
          <div className="war-kpi-value">{latestSnap ? latestSnap.onlineUserCount : '-'}</div>
          <div className="war-kpi-foot">
            <span className="muted">
              日内峰值 {buckets.length > 0 ? Math.max(...buckets.map((b) => b.maxOnlineUsers)) : '-'} 人
            </span>
            {renderMiniSparkline(onlineSpark, '#3b82f6', 'sparkOnline')}
          </div>
        </div>

        <div className="war-kpi-card">
          <div className="war-kpi-top">
            <span className="war-kpi-label">
              <Target size={14} /> 观看成交率
            </span>
          </div>
          <div className="war-kpi-value sky">
            {latestSnap ? `${latestSnap.watchPayRatePct.toFixed(2)}%` : '-'}
          </div>
          <div className="war-kpi-foot">
            <span className="muted">
              最佳时段 {analytics?.peakConversionBucket?.avgWatchPayRatePct ? `${analytics.peakConversionBucket.avgWatchPayRatePct}%` : '-'}
            </span>
            {renderMiniSparkline(convSpark, '#0ea5e9', 'sparkConv')}
          </div>
        </div>

        <div className="war-kpi-card">
          <div className="war-kpi-top">
            <span className="war-kpi-label">
              <Zap size={14} /> UV 价值
            </span>
          </div>
          <div className="war-kpi-value amber">
            {latestSnap ? `¥${latestSnap.uvValueYuan.toFixed(2)}` : '-'}
          </div>
          <div className="war-kpi-foot">
            <span className="muted">
              峰值 UV {analytics?.peakConversionBucket?.avgUvValueYuan ? `¥${analytics.peakConversionBucket.avgUvValueYuan}` : '-'}
            </span>
            {renderMiniSparkline(uvSpark, '#d97706', 'sparkUv')}
          </div>
        </div>

        <div className="war-kpi-card">
          <div className="war-kpi-top">
            <span className="war-kpi-label">
              <HeartHandshake size={14} /> 新增粉丝数
            </span>
          </div>
          <div className="war-kpi-value">{latestSnap ? latestSnap.newFansCount : '-'}</div>
          <div className="war-kpi-foot">
            <span className="muted">
              有效买家互动 {breakdown?.buyerNormalCount || 0} 条（提问 {breakdown?.buyerQuestionCount || 0}）
            </span>
          </div>
        </div>

        <div className="war-kpi-card">
          <div className="war-kpi-top">
            <span className="war-kpi-label">
              <Clock size={14} /> 人均看播时长
            </span>
            {filteredAlertCount > 0 && (
              <span className="tag amber">{filteredAlertCount} 待挽单</span>
            )}
          </div>
          <div className="war-kpi-value">
            {latestSnap ? formatDurationText(latestSnap.avgWatchDurationSec) : '-'}
          </div>
          <div className="war-kpi-foot">
            <span className="muted">
              中控填回 {breakdown?.adminFilledCount || 0} · 主播@ {breakdown?.anchorTargetedReplyCount || 0}
            </span>
          </div>
        </div>
      </div>

      {/* Four Champion Peak Cards + Actionable Full-Chain Diagnostics */}
      {(analytics?.peakGmvBucket ||
        analytics?.peakOnlineBucket ||
        analytics?.peakCommentBucket ||
        analytics?.peakConversionBucket) && (
        <div className="war-champion-grid tabular-nums">
          <button
            type="button"
            className="war-champion-card"
            onClick={() => jumpToBucket(analytics?.peakGmvBucket?.bucketStart)}
            disabled={!analytics?.peakGmvBucket?.bucketStart}
          >
            <div className="between" style={{ width: '100%' }}>
              <span className="tag ok">
                <Award size={12} /> 成交最多时段
              </span>
              <span className="muted">点击下钻</span>
            </div>
            <strong>{analytics?.peakGmvBucket?.label || '暂无新增成交'}</strong>
            <span className="muted">
              {analytics?.peakGmvBucket
                ? `新增 ${formatYuan(analytics.peakGmvBucket.deltaGmvYuan)} · ${analytics.peakGmvBucket.deltaOrders} 单`
                : '保持中控台开启以捕捉订单波峰'}
            </span>
          </button>

          <button
            type="button"
            className="war-champion-card"
            onClick={() => jumpToBucket(analytics?.peakOnlineBucket?.bucketStart)}
            disabled={!analytics?.peakOnlineBucket?.bucketStart}
          >
            <div className="between" style={{ width: '100%' }}>
              <span className="tag">
                <Users size={12} /> 人数最多时段
              </span>
              <span className="muted">点击下钻</span>
            </div>
            <strong>{analytics?.peakOnlineBucket?.label || '暂无在线采样'}</strong>
            <span className="muted">
              {analytics?.peakOnlineBucket
                ? `峰值 ${analytics.peakOnlineBucket.maxOnlineUsers} 人 · 均值 ${analytics.peakOnlineBucket.avgOnlineUsers} 人 · 新增 ${formatYuan(analytics.peakOnlineBucket.deltaGmvYuan)}`
                : '等待在播人数采样'}
            </span>
          </button>

          <button
            type="button"
            className="war-champion-card"
            onClick={() => jumpToBucket(analytics?.peakCommentBucket?.bucketStart)}
            disabled={!analytics?.peakCommentBucket?.bucketStart}
          >
            <div className="between" style={{ width: '100%' }}>
              <span className="tag q">
                <MessageCircle size={12} /> 评论最热时段
              </span>
              <span className="muted">点击下钻</span>
            </div>
            <strong>{analytics?.peakCommentBucket?.label || '暂无买家弹幕'}</strong>
            <span className="muted">
              {analytics?.peakCommentBucket
                ? `${analytics.peakCommentBucket.buyerCommentCount} 条买家弹幕（${analytics.peakCommentBucket.buyerQuestionCount} 问 · 回复率 ${analytics.peakCommentBucket.replyRatePct}%）`
                : '等待买家互动采样'}
            </span>
          </button>

          <button
            type="button"
            className="war-champion-card"
            onClick={() => jumpToBucket(analytics?.peakConversionBucket?.bucketStart)}
            disabled={!analytics?.peakConversionBucket?.bucketStart}
          >
            <div className="between" style={{ width: '100%' }}>
              <span className="tag amber">
                <TrendingUp size={12} /> 转化最佳时段
              </span>
              <span className="muted">点击下钻</span>
            </div>
            <strong>{analytics?.peakConversionBucket?.label || '暂无指标'}</strong>
            <span className="muted">
              {analytics?.peakConversionBucket
                ? `观看成交率 ${analytics.peakConversionBucket.avgWatchPayRatePct}% · UV ¥${analytics.peakConversionBucket.avgUvValueYuan} · 在线 ${analytics.peakConversionBucket.avgOnlineUsers}`
                : '等待经营指标采样'}
            </span>
          </button>
        </div>
      )}

      {(analytics?.diagnostics?.length || 0) > 0 && (
        <div className="war-diagnostics-strip">
          {analytics!.diagnostics.map((diag) => {
            const cls =
              diag.level === 'warning' ? 'warn' : diag.level === 'good' ? 'good' : 'opp';
            const clickable = Boolean(diag.targetBucketStart || diag.targetLinkNo);
            return (
              <button
                key={diag.id}
                type="button"
                className={`war-diag-item ${cls}`}
                disabled={!clickable}
                onClick={() => {
                  if (diag.targetBucketStart) jumpToBucket(diag.targetBucketStart);
                  else if (diag.targetLinkNo) jumpToLink(diag.targetLinkNo);
                }}
              >
                <div className="war-diag-head">
                  {diag.level === 'warning' ? (
                    <AlertTriangle size={14} />
                  ) : diag.level === 'good' ? (
                    <Flame size={14} />
                  ) : (
                    <Sparkles size={14} />
                  )}
                  <strong>{diag.title}</strong>
                  {diag.metric && <span className="tag">{diag.metric}</span>}
                </div>
                <span className="war-diag-detail">{diag.detail}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Main Interactive Chart + Staff Script Filter + Bucket Drilldown */}
      <LiveTimelineChart
        analytics={analytics}
        storeId={storeId}
        roomId={roomId}
        selectedBucketStart={selectedBucketStart}
        onSelectBucket={setSelectedBucketStart}
        onLocateLink={jumpToLink}
        onMarkWarmupAccount={handleQuickMarkWarmupAccount}
        onNotify={onNotify}
        reloadNonce={drillReloadNonce}
      />

      {/* Full-Chain Correlation Row: Buyer 10-Tag Radar + Operators/Spikes */}
      <div className="war-dual-grid">
        {/* Left: 10 Buyer Tags & Unreplied High-Intent Queue */}
        <section className="war-panel">
          <div className="war-panel-head" style={{ marginBottom: 10 }}>
            <div>
              <div className="war-panel-title-row">
                <Layers size={16} />
                <strong>买家 10 类意图标签分布 &amp; 高意向挽单队列</strong>
              </div>
              <p className="war-panel-sub">
                已排除主播与自动回复，直观查看「待支付 / 已加购 / 求讲解 / 求补货 / 问询」转化承接率。
              </p>
            </div>
          </div>

          <div className="war-tag-radar-list tabular-nums">
            {(analytics?.buyerTagSummary || [])
              .filter((t) => t.totalCount > 0)
              .map((tagItem) => {
                const meta = getBuyerTagMeta(tagItem.tag);
                const pct = Math.max(8, Math.round((tagItem.totalCount / maxTagCount) * 100));
                return (
                  <div key={tagItem.tag} className="war-tag-radar-row">
                    <div className="war-tag-radar-label">
                      <span className={`tag war-tone-${meta.tone}`}>{tagItem.tag}</span>
                      <strong>{tagItem.totalCount} 条</strong>
                    </div>
                    <div className="war-tag-radar-bar-wrap">
                      <div className="war-progress-track">
                        <div
                          className={`war-progress-fill tone-${meta.tone}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="muted" style={{ fontSize: 10.5 }}>
                        提问 {tagItem.questionCount} · 已填 {tagItem.repliedCount} · 未命中 FAQ {tagItem.unmatchedCount}
                      </span>
                    </div>
                  </div>
                );
              })}
            {(analytics?.buyerTagSummary || []).every((t) => t.totalCount === 0) && (
              <div className="muted" style={{ padding: '10px 2px' }}>
                当前日期暂未捕捉到带中控台标签的买家弹幕（在中控台开启 v1.1.7 插件后自动采集）。
              </div>
            )}
          </div>

          <div className="war-sub-header">
            <strong>高意向未填回挽单清单 ({filteredAlertCount})</strong>
            <span className="muted">按待支付 / 已加购 / 求补货 / 求讲解优先级排序</span>
          </div>

          <div className="war-recovery-list">
            {(analytics?.unrepliedHighIntentAlerts || []).slice(0, 10).map((alert) => {
              const bucketStart =
                Math.floor(alert.timestamp / (bucketMinutes * 60_000)) * (bucketMinutes * 60_000);
              return (
                <div key={alert.id} className="war-recovery-item">
                  <div className="between" style={{ gap: 6 }}>
                    <div className="row wrap" style={{ gap: 5 }}>
                      <span className="war-drill-time tabular-nums">{alert.timeLabel}</span>
                      <strong>{alert.author}</strong>
                      {alert.userTags.map((tg) => (
                        <span
                          key={tg}
                          className={`tag war-tone-${getBuyerTagMeta(tg).tone}`}
                        >
                          {tg}
                        </span>
                      ))}
                      {alert.linkNos.map((ln) => (
                        <button
                          key={ln}
                          type="button"
                          className="war-link-pill"
                          onClick={() => jumpToLink(ln)}
                        >
                          {ln}
                        </button>
                      ))}
                    </div>
                    <div className="row wrap" style={{ gap: 5 }}>
                      {isLikelyUnmaskedNickname(alert.author) && (
                        <button
                          type="button"
                          className="btn"
                          disabled={savingWarmup}
                          onClick={() => void handleQuickMarkWarmupAccount(alert.author)}
                          title="将此账号标为己方小号并从大屏中剔除"
                        >
                          标为小号
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn"
                        onClick={() => jumpToBucket(bucketStart)}
                      >
                        下钻时段
                      </button>
                    </div>
                  </div>
                  <div className="war-recovery-quote">{alert.text}</div>
                  {alert.matchedFaqQuestion && (
                    <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                      推荐 FAQ：{alert.matchedFaqQuestion}
                    </div>
                  )}
                </div>
              );
            })}
            {filteredAlertCount === 0 && (
              <div className="muted" style={{ padding: '10px 2px' }}>
                当前暂无未回复的高意向买家留言。
              </div>
            )}
          </div>
        </section>

        {/* Right: Operator Correlations & Order Spikes Replay */}
        <section className="war-panel">
          <div className="war-panel-head" style={{ marginBottom: 10 }}>
            <div className="war-segmented compact">
              <button
                type="button"
                className={rightTab === 'operators' ? 'active' : ''}
                onClick={() => setRightTab('operators')}
              >
                <UserCheck size={13} />
                <span>值班中控 × 时段成交</span>
              </button>
              <button
                type="button"
                className={rightTab === 'spikes' ? 'active' : ''}
                onClick={() => setRightTab('spikes')}
              >
                <BarChart3 size={13} />
                <span>出单波峰 × 前 5 分钟评论 ({analytics?.orderSpikes?.length || 0})</span>
              </button>
            </div>
          </div>

          {rightTab === 'operators' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {activeConsoleOperators.length > 0 && (
                <div className="war-online-strip">
                  <span className="muted">当前在线值班：</span>
                  {activeConsoleOperators.map((op) => (
                    <span key={`${op.userId}_${op.roomId}`} className="tag ok">
                      <Radio size={11} />
                      {op.displayName}（{op.storeName || op.roomTitle} · 填回 {op.sessionReplies}）
                    </span>
                  ))}
                </div>
              )}

              <div className="war-table-scroll">
                <table className="tbl tabular-nums">
                  <thead>
                    <tr>
                      <th>中控管理员</th>
                      <th>答疑填回</th>
                      <th>暖场/AI</th>
                      <th>均响(秒)</th>
                      <th>覆盖时段提问</th>
                      <th>所在时段成交增量</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(analytics?.operatorCorrelations || []).map((op) => (
                      <tr key={op.operatorId}>
                        <td>
                          <strong>{op.operatorName}</strong>
                          <div className="muted" style={{ fontSize: 10.5 }}>
                            时段：{op.activeBucketLabels.slice(0, 3).join('、') || '-'}
                            {op.activeBucketLabels.length > 3
                              ? ` 等${op.activeBucketLabels.length}段`
                              : ''}
                          </div>
                        </td>
                        <td>
                          <strong className="tone-emerald">{op.replyCount}</strong>
                        </td>
                        <td>
                          {op.warmupCount} / {op.aiCount}
                        </td>
                        <td>{op.avgResponseSec > 0 ? `${op.avgResponseSec}s` : '-'}</td>
                        <td>{op.coveredBuyerQuestions} 问</td>
                        <td>
                          <strong className={op.coveredGmvDeltaYuan > 0 ? 'tone-blue' : ''}>
                            {formatYuan(op.coveredGmvDeltaYuan)}
                          </strong>
                        </td>
                      </tr>
                    ))}
                    {(analytics?.operatorCorrelations || []).length === 0 && (
                      <tr>
                        <td colSpan={6} className="muted">
                          暂无今日中控操作与经营时段的关联事件记录。
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="war-spike-list tabular-nums">
              {(analytics?.orderSpikes || []).slice(0, 20).map((spike) => (
                <div key={spike.timestamp} className="war-spike-item">
                  <div className="between" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <span className="tag ok">{spike.timeLabel}</span>
                      <strong>
                        +{spike.deltaOrders} 单 / +{formatYuan(spike.deltaGmvYuan)}
                      </strong>
                      {spike.links.map((l) => (
                        <button
                          key={`${spike.timestamp}_${l.productId}`}
                          type="button"
                          className="war-link-pill"
                          onClick={() => jumpToLink(l.linkNo)}
                        >
                          {l.linkNo} (+{l.deltaOrders}单 · {formatYuan(l.deltaGmvYuan)})
                        </button>
                      ))}
                    </div>
                    <span className="muted">
                      前 5 分钟：买家评论 {spike.nearbyCommentCount} · 已填回 {spike.nearbyRepliedCount}
                    </span>
                  </div>
                  {spike.nearbySampleQuestions.length > 0 && (
                    <div className="muted" style={{ marginTop: 4 }}>
                      同期买家提问：{spike.nearbySampleQuestions.join(' ｜ ')}
                    </div>
                  )}
                </div>
              ))}
              {(analytics?.orderSpikes || []).length === 0 && (
                <div className="muted" style={{ padding: '14px 4px' }}>
                  当前日期暂未捕捉到商品订单增量脉冲（当某链接订单数或成交额跃升时自动记录）。
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Product 4-Step Funnel & Noise-Free Mention Analytics */}
      <LiveProductFunnelTable
        summary={productSummary}
        storeId={storeId}
        stores={stores}
        sortBy={productSort}
        onSortChange={setProductSort}
        keyword={productKeyword}
        onKeywordChange={setProductKeyword}
        importing={importing}
        onImportProducts={handleImportProducts}
      />
    </div>
  );
}
